'use strict';
// Renders the manufacturing demo result as one self-contained, offline page.
// Every figure comes from the run itself (scripts/deep-core/mfg-demo.js);
// nothing is typed in by hand. Same type and accent as the Tally walkthrough
// (fonts embedded from scripts/deep-core/fonts, SIL Open Font License).
// SYNTHETIC banner on every step. Arrow keys to move, N hides speaker notes,
// P prints one step per page (the static backup).

const fs = require('fs');
const path = require('path');

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ntd = (n) => `NT$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
const ntm = (n) => `NT$${(Number(n) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 })}M`;
const table = (head, rows, cls = '') => `<table class="${cls}"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const dmy = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');
const dayNum = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000;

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

const CSS = ":root{--ink:#191917;--body:#43433F;--muted:#6E6E69;--line:#EBEAE6;--line2:#D7D6D0;--bg:#F3F1EB;--surface:#fff;--s2:#F3F2EE;--accent:#696D86;--accent-dim:rgba(105,109,134,.10);--warn:#8a4b12;--good:#2f6b4f}\n*{box-sizing:border-box}html,body{margin:0}body{background:var(--bg);color:var(--ink);font:15px/1.55 'Plus Jakarta Sans',system-ui,-apple-system,'Segoe UI',sans-serif;-webkit-font-smoothing:antialiased}\nheader{position:sticky;top:0;z-index:5;display:flex;justify-content:space-between;align-items:center;gap:16px;padding:14px 36px;background:rgba(243,241,235,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}\n.brand{font-family:'Newsreader',Georgia,serif;font-size:22px;letter-spacing:-.01em}.brand em{font-style:italic;color:var(--muted);font-size:16px;margin-left:8px}\n.synthetic{font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--warn);background:#fbefe3;border:1px solid #f0d6bd;padding:5px 11px;border-radius:999px;white-space:nowrap}\n.progress{height:2px;background:var(--line)}.progress div{height:2px;background:var(--accent);transition:width .25s}\nmain{max-width:1080px;margin:0 auto;padding:36px 36px 130px}.step{display:none;animation:in .25s ease}.step.on{display:block}@keyframes in{from{opacity:0;transform:translateY(4px)}to{opacity:1}}\n.n{color:var(--accent);font-size:12px;letter-spacing:.08em;text-transform:uppercase;font-weight:600}.n i{font-style:normal;color:var(--muted);font-weight:500;margin-left:8px}\nh2{font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:44px;line-height:1.08;letter-spacing:-.015em;margin:8px 0 12px;max-width:22ch}\n.lead{font-size:17px;color:var(--body);max-width:54rem;margin:0 0 8px}h4{margin:26px 0 8px;font-size:11.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);font-weight:600}\nh3{font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:24px;margin:4px 0 10px}\ntable{width:100%;border-collapse:separate;border-spacing:0;margin:18px 0;background:var(--surface);border:1px solid var(--line);border-radius:12px;overflow:hidden}th,td{text-align:left;padding:11px 14px;border-bottom:1px solid var(--line);vertical-align:top}tr:last-child td{border-bottom:0}th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);background:var(--s2);font-weight:600}\ntable.num td:not(:first-child),table.num th:not(:first-child){text-align:right;font-variant-numeric:tabular-nums}\n.opts td:first-child{font-weight:500}.pick{display:inline-block;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--accent);background:var(--accent-dim);border-radius:999px;padding:2px 8px;margin-right:6px;vertical-align:1px}\n.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin:20px 0}.kpi{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px 18px}.kpi span{display:block;font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;font-weight:600}.kpi b{display:block;font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:30px;letter-spacing:-.01em;margin-top:4px;font-variant-numeric:tabular-nums}.kpi i{display:block;font-style:normal;color:var(--muted);font-size:12.5px}\n.brief{margin:22px 0 8px;background:var(--surface);border:1px solid var(--line);border-radius:16px;overflow:hidden}\n.brief .row{display:grid;grid-template-columns:44px 190px 1fr;gap:12px;align-items:baseline;width:100%;text-align:left;font:inherit;color:inherit;background:none;border:0;border-bottom:1px solid var(--line);padding:14px 20px;cursor:pointer}.brief .row:last-child{border-bottom:0}.brief .row:hover{background:var(--s2)}\n.qn{font-family:'IBM Plex Mono',monospace;font-size:12px;color:var(--accent)}.qk{font-weight:600;font-size:14px}.qv{color:var(--body)}.qv b{color:var(--ink);font-weight:600}\n.event{display:grid;grid-template-columns:1fr auto 1fr auto;gap:18px;align-items:center;background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:22px 26px;margin:22px 0}.event span{display:block;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);font-weight:600}.event b{display:block;font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:40px;line-height:1.1}.event code{color:var(--muted)}.arrow{font-size:28px;color:var(--accent)}.slip{font-family:'Newsreader',Georgia,serif;font-size:30px;color:var(--warn);background:#fbefe3;border-radius:12px;padding:8px 16px}\n.findings{list-style:none;padding:0;margin:0}.findings li{display:grid;grid-template-columns:150px 1fr;gap:16px;padding:12px 0;border-bottom:1px solid var(--line)}.amt{font-family:'Newsreader',Georgia,serif;font-size:22px;font-variant-numeric:tabular-nums}\n.flow{display:flex;align-items:stretch;gap:0;margin:24px 0 0;max-width:720px}.fan{display:grid;grid-template-columns:1fr;gap:12px;margin:12px 0 8px;padding-left:48px;border-left:2px solid var(--line2);margin-left:24px}.branch{display:flex;align-items:stretch}\n.node{flex:1;min-width:170px;background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:14px 16px;border-top:3px solid var(--line2)}.node span{display:block;font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;color:var(--muted);font-weight:600}.node b{display:block;font-weight:600;margin:3px 0}.node i{font-style:normal;color:var(--body);font-size:13.5px}\n.node.sup{border-top-color:#b07a4a}.node.inv,.node.bom{border-top-color:var(--accent)}.node.so{border-top-color:#4b7a9a}.node.ar{border-top-color:var(--good)}\n.edge{align-self:center;padding:0 10px;font-size:11.5px;color:var(--muted);white-space:nowrap}.edge::after{content:' \u2192';color:var(--accent)}\n.ev li,.sens li{margin:6px 0}.ev code{color:var(--muted);margin-right:6px}\n.bar{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px 20px;margin:14px 0}.bl{display:flex;justify-content:space-between;align-items:baseline;gap:16px}.bl span{font-weight:600}.bl b{font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:30px;font-variant-numeric:tabular-nums}\n.track{height:10px;background:var(--s2);border-radius:999px;margin:10px 0 8px;overflow:hidden}.fill{height:10px;border-radius:999px;background:var(--accent)}.gross .fill{background:#b07a4a}.econ .fill{background:var(--good)}.credit .fill{background:#4b7a9a}.bar p{margin:0;color:var(--body);font-size:13.5px}\n.cards{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:20px}.card{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:20px}.tag{display:inline-block;font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;color:var(--accent);background:var(--accent-dim);border-radius:999px;padding:3px 9px;font-weight:600}\ndl{display:grid;grid-template-columns:110px 1fr;gap:4px 10px;margin:0 0 10px;font-size:14px}dt{color:var(--muted)}dd{margin:0}dd em{font-style:normal;color:var(--muted);font-size:12px;margin-left:4px}\n.guard{margin:4px 0;font-size:13px;color:var(--body)}.guard span{color:#a33;margin-right:6px}\nblockquote{margin:12px 0 0;padding:12px 14px;border-left:3px solid var(--accent);background:var(--s2);color:var(--body);font-size:13.5px;border-radius:0 8px 8px 0}\n.ledger{padding-left:22px;margin:6px 0}.ledger li{margin:3px 0}\ncode{font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:12.5px}.src{color:var(--muted);font-size:13px;max-width:60rem}\n.two{display:grid;grid-template-columns:1fr 1fr;gap:28px}.two ul{padding-left:18px}.two li{margin:6px 0}\n.talk{margin-top:30px;padding:14px 18px;border-left:3px solid var(--accent);background:var(--accent-dim);border-radius:0 10px 10px 0;color:var(--body)}.talk b{color:var(--accent);font-weight:600;margin-right:6px}\nbody.notes-off .talk{display:none}.ptag{display:none}\nnav{position:fixed;left:0;right:0;bottom:0;display:flex;gap:12px;justify-content:center;align-items:center;padding:14px;background:rgba(243,241,235,.94);backdrop-filter:blur(8px);border-top:1px solid var(--line)}\nnav button{font:inherit;font-size:14px;border:1px solid var(--line2);background:var(--surface);border-radius:999px;padding:8px 18px;cursor:pointer}nav button.primary{background:var(--ink);color:#fff;border-color:var(--ink)}\n.dots span{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--line2);margin:0 3px;cursor:pointer}.dots span.on{background:var(--accent);width:20px;border-radius:4px}\n.hint{font-size:12px;color:var(--muted)}\n@media(max-width:820px){.cards,.two,.fan{grid-template-columns:1fr}h2{font-size:32px}main{padding:22px 18px 120px}.brief .row{grid-template-columns:32px 1fr}.qv{grid-column:2}.event{grid-template-columns:1fr}.arrow{display:none}.findings li{grid-template-columns:1fr}}\n@media print{@page{size:A4 landscape;margin:10mm}header,.progress,nav,.hint,.talk{display:none!important}.step{display:block!important;break-after:page;break-inside:avoid;animation:none;zoom:.72}.step:last-child{break-after:auto}body{background:#fff}main{padding:0;max-width:none}h2{max-width:none}.ptag{display:block;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--warn);margin-bottom:8px}}\n.gantt{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:14px 18px;margin:18px 0}\n.g-row{display:grid;grid-template-columns:240px 1fr 110px;gap:12px;align-items:center;padding:8px 0;border-bottom:1px solid var(--line);font-size:13.5px}.g-row small{display:block;color:var(--muted);font-size:11.5px}\n.g-lane{position:relative;height:26px;background:var(--s2);border-radius:6px}.g-bar{position:absolute;top:4px;height:8px;border-radius:4px;background:var(--line2)}.g-bar.now{top:14px;background:var(--accent)}.g-bar.late{background:var(--warn)}\n.g-prom{position:absolute;top:-2px;bottom:-2px;width:2px;background:var(--ink)}.g-state{font-size:12px;font-weight:600}.g-state.late,.no{color:var(--warn);font-weight:600}.g-state.ok,.ok{color:var(--good);font-weight:600}.g-state.unk{color:var(--muted)}\n.g-key{font-size:12px;color:var(--muted);margin-top:10px}.g-key i{display:inline-block;width:14px;height:6px;border-radius:3px;margin:0 4px 0 12px;vertical-align:1px}\n@media(max-width:820px){.g-row{grid-template-columns:1fr}}\n";

