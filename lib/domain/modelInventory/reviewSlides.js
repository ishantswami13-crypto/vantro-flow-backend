'use strict';
// lib/domain/modelInventory/reviewSlides.js — a short deck for the Board
// meeting, from the object that review.js composes. Text and tables stay
// editable in PowerPoint. The report remains the full record.

const { zip, esc } = require('./docx');
const { day } = require('./pdfKit');
const { RBI } = require('./catalog');
const { WHEN_SAY } = require('./review');

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const emu = (inch) => Math.round(inch * 914400);
const INK = '191917', SOFT = '6E6A63', BLOOD = '3E0C14', PAPER = 'F8F7F4', LINE = 'DCD9D2';
const COLORS = [['Met', '2F6B45', 'FFFFFF'], ['Partly met', 'D9A441', INK], ['Not met', '8E2B22', 'FFFFFF'], ['Not applicable', 'CFCBC2', INK], ['Not judged', 'ECEAE4', INK]];
const W = 13.333, H = 7.5, M = 0.7;
const n = (x, one, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;

/** Cuts at the end of a sentence or word. The dots say that there is more. */
function short(t, max) {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max), stop = cut.lastIndexOf('. ');
  return stop > max * 0.5 ? `${cut.slice(0, stop + 1)} …` : `${cut.slice(0, cut.lastIndexOf(' '))}…`;
}

const runs = (t, { size, color = INK, bold = false, serif = false }) => `<a:r><a:rPr lang="en-IN" sz="${size * 100}" b="${bold ? 1 : 0}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="${serif ? 'Georgia' : 'Calibri'}"/></a:rPr><a:t>${esc(String(t).replace(/\n/g, ' '))}</a:t></a:r>`;
const para = (t, o) => `<a:p><a:pPr algn="${o.align || 'l'}"${o.bullet ? ' marL="285750" indent="-285750"' : ''}><a:spcAft><a:spcPts val="${(o.after ?? 0) * 100}"/></a:spcAft>${o.bullet ? '<a:buFont typeface="Arial"/><a:buChar char="•"/>' : '<a:buNone/>'}</a:pPr>${runs(t, o)}</a:p>`;

