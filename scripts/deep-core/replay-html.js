'use strict';
// The replay summary as one self-contained page to hand the customer:
// readable on screen, one clean A4 document when printed (Ctrl+P → PDF).
// Built from replay-summary.md itself, so the page and the Markdown can
// never disagree. Offline: fonts embedded, no scripts, no network.

const fs = require('fs');
const path = require('path');

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Inline Markdown used by the summary: **bold** and `code`.
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');

function fontFaces() {
  const dir = path.join(__dirname, 'fonts');
  const face = (family, file) => {
    const p = path.join(dir, `${file}.woff2`);
    return fs.existsSync(p) ? `@font-face{font-family:'${family}';font-weight:200 800;font-display:block;src:url(data:font/woff2;base64,${fs.readFileSync(p).toString('base64')}) format('woff2')}` : '';
  };
  return face('Newsreader', 'newsreader-normal-latin') + face('Plus Jakarta Sans', 'plus-jakarta-sans-normal-latin') + face('IBM Plex Mono', 'ibm-plex-mono-normal-latin');
}

const CSS = `:root{--ink:#191917;--body:#43433F;--muted:#6E6E69;--line:#EBEAE6;--bg:#F3F1EB;--surface:#fff;--s2:#F3F2EE;--accent:#696D86;--warn:#8a4b12}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 'Plus Jakarta Sans',system-ui,'Segoe UI','Microsoft JhengHei','PingFang TC',sans-serif}
header{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:16px 40px;border-bottom:1px solid var(--line);background:var(--surface)}
.brand{font-family:'Newsreader',Georgia,serif;font-size:22px}.brand em{font-style:italic;color:var(--muted);font-size:16px;margin-left:8px}
.badge{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--warn);background:#fbefe3;border:1px solid #f0d6bd;padding:4px 10px;border-radius:999px}
main{max-width:920px;margin:0 auto;padding:32px 40px 60px}
h1{font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:40px;line-height:1.1;margin:0 0 8px}
h2{font-family:'Newsreader',Georgia,serif;font-weight:400;font-size:26px;line-height:1.2;margin:34px 0 10px;padding-top:18px;border-top:1px solid var(--line)}
p{color:var(--body);margin:8px 0}ul{padding-left:20px;margin:8px 0}li{margin:5px 0;color:var(--body)}b{color:var(--ink)}
table{width:100%;border-collapse:separate;border-spacing:0;margin:14px 0;background:var(--surface);border:1px solid var(--line);border-radius:10px;overflow:hidden;font-size:14px}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--line)}tr:last-child td{border-bottom:0}th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);background:var(--s2)}
td.r,th.r{text-align:right;font-variant-numeric:tabular-nums}td.nw{white-space:nowrap}table.wide{font-size:12.5px}table.wide th,table.wide td{padding:7px 8px}code{font-family:'IBM Plex Mono',monospace;font-size:12.5px}
footer{max-width:920px;margin:0 auto;padding:0 40px 40px;color:var(--muted);font-size:12px}
@media print{@page{size:A4;margin:14mm}body{background:#fff}header{padding:0 0 10px}main,footer{padding-left:0;padding-right:0}h2{break-after:avoid}li,tr{break-inside:avoid}table{break-inside:auto;font-size:11.5px}table.wide{font-size:10px}th,td{padding:6px 8px}table.wide th,table.wide td{padding:5px 6px}thead{display:table-header-group}}`;

/** Markdown (the replay summary's subset) to HTML body. */
function mdToHtml(md) {
  const out = [];
  const lines = String(md).split('\n');
  let list = false;
  const closeList = () => { if (list) { out.push('</ul>'); list = false; } };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\|/.test(l)) {
      closeList();
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      i -= 1;
      const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const align = cells(rows[1] || '').map((c) => /:$/.test(c));
      const head = cells(rows[0]);
      const nw = (c, j) => `${align[j] ? 'r' : ''}${(/\s/.test(c.trim()) && !/^([A-Z]{3} -?[\d,.]+|\d+ days?( late)?)$/.test(c.trim())) || c.trim().length > 18 ? '' : `${align[j] ? ' ' : ''}nw`}`;
      const cls = (c, j) => (nw(c, j) ? ` class="${nw(c, j)}"` : '');
      out.push(`<table${head.length >= 7 ? ' class="wide"' : ''}><thead><tr>${head.map((h, j) => `<th${align[j] ? ' class="r"' : ''}>${inline(h)}</th>`).join('')}</tr></thead><tbody>${rows.slice(2).map((r) => `<tr>${cells(r).map((c, j) => `<td${cls(c, j)}>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (/^# /.test(l)) { closeList(); out.push(`<h1>${inline(l.slice(2))}</h1>`); continue; }
    if (/^## /.test(l)) { closeList(); out.push(`<h2>${inline(l.slice(3))}</h2>`); continue; }
    if (/^- /.test(l)) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(l.slice(2))}</li>`); continue; }
    if (!l.trim()) { closeList(); continue; }
    closeList();
    out.push(`<p>${inline(l)}</p>`);
  }
  closeList();
  return out.join('\n');
}

function render(md, { title = 'Supplier-delay replay', generatedAt = new Date().toISOString().slice(0, 10) } = {}) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${fontFaces()}${CSS}</style></head>
<body><header><div class="brand">Northmore<em>${esc(title)}</em></div><span class="badge">Confidential: prepared from your own files</span></header>
<main>${mdToHtml(md)}</main>
<footer>Prepared ${esc(generatedAt)} from the exports listed above. Calculated locally: no model calls, nothing sent. Figures marked PLACEHOLDER are assumptions to replace with your real terms.</footer>
</body></html>
`;
}

module.exports = { render, mdToHtml };
