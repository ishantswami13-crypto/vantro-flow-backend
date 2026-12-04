// lib/connectors/safeHttp.aegis.test.mjs — Project Aegis P0: SSRF negative tests.
// Each address below is one an attacker could type as a connector, feed,
// SSO or WATI address (or return from DNS) to reach Starlane's own network.
import { createRequire } from 'module';
import http from 'http';
const require = createRequire(import.meta.url);
const safe = require('./safeHttp.js');

let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log(`PASS ${n}`); } else { fail++; console.log(`FAIL ${n}`); } };

const BLOCKED = [
  '127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.100.100.200', '0.0.0.0', '255.255.255.255',
  '::', '::1', '0:0:0:0:0:0:0:1',
  '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:127.0.0.1', '0:0:0:0:0:ffff:7f00:0001', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe',
  '::127.0.0.1', '::7f00:1', '::ffff:0:7f00:1',
  '64:ff9b::a9fe:a9fe', '64:ff9b:1::a00:1', '100::1',
  '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2002:7f00:1::', '2002:a9fe:a9fe::', '2001:db8::1',
  'fc00::1', 'fd00:ec2::254', 'fe80::1', 'fec0::1', 'ff02::1', 'not-an-ip',
];
const ALLOWED = ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8'];
for (const a of BLOCKED) ok(safe.addressBlocked(a) === true, `blocked: ${a}`);
for (const a of ALLOWED) ok(safe.addressBlocked(a) === false, `allowed public: ${a}`);

const REFUSED_URLS = [
  'http://example.com/', 'https://user:pw@example.com/', 'https://localhost/', 'https://localhost./', 'https://LOCALHOST../',
  'https://foo.localhost./', 'https://metadata.google.internal/', 'https://metadata.google.internal./', 'https://printer.local./',
  'https://127.1/', 'https://0x7f.1/', 'https://2130706433/', 'https://[::1]/', 'https://[::127.0.0.1]/', 'https://[::ffff:7f00:1]/',
  'https://[0:0:0:0:0:ffff:a9fe:a9fe]/', 'https://[fd00:ec2::254]/', 'https://169.254.169.254/latest/meta-data/', 'file:///etc/passwd', 'gopher://x/',
];
for (const u of REFUSED_URLS) { let refused = false; try { safe.checkUrl(u); } catch (e) { refused = e.code === 'URL_REFUSED'; } ok(refused, `checkUrl refuses ${u}`); }
ok(safe.checkUrl('https://api.example.com/v1').hostname === 'api.example.com', 'checkUrl accepts a public https URL');

// Live: a real listener on loopback is never reached through safeRequest,
// whether named by IP or by a hostname that resolves to loopback.
let hits = 0;
const srv = http.createServer((req, res) => { hits++; res.end('internal secret'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
for (const u of [`http://127.0.0.1:${port}/`, `http://localhost.:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`]) {
  let code = null;
  try { await safe.safeRequest(u, { allowHttp: true, timeoutMs: 2000 }); code = 'REACHED'; } catch (e) { code = e.code; }
  ok(code === 'URL_REFUSED', `safeRequest to ${u} refused (${code})`);
}
// A name that only DNS turns into loopback: checked at connect time (pinned lookup).
{
  let code = null;
  try { await safe.safeRequest(`http://localtest.me:${port}/`, { allowHttp: true, timeoutMs: 3000 }); code = 'REACHED'; } catch (e) { code = e.code; }
  ok(code !== 'REACHED', `DNS name resolving to loopback not reached (${code}; URL_REFUSED when DNS answers, NETWORK when DNS is unavailable)`);
}
ok(hits === 0, 'the internal listener received no request');
srv.close();

console.log(`\nsafeHttp SSRF: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