const KEY_LABEL = { DO_NOTHING: 'Do nothing now', NOTIFY: 'Tell the two customers now', EXPEDITE: 'Pay to air-freight the robots', REALLOCATE: 'Give the robot on hand to the late cells', ALT_SOURCE: 'Buy robots from another brand' };
const ROLE = { products: 'Item master', components: 'Bill of materials', purchase_lines: 'Open purchase orders', orders: 'Open sales orders' };

function gantt(schedule, asOfDay) {
  const rows = schedule.filter((x) => x.promised);
  const days = rows.flatMap((x) => [x.promised, x.readyBefore, x.readyNow].filter(Boolean)).map(dayNum);
  const lo = dayNum(asOfDay);
  const hi = Math.max(...days) + 5;
  const pct = (iso) => `${(((dayNum(iso) - lo) / (hi - lo)) * 100).toFixed(2)}%`;
  const w = (iso) => `${(((dayNum(iso) - lo) / (hi - lo)) * 100).toFixed(2)}%`;
  const state = (x) => (x.classification === 'AT_RISK_FROM_DELAY' ? `<span class="g-state late">${x.slipDays} days late</span>` : x.classification === 'ON_TIME' ? '<span class="g-state ok">On time</span>' : '<span class="g-state unk">No date</span>');
  return `<div class="gantt">${rows.map((x) => `<div class="g-row"><div><b>${esc(x.order)}</b> · ${esc(x.customer)}<small>${x.qty} × ${esc(x.item)}${x.buildDays ? ` · ${x.buildDays}-day build` : ''}</small></div>`
    + `<div class="g-lane"><div class="g-bar" style="left:0;width:${w(x.readyBefore)}" title="Ready before the delay: ${esc(x.readyBefore)}"></div>`
    + `<div class="g-bar now${x.classification === 'AT_RISK_FROM_DELAY' ? ' late' : ''}" style="left:0;width:${w(x.readyNow)}" title="Ready now: ${esc(x.readyNow)}"></div>`
    + `<div class="g-prom" style="left:${pct(x.promised)}" title="Promised: ${esc(x.promised)}"></div></div>${state(x)}</div>`).join('')}
    <div class="g-key">From ${esc(dmy(asOfDay))}<i style="background:var(--line2)"></i>ready before the delay<i style="background:var(--accent)"></i>ready now<i style="background:var(--warn)"></i>ready now, after the promise<i style="background:var(--ink);width:2px"></i>promised date</div></div>`;
}

