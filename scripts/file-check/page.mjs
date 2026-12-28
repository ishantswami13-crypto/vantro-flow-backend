// The script of halvor-file-check.html. Bundled by scripts/build-file-check.js.
/* global document */
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import F from '../../lib/domain/modelInventory/signedFile.js';

const c = { sha256, ed25519: (s, m, k) => ed25519.verify(s, m, k), mldsa65: (s, m, k, context) => ml_dsa65.verify(s, m, k, { context }) };
const $ = (id) => document.getElementById(id);
const when = (at) => new Date(at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const plain = (k) => k.toUpperCase().replace(/[^0-9A-F]/g, '');
let last = null;

function show(name, r) {
  const typed = plain($('key').value), theirs = r.says && typed === plain(r.says.key);
  const said = r.state === 'same' ? (!typed ? ['', 'Not changed since it was signed. Who signed it is not confirmed', 'Anybody can make a key and write any name beside it. Ask the lender for its key by phone or at a meeting, type it above, and this page compares it.']
    : theirs ? ['good', 'Not changed, and signed with the key you typed', 'Every byte is as it was when it was signed.']
      : ['bad', 'Signed by somebody else', 'The key in this file is not the one you typed. Check the typing. If it is right, do not rely on this file.']) : {
    changed: ['bad', 'Changed', 'The signature is real, and this is not the file that was signed. Ask the sender for the original.'],
    forged: ['bad', 'The signature does not hold', 'Something in the signature was changed, or it was made up. Do not rely on this file.'],
    unsigned: ['bad', 'No signature', 'Nothing can be said about this file. If it says that Halvor made it, its signature may have been cut out. A Word or Excel file has its signature in a second file: choose both together.'],
  }[r.state];
  $('state').textContent = said[1]; $('state').className = said[0]; $('why').textContent = said[2];
  const rows = [['File', name]];
  if (r.says) {
    rows.push(['What it is', r.says.what], ['The lender it names', r.says.lender + (r.says.made_up ? ' (a made-up lender)' : '')], ['Signed on', `${when(r.says.signed_at)}, India time, by the clock of that server`], ['Key', r.says.key]);
    if (r.says.seal) rows.push(['History at that moment', `Line ${r.says.seal.line}, seal ${r.says.seal.hash}`]);
  }
  $('rows').replaceChildren(...rows.flatMap(([a, b]) => { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = a; dd.textContent = b; return [dt, dd]; }));
  $('result').hidden = false;
}

async function take(files) {
  const all = [...files], beside = all.find((f) => /\.signature\.json$/i.test(f.name)), file = all.find((f) => f !== beside);
  if (!file) { last = null; show(beside ? beside.name : '', { state: 'unsigned' }); return; }
  let sig = null;
  if (beside) { try { sig = JSON.parse(await beside.text()); } catch { sig = { payload: '' }; } }
  last = [file.name, F.check(c, new Uint8Array(await file.arrayBuffer()), sig)];
  show(...last);
}
$('file').addEventListener('change', (e) => take(e.target.files));
$('key').addEventListener('input', () => last && show(...last));
const drop = $('drop');
for (const n of ['dragover', 'dragleave', 'drop']) drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.toggle('over', n === 'dragover'); if (n === 'drop') take(e.dataTransfer.files); });
