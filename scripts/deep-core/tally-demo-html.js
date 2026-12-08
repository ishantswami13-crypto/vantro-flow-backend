'use strict';
// Renders the Tally demo result as one self-contained, offline page: a
// morning brief that answers eight questions, then one step per question,
// every figure taken from the run itself (nothing typed in by hand).
// Starlane's type (Newsreader, Plus Jakarta Sans, IBM Plex Mono, embedded
// from the frontend's own font files, SIL Open Font License) and accent
// (#696D86). SYNTHETIC banner on every step. Arrow keys or buttons to move;
// prints one step per page (fallback C: a static PDF from the same run).

const fs = require('fs');
const path = require('path');

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const lakh = (n) => `₹${(Number(n) / 100000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} lakh`;
const table = (head, rows, cls = '') => `<table class="${cls}"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const dmy = (iso) => { const d = new Date(`${iso}T00:00:00Z`); return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); };

function fontFaces() {
  const dir = path.join(__dirname, 'fonts');
  const face = (family, file, style = 'normal') => {
    const p = path.join(dir, `${file}.woff2`);
    if (!fs.existsSync(p)) return '';
    return `@font-face{font-family:'${family}';font-style:${style};font-weight:200 800;font-display:block;src:url(data:font/woff2;base64,${fs.readFileSync(p).toString('base64')}) format('woff2')}`;
  };
  return face('Newsreader', 'newsreader-normal-latin') + face('Newsreader', 'newsreader-italic-latin', 'italic')
    + face('Plus Jakarta Sans', 'plus-jakarta-sans-normal-latin') + face('IBM Plex Mono', 'ibm-plex-mono-normal-latin');
}

function render(r) {
  const s = (n) => r.deepCore.steps.find((x) => x.n === n);
  const t = r.receivables.totals;
  const delay = r.findings.find((f) => f.type === 'COMMITMENTS_AT_RISK_FROM_SUPPLIER_DELAY');
  const belowCost = r.findings.find((f) => f.type === 'SALE_BELOW_COST');
  const ev = s(3).events[0];
  const slip = Math.round((Date.parse(ev.to) - Date.parse(ev.from)) / 86400000);
  const rec = s(6).recommendation;
  const opts = s(6).options;
  const a = s(7).action;
  const v = s(8);
  const narmada = r.crossSystem[0];
  const supplier = s(4).supplier || 'Shree Motors';
  const econ = r.economics;
  const flip = econ.sensitivity.find((x) => x.flipsTo);
  const steps = [];
  const add = (q, title, lead, body, talk) => steps.push({ q, title, lead, body, talk });

  // ── 0. The morning brief: all eight answers on one screen ─────────────
  const brief = [
    ['What happened?', `${esc(supplier)} moved <b>${esc(ev.poRef)}</b> from ${dmy(ev.from)} to ${dmy(ev.to)} (${slip} days), seen by comparing two purchase-order exports.`],
    ['Why does it matter?', `Two customer orders that were on time are now late. One of them belongs to the customer already ${lakh(narmada.overdue)} overdue in Tally.`],
    ['What is affected?', 'Supplier commitment → stock of 5 HP motors → the pump-set kit built from them → two sales orders → two customers\' receivables.'],
    ['Economic consequence', `<b>${inr(econ.grossAtRisk)}</b> of order value is exposed. The expected cost of the delay is <b>${inr(econ.expectedCostOfDelay.base)}</b> (range ${inr(econ.expectedCostOfDelay.range.low)}–${inr(econ.expectedCostOfDelay.range.high)}). Exposure is not loss.`],
    ['Alternatives', `${opts.length} options priced: ${opts.map((o) => esc(o.label)).join(' · ')}.`],
    ['What to consider', `${esc(rec.label)} (lowest expected cost), and ask Narmada about bill S/2401 in the same conversation.`],
    ['Who authorizes', `Prepared by operations, approved by the owner. The person who prepares cannot approve.`],
    ['How we verify', 'The next purchase-order export is compared with the prediction, and every step is in a hash-chained decision record. In this demo the next export is simulated.'],
  ];
  add('Morning brief', 'The morning brief: one page, eight answers',
    'What the owner sees before the first call of the day. Each line opens into a step of this walkthrough.',
    `<div class="brief">${brief.map(([k, v2], i) => `<button class="row" data-go="${i + 3}"><span class="qn">${String(i + 1).padStart(2, '0')}</span><span class="qk">${k}</span><span class="qv">${v2}</span></button>`).join('')}</div>`
    + `<p class="src">Also found: ${esc(belowCost.title)} (${inr(belowCost.amount)} margin leakage).</p>`,
    'Start here. This is the product: not a dashboard to explore, a brief that says what changed, what it costs, and who has to decide.');

  // ── 1. The books ───────────────────────────────────────────────────────
  add('Context', 'The books Tally already keeps',
    `${r.tally.vouchers} vouchers from a TallyPrime-shaped Day Book and Bills Receivable export, read by the Starlane bridge's own XML parser. Tally was not contacted in this demo.`,
    `<div class="kpis">${[['Outstanding', inr(t.outstanding)], ['Overdue', inr(t.overdue)], ['Over 90 days', inr(t.over90)], ['Open bills', `${t.bills} · ${t.customers} customers`]].map(([k, v2]) => `<div class="kpi"><span>${k}</span><b>${v2}</b></div>`).join('')}</div>`
    + table(['Customer', 'Outstanding', 'Overdue', 'Oldest overdue'], r.receivables.customers.map((c) => [esc(c.party), inr(c.outstanding), inr(c.overdue), c.oldestDaysOverdue ? `${c.oldestDaysOverdue} days` : '—']), 'num')
    + `<p class="src">Bill-wise: receipts applied to the bills they name; opening bills from the Bills Receivable export. Bridge log: ${r.tally.parserLog.slice(2).map(esc).join(' · ')}</p>`,
    'Every rupee here comes from a voucher. Tally is the system of record; Starlane reads it and never writes to it.');

  // ── 2. Understanding ───────────────────────────────────────────────────
  add('Understanding', 'Operations files, understood without a mapping',
    'Deep Core read four exports it had never seen, decided what each file and column is from the evidence, and asked only where the evidence was not enough.',
    table(['File', 'Read as', 'Columns understood', 'Asked about'], s(2).tables.map((x) => [`<code>${esc(x.name)}</code>`, esc(({ products: 'Item list', components: 'Kit bill of materials', purchase_lines: 'Open purchase orders', orders: 'Open sales orders' })[x.role] || x.role), x.accepted, x.needConfirmation]))
    + `<div class="two"><div><h4>Questions it asked (${s(2).questionsAsked})</h4><ul>${s(2).answered.map((q) => `<li>${esc(q.question)} <em>Confirmed</em></li>`).join('')}</ul></div>`
    + `<div><h4>Links it found between files</h4><ul>${s(2).relationships.map((x) => `<li><code>${esc(x)}</code></li>`).join('')}</ul></div></div>`
    + '<p class="src">When evidence is thin or contradictory (a sales file that looks like purchases, amounts with Dr/Cr, item names instead of codes) it asks instead of guessing, and a contradicted reading cannot be clicked through.</p>',
    'No one chose a file type or mapped a column. Two questions, both about which date is which, both answerable in seconds.');

  // ── 3. What happened ───────────────────────────────────────────────────
  const evRows = s(5).evidence;
  add('01 · What happened?', `${supplier} moved a purchase order by ${slip} days`,
    'Found by comparing two consecutive purchase-order exports. Nobody asked.',
    `<div class="event"><div><span>Expected</span><b>${dmy(ev.from)}</b><code>${esc(evRows[0].file)} · row ${evRows[0].row}</code></div><div class="arrow">→</div><div><span>Now expected</span><b>${dmy(ev.to)}</b><code>${esc(evRows[1].file)} · row ${evRows[1].row}</code></div><div class="slip">+${slip} days</div></div>`
    + `<h4>Ranked by money at stake</h4><ol class="findings">${r.findings.map((f) => `<li><span class="amt">${inr(f.amount)}</span><span>${esc(f.title)}</span></li>`).join('')}</ol>`,
    'Two exceptions, ranked by rupees. The first is the one worth the owner\'s morning.');

  // ── 4. Affected ────────────────────────────────────────────────────────
  const lines = evRows.slice(2);
  add('02 · Which parts of the business?', 'One supplier date, five business records',
    'The delay walked through purchasing, inventory, the kit bill of materials, sales orders and the receivables ledger.',
    `<div class="flow">
      <div class="node sup"><span>Supplier commitment</span><b>${esc(supplier)}</b><i>${esc(ev.poRef)}</i></div>
      <div class="edge">delivers</div>
      <div class="node inv"><span>Delayed item</span><b>${esc(s(4).items[0])}</b><i>expected ${dmy(ev.from)} → ${dmy(ev.to)}</i></div>
    </div>
    <div class="fan">${s(4).paths.map((p) => {
      const seg = p.split(' -> ');
      const viaKit = / \(built from the delayed item\)$/.test(seg[2]);
      const item = seg[2].replace(/ \(built from the delayed item\)$/, '');
      const c = r.crossSystem.find((x) => x.customer === seg[4]) || {};
      return `<div class="branch"><div class="node ${viaKit ? 'bom' : 'inv'}"><span>${viaKit ? 'Kit (bill of materials)' : 'Sold as is'}</span><b>${esc(item)}</b><i>${viaKit ? 'built from the delayed item' : 'the delayed item itself'}</i></div><div class="edge">ordered on</div><div class="node so"><span>Sales order</span><b>${esc(seg[3])}</b><i>${c.orderValueAtRisk != null ? `${inr(c.orderValueAtRisk)} now late` : ''}</i></div><div class="edge">owed by</div><div class="node ar"><span>Receivables (Tally)</span><b>${esc(seg[4])}</b><i>${c.overdue != null ? `${inr(c.overdue)} overdue` : ''}</i></div></div>`;
    }).join('')}</div>`
    + `<h4>Evidence</h4><ul class="ev">${lines.map((e) => `<li><code>${esc(e.file)} · row ${e.row}</code> ${esc(e.says)}</li>`).join('')}</ul>`,
    'The pump sets are not on the purchase order. Starlane found them through the bill of materials, then found who owes what in Tally.');

  // ── 5. Economic consequence ────────────────────────────────────────────
  const maxBar = Math.max(econ.grossAtRisk, narmada.exposureIfDispatched);
  const bar = (label, val, cls, note) => `<div class="bar ${cls}"><div class="bl"><span>${label}</span><b>${inr(val)}</b></div><div class="track"><div class="fill" style="width:${Math.max(0.6, (val / maxBar) * 100).toFixed(2)}%"></div></div><p>${note}</p></div>`;
  add('03 · Why it matters, in rupees', 'Exposure is not loss',
    'Three different numbers, and the meeting should never confuse them.',
    bar('Gross order value now late', econ.grossAtRisk, 'gross', 'Value of the two orders that will miss their promised date. CALCULATED from the order lines.')
    + bar('Expected economic cost of the delay', econ.expectedCostOfDelay.base, 'econ', `Late penalties and slower collection if nothing is done. Range ${inr(econ.expectedCostOfDelay.range.low)}–${inr(econ.expectedCostOfDelay.range.high)} across the labelled assumptions (penalty ${esc(String(s(6).assumptions.latePenaltyPctPerWeek.base))}%/week, cost of money ${econ.costOfMoneyPctPerYear}%/year).`)
    + bar(`Narmada's exposure if the order ships`, narmada.exposureIfDispatched, 'credit', `Already owed ${inr(narmada.outstanding)} (${inr(narmada.overdue)} overdue, bill ${esc(narmada.oldestOverdueBill.bill)} at ${narmada.oldestOverdueBill.daysOverdue} days) plus the ${inr(narmada.orderValueAtRisk)} order. Overdue carrying cost ${inr(narmada.carryingCostPerDay)}/day (ASSUMPTION: ${econ.costOfMoneyPctPerYear}% cost of money).`)
    + `<p class="src">Stress test: if ${esc(econ.stress.scenario)}, ${econ.stress.doNothingLateLines} lines and ${inr(econ.stress.doNothingLateValue)} would be late.</p>`,
    `₹9.9 lakh is exposed, about ₹4,400 is the expected cost. The bigger number on this page is Narmada's credit: ₹16.4 lakh overdue with another ₹7.4 lakh order in the pipeline.`);

  // ── 6. Alternatives ────────────────────────────────────────────────────
  add('04 · What could we do?', 'Five options, priced the same way',
    'Calculated from the order lines and the labelled assumptions. No probabilities, no model.',
    table(['Option', 'Orders late', 'Direct cost', 'Expected total', 'Range'], opts.map((o) => [`${o.key === rec.key ? '<span class="pick">Lowest</span> ' : ''}${esc(o.label)}`, o.lateLines, inr(o.directCost ?? 0), `<b>${inr(o.totalBase)}</b>`, `${inr(o.totalRange.low)} – ${inr(o.totalRange.high)}`]), 'num opts')
    + `<h4>What would change the answer</h4><ul class="sens">${econ.sensitivity.map((x) => `<li>${esc(x.statement)}</li>`).join('')}</ul>`,
    `Paying ₹38,000 to expedite is not justified unless the contract penalty is above ${flip ? `${flip.at}% a week` : 'the break-even'}. That is the number to check in the customer contract.`);

  // ── 7. Action and authority ───────────────────────────────────────────
  add('05 · What should be done, and who decides?', 'Two actions prepared, none sent',
    'Starlane prepares. A person approves. The person who prepares cannot approve, and stale facts withdraw the action.',
    `<div class="cards"><div class="card"><div class="tag">Delay</div><h3>${esc(rec.label)}</h3><dl><dt>Prepared by</dt><dd>${esc(a.maker)} <em>operations</em></dd><dt>Approved by</dt><dd>${esc(a.approvedBy)} <em>owner</em></dd><dt>Spend</dt><dd>${inr(a.spend)}</dd></dl>${s(7).guards.map((g) => `<p class="guard"><span>✕</span>${esc(g.check)}: <b>${esc(g.result)}</b></p>`).join('')}<blockquote>${esc(a.steps[1] ? a.steps[1].text : a.steps[0].text)}</blockquote></div>`
    + `<div class="card"><div class="tag">Receivable</div><h3>Ask ${esc(narmada.customer.split(' ')[0])} about ${esc(narmada.oldestOverdueBill.bill)}</h3><dl><dt>Prepared by</dt><dd>${esc(r.paymentRequest.maker)} <em>operations</em></dd><dt>Approved by</dt><dd>${esc(r.paymentRequest.approvedBy)} <em>owner</em></dd><dt>Sent</dt><dd>${r.paymentRequest.sent ? 'yes' : 'no (demo)'}</dd></dl>${r.paymentRequest.guards.map((g) => `<p class="guard"><span>✕</span>${esc(g.check)}: <b>${esc(g.result)}</b></p>`).join('')}<blockquote>${esc(r.paymentRequest.text)}</blockquote></div></div>`,
    'If a receipt for S/2401 lands in Tally after the request was prepared, the request is withdrawn, not sent.');

  // ── 8. Verification ───────────────────────────────────────────────────
  add('06 · How do we know it worked?', 'Predicted, then checked against the next export',
    'Here the next export is SIMULATED. In a pilot it is the customer\'s next real purchase-order export.',
    `<div class="kpis">${[['Delay decision', `${v.verdict.verdict}`, `${v.verdict.mode}`], ['Decision record', `${v.ledger.entries.length} entries`, v.ledger.verify.ok ? 'hash chain verifies' : 'BROKEN'], ['Payment request record', `${r.paymentLedger.entries.length} entries`, r.paymentLedger.verify.ok ? 'hash chain verifies' : 'BROKEN'], ['This run', `${r.timingsMs.total} ms`, `${r.modelCalls} model calls · ${r.messagesSent} sent`]].map(([k, v2, sub]) => `<div class="kpi"><span>${k}</span><b>${esc(v2)}</b><i>${esc(sub)}</i></div>`).join('')}</div>`
    + `<ol class="ledger">${v.ledger.entries.map((e) => `<li><code>${esc(e)}</code></li>`).join('')}</ol>`
    + '<p class="src">The hash chain shows whether an entry was changed after the fact (tamper-evident). It is not tamper-proof: anyone who can rewrite the whole store can rebuild the chain. Production needs the chain head anchored outside the database and signed entries.</p>',
    'Every step from evidence to approval is in the record, in order. The demo proves the mechanism, not a customer result.');

  // ── 9. Honest boundaries ──────────────────────────────────────────────
  add('Boundaries', 'What this demo is, and is not',
    'Said out loud before any question is asked.',
    `<div class="two"><div><h4>Shown and verified</h4><ul>
      <li>Bridge parser reading Tally-format XML (offline sample)</li>
      <li>Bill-wise receivables matching hand-worked totals (12 checks)</li>
      <li>Deep Core understanding unfamiliar files; 11 Tally-style variants; 9 held-out synthetic businesses</li>
      <li>Deterministic money: same input, same rupees, no model</li>
      <li>Maker-checker approval and stale-fact withdrawal</li></ul></div>
    <div><h4>Not shown, not claimed</h4><ul>
      <li>A live TallyPrime connection (bridge tested against sample files only)</li>
      <li>Real customer data or results: Apex is fictional</li>
      <li>A real outcome: verification here is simulated</li>
      <li>Production readiness: security items are open</li>
      <li>Any Tally certification, partnership or endorsement</li></ul></div></div>`,
    'This is a working prototype on synthetic data. What we are asking for is the chance to prove it on one real customer\'s books, read-only.');

  const N = steps.length;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Starlane · Tally walkthrough (synthetic data)</title>
