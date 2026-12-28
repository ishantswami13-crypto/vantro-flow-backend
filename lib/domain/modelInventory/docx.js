'use strict';
// lib/domain/modelInventory/docx.js — a small Word file writer, so a lender can
// edit what Halvor drafts. Text between [square brackets] is highlighted: it is
// for the lender to fill in. The zip holds its files uncompressed.

const TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xFFFFFFFF; for (const b of buf) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

function zip(files) {
  const parts = [], index = [];
  let at = 0;
  for (const [name, text] of files) {
    const n = Buffer.from(name), data = Buffer.from(text, 'utf8'), h = Buffer.alloc(26);
    // version 2.0, UTF-8 names, stored, 1 Jan 1980, checksum, size twice, name length
    h.writeUInt16LE(20, 0); h.writeUInt16LE(0x800, 2); h.writeUInt16LE(0x21, 8); h.writeUInt32LE(crc(data), 10); h.writeUInt32LE(data.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(n.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), h, tail, n);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), h, n, data);
    at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(index), end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1'); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

/** Square brackets that came from the record are words, not blanks to fill in. They are put back when the file is written. */
const fromRecord = (x) => JSON.parse(JSON.stringify(x), (_k, v) => (typeof v === 'string' ? v.replace(/\[/g, '\uE000').replace(/\]/g, '\uE001') : v));
const esc = (s) => String(s).replace(/\uE000/g, '[').replace(/\uE001/g, ']').replace(/[^\n\u0020-\uD7FF\uE000-\uFFFD]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const run = (text, extra = '') => String(text ?? '').split(/(\[[^\]\n]+\])/).filter(Boolean).map((t) => {
  const props = extra + (/^\[.+\]$/.test(t) ? '<w:highlight w:val="yellow"/>' : '');
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${t.split('\n').map((x) => `<w:t xml:space="preserve">${esc(x)}</w:t>`).join('<w:br/>')}</w:r>`;
}).join('');
const p = (text, style, extra) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${run(text, extra)}</w:p>`;
const WIDTH = 9070;

const el = {
  title: (t) => p(t, 'Title'), h1: (t) => p(t, 'Heading1'), text: (t) => p(t), soft: (t) => p(t, 'Soft'), /** Stays on the page of what follows it. */ lead: (t) => p(t, 'Lead'), bullets: (list) => list.map((t) => p(t, 'ListBullet')).join(''),
  /** `widths` are shares of the page. */
  table: (head, rows, widths) => {
    const all = widths.reduce((a, b) => a + b, 0), w = widths.map((x) => Math.round((x / all) * WIDTH));
    const cell = (t, i, top) => `<w:tc><w:tcPr><w:tcW w:w="${w[i]}" w:type="dxa"/>${top ? '<w:shd w:val="clear" w:color="auto" w:fill="F1EFE9"/>' : ''}</w:tcPr>${p(t, 'Cell', top ? '<w:b/>' : '')}</w:tc>`;
    const row = (r, top) => `<w:tr><w:trPr><w:cantSplit/>${top ? '<w:tblHeader/>' : ''}</w:trPr>${r.map((t, i) => cell(t, i, top)).join('')}</w:tr>`;
    const side = (s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="CFCBC2"/>`;
    return `<w:tbl><w:tblPr><w:tblW w:w="${WIDTH}" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side).join('')}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${w.map((x) => `<w:gridCol w:w="${x}"/>`).join('')}</w:tblGrid>${row(head, true)}${rows.map((r) => row(r, false)).join('')}</w:tbl>${p('')}`;
  },
};

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const OD = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const style = (id, name, ppr, rpr, extra = '') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${extra}<w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
const STYLES = `${HEAD}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="en-IN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${[
  style('Title', 'Title', '<w:spacing w:after="80" w:line="240" w:lineRule="auto"/>', '<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:color w:val="3E0C14"/><w:sz w:val="48"/>'),
  style('Heading1', 'heading 1', '<w:keepNext/><w:spacing w:before="320" w:after="100"/><w:outlineLvl w:val="0"/>', '<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:sz w:val="30"/>'),
  style('Lead', 'Lead-in', '<w:keepNext/>', ''),
  style('Soft', 'Note', '', '<w:color w:val="6E6A63"/><w:sz w:val="19"/>'),
  style('Cell', 'Table text', '<w:spacing w:before="50" w:after="50" w:line="250" w:lineRule="auto"/>', '<w:sz w:val="19"/>'),
  style('ListBullet', 'List Bullet', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="60"/>', ''),
].join('')}</w:styles>`;
const NUMBERS = `${HEAD}<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="420" w:hanging="280"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

function docx({ body, footer }) {
  const rel = (id, type, target) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const rels = (list) => `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list}</Relationships>`;
  const type = (part, t) => `<Override PartName="/word/${part}.xml" ContentType="${OD}.${t}+xml"/>`;
  return zip([
    ['[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${type('document', 'document.main')}${type('styles', 'styles')}${type('numbering', 'numbering')}${type('footer1', 'footer')}</Types>`],
    ['_rels/.rels', rels(rel('rId1', 'officeDocument', 'word/document.xml'))],
    ['word/_rels/document.xml.rels', rels(rel('rId1', 'styles', 'styles.xml') + rel('rId2', 'numbering', 'numbering.xml') + rel('rId3', 'footer', 'footer1.xml'))],
    ['word/styles.xml', STYLES], ['word/numbering.xml', NUMBERS],
    ['word/footer1.xml', `${HEAD}<w:ftr ${NS}><w:p><w:pPr><w:pStyle w:val="Soft"/></w:pPr>${run(`${footer}   Page `)}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`],
    ['word/document.xml', `${HEAD}<w:document ${NS}><w:body>${body.join('')}<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1300" w:right="1418" w:bottom="1200" w:left="1418" w:header="700" w:footer="600" w:gutter="0"/></w:sectPr></w:body></w:document>`],
  ]);
}

module.exports = { fromRecord, docx, el, zip, esc };