/** Collects the shapes of one slide. */
function slide(footer) {
  const shapes = [];
  let id = 1;
  const xfrm = (x, y, w, h, tag = 'a') => `<${tag}:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></${tag}:xfrm>`;
  const s = {
    text: (x, y, w, h, lines, o = {}) => { id++; shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${o.title ? 'Title' : 'Text'} ${id}"/><p:cNvSpPr${o.title ? '' : ' txBox="1"'}/><p:nvPr>${o.title ? '<p:ph type="title"/>' : ''}</p:nvPr></p:nvSpPr><p:spPr>${xfrm(x, y, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${o.fill ? `<a:solidFill><a:srgbClr val="${o.fill}"/></a:solidFill>` : '<a:noFill/>'}</p:spPr><p:txBody><a:bodyPr wrap="square" lIns="${o.pad ? 91440 : 0}" rIns="${o.pad ? 91440 : 0}" tIns="0" bIns="0" anchor="${o.anchor || 't'}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${[].concat(lines).map((t) => para(t, o)).join('')}</p:txBody></p:sp>`); return s; },
    table: (x, y, widths, head, rows, o = {}) => {
      id++;
      const cell = (t, i, top) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${para(t, { size: o.size || 13, bold: top, color: top ? SOFT : INK })}</a:txBody><a:tcPr marL="60000" marR="60000" marT="55000" marB="55000"><a:lnL w="0"><a:noFill/></a:lnL><a:lnR w="0"><a:noFill/></a:lnR><a:lnT w="0"><a:noFill/></a:lnT><a:lnB w="9525"><a:solidFill><a:srgbClr val="${LINE}"/></a:solidFill></a:lnB><a:noFill/></a:tcPr></a:tc>`;
      const row = (r, top) => `<a:tr h="${emu(0.4)}">${r.map((t, i) => cell(t, i, top)).join('')}</a:tr>`;
      shapes.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm(x, y, widths.reduce((a, b) => a + b, 0), 0.4 * (rows.length + 1), 'p')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${widths.map((w) => `<a:gridCol w="${emu(w)}"/>`).join('')}</a:tblGrid>${row(head, true)}${rows.map((r) => row(r, false)).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`);
      return s;
    },
    title: (t) => s.text(M, 0.55, W - 2 * M, 0.75, t, { size: 30, color: BLOOD, serif: true, title: true }),
    xml: () => { if (footer) s.text(M, H - 0.5, W - 2 * M, 0.3, footer, { size: 10, color: SOFT }); return `${HEAD}<p:sld ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${PAPER}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${ROOT}${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`; },
  };
  return s;
}
const ROOT = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

function pptx(slides) {
  const rels = (list) => `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
  const type = (part, t) => `<Override PartName="/ppt/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.${t}+xml"/>`;
  const color = (tag, hex) => `<a:${tag}><a:srgbClr val="${hex}"/></a:${tag}>`, font = (tag, f) => `<a:${tag}><a:latin typeface="${f}"/><a:ea typeface=""/><a:cs typeface=""/></a:${tag}>`;
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>', line = (w) => `<a:ln w="${w}">${fill}</a:ln>`, fx = '<a:effectStyle><a:effectLst/></a:effectStyle>';
  const theme = `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Halvor"><a:themeElements><a:clrScheme name="Halvor">${color('dk1', INK)}${color('lt1', 'FFFFFF')}${color('dk2', BLOOD)}${color('lt2', PAPER)}${color('accent1', '2F6B45')}${color('accent2', 'D9A441')}${color('accent3', '8E2B22')}${color('accent4', 'CFCBC2')}${color('accent5', SOFT)}${color('accent6', BLOOD)}${color('hlink', BLOOD)}${color('folHlink', SOFT)}</a:clrScheme><a:fontScheme name="Halvor">${font('majorFont', 'Georgia')}${font('minorFont', 'Calibri')}</a:fontScheme><a:fmtScheme name="Halvor"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst><a:effectStyleLst>${fx.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
  const titleShape = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(M)}" y="${emu(0.55)}"/><a:ext cx="${emu(W - 2 * M)}" cy="${emu(0.75)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-IN"/><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>`;
  const tree = `<p:cSld><p:spTree>${ROOT}${titleShape}</p:spTree></p:cSld>`;
  const level = '<a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr>';
  return zip([
    ['[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${type('presentation', 'presentationml.presentation.main')}${type('slideMasters/slideMaster1', 'presentationml.slideMaster')}${type('slideLayouts/slideLayout1', 'presentationml.slideLayout')}${type('theme/theme1', 'theme')}${slides.map((_, i) => type(`slides/slide${i + 1}`, 'presentationml.slide')).join('')}</Types>`],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml']])],
    ['ppt/presentation.xml', `${HEAD}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${emu(W)}" cy="${emu(H)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'theme', 'theme/theme1.xml'], ...slides.map((_, i) => [`rId${i + 3}`, 'slide', `slides/slide${i + 1}.xml`])])],
    ['ppt/theme/theme1.xml', theme],
    ['ppt/slideMasters/slideMaster1.xml', `${HEAD}<p:sldMaster ${NS}>${tree}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle>${level}</p:titleStyle><p:bodyStyle>${level}</p:bodyStyle><p:otherStyle>${level}</p:otherStyle></p:txStyles></p:sldMaster>`],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']])],
    ['ppt/slideLayouts/slideLayout1.xml', `${HEAD}<p:sldLayout ${NS} type="titleOnly"><p:cSld name="Title only"><p:spTree>${ROOT}${titleShape}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']])],
    ...slides.flatMap((x, i) => [[`ppt/slides/slide${i + 1}.xml`, x], [`ppt/slides/_rels/slide${i + 1}.xml.rels`, rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']])]]),
  ]);
}

const PER = 6; // actions on a slide

function reviewSlides({ snapshot: s, final = null, demo = false }) {
  const by = new Map(s.requirements.map((r) => [r.key, r])), plan = s.plan.map((k) => by.get(k)), c = s.counts, out = [];
  const add = (title) => { const x = slide(`${s.company}. Model risk readiness review, ${day(s.on)}.${final ? '' : ' DRAFT, NOT FINAL.'} Confidential.`); x.title(title); out.push(x); return x; };

  const cover = slide(`Confidential. For ${s.company} only.`);
  cover.text(M, 0.6, 4, 0.4, 'Halvor', { size: 18, serif: true });
  if (!final) cover.text(W - M - 4, 0.65, 4, 0.4, 'DRAFT, NOT FINAL', { size: 13, bold: true, color: '8E2B22', align: 'r' });
  cover.text(M, 2.3, 11, 1, 'Model risk readiness review', { size: 48, serif: true, color: BLOOD, title: true });
  cover.text(M, 3.5, 11, 0.5, s.company + (demo ? ' (made-up lender, for demonstration)' : ''), { size: 22 });
  cover.text(M, 4.2, 11, 1.2, [`Measured against the RBI's model risk guidance of ${day(RBI.date)}`, `${day(s.on)}. Led by ${s.lead}. ${!final ? 'Not checked yet.' : final.second ? `Checked by ${final.checkedBy}.` : 'No second person checked it.'}`], { size: 14, color: SOFT, after: 6 });
  out.push(cover);

  const sum = add(plan.length ? `${n(c.Met, 'requirement')} met, ${c['Partly met'] + c['Not met']} to work on` : `${n(c.Met, 'requirement')} met, none to work on`);
  COLORS.slice(0, 4).forEach(([k, bg, ink], i) => { const x = M + i * 3.02; sum.text(x, 1.6, 2.85, 0.95, String(c[k]), { size: 38, serif: true, color: ink, fill: bg, pad: true, anchor: 'ctr' }); sum.text(x, 2.62, 2.85, 0.35, k, { size: 13, color: SOFT }); });
  const long = String(s.conclusion || '').replace(/\s+/g, ' ').trim(), said = short(long, 850);
  sum.text(M, 3.3, W - 2 * M, 3.3, said || 'The conclusion has not been written yet.', { size: 17 });
  if (said.length < long.length) sum.text(M, 6.62, W - 2 * M, 0.3, 'The full conclusion is on page 2 of the report.', { size: 11, color: SOFT });

  const area = add('Where you stand, by area');
  s.areas.forEach((a, i) => {
    const y = 1.6 + i * 0.52, bw = W - 2 * M - 2.2, all = COLORS.reduce((t, [k]) => t + a[k], 0);
    let x = M + 2.2;
    area.text(M, y, 2.1, 0.4, a.area, { size: 14, anchor: 'ctr' });
    for (const [k, bg, ink] of COLORS) if (a[k]) { const w = (a[k] / all) * bw; area.text(x, y, w - 0.03, 0.4, String(a[k]), { size: 13, bold: true, color: ink, fill: bg, pad: true, anchor: 'ctr' }); x += w; }
  });
  COLORS.filter(([k]) => c[k]).forEach(([k, bg], i) => { const x = M + 2.2 + i * 1.75, y = 1.75 + s.areas.length * 0.52; area.text(x, y + 0.05, 0.18, 0.18, '', { size: 8, fill: bg }); area.text(x + 0.27, y, 1.45, 0.3, k, { size: 12, color: SOFT }); });

  const did = add('What this rests on'), got = s.documents.filter((d) => d.status === 'Received').length, none = s.documents.filter((d) => d.status === 'Does not exist').length;
  did.text(M, 1.6, W - 2 * M, 1.3, [`${got} of ${n(s.documents.length, 'document')} received${none ? `. ${none} ${none === 1 ? 'does' : 'do'} not exist` : ''}.`, `${n(s.people.length, 'person', 'people')} interviewed. What people say is never enough for "Met".`, `${n(s.sample.length, 'model')} tested, out of ${s.inventory.live} live ones.`], { size: 16, bullet: true, after: 5 });
  if (s.sample.length) did.table(M, 3.15, [5, 1.8, 5.1], ['Model tested', 'Risk tier', 'Result'], s.sample.slice(0, 6).map((m) => { const r = Object.values(m.results), f = r.filter((x) => x === 'Fail').length, p = r.filter((x) => x === 'Pass').length; return [short(m.name, 60), m.tier, `${p} passed, ${f} failed`]; }));
  if (s.sample.length > 6) did.text(M, 6.6, W - 2 * M, 0.3, `${s.sample.length - 6} more in the report.`, { size: 11, color: SOFT });

  for (const [w, title] of [['First', 'Do these first'], ['Next', 'Then these'], ['Later', 'Later']]) {
    const list = plan.filter((r) => r.when === w);
    for (let i = 0; i < list.length; i += PER) {
      const x = add(`${title}${w === 'Later' ? '' : `, ${WHEN_SAY[w]}`}${list.length > PER ? ` (${i / PER + 1} of ${Math.ceil(list.length / PER)})` : ''}`);
      x.table(M, 1.5, [7.1, 2.4, 1.4, 1.0], ['What to do', 'Owner', 'By', 'Para'], list.slice(i, i + PER).map((r) => [short(r.action, 190), short(r.owner, 60) || 'Not agreed yet', r.due_on ? day(r.due_on) : 'No date yet', r.paragraph]));
    }
  }

  const ask = add('What we ask the Board to decide'), first = plan.filter((r) => r.when === 'First').length, ownerless = plan.filter((r) => !r.owner).length, dateless = plan.filter((r) => !r.due_on).length, policy = by.get('policy')?.rating;
  ask.text(M, 1.7, W - 2 * M, 4.3, [
    plan.length ? `Approve the plan: ${n(plan.length, 'point')}, ${first} of them ${WHEN_SAY.First}.` : 'Note the result. No point is open.',
    ownerless && `Name an owner for the ${ownerless === 1 ? 'one point' : `${ownerless} points`} without one.`,
    dateless && `Set a date for the ${dateless === 1 ? 'one point' : `${dateless} points`} without one.`,
    (policy === 'Not met' || policy === 'Partly met') && 'Say when the model risk policy comes to the Board. A draft is ready to edit.',
    plan.length && 'Choose who reports progress to the Board, and how often.',
  ].filter(Boolean), { size: 20, bullet: true, after: 12 });
  ask.text(M, 6.3, W - 2 * M, 0.5, 'This review is not a statutory audit, a certificate or legal advice, and it does not make a lender compliant. The RBI has not approved it.', { size: 11, color: SOFT });
  return pptx(out.map((x) => x.xml()));
}

module.exports = { reviewSlides, short };
