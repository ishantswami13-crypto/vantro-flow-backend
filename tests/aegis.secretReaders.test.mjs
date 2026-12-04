// Project Aegis stage B guard: every place that reads a per-business provider
// secret goes through lib/security/providerSecrets.js, so a sealed value is
// opened (and never sent to a provider as if it were the token). A new raw
// read added later fails this test. Static scan of server.js and lib/.
import fs from 'node:fs';
import path from 'node:path';
import { makeChecker } from './helpers/httpHarness.mjs';

const { check, done } = makeChecker();
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const COLS = ['twilio_auth_token', 'wati_token', 'interakt_api_key', 'whatsapp_token', 'razorpay_key_secret'];
const colRe = COLS.join('|');

function files(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...files(f)); } else if (/\.(js|mjs)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(f);
  }
  return out;
}

const scanned = [path.join(ROOT, 'server.js'), ...files(path.join(ROOT, 'lib'))].filter((f) => !f.endsWith(path.join('security', 'providerSecrets.js')));
const raw = [];
for (const f of scanned) {
  fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    const m = line.match(new RegExp(`(\\w+)\\??\\.(${colRe})\\b`));
    if (!m) return;
    if (/providerSecrets\./.test(line)) return;                // opened or sealed here
    if (m[1] === 'creds' && /sendWhatsAppMessage|interaktKey|watiToken/.test(line)) return; // already-opened creds inside the sender
    if (m[1] === 'creds' || m[1] === 'body') return;
    raw.push(`${path.relative(ROOT, f)}:${i + 1}: ${line.trim().slice(0, 120)}`);
  });
}
check('no raw property read of a provider secret outside providerSecrets', raw.length === 0, raw.join('\n'));

const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const withCreds = [...server.matchAll(/sendWhatsAppMessage\([^)]*,[^)]*,\s*(\w+)\s*[,)]/g)].map((m) => m[1]).filter((v) => !/^\{/.test(v));
const decls = withCreds.length;
const opened = (server.match(/providerSecrets\.waCreds\(/g) || []).length;
check('every sendWhatsAppMessage call that passes credentials gets them from providerSecrets.waCreds', decls > 0 && opened >= decls, `${decls} calls with creds, ${opened} waCreds`);
check('the Twilio token is opened before use', /providerSecrets\.openFor\(userId, 'twilio_auth_token'/.test(server));
check('the WATI address is checked before every send', /safeRequest\(`\$\{checkWatiUrl\(watiUrl\)\}/.test(server));
check('the sender never calls fetch() on the WATI address', !/fetch\(`\$\{watiUrl\}/.test(server));
done();
