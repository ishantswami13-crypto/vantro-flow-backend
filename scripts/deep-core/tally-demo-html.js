'use strict';
// Renders the Tally demo result as one self-contained page: nine steps,
// arrow keys or the buttons to move, every figure from the run itself.
// Starlane's type (Newsreader, Plus Jakarta Sans) and accent (#696D86).
// SYNTHETIC banner on every step.

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const table = (head, rows) => `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

function render(r) {
  const s = (n) => r.deepCore.steps.find((x) => x.n === n);
  const t = r.receivables.totals;
  const steps = [];
  const add = (title, lead, body, talk) => steps.push({ title, lead, body, talk });

  add('Tally books, read as they are', `${r.tally.vouchers} vouchers from a TallyPrime-shaped Day Book and Bills Receivable export, read by the Starlane bridge's own parser. Tally was not contacted; nothing was sent.`,
    `<div class="kpis">${[['Outstanding', inr(t.outstanding)], ['Overdue', inr(t.overdue)], ['Over 90 days', inr(t.over90)], ['Open bills', `${t.bills} across ${t.customers} customers`]].map(([k, v]) => `<div class="kpi"><span>${k}</span><b>${v}</b></div>`).join('')}</div>`
    + table(['Customer', 'Outstanding', 'Overdue', 'Oldest overdue'], r.receivables.customers.map((c) => [esc(c.party), inr(c.outstanding), inr(c.overdue), c.oldestDaysOverdue ? `${c.oldestDaysOverdue} days` : '—']))
    + `<p class="src">Bridge log: ${r.tally.parserLog.slice(2).map(esc).join(' · ')}</p>`,
    'This is what Tally already knows well: the books. Every rupee here is from a voucher.');

  add('Operations files, understood without a mapping', `Deep Core read four exports it had never seen, worked out what each file and column is, and asked only what it was unsure of.`,
    table(['File', 'Read as', 'Columns understood', 'To confirm'], s(2).tables.map((x) => [esc(x.name), esc(x.role), x.accepted, x.needConfirmation]))
    + `<h4>Questions asked (${s(2).questionsAsked})</h4><ul>${s(2).answered.map((a) => `<li>${esc(a.question)} <em>${esc(a.decision)}</em></li>`).join('')}</ul>`
    + `<h4>Links found between files</h4><ul>${s(2).relationships.map((x) => `<li><code>${esc(x)}</code></li>`).join('')}</ul>`,
    'No one picked a file type or mapped a column. Two questions, both about dates, both a person can answer in seconds.');

  add('Found before anyone asked', 'Ranked by money at stake. Calculated, not predicted.',
    `<ol class="findings">${r.findings.map((f) => `<li><b>${esc(f.title)}</b><span>${inr(f.amount)}</span></li>`).join('')}</ol>`,
    'The owner did not ask about Shree Motors. Starlane compared yesterday\'s PO export with today\'s.');

  add('Traced to the records', 'Every claim points at a file and a row.',
    `<ul>${s(5).evidence.map((e) => `<li><code>${esc(e.file)} row ${e.row}</code> ${esc(e.says)}</li>`).join('')}</ul><h4>What this assumes</h4><ul>${s(5).uncertainty.map((u) => `<li>${esc(u)}</li>`).join('')}</ul>`,
    'If any number is challenged, open the row.');

  add('Who is affected', 'The delay walked through the business: supplier, purchase order, item, assembly, sales order, customer.',
    `<ul class="paths">${s(4).paths.map((p) => `<li>${esc(p).replace(/ -&gt; /g, ' <i>→</i> ')}</li>`).join('')}</ul>`,
    'The pump sets are not on the PO. Starlane found them through the kit bill of materials.');

  add('What could we do, in rupees', `Gross value at risk ${inr(r.economics.grossAtRisk)}. Expected economic cost of the delay ${inr(r.economics.expectedCostOfDelay.base)}. Quotes and penalty rate are labelled assumptions.`,
    table(['Option', 'Late lines', 'Direct cost', 'Expected total', 'Range'], s(6).options.map((o) => [esc(o.label), o.lateLines, inr(o.directCost ?? 0), inr(o.totalBase), `${inr(o.totalRange.low)} – ${inr(o.totalRange.high)}`]))
    + `<ul>${r.economics.sensitivity.map((x) => `<li>${esc(x.statement)}</li>`).join('')}<li>Stress: ${esc(r.economics.stress.scenario)} → ${r.economics.stress.doNothingLateLines} lines, ${inr(r.economics.stress.doNothingLateValue)} late.</li></ul>`,
    'Gross exposure is not loss. Paying ₹38,000 to expedite is not justified unless the late penalty is above the break-even shown.');

  add('The insight neither system has alone', 'Tally knows who owes money. Operations knows whose order is late. Starlane joins them.',
    table(['Customer', 'Order now late', 'Owes (overdue)', 'Oldest overdue bill', 'Exposure if dispatched', 'Overdue carrying cost'], r.crossSystem.map((x) => [esc(x.customer), inr(x.orderValueAtRisk), `${inr(x.outstanding)} (${inr(x.overdue)})`, x.oldestOverdueBill ? `${esc(x.oldestOverdueBill.bill)}, ${x.oldestOverdueBill.daysOverdue} days` : '—', inr(x.exposureIfDispatched), `${inr(x.carryingCostPerDay)}/day`]))
    + `<p class="src">Carrying cost: ${esc(r.crossSystem[0].basis)}</p>`,
    'The delay costs about ₹4,400. The customer it affects most is carrying ₹16.4 lakh overdue. The conversation about the late order is also the moment to ask about bill S/2401.');

  const a = s(7).action;
  add('A person approves', 'Two actions prepared, each needing a second person. Nothing is sent by Starlane in this demo.',
    `<div class="cards"><div class="card"><h4>Tell the customers about the delay</h4><p>Prepared by <code>${esc(a.maker)}</code>, approved by <code>${esc(a.approvedBy)}</code>. Spend ${inr(a.spend)}.</p>${s(7).guards.map((g) => `<p class="guard">${esc(g.check)}: <b>${esc(g.result)}</b></p>`).join('')}<blockquote>${esc(a.steps[1] ? a.steps[1].text : a.steps[0].text)}</blockquote></div>`
    + `<div class="card"><h4>Ask Narmada about S/2401</h4><p>Prepared by <code>${esc(r.paymentRequest.maker)}</code>, approved by <code>${esc(r.paymentRequest.approvedBy)}</code>.</p>${r.paymentRequest.guards.map((g) => `<p class="guard">${esc(g.check)}: <b>${esc(g.result)}</b></p>`).join('')}<blockquote>${esc(r.paymentRequest.text)}</blockquote></div></div>`,
    'The person who prepares cannot approve. If a receipt lands in Tally first, the request is withdrawn, not sent.');

  const v = s(8);
  add('Did it work? (simulated)', 'Outcome verification compares what was predicted with what the next export shows. Here the next export is SIMULATED.',
    `<div class="kpis">${[['Delay decision', `${v.verdict.verdict} (${v.verdict.mode})`], ['Decision ledger', `${v.ledger.entries.length} entries, chain ${v.ledger.verify.ok ? 'verified' : 'BROKEN'}`], ['Payment request ledger', `${r.paymentLedger.entries.length} entries, chain ${r.paymentLedger.verify.ok ? 'verified' : 'BROKEN'}`], ['Run', `${r.timingsMs.total} ms · ${r.modelCalls} model calls · ${r.messagesSent} sent`]].map(([k, val]) => `<div class="kpi"><span>${k}</span><b>${esc(val)}</b></div>`).join('')}</div>`
    + `<ul class="mono">${v.ledger.entries.map((e) => `<li>${esc(e)}</li>`).join('')}</ul><p class="src">${esc(v.verdict.note)}</p>`,
    'Tamper-evident: change any entry and the chain fails. In a pilot, the outcome comes from the customer\'s next real export.');

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Starlane × Tally demo walkthrough (synthetic)</title>
<style>
:root{--ink:#191917;--muted:#6b6a66;--line:#e6e3dc;--bg:#faf9f6;--accent:#696D86}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 'Plus Jakarta Sans',system-ui,-apple-system,'Segoe UI',sans-serif}
header{display:flex;justify-content:space-between;align-items:center;padding:18px 32px;border-bottom:1px solid var(--line)}
.brand{font-family:'Newsreader',Georgia,serif;font-size:22px}.synthetic{font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#8a4b12;background:#fbefe3;border:1px solid #f0d6bd;padding:4px 10px;border-radius:999px}
main{max-width:1060px;margin:0 auto;padding:28px 32px 120px}.step{display:none}.step.on{display:block}
.n{color:var(--accent);font-size:13px;letter-spacing:.06em;text-transform:uppercase}h2{font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:38px;line-height:1.15;margin:6px 0 10px}
.lead{font-size:17px;color:#3c3b38;max-width:52rem}h4{margin:22px 0 6px;font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
table{width:100%;border-collapse:collapse;margin:16px 0;background:#fff;border:1px solid var(--line);border-radius:10px;overflow:hidden}th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);background:#f4f2ed}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:18px 0}.kpi{background:#fff;border:1px solid var(--line);border-radius:12px;padding:14px 16px}.kpi span{display:block;font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}.kpi b{font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:24px}
.findings{padding-left:20px}.findings li{margin:10px 0}.findings span{display:block;color:var(--accent);font-weight:600}
.paths li{margin:8px 0;font-size:16px}.paths i{color:var(--accent);font-style:normal;padding:0 4px}
.cards{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px}.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px}.card h4{margin-top:0;color:var(--ink);text-transform:none;font-size:16px;letter-spacing:0}
blockquote{margin:10px 0 0;padding:10px 14px;border-left:3px solid var(--accent);background:#f6f5f2;color:#3c3b38}.guard{margin:4px 0;font-size:13px}
code,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}.src{color:var(--muted);font-size:13px}
.talk{margin-top:26px;padding:14px 16px;border:1px dashed var(--line);border-radius:10px;color:#3c3b38}.talk b{color:var(--accent)}
nav{position:fixed;left:0;right:0;bottom:0;display:flex;gap:10px;justify-content:center;align-items:center;padding:14px;background:rgba(250,249,246,.94);border-top:1px solid var(--line)}
button{font:inherit;border:1px solid var(--line);background:#fff;border-radius:999px;padding:8px 18px;cursor:pointer}button.primary{background:var(--ink);color:#fff;border-color:var(--ink)}.dots span{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--line);margin:0 3px}.dots span.on{background:var(--accent)}
@media(max-width:760px){.cards{grid-template-columns:1fr}h2{font-size:28px}main{padding:20px 16px 120px}}
</style></head><body>
<header><div class="brand">Starlane</div><div class="synthetic">Synthetic data · simulated outcomes · nothing sent</div></header>
<main>${steps.map((st, i) => `<section class="step${i === 0 ? ' on' : ''}"><div class="n">Step ${i + 1} of ${steps.length} · Apex Industrial Supplies (fictional) · as of ${esc(r.asOfDay)}</div><h2>${esc(st.title)}</h2><p class="lead">${esc(st.lead)}</p>${st.body}<div class="talk"><b>Say:</b> ${esc(st.talk)}</div></section>`).join('')}</main>
<nav><button id="prev">← Back</button><div class="dots">${steps.map((_, i) => `<span class="${i === 0 ? 'on' : ''}"></span>`).join('')}</div><button id="next" class="primary">Next →</button></nav>
<script>
let i=0;const S=[...document.querySelectorAll('.step')],D=[...document.querySelectorAll('.dots span')];
function go(n){i=Math.max(0,Math.min(S.length-1,n));S.forEach((s,k)=>s.classList.toggle('on',k===i));D.forEach((d,k)=>d.classList.toggle('on',k===i));window.scrollTo(0,0)}
document.getElementById('next').onclick=()=>go(i+1);document.getElementById('prev').onclick=()=>go(i-1);
addEventListener('keydown',e=>{if(e.key==='ArrowRight'||e.key===' ')go(i+1);if(e.key==='ArrowLeft')go(i-1)});
</script></body></html>`;
}

module.exports = { render };