function render(r) {
  const s = (n) => r.deepCore.steps.find((x) => x.n === n);
  const ev = s(3).events[0];
  const f = r.findings[0];
  const late = r.schedule.filter((x) => x.classification === 'AT_RISK_FROM_DELAY');
  const opts = s(6).options;
  const rec = s(6).recommendation;
  const e = r.economics;
  const a = s(7).action;
  const v = s(8);
  const rejected = new Set(s(2).answered.filter((q) => q.decision === 'REJECT').map((q) => q.question));
  const rels = s(2).relationships.filter((x) => ![...rejected].some((q) => q.includes(x.split(' -> ')[0].split('.csv.')[1] || '§')));
  const slip = Math.round(dayNum(ev.to) - dayNum(ev.from));
  const steps = [];
  const add = (q, title, lead, body, talk) => steps.push({ q, title, lead, body, talk });

  // 0. Brief
  const brief = [
    ['What changed?', `Arcwell Robotics moved <b>${esc(ev.poRef)}</b> (4 robot arms) from ${dmy(ev.from)} to ${dmy(ev.to)}: <b>${slip} days</b>. Seen by comparing two PO exports.`],
    ['What matters most?', `Two cell projects that were on time are now late: <b>${late.map((x) => `${esc(x.order)} (${x.slipDays} days)`).join(', ')}</b>.`],
    ['Why it matters', `<b>${ntm(e.grossAtRisk)}</b> of customer orders now ship after the promised date. Expected cost if nothing is done: <b>${ntd(e.doNothing.total)}</b> on the stated terms.`],
    ['What evidence?', `${s(5).evidence.length} source rows: both PO exports and each order line, plus the stated build lead times.`],
    ['Alternatives', `${opts.length} options, each re-planned and priced: ${opts.map((o) => esc(KEY_LABEL[o.key] || o.label)).join(' · ')}.`],
    ['Decision needed', `${esc(KEY_LABEL[rec.key] || rec.label)} for ${ntd(a.spend || 0)}: purchasing prepares, the general manager approves.`],
    ['Did it work?', `The next PO and order exports are compared with the prediction. In this demo the outcome is <b>simulated</b>: ${esc(v.verdict.verdict)}.`],
  ];
  add('Morning brief', 'What a general manager sees first',
    'Seven answers on one page. Each line opens the step that proves it.',
    `<div class="brief">${brief.map(([k, x], i) => `<button class="row" data-go="${[3, 4, 5, 11, 6, 9, 10][i]}"><span class="qn">${String(i + 1).padStart(2, '0')}</span><span class="qk">${k}</span><span class="qv">${x}</span></button>`).join('')}</div>`,
    'This is a fictional cell builder, not HHO. The question for you is whether this is the morning your planners and managers actually have, and what is different in your business.');

  // 1. Interpret
  add('1 · Interpret', 'Four ERP exports, read without a mapping',
    'Deep Core decided what each file and column is from the data itself, and asked only where the evidence was not enough.',
    table(['File', 'Read as', 'Columns understood', 'Asked about', 'Not understood'], s(2).tables.map((x) => [`<code>${esc(x.name)}</code>`, esc(ROLE[x.role] || x.role), x.accepted, x.needConfirmation, x.unmapped.filter((u) => u !== 'Unit Cost').map(esc).join(', ') || '—']))
    + `<h4>Questions it asked the planner (${s(2).questionsAsked})</h4><ul>${s(2).answered.map((q) => `<li>${esc(q.question)} <em>${q.decision === 'REJECT' ? 'No' : 'Yes'}</em></li>`).join('')}</ul>`
    + '<p class="src">The last question is a real near-miss: PO prices happen to equal standard costs in this data, so a link looked plausible. It asked instead of assuming. "Recv Qty" holds 0 on every line, so it was left unread; nothing is received yet, so nothing changes.</p>',
    'No one chose a file type or mapped a column. Five yes/no questions. Real ERP exports will be messier; that is exactly what an evaluation would measure.');

  // 2. Relationships
  add('2 · Relationships', 'How a purchase order reaches a customer',
    'Links found between files by matching values, then walked from the delayed PO line to the customers it reaches.',
    `<div class="flow"><div class="node sup"><span>Supplier</span><b>Arcwell Robotics</b><i>${esc(ev.poRef)}</i></div><div class="edge">delivers</div><div class="node inv"><span>Component</span><b>Robot arm ROB-6A</b><i>1 on hand, 4 on order</i></div><div class="edge">built into</div><div class="node bom"><span>Assembly</span><b>CELL-MT6</b><i>also needs gripper, camera, fence, PLC</i></div></div>`
    + `<div class="fan">${late.map((x) => `<div class="branch"><div class="edge">ordered by</div><div class="node so"><span>Sales order</span><b>${esc(x.order)}</b><i>${esc(x.customer)} · ${x.qty} cell${x.qty > 1 ? 's' : ''} · ${ntd(x.value)}</i></div></div>`).join('')}</div>`
    + `<h4>Links found (${rels.length})</h4><ul>${rels.map((x) => `<li><code>${esc(x)}</code></li>`).join('')}</ul>`
    + `<p class="src">Entity graph: ${s(4).graph.nodes} nodes, ${s(4).graph.edges} edges, each node pointing back to its file and row.</p>`,
    'The robot arm is not sold on its own. It matters only because two kinds of cell are built from it. The graph is what lets a delay on one PO line reach a customer.');

  // 3. What changed
  add('3 · What changed', 'A supplier moved four robot arms by four weeks',
    'Found by comparing the purchase-order export of 10 Dec with the one of 11 Dec. No one reported it.',
    `<div class="event"><div><span>Promised before</span><b>${dmy(ev.from)}</b><code>${esc(ev.poRef)} · row 2 · 10 Dec export</code></div><div class="arrow">→</div><div><span>Promised now</span><b>${dmy(ev.to)}</b><code>${esc(ev.poRef)} · row 2 · 11 Dec export</code></div><div class="slip">+${slip} days</div></div>`
    + `<ul class="findings"><li><span class="amt">${ntm(f.amount)}</span><span>${esc(f.title)}</span></li></ul>`,
    'Most systems record the new date. The question is what it does to everything downstream.');

  // 4. Production schedule
  add('4 · Production schedule', 'Which builds slip, and by how much',
    'A cell can ship only after its last part arrives and it has been assembled, taught and tested. Build times are the planner\'s stated figures.',
    gantt(r.schedule, r.asOfDay)
    + table(['Order', 'Customer', 'Cell', 'Promised', 'Ready before', 'Ready now', 'Result'], r.schedule.map((x) => [esc(x.order), esc(x.customer), esc(x.sku), esc(x.promised || '—'), esc(x.readyBefore || '—'), esc(x.readyNow || '—'), x.classification === 'AT_RISK_FROM_DELAY' ? `<span class="no">${x.slipDays} days late</span>` : x.classification === 'ON_TIME' ? '<span class="ok">on time</span>' : 'no promised date, left out']))
    + `<div class="bar"><div class="bl"><span>Same data, without build times</span><b>${r.withoutBuildLead.findings} at risk</b></div><p>Starlane's planner before this change treated a cell as ready the day its parts arrived. The robots still arrive before both promised dates, so it found nothing. Counting the ${r.schedule.find((x) => x.sku === 'CELL-MT6').buildDays}-day build is the difference between a quiet morning and two late projects. Added and tested for this demo.</p></div>`,
    'Harbor Fasteners keeps the robot already in stock and stays on time. Eastbay is promised in March, so it absorbs the delay. Only two projects move. That is what a planner would work out by hand; this does it the moment the PO date changes.');

  // 5. Commercial consequences
  const maxBar = e.grossAtRisk;
  add('5 · Consequences', 'Exposure is not loss',
    'Three different numbers, kept apart: what is exposed, what the delay is expected to cost on stated terms, and what is verified (nothing yet).',
    `<div class="bar gross"><div class="bl"><span>Gross exposure</span><b>${ntd(e.grossAtRisk)}</b></div><div class="track"><div class="fill" style="width:100%"></div></div><p>Order value of the two late projects (calculated: open quantity × price).</p></div>`
    + `<div class="bar econ"><div class="bl"><span>Expected cost of doing nothing</span><b>${ntd(e.doNothing.total)}</b></div><div class="track"><div class="fill" style="width:${Math.max(0.6, (e.doNothing.total / maxBar) * 100).toFixed(2)}%"></div></div><p>Late-delivery penalty ${ntd(e.doNothing.penalty)} at ${e.assumptions.penalty.base}% per week (cap ${e.assumptions.cap.base}%) plus later cash ${ntd(e.doNothing.costOfMoney)} at ${e.assumptions.money.base}% a year. Range ${ntd(e.doNothing.range.low)}–${ntd(e.doNothing.range.high)}. Both rates are placeholders.</p></div>`
    + '<div class="bar"><div class="bl"><span>Verified outcome</span><b>none yet</b></div><p>Only the next exports, or the customer, can tell us what the delay really cost.</p></div>'
    + '<p class="src">Not priced: a customer\'s own line start-up slipping, a cancelled follow-on order, engineer overtime, and milestone payments arriving later. These usually decide the matter, and they are questions for the business, not numbers to invent.</p>',
    'On contract terms alone a four-week robot delay costs about eighty thousand. The real cost is the one nobody writes down: the customer whose production launch moves.');

  // 6. Alternatives
  add('6 · Alternatives', 'Five responses, each re-planned',
    'Every option re-runs the same schedule under that option, so "which projects end up late" is calculated, not guessed.',
    table(['Option', 'Late projects', 'Direct cost', 'Expected total', 'Range', 'Depends on'], opts.map((o) => [`${o.key === rec.key ? '<span class="pick">lowest cost</span>' : ''}${esc(KEY_LABEL[o.key] || o.label)}`, o.lateLines, ntd(o.directCost ?? 0), ntd(o.totalBase), `${ntd(o.totalRange.low)}–${ntd(o.totalRange.high)}`, esc((o.dependencies || []).join('; ') || '—')]), 'opts')
    + `<p class="src">Re-allocating the one robot in stock moves the delay onto Harbor Fasteners (${esc((opts.find((o) => o.key === 'REALLOCATE').moved || []).map((m) => m.customerName).join(', ') || 'none')}), so it is worse. The other brand arrives in time but needs re-teaching and a new safety check that are not priced. Quotes are illustrative.</p>`,
    'The cheapest option is not obvious. Shuffling stock, which is what people often do first, makes it worse here.');

  // 7. Trade-offs
  add('7 · Trade-offs', 'What would change the answer',
    'Costs are linear in each assumption, so break-even points are solved exactly, not sampled.',
    `<ul class="sens">${e.sensitivity.map((x) => {
      const L = (k) => esc(KEY_LABEL[k] || k);
      if (x.assumption === 'latePenaltyPctPerWeek' && x.direction === 'below') return `<li><b>${L(x.flipsTo)}</b> is cheaper than <b>${L(rec.key)}</b> if the late-delivery penalty is ${x.below}% per week or less.</li>`;
      if (x.assumption === 'latePenaltyPctPerWeek') return x.at == null ? `<li><b>${L(rec.key)}</b> stays cheapest for any penalty from ${x.base}% to 10% per week.</li>` : `<li><b>${L(x.flipsTo)}</b> becomes cheaper at a penalty of ${x.at}% per week or more.</li>`;
      if (x.assumption === 'expedite.cost') return `<li>Air freight is worth paying up to <b>${ntd(x.breakEven)}</b>; the quote is ${ntd(x.base)}.</li>`;
      if (x.assumption === 'altSource.unitPremium') return `<li>The other brand is worth up to <b>${ntd(x.breakEven)}</b> extra per robot; the quote is ${ntd(x.base)} extra, before re-teaching.</li>`;
      return `<li>${esc(x.statement)}</li>`;
    }).join('')}<li>Stress: if Arcwell slips 7 more days (to ${esc(dmy(e.stress.scenario.split('to ')[1]))}), doing nothing leaves ${e.stress.doNothingLateLines} projects late.</li></ul>`
    + `<p class="src">Recommendation robust across the assumed ranges: <b>${rec.robust ? 'yes' : 'no'}</b>. It holds above ${e.sensitivity.find((x) => x.direction === 'below') ? `${e.sensitivity.find((x) => x.direction === 'below').below}%` : 'any'} per week penalty; with no penalty at all, telling the customers is cheaper than paying to expedite.</p>`
    + '<p class="src">Found while building this demo: the earlier break-even check only searched upward from 0% and printed "cheaper at 0% or more" here. It now searches both ways; the Tally and Meridian demos give the same results as before.</p>',
    'This is where a manager\'s judgment comes in. If your contracts have no penalty, the answer is to call the customers, not to spend money.');

  // 8. Uncertainty
  add('8 · Uncertainty', 'What we do not know',
    'Stated before the decision, not discovered after it.',
    `<h4>From the data</h4><ul>${s(5).uncertainty.map((x) => `<li>${esc(x)}</li>`).join('')}</ul><h4>Missing information</h4><ul>${r.missingInformation.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`,
    'The first item is the big one for a cell builder: integration capacity. Starlane does not model it today and will not pretend to.');

  // 9. Decision
  add('9 · Decision', 'Prepared for approval, not executed',
    'One person prepares, a different person with authority approves, on facts that have not changed since.',
    `<div class="cards"><div class="card"><span class="tag">${esc(a.status)}</span><h3>${esc(KEY_LABEL[a.option] || a.option)}</h3><dl><dt>Objective</dt><dd>${esc(a.objective)}</dd><dt>Spend</dt><dd>${ntd(a.spend || 0)} <em>illustrative quote</em></dd><dt>Prepared by</dt><dd>${esc(a.maker)}</dd><dt>Approved by</dt><dd>${esc(a.approvedBy)}</dd><dt>Requires</dt><dd>${esc(a.policy.requires.join(', '))}</dd></dl>${a.steps.map((x) => `<blockquote>To ${esc(x.to)}: ${esc(x.text)}</blockquote>`).join('')}</div>`
    + `<div class="card"><span class="tag">Controls tested in this run</span>${s(7).guards.map((g) => `<p class="guard"><span>✕</span>${esc(g.check)}: ${esc(g.result)}</p>`).join('')}<p class="src">The stale check changed one unit of stock after preparing; approval was refused because the facts it was based on moved. Nothing is sent by this code: any real send is behind a separate switch that is off.</p></div></div>`,
    'Starlane never sends the supplier email on its own. It prepares it, with its reasons, for the person who is accountable.');

  // 10. Simulated execution
  add('10 · Verification', 'Did the decision do what it promised?',
    'Simulated here: Arcwell delivers on the expedited date, and the schedule is re-run.',
    `<div class="kpis"><div class="kpi"><span>Verdict</span><b>${esc(v.verdict.verdict)}</b><i>${esc(v.verdict.mode)}</i></div><div class="kpi"><span>Predicted on time</span><b>${v.verdict.predictedOnTime}</b></div><div class="kpi"><span>Observed on time</span><b>${v.verdict.observedOnTime}</b></div><div class="kpi"><span>Objective met</span><b>${v.verdict.objectiveMet ? 'Yes' : 'No'}</b></div></div>`
    + `<p class="src">${esc(v.verdict.note)} If the supplier missed the new date, the verdict would be DIVERGED with the late project named (unit-tested).</p>`,
    'This is the part most tools skip. A decision is not finished when it is approved; it is finished when we know whether it worked.');

  // 11. Evidence and history
  add('11 · Evidence', 'Every claim points to a row; every step is recorded',
    'Evidence rows behind the finding, and the decision record. Each entry carries the hash of the one before it, so a changed entry breaks the chain.',
    table(['File', 'Row', 'What it says'], s(5).evidence.map((x) => [`<code>${esc(x.file)}</code>${x.snapshot ? ` <em>${esc(x.snapshot)}</em>` : ''}`, x.row, esc(x.says)]))
    + `<h4>Decision record (${v.ledger.entries.length} entries, chain verified: ${v.ledger.verify.ok ? 'yes' : 'NO'})</h4><ol class="ledger">${v.ledger.entries.map((x) => `<li><code>${esc(x)}</code></li>`).join('')}</ol>`,
    'Six months from now someone will ask why we paid for air freight. The answer, the evidence and who approved it are here.');

  // 12. Working vs roadmap
  add('What is real', 'Working today vs. not yet',
    'This run used only the code that produced these numbers. Nothing on this page is a mock-up.',
    `<div class="two"><div><h4>Working (this run, ${r.timingsMs} ms, ${r.modelCalls} AI model calls)</h4><ul>
      <li>Reading unfamiliar CSV exports and asking yes/no questions</li><li>Linking supplier, PO, component, assembly, order and customer</li>
      <li>Schedule impact with build lead times (new, tested)</li><li>Five responses re-planned and priced, break-evens solved</li>
      <li>Two-person approval and stale-fact withdrawal</li><li>Simulated outcome check and a tamper-evident record</li></ul></div>
    <div><h4>Not shown, not claimed</h4><ul>
      <li>Any HHO data, integration or knowledge of HHO's processes</li><li>A live ERP, MES or machine connection</li>
      <li>Integration-team capacity or shop-floor scheduling</li><li>Real penalty, payment or cost terms (all placeholders)</li>
      <li>A real outcome: verification here is simulated</li><li>Production readiness for confidential data: security work is open</li></ul></div></div>`,
    'What we would like to learn today is whether this problem exists in your business in this shape, and if not, what the real one is.');

  const N = steps.length;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Starlane · Manufacturing intelligence walkthrough (synthetic data)</title>
<style>
${fontFaces()}
${CSS}
</style></head><body>
<header><div class="brand">Starlane<em>manufacturing intelligence · walkthrough</em></div><div class="synthetic">Synthetic data · fictional company · simulated outcomes · nothing sent</div></header>
<div class="progress"><div id="bar" style="width:${(100 / N).toFixed(2)}%"></div></div>
<main>${steps.map((st, i) => `<section class="step${i === 0 ? ' on' : ''}"><div class="ptag">Starlane · synthetic data · fictional company · simulated outcomes · nothing sent</div><div class="n">${esc(st.q)}<i>${i + 1} / ${N} · Kestrel Automation Co. (fictional, not HHO) · as of ${esc(dmy(r.asOfDay))}</i></div><h2>${esc(st.title)}</h2><p class="lead">${esc(st.lead)}</p>${st.body}<div class="talk"><b>Say</b>${esc(st.talk)}</div></section>`).join('')}</main>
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
