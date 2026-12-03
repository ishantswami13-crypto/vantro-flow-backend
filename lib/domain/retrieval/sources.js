'use strict';
// What goes into the retrieval index: each of the tenant's records rendered
// as a short, plain-language document. Every query is scoped by user_id.
//
// A loader returns { ok, docs }. ok=false means the table or a column is not
// there on this database (older schema): the indexer then leaves that type's
// existing rows alone instead of treating "could not read" as "deleted".
//
// The text is what a person would write on a card about the record; it is
// data for retrieval and is never treated as an instruction. Links point only
// at pages the app serves today (older screens like /customers redirect home).

const { receivablesPosition, dayOf } = require('../../finance/receivables');
const { customerKey } = require('../../identity/customer');

const LIMITS = { customer: 2000, invoice: 3000, supplier: 1000, purchase: 2000, product: 2000, decision: 500, knowledge: 1000, agent_output: 100 };

const MISSING = new Set(['42P01', '42703']);

async function rows(pool, sql, params) {
  try { return { ok: true, rows: (await pool.query(sql, params)).rows }; } catch (err) {
    if (MISSING.has(err.code)) return { ok: false, rows: [] };
    throw err;
  }
}

const s = (v, max = 500) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, max));
const amount = (v, cur) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return `${cur && cur !== 'INR' ? `${cur} ` : '₹'}${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
};
const day = (v) => {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? s(v, 20) : d.toISOString().slice(0, 10);
};
// days_overdue is a stored column that drifts stale; recompute from due_date.
const LIVE_OVERDUE = (alias = '') => `CASE WHEN ${alias}due_date ~ '^\\d{4}-\\d{2}-\\d{2}' THEN GREATEST(CURRENT_DATE - LEFT(${alias}due_date, 10)::date, 0) ELSE COALESCE(${alias}days_overdue, 0) END`;
const lines = (pairs) => pairs.filter(([, v]) => v !== '' && v != null && v !== false).map(([k, v]) => `${k}: ${v}`).join('\n');
const itemNames = (items) => (Array.isArray(items) ? items.map((i) => s(i?.name || i?.description || i?.item || '', 80)).filter(Boolean).slice(0, 15).join(', ') : '');
const labelOf = (o) => (o && typeof o === 'object' ? s(o.label || o.title || o.name || o.text || o.fact || o.summary || '', 240) : s(o, 240));
const listOf = (v, n = 8) => (Array.isArray(v) ? v.map(labelOf).filter(Boolean).slice(0, n) : []);

// Customer balances come from the receivables contract (lib/finance/receivables.js),
// the same calculation every other surface uses: cancelled bills and unreviewed
// statuses are out, a duplicate import counts once, credits are not allocated
// to invoices, and each currency is reported on its own.
function customerBalances(customerRows, invoiceRows) {
  const byId = new Map(customerRows.map((c) => [String(c.id), c]));
  const byName = new Map();
  for (const c of customerRows) { const k = customerKey(c.name); if (k && !byName.has(k)) byName.set(k, c); }
  const groups = new Map();
  for (const inv of invoiceRows) {
    const c = (inv.customer_id && byId.get(String(inv.customer_id))) || (!inv.customer_id && byName.get(customerKey(inv.customer_name)));
    if (!c) continue;
    if (!groups.has(c.id)) groups.set(c.id, []);
    // Grouped under the customer record already, so the contract sees one customer.
    groups.get(c.id).push({ ...inv, customer_id: c.id, customer_name: c.name, currency: inv.currency || c.currency || 'INR' });
  }
  const out = new Map();
  for (const [id, list] of groups) {
    const p = receivablesPosition(list, { baseCurrency: byId.get(String(id)).currency || 'INR' });
    const ages = p.bills.map((b) => b.days_overdue).filter((d) => d != null && d > 0);
    let lastPaid = null;
    for (const inv of list) { const d = dayOf(inv.payment_date); if (d != null && (lastPaid == null || d > lastPaid)) lastPaid = d; }
    out.set(String(id), {
      invoices: list.length,
      totals: p.totals,
      overdueInvoices: p.bills.filter((b) => b.days_overdue != null && b.days_overdue > 0).length,
      maxOverdue: ages.length ? Math.max(...ages) : null,
      lastPaid: lastPaid != null ? new Date(lastPaid).toISOString().slice(0, 10) : '',
      excluded: p.duplicates.length + p.conflicts.length + p.incomplete.length + p.unrecognized_statuses.length,
    });
  }
  return out;
}

const perCurrency = (totals, field) => Object.entries(totals || {})
  .filter(([, t]) => t[field])
  .map(([cur, t]) => amount(t[field], cur)).join('; ');

async function customers(pool, userId) {
  const r = await rows(pool, `
    SELECT c.id, c.name, c.phone, c.email, c.gstin, c.address, c.tags, c.notes, c.cortex_notes, c.credit_limit,
           c.default_payment_terms, c.advance_required, c.risk_override, c.is_active, c.currency, c.updated_at
      FROM customers c
     WHERE c.user_id = $1
     ORDER BY c.updated_at DESC NULLS LAST LIMIT $2`, [userId, LIMITS.customer]);
  let balances = new Map();
  if (r.ok && r.rows.length) {
    const inv = await rows(pool, `
      SELECT id, customer_id, customer_name, invoice_number, invoice_amount, payment_amount, payment_status, due_date, payment_date, currency
        FROM invoices WHERE user_id = $1`, [userId]);
    balances = customerBalances(r.rows, inv.rows);
  }
  for (const c of r.rows) {
    const b = balances.get(String(c.id));
    c.invoices = b ? b.invoices : 0;
    c.totals = b ? b.totals : {};
    c.overdue = b ? b.overdueInvoices : 0;
    c.max_overdue = b ? b.maxOverdue : null;
    c.last_paid = b ? b.lastPaid : '';
    c.excluded = b ? b.excluded : 0;
  }
  // Payment promises and how they ended, when the promises table exists.
  const promises = new Map();
  if (r.ok && r.rows.length) {
    const p = await rows(pool, `
      SELECT customer_id, COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE LOWER(status) IN ('broken','missed'))::int AS broken,
             COUNT(*) FILTER (WHERE LOWER(status) IN ('kept','fulfilled','paid'))::int AS kept,
             MAX(promised_date) FILTER (WHERE LOWER(status) IN ('open','pending','active')) AS next_promised
        FROM promises WHERE user_id = $1 AND customer_id = ANY($2::uuid[]) GROUP BY customer_id`, [userId, r.rows.map((c) => c.id)]);
    for (const x of p.rows) promises.set(String(x.customer_id), x);
  }
  return {
    ok: r.ok,
    docs: r.rows.map((c) => ({
      sourceId: c.id,
      title: `Customer: ${s(c.name, 200) || 'Unnamed'}`,
      link: '/review',
      // Per-currency figures; never one number across currencies.
      metadata: { name: s(c.name, 200), outstanding_by_currency: Object.fromEntries(Object.entries(c.totals).map(([k, t]) => [k, t.net_outstanding])), overdue: c.overdue || 0 },
      body: lines([
        ['Status', c.is_active === false ? 'inactive' : 'active'],
        ['Invoices on record', c.invoices || 0],
        ['Outstanding on invoices', perCurrency(c.totals, 'gross_open') || 'nothing outstanding'],
        ['Overdue amount', perCurrency(c.totals, 'overdue')],
        ['Credits not allocated to any invoice', perCurrency(c.totals, 'unallocated_credits')],
        ['Net outstanding after those credits', perCurrency(c.totals, 'unallocated_credits') ? perCurrency(c.totals, 'net_outstanding') : ''],
        ['Overdue invoices', c.overdue || 0],
        ['Rows left out of these figures (duplicates, unreviewed statuses, missing data)', c.excluded || ''],
        ['Most days overdue', c.max_overdue || ''],
        ['Last payment date', s(c.last_paid, 20)],
        ['Payment promises', promises.has(String(c.id)) ? (({ total, broken, kept }) => `${total} made, ${kept} kept, ${broken} broken`)(promises.get(String(c.id))) : ''],
        ['Next promised payment', promises.has(String(c.id)) ? day(promises.get(String(c.id)).next_promised) : ''],
        ['Credit limit', c.credit_limit != null ? amount(c.credit_limit, c.currency) : ''],
        ['Payment terms (days)', c.default_payment_terms ?? ''],
        ['Advance required', c.advance_required ? 'yes' : ''],
        ['Risk override', s(c.risk_override, 60)],
        ['Phone', s(c.phone, 30)], ['Email', s(c.email, 120)], ['GSTIN', s(c.gstin, 20)], ['Address', s(c.address, 300)],
        ['Tags', Array.isArray(c.tags) ? c.tags.map((t) => s(t, 40)).join(', ') : ''],
        ['Notes', s(c.notes, 2000)], ['Starlane notes', s(c.cortex_notes, 2000)],
      ]),
    })),
  };
}

async function invoices(pool, userId) {
  const r = await rows(pool, `
    SELECT id, invoice_number, customer_name, invoice_amount, payment_amount, payment_status, ${LIVE_OVERDUE()} AS days_overdue, invoice_date, due_date,
           payment_date, payment_method, payment_notes, notes, items, currency, reminder_count, dunning_paused, updated_at
      FROM invoices WHERE user_id = $1
     ORDER BY COALESCE(updated_at, created_at) DESC NULLS LAST LIMIT $2`, [userId, LIMITS.invoice]);
  // Disputes raised on these invoices, when the disputes table exists.
  const disputes = new Map();
  if (r.ok && r.rows.length) {
    const d = await rows(pool, `
      SELECT invoice_id, status, reason, notes, disputed_amount, resolution, created_at
        FROM disputes WHERE user_id = $1 AND invoice_id = ANY($2::uuid[]) ORDER BY created_at DESC`, [userId, r.rows.map((i) => i.id)]);
    for (const x of d.rows) if (!disputes.has(String(x.invoice_id))) disputes.set(String(x.invoice_id), x);
  }
  return {
    ok: r.ok,
    docs: r.rows.map((i) => {
      const open = String(i.payment_status || '').toLowerCase() !== 'paid';
      const outstanding = open ? Number(i.invoice_amount || 0) - Number(i.payment_amount || 0) : 0;
      return {
        sourceId: i.id,
        title: `Invoice ${s(i.invoice_number, 60) || i.id.slice(0, 8)} to ${s(i.customer_name, 160) || 'unknown customer'}`,
        link: `/invoice/${i.id}`,
        metadata: { customer: s(i.customer_name, 200), outstanding, status: s(i.payment_status, 30) },
        body: lines([
          ['Customer', s(i.customer_name, 200)],
          ['Amount', amount(i.invoice_amount, i.currency)],
          ['Status', s(i.payment_status, 30) || 'unknown'],
          ['Outstanding', open ? amount(outstanding, i.currency) : ''],
          ['Paid so far', Number(i.payment_amount) ? amount(i.payment_amount, i.currency) : ''],
          ['Invoice date', day(i.invoice_date)], ['Due date', day(i.due_date)],
          ['Days overdue', open && i.days_overdue > 0 ? i.days_overdue : ''],
          ['Payment date', day(i.payment_date)], ['Payment method', s(i.payment_method, 40)],
          ['Reminders sent', i.reminder_count || ''], ['Reminders paused', i.dunning_paused ? 'yes' : ''],
          ['Items', itemNames(i.items)],
          ['Dispute', disputes.has(String(i.id)) ? (() => { const x = disputes.get(String(i.id)); return `${s(x.status, 20) || 'raised'} on ${day(x.created_at)}${x.disputed_amount ? ` for ${amount(x.disputed_amount, i.currency)}` : ''}${x.reason ? `: ${s(x.reason, 400)}` : ''}${x.resolution ? ` (resolution: ${s(x.resolution, 300)})` : ''}`; })() : ''],
          ['Dispute notes', disputes.has(String(i.id)) ? s(disputes.get(String(i.id)).notes, 600) : ''],
          ['Payment notes', s(i.payment_notes, 1000)], ['Notes', s(i.notes, 1500)],
        ]),
      };
    }),
  };
}

async function suppliers(pool, userId) {
  const r = await rows(pool, `
    SELECT s.id, s.name, s.phone, s.email, s.address, s.payment_terms, s.gstin, s.currency,
           p.bills, p.unpaid, p.next_due
      FROM suppliers s
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS bills,
               COALESCE(SUM(GREATEST(COALESCE(amount,0) - COALESCE(paid_amount,0), 0)) FILTER (WHERE LOWER(COALESCE(status,'')) <> 'paid'),0)::float AS unpaid,
               MIN(due_date) FILTER (WHERE LOWER(COALESCE(status,'')) <> 'paid') AS next_due
          FROM purchases WHERE user_id = s.user_id AND LOWER(supplier_name) = LOWER(s.name)
      ) p ON TRUE
     WHERE s.user_id = $1 ORDER BY s.created_at DESC NULLS LAST LIMIT $2`, [userId, LIMITS.supplier]);
  return {
    ok: r.ok,
    docs: r.rows.map((x) => ({
      sourceId: String(x.id),
      title: `Supplier: ${s(x.name, 200) || 'Unnamed'}`,
      link: '/payables',
      metadata: { name: s(x.name, 200), unpaid: x.unpaid || 0 },
      body: lines([
        ['Bills on record', x.bills || 0],
        ['Unpaid to this supplier', x.unpaid ? amount(x.unpaid, x.currency) : 'nothing unpaid'],
        ['Next bill due', day(x.next_due)],
        ['Payment terms (days)', x.payment_terms ?? ''],
        ['Phone', s(x.phone, 30)], ['Email', s(x.email, 120)], ['GSTIN', s(x.gstin, 20)], ['Address', s(x.address, 300)],
      ]),
    })),
  };
}

async function purchases(pool, userId) {
  const r = await rows(pool, `
    SELECT id, supplier_name, bill_number, amount, paid_amount, status, purchase_date, due_date, description, notes, category, items, currency
      FROM purchases WHERE user_id = $1 ORDER BY created_at DESC NULLS LAST LIMIT $2`, [userId, LIMITS.purchase]);
  // Expected and received dates, and any reported supplier delay, when the
  // line-item columns exist on this database.
  const lineInfo = new Map();
  if (r.ok && r.rows.length) {
    const ids = r.rows.map((p) => p.id);
    let l = await rows(pool, `
      SELECT purchase_id, MIN(expected_at) AS expected_at, MAX(received_at) AS received_at,
             SUM(quantity)::float AS qty, SUM(COALESCE(received_quantity,0))::float AS received,
             MIN(original_expected_at) AS original_expected_at, string_agg(DISTINCT delay_reason, '; ') AS delay_reason
        FROM purchase_line_items WHERE user_id = $1 AND purchase_id = ANY($2::bigint[]) GROUP BY purchase_id`, [userId, ids]);
    if (!l.ok) {
      l = await rows(pool, `
        SELECT purchase_id, MIN(expected_at) AS expected_at, MAX(received_at) AS received_at,
               SUM(quantity)::float AS qty, SUM(COALESCE(received_quantity,0))::float AS received
          FROM purchase_line_items WHERE user_id = $1 AND purchase_id = ANY($2::bigint[]) GROUP BY purchase_id`, [userId, ids]);
    }
    for (const x of l.rows) lineInfo.set(String(x.purchase_id), x);
  }
  return {
    ok: r.ok,
    docs: r.rows.map((p) => {
      const li = lineInfo.get(String(p.id)) || {};
      const unpaid = Math.max(0, Number(p.amount || 0) - Number(p.paid_amount || 0));
      const delayed = li.original_expected_at && li.expected_at && new Date(li.expected_at) > new Date(li.original_expected_at);
      return {
        sourceId: String(p.id),
        title: `Purchase ${s(p.bill_number, 60) || `#${p.id}`} from ${s(p.supplier_name, 160) || 'unknown supplier'}`,
        link: '/payables',
        metadata: { supplier: s(p.supplier_name, 200), unpaid, status: s(p.status, 30) },
        body: lines([
          ['Supplier', s(p.supplier_name, 200)],
          ['Amount', amount(p.amount, p.currency)], ['Status', s(p.status, 30)],
          ['Unpaid', String(p.status || '').toLowerCase() === 'paid' ? '' : amount(unpaid, p.currency)],
          ['Purchase date', day(p.purchase_date)], ['Bill due date', day(p.due_date)],
          ['Goods expected', day(li.expected_at)],
          ['Originally expected', delayed ? day(li.original_expected_at) : ''],
          ['Supplier delay reason', s(li.delay_reason, 400)],
          ['Quantity received', li.qty ? `${li.received || 0} of ${li.qty}` : ''],
          ['Last received', day(li.received_at)],
          ['Category', s(p.category, 60)], ['Items', itemNames(p.items)],
          ['Description', s(p.description, 1000)], ['Notes', s(p.notes, 1500)],
        ]),
      };
    }),
  };
}

async function products(pool, userId) {
  const r = await rows(pool, `
    SELECT id, name, sku, description, unit, unit_price, current_stock, low_stock_alert, category, lead_time_days, safety_stock, avg_daily_demand
      FROM products WHERE user_id = $1 ORDER BY updated_at DESC NULLS LAST LIMIT $2`, [userId, LIMITS.product]);
  return {
    ok: r.ok,
    docs: r.rows.map((p) => ({
      sourceId: p.id,
      title: `Product: ${s(p.name, 200) || 'Unnamed'}${p.sku ? ` (${s(p.sku, 60)})` : ''}`,
      link: null, // no live product page yet
      metadata: { name: s(p.name, 200), stock: p.current_stock },
      body: lines([
        ['SKU', s(p.sku, 60)], ['Category', s(p.category, 60)],
        ['In stock', p.current_stock != null ? `${Number(p.current_stock)} ${s(p.unit, 20)}`.trim() : ''],
        ['Low-stock alert at', p.low_stock_alert ?? ''], ['Safety stock', p.safety_stock ?? ''],
        ['Supplier lead time (days)', p.lead_time_days ?? ''], ['Average daily demand', p.avg_daily_demand ?? ''],
        ['Unit price', p.unit_price != null ? amount(p.unit_price) : ''],
        ['Description', s(p.description, 1500)],
      ]),
    })),
  };
}

async function decisions(pool, userId) {
  const r = await rows(pool, `
    SELECT id, kind, title, description, status, decision_deadline, why_now, what_if_ignored, options, do_nothing_option,
           evidence, unknowns, recommendation, selected_option, resolution_reason, affected_entities, currency, updated_at
      FROM decisions WHERE user_id = $1 ORDER BY updated_at DESC NULLS LAST LIMIT $2`, [userId, LIMITS.decision]);
  return {
    ok: r.ok,
    docs: r.rows.map((d) => {
      const rec = d.recommendation || {};
      const who = (Array.isArray(d.affected_entities) ? d.affected_entities : []).map((e) => s(e?.name || e?.key, 120)).filter(Boolean).slice(0, 6);
      return {
        sourceId: d.id,
        title: `Decision: ${s(d.title, 240) || 'Untitled decision'}`,
        link: `/decisions/${d.id}`,
        metadata: { status: s(d.status, 30), kind: s(d.kind, 60) },
        body: lines([
          ['Status', s(d.status, 30)], ['Kind', s(d.kind, 60)], ['Deadline', day(d.decision_deadline)],
          ['About', who.join(', ')],
          ['Description', s(d.description, 1500)],
          ['Why now', listOf(d.why_now).join('; ') || s(typeof d.why_now === 'object' ? d.why_now?.summary : d.why_now, 600)],
          ['If ignored', s(d.what_if_ignored, 600)],
          ['Options', listOf(d.options).join('; ')],
          ['Doing nothing', s(d.do_nothing_option, 400)],
          ['Recommended', s(rec.label, 200)], ['Why recommended', s(rec.why, 800)],
          ['Chosen', s(d.selected_option, 200)], ['Resolution', s(d.resolution_reason, 600)],
          ['Evidence', listOf(d.evidence, 10).join('; ')],
          ['Unknowns', listOf(d.unknowns).join('; ')],
        ]),
      };
    }),
  };
}

async function knowledge(pool, userId) {
  // Quarantined and retired items never enter the index.
  const r = await rows(pool, `
    SELECT id, kind, statement, scope, source, confidence, sample_count, last_verified_at, updated_at
      FROM starlane_knowledge WHERE user_id = $1 AND status = 'ACTIVE'
     ORDER BY updated_at DESC LIMIT $2`, [userId, LIMITS.knowledge]);
  const KIND = { HUMAN_OBSERVATION: 'Owner observation', SOURCE_CLAIM: 'Claim from a document', HYPOTHESIS: 'Hypothesis', LEARNED_PATTERN: 'Learned pattern', OBSERVED_FACT: 'Observed fact', INFERENCE: 'Inference', POLICY: 'Policy', SEMANTIC_DEFINITION: 'Definition' };
  return {
    ok: r.ok,
    docs: r.rows.map((k) => ({
      sourceId: k.id,
      title: `${KIND[k.kind] || 'Knowledge'}${k.scope?.name ? ` about ${s(k.scope.name, 120)}` : ''}`,
      link: '/memory',
      metadata: { kind: k.kind, confidence: k.confidence != null ? Number(k.confidence) : null },
      body: lines([
        ['Statement', s(k.statement, 1000)],
        ['Applies to', k.scope?.type ? `${s(k.scope.type, 30)}${k.scope.name ? ` ${s(k.scope.name, 120)}` : ''}` : ''],
        ['Confidence', k.confidence != null ? Number(k.confidence).toFixed(2) : ''],
        ['Based on', k.sample_count ? `${k.sample_count} cases` : ''],
        ['Last verified', day(k.last_verified_at)],
        ['Source', s(k.source?.ref || k.source?.type, 200)],
      ]),
    })),
  };
}

async function agentOutputs(pool, userId) {
  const r = await rows(pool, `
    SELECT id, agent_key, finished_at, input_json->>'instruction' AS instruction,
           output_json->>'headline' AS headline, output_json->'summary' AS summary, output_json->'unknowns' AS unknowns,
           output_json->'discovered' AS discovered
      FROM agent_runs WHERE user_id = $1 AND status = 'completed' AND output_json IS NOT NULL
     ORDER BY finished_at DESC LIMIT $2`, [userId, LIMITS.agent_output]);
  const name = (k) => { const t = String(k || 'agent').split('.').pop().replace(/[_-]+/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };
  return {
    ok: r.ok,
    docs: r.rows
      .map((x) => {
        const summary = Array.isArray(x.summary) ? x.summary.map((v) => s(v, 300)).join(' ') : s(typeof x.summary === 'string' ? x.summary : '', 800);
        const body = lines([
          ['Asked', s(x.instruction, 600)],
          ['Result', s(x.headline, 600)], ['Summary', summary],
          ['Decisions discovered', x.discovered != null ? Number(x.discovered) : ''],
          ['Could not see', Array.isArray(x.unknowns) ? x.unknowns.map((v) => s(v, 200)).join(' ') : ''],
        ]);
        return {
          sourceId: x.id,
          title: `${name(x.agent_key)} run on ${day(x.finished_at)}`,
          link: `/agents/${encodeURIComponent(x.agent_key)}/run/${x.id}`,
          metadata: { agentKey: x.agent_key },
          body,
        };
      })
      .filter((d) => d.body),
  };
}

// Order matters only for the index report.
const LOADERS = {
  customer: customers,
  invoice: invoices,
  supplier: suppliers,
  purchase: purchases,
  product: products,
  decision: decisions,
  knowledge,
  agent_output: agentOutputs,
};

const SOURCE_TYPES = [...Object.keys(LOADERS), 'document'];
const TYPE_LABEL = {
  customer: 'Customer', invoice: 'Invoice', supplier: 'Supplier', purchase: 'Purchase', product: 'Product',
  decision: 'Decision', knowledge: 'Knowledge', agent_output: 'Agent output', document: 'Document',
};

module.exports = { LOADERS, SOURCE_TYPES, TYPE_LABEL, LIMITS };