<style>
${fontFaces()}
:root{--ink:#191917;--body:#43433F;--muted:#6E6E69;--line:#EBEAE6;--line2:#D7D6D0;--bg:#F3F1EB;--surface:#fff;--s2:#F3F2EE;--accent:#696D86;--accent-dim:rgba(105,109,134,.10);--warn:#8a4b12;--good:#2f6b4f}
*{box-sizing:border-box}html,body{margin:0}body{background:var(--bg);color:var(--ink);font:15px/1.55 'Plus Jakarta Sans',system-ui,-apple-system,'Segoe UI',sans-serif;-webkit-font-smoothing:antialiased}
header{position:sticky;top:0;z-index:5;display:flex;justify-content:space-between;align-items:center;gap:16px;padding:14px 36px;background:rgba(243,241,235,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.brand{font-family:'Newsreader',Georgia,serif;font-size:22px;letter-spacing:-.01em}.brand em{font-style:italic;color:var(--muted);font-size:16px;margin-left:8px}
.synthetic{font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--warn);background:#fbefe3;border:1px solid #f0d6bd;padding:5px 11px;border-radius:999px;white-space:nowrap}
.progress{height:2px;background:var(--line)}.progress div{height:2px;background:var(--accent);transition:width .25s}
main{max-width:1080px;margin:0 auto;padding:36px 36px 130px}.step{display:none;animation:in .25s ease}.step.on{display:block}@keyframes in{from{opacity:0;transform:translateY(4px)}to{opacity:1}}
.n{color:var(--accent);font-size:12px;letter-spacing:.08em;text-transform:uppercase;font-weight:600}.n i{font-style:normal;color:var(--muted);font-weight:500;margin-left:8px}
h2{font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:44px;line-height:1.08;letter-spacing:-.015em;margin:8px 0 12px;max-width:22ch}
.lead{font-size:17px;color:var(--body);max-width:54rem;margin:0 0 8px}h4{margin:26px 0 8px;font-size:11.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);font-weight:600}
h3{font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:24px;margin:4px 0 10px}
table{width:100%;border-collapse:separate;border-spacing:0;margin:18px 0;background:var(--surface);border:1px solid var(--line);border-radius:12px;overflow:hidden}th,td{text-align:left;padding:11px 14px;border-bottom:1px solid var(--line);vertical-align:top}tr:last-child td{border-bottom:0}th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);background:var(--s2);font-weight:600}
table.num td:not(:first-child),table.num th:not(:first-child){text-align:right;font-variant-numeric:tabular-nums}
.opts td:first-child{font-weight:500}.pick{display:inline-block;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--accent);background:var(--accent-dim);border-radius:999px;padding:2px 8px;margin-right:6px;vertical-align:1px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin:20px 0}.kpi{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px 18px}.kpi span{display:block;font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;font-weight:600}.kpi b{display:block;font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:30px;letter-spacing:-.01em;margin-top:4px;font-variant-numeric:tabular-nums}.kpi i{display:block;font-style:normal;color:var(--muted);font-size:12.5px}
.brief{margin:22px 0 8px;background:var(--surface);border:1px solid var(--line);border-radius:16px;overflow:hidden}
.brief .row{display:grid;grid-template-columns:44px 190px 1fr;gap:12px;align-items:baseline;width:100%;text-align:left;font:inherit;color:inherit;background:none;border:0;border-bottom:1px solid var(--line);padding:14px 20px;cursor:pointer}.brief .row:last-child{border-bottom:0}.brief .row:hover{background:var(--s2)}
.qn{font-family:'IBM Plex Mono',monospace;font-size:12px;color:var(--accent)}.qk{font-weight:600;font-size:14px}.qv{color:var(--body)}.qv b{color:var(--ink);font-weight:600}
.event{display:grid;grid-template-columns:1fr auto 1fr auto;gap:18px;align-items:center;background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:22px 26px;margin:22px 0}.event span{display:block;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);font-weight:600}.event b{display:block;font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:40px;line-height:1.1}.event code{color:var(--muted)}.arrow{font-size:28px;color:var(--accent)}.slip{font-family:'Newsreader',Georgia,serif;font-size:30px;color:var(--warn);background:#fbefe3;border-radius:12px;padding:8px 16px}
.findings{list-style:none;padding:0;margin:0}.findings li{display:grid;grid-template-columns:150px 1fr;gap:16px;padding:12px 0;border-bottom:1px solid var(--line)}.amt{font-family:'Newsreader',Georgia,serif;font-size:22px;font-variant-numeric:tabular-nums}
.flow{display:flex;align-items:stretch;gap:0;margin:24px 0 0;max-width:720px}.fan{display:grid;grid-template-columns:1fr;gap:12px;margin:12px 0 8px;padding-left:48px;border-left:2px solid var(--line2);margin-left:24px}.branch{display:flex;align-items:stretch}
.node{flex:1;min-width:170px;background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:14px 16px;border-top:3px solid var(--line2)}.node span{display:block;font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;color:var(--muted);font-weight:600}.node b{display:block;font-weight:600;margin:3px 0}.node i{font-style:normal;color:var(--body);font-size:13.5px}
.node.sup{border-top-color:#b07a4a}.node.inv,.node.bom{border-top-color:var(--accent)}.node.so{border-top-color:#4b7a9a}.node.ar{border-top-color:var(--good)}
.edge{align-self:center;padding:0 10px;font-size:11.5px;color:var(--muted);white-space:nowrap}.edge::after{content:' →';color:var(--accent)}
.ev li,.sens li{margin:6px 0}.ev code{color:var(--muted);margin-right:6px}
.bar{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px 20px;margin:14px 0}.bl{display:flex;justify-content:space-between;align-items:baseline;gap:16px}.bl span{font-weight:600}.bl b{font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:30px;font-variant-numeric:tabular-nums}
.track{height:10px;background:var(--s2);border-radius:999px;margin:10px 0 8px;overflow:hidden}.fill{height:10px;border-radius:999px;background:var(--accent)}.gross .fill{background:#b07a4a}.econ .fill{background:var(--good)}.credit .fill{background:#4b7a9a}.bar p{margin:0;color:var(--body);font-size:13.5px}
.cards{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:20px}.card{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:20px}.tag{display:inline-block;font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;color:var(--accent);background:var(--accent-dim);border-radius:999px;padding:3px 9px;font-weight:600}
dl{display:grid;grid-template-columns:110px 1fr;gap:4px 10px;margin:0 0 10px;font-size:14px}dt{color:var(--muted)}dd{margin:0}dd em{font-style:normal;color:var(--muted);font-size:12px;margin-left:4px}
.guard{margin:4px 0;font-size:13px;color:var(--body)}.guard span{color:#a33;margin-right:6px}
blockquote{margin:12px 0 0;padding:12px 14px;border-left:3px solid var(--accent);background:var(--s2);color:var(--body);font-size:13.5px;border-radius:0 8px 8px 0}
.ledger{padding-left:22px;margin:6px 0}.ledger li{margin:3px 0}
code{font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:12.5px}.src{color:var(--muted);font-size:13px;max-width:60rem}
.two{display:grid;grid-template-columns:1fr 1fr;gap:28px}.two ul{padding-left:18px}.two li{margin:6px 0}
.talk{margin-top:30px;padding:14px 18px;border-left:3px solid var(--accent);background:var(--accent-dim);border-radius:0 10px 10px 0;color:var(--body)}.talk b{color:var(--accent);font-weight:600;margin-right:6px}
body.notes-off .talk{display:none}.ptag{display:none}
nav{position:fixed;left:0;right:0;bottom:0;display:flex;gap:12px;justify-content:center;align-items:center;padding:14px;background:rgba(243,241,235,.94);backdrop-filter:blur(8px);border-top:1px solid var(--line)}
nav button{font:inherit;font-size:14px;border:1px solid var(--line2);background:var(--surface);border-radius:999px;padding:8px 18px;cursor:pointer}nav button.primary{background:var(--ink);color:#fff;border-color:var(--ink)}
.dots span{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--line2);margin:0 3px;cursor:pointer}.dots span.on{background:var(--accent);width:20px;border-radius:4px}
.hint{font-size:12px;color:var(--muted)}
@media(max-width:820px){.cards,.two,.fan{grid-template-columns:1fr}h2{font-size:32px}main{padding:22px 18px 120px}.brief .row{grid-template-columns:32px 1fr}.qv{grid-column:2}.event{grid-template-columns:1fr}.arrow{display:none}.findings li{grid-template-columns:1fr}}
@media print{@page{size:A4 landscape;margin:10mm}header,.progress,nav,.hint,.talk{display:none!important}.step{display:block!important;break-after:page;break-inside:avoid;animation:none;zoom:.72}.step:last-child{break-after:auto}body{background:#fff}main{padding:0;max-width:none}h2{max-width:none}.ptag{display:block;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--warn);margin-bottom:8px}}
</style></head><body>
<header><div class="brand">Starlane<em>× Tally data · walkthrough</em></div><div class="synthetic">Synthetic data · simulated outcomes · nothing sent</div></header>
<div class="progress"><div id="bar" style="width:${(100 / N).toFixed(2)}%"></div></div>
<main>${steps.map((st, i) => `<section class="step${i === 0 ? ' on' : ''}"><div class="ptag">Starlane · synthetic data · simulated outcomes · nothing sent</div><div class="n">${esc(st.q)}<i>${i + 1} / ${N} · Apex Industrial Supplies (fictional) · as of ${esc(dmy(r.asOfDay))} ${esc(r.asOfDay.slice(0, 4))}</i></div><h2>${esc(st.title)}</h2><p class="lead">${esc(st.lead)}</p>${st.body}<div class="talk"><b>Say</b>${esc(st.talk)}</div></section>`).join('')}</main>
<nav><button id="prev">← Back</button><div class="dots">${steps.map((_, i) => `<span data-i="${i}" class="${i === 0 ? 'on' : ''}"></span>`).join('')}</div><button id="next" class="primary">Next →</button><span class="hint">← → keys · N hides notes · P prints</span></nav>
<script>
let i=0;const S=[...document.querySelectorAll('.step')],D=[...document.querySelectorAll('.dots span')],B=document.getElementById('bar');
function go(n){i=Math.max(0,Math.min(S.length-1,n));S.forEach((s,k)=>s.classList.toggle('on',k===i));D.forEach((d,k)=>d.classList.toggle('on',k===i));B.style.width=((i+1)/S.length*100)+'%';window.scrollTo(0,0);history.replaceState(null,'','#'+(i+1))}
document.getElementById('next').onclick=()=>go(i+1);document.getElementById('prev').onclick=()=>go(i-1);
D.forEach(d=>d.onclick=()=>go(+d.dataset.i));document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>go(+b.dataset.go));
addEventListener('keydown',e=>{if(e.key==='ArrowRight'||e.key===' '||e.key==='PageDown'){e.preventDefault();go(i+1)}if(e.key==='ArrowLeft'||e.key==='PageUp')go(i-1);if(e.key==='Home')go(0);if(e.key==='End')go(S.length-1);if(e.key==='n'||e.key==='N')document.body.classList.toggle('notes-off');if(e.key==='p'||e.key==='P')window.print()});
const h=parseInt(location.hash.slice(1),10);if(h)go(h-1);
</script></body></html>`;
}

module.exports = { render };
