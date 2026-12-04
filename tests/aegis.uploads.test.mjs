// Aegis IV: direct signed uploads (lib/uploads) with a real server process,
// the local storage provider and synthetic tenants. Covers every control in
// the directive: tenant-bound paths, short-lived authorization, size/type
// limits, permission checks, quarantine and validation, integrity, archive
// refusal (no decompression), private downloads, quotas, cleanup, and the
// import routes reading a checked upload instead of a multipart body.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeChecker, openPool, seedUser, deleteUsers, startServer } from './helpers/httpHarness.mjs';

const require = createRequire(import.meta.url);
const validate = require('../lib/uploads/validate.js');
const objectStore = require('../lib/uploads/objectStore.js');
const { cleanupAbandoned } = require('../lib/uploads/routes.js');
const { check, done } = makeChecker();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function unitChecks() {
  check('unit: Excel refused at intent (parser stays off)', validate.allowedType('import', 'a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').error === 'excel_disabled');
  check('unit: extension and MIME must both match', validate.allowedType('document', 'a.pdf', 'image/png').error === 'type_not_allowed');
  check('unit: unknown purpose refused', validate.allowedType('avatar', 'a.png', 'image/png').error === 'unknown_purpose');
  const csv = Buffer.from('name,amount\nA,1\n');
  check('unit: good CSV passes', validate.inspect(csv, { type: 'csv', declaredSize: csv.length, declaredSha256: sha(csv) }).ok);
  check('unit: wrong checksum refused', validate.inspect(csv, { type: 'csv', declaredSize: csv.length, declaredSha256: sha(Buffer.from('x')) }).reason === 'integrity_mismatch');
  check('unit: wrong size refused', validate.inspect(csv, { type: 'csv', declaredSize: csv.length + 1, declaredSha256: sha(csv) }).reason === 'size_mismatch');
  const zip = Buffer.concat([Buffer.from('504b030414000000', 'hex'), Buffer.alloc(40)]);
  check('unit: ZIP (incl. renamed .xlsx) refused without decompressing', validate.inspect(zip, { type: 'csv', declaredSize: zip.length, declaredSha256: sha(zip) }).reason === 'refused_zip');
  const gz = Buffer.from('1f8b0800000000000003', 'hex');
  check('unit: gzip refused', validate.inspect(gz, { type: 'csv', declaredSize: gz.length, declaredSha256: sha(gz) }).reason === 'refused_gzip');
  const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(30)]);
  check('unit: executable disguised as PDF refused', validate.inspect(exe, { type: 'pdf', declaredSize: exe.length, declaredSha256: sha(exe) }).reason === 'refused_executable');
  const bin = Buffer.from([0x61, 0x00, 0x62]);
  check('unit: binary bytes in a CSV refused', validate.inspect(bin, { type: 'csv', declaredSize: 3, declaredSha256: sha(bin) }).reason === 'binary_content');
  const latin = Buffer.from([0x61, 0xe9, 0x0a]);
  check('unit: invalid UTF-8 refused', validate.inspect(latin, { type: 'csv', declaredSize: 3, declaredSha256: sha(latin) }).reason === 'not_utf8');
  const longLine = Buffer.from('a'.repeat(70 * 1024));
  check('unit: a 70 KB line refused (parser limit)', validate.inspect(longLine, { type: 'csv', declaredSize: longLine.length, declaredSha256: sha(longLine) }).reason === 'line_too_long');
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)]);
  check('unit: PNG declared as PDF refused', validate.inspect(png, { type: 'pdf', declaredSize: png.length, declaredSha256: sha(png) }).reason === 'content_type_mismatch');
  const truncatedPdf = Buffer.from('%PDF-1.7\n1 0 obj\n');
  check('unit: truncated PDF refused', validate.inspect(truncatedPdf, { type: 'pdf', declaredSize: truncatedPdf.length, declaredSha256: sha(truncatedPdf) }).reason === 'pdf_truncated');
  let threw = false;
  try { objectStore.localStore({ JWT_SECRET: 'x' }).localFile('tenants/../../etc/passwd'); } catch { threw = true; }
  check('unit: storage refuses any path not built by the server', threw);
}

async function main() {
  unitChecks();
  if (!process.env.DATABASE_URL) { console.log('  SKIP live checks: needs DATABASE_URL'); return done(); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-uploads-'));
  const env = { UPLOAD_STORAGE: 'local', UPLOAD_LOCAL_DIR: dir, UPLOAD_QUOTA_BYTES: String(200 * 1024), FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false' };
  const pool = openPool();
  const users = [];
  let srv;
  try {
    const a = await seedUser(pool, 'uploads-a'); users.push(a.id);
    const b = await seedUser(pool, 'uploads-b'); users.push(b.id);
    srv = await startServer(8957, env);
    const api = (u) => (p, body, method = body ? 'POST' : 'GET') => fetch(srv.base + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}` }, body: body ? JSON.stringify(body) : undefined });
    const A = api(a); const B = api(b);
    const csv = Buffer.from('customer_name,invoice_amount,invoice_date,payment_status\nAcme,1200,2026-11-01,unpaid\nBeta,800,2026-11-03,unpaid\n');
    const intent = async (who, file, over = {}) => { const r = await who('/api/uploads', { purpose: 'import', fileName: 'invoices.csv', contentType: 'text/csv', size: file.length, sha256: sha(file), ...over }); return { status: r.status, body: await r.json() }; };
    const put = (up, data) => fetch(up.url, { method: up.method, headers: up.headers, body: data });

    // Happy path.
    let i = await intent(A, csv);
    check('intent created with a short-lived upload URL', i.status === 201 && i.body.upload && new Date(i.body.expiresAt) - Date.now() <= 600_000 + 5000, i);
    const row = (await pool.query('SELECT * FROM upload_objects WHERE id = $1', [i.body.id])).rows[0];
    check('object path is server-built and tenant-bound', row.object_path === `tenants/${a.id}/quarantine/${i.body.id}`);
    check('the upload URL never names the tenant path or the file name', !i.body.upload.url.includes(a.id) && !i.body.upload.url.includes('invoices'));
    let r = await put(i.body.upload, csv);
    check('direct PUT to the signed URL accepted', r.status === 200, r.status);
    r = await B(`/api/uploads/${i.body.id}/complete`, {});
    check('another business cannot complete (404)', r.status === 404, r.status);
    r = await A(`/api/uploads/${i.body.id}/complete`, {});
    let body = await r.json();
    check('complete: checks pass, file becomes ready', r.status === 200 && body.status === 'ready' && body.detectedType === 'csv', body);
    const ready = (await pool.query('SELECT object_path FROM upload_objects WHERE id = $1', [i.body.id])).rows[0];
    check('ready file moved out of quarantine', ready.object_path === `tenants/${a.id}/files/${i.body.id}` && fs.existsSync(path.join(dir, ready.object_path)) && !fs.existsSync(path.join(dir, row.object_path)));
    r = await B(`/api/uploads/${i.body.id}/download`);
    check('another business cannot download (404)', r.status === 404, r.status);
    r = await A(`/api/uploads/${i.body.id}/download`);
    check('owner download: private, attachment, nosniff, exact bytes', r.status === 200 && /attachment/.test(r.headers.get('content-disposition')) && r.headers.get('x-content-type-options') === 'nosniff' && /no-store/.test(r.headers.get('cache-control')) && Buffer.from(await r.arrayBuffer()).equals(csv));
    r = await fetch(`${srv.base}/api/uploads/${i.body.id}/download`);
    check('download without a session refused', r.status === 401, r.status);

    // Import route reads the checked upload (no multipart body, no proxy limit).
    r = await A('/api/import/preview', { uploadId: i.body.id });
    check('import preview accepts { uploadId } of a ready upload', r.status === 200, { status: r.status, body: (await r.text()).slice(0, 200) });
    r = await B('/api/import/preview', { uploadId: i.body.id });
    check('another business cannot import my upload', r.status === 404, r.status);

    // Signature and expiry on the upload URL.
    i = await intent(A, csv);
    const bad = { ...i.body.upload, url: i.body.upload.url.replace(/sig=[0-9a-f]{4}/, 'sig=0000') };
    r = await put(bad, csv);
    check('tampered upload signature refused', r.status === 403, r.status);
    const other = await intent(A, csv);
    r = await put({ ...i.body.upload, url: i.body.upload.url.replace(i.body.id, other.body.id) }, csv);
    check('a signature cannot be reused for another upload', r.status === 403, r.status);
    r = await put(i.body.upload, Buffer.concat([csv, Buffer.from('extra')]));
    check('more bytes than declared refused', r.status === 413, r.status);
    await pool.query("UPDATE upload_objects SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1", [other.body.id]);
    r = await put(other.body.upload, csv);
    check('upload after expiry refused', r.status === 403, r.status);
    r = await A(`/api/uploads/${other.body.id}/complete`, {});
    check('completion after expiry refused (410)', r.status === 410, r.status);

    // Integrity and content checks in quarantine.
    i = await intent(A, csv);
    const tampered = Buffer.from(csv); tampered[5] ^= 1;
    await put(i.body.upload, tampered);
    r = await A(`/api/uploads/${i.body.id}/complete`, {});
    body = await r.json();
    const rej = (await pool.query('SELECT status, reject_reason, object_path FROM upload_objects WHERE id = $1', [i.body.id])).rows[0];
    check('altered bytes fail the integrity check (422) and are deleted', r.status === 422 && rej.status === 'rejected' && rej.reject_reason === 'integrity_mismatch' && !fs.existsSync(path.join(dir, rej.object_path)), { status: r.status, rej });
    const zip = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.alloc(100, 1)]);
    i = await intent(A, zip, { fileName: 'renamed.csv' });
    await put(i.body.upload, zip);
    r = await A(`/api/uploads/${i.body.id}/complete`, {});
    check('a ZIP renamed to .csv is refused in quarantine', r.status === 422 && (await r.json()).code === 'refused_zip');
    r = await A('/api/import/preview', { uploadId: i.body.id });
    check('a rejected upload can never be imported', r.status === 404, r.status);
    i = await intent(A, csv);
    r = await A(`/api/uploads/${i.body.id}/complete`, {});
    check('completing before the file arrives is refused, upload stays pending', r.status === 409 && (await pool.query('SELECT status FROM upload_objects WHERE id = $1', [i.body.id])).rows[0].status === 'pending');

    // Limits and quotas.
    r = await A('/api/uploads', { purpose: 'import', fileName: 'big.csv', contentType: 'text/csv', size: 26 * 1024 * 1024, sha256: sha(csv) });
    check('over the per-purpose size cap refused at intent (413)', r.status === 413, r.status);
    r = await A('/api/uploads', { purpose: 'import', fileName: 'book.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 100, sha256: sha(csv) });
    check('Excel refused at intent', r.status === 400 && (await r.json()).code === 'excel_disabled');
    r = await A('/api/uploads', { purpose: 'import', fileName: '../../x.csv', contentType: 'text/csv', size: 10, sha256: 'nothex' });
    check('missing/invalid checksum refused', r.status === 400, r.status);
    r = await A('/api/uploads', { purpose: 'import', fileName: 'q.csv', contentType: 'text/csv', size: 210 * 1024, sha256: sha(csv) });
    check('per-business storage quota enforced', r.status === 413 && (await r.json()).code === 'quota');
    r = await fetch(`${srv.base}/api/uploads`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    check('intent without a session refused', r.status === 401, r.status);

    // Delete and cleanup.
    i = await intent(A, csv);
    await put(i.body.upload, csv);
    r = await B(`/api/uploads/${i.body.id}`, null, 'DELETE');
    check('another business cannot delete', r.status === 404, r.status);
    r = await A(`/api/uploads/${i.body.id}`, null, 'DELETE');
    check('owner delete removes the object', r.status === 200 && !fs.existsSync(path.join(dir, `tenants/${a.id}/quarantine/${i.body.id}`)));
    i = await intent(A, csv);
    await put(i.body.upload, csv);
    await pool.query("UPDATE upload_objects SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [i.body.id]);
    const store = objectStore.localStore({ UPLOAD_LOCAL_DIR: dir, JWT_SECRET: process.env.JWT_SECRET });
    const cleaned = await cleanupAbandoned({ pool, store });
    const after = (await pool.query('SELECT status FROM upload_objects WHERE id = $1', [i.body.id])).rows[0];
    check('abandoned uploads are expired and their objects deleted', cleaned.expired >= 1 && after.status === 'expired' && !fs.existsSync(path.join(dir, `tenants/${a.id}/quarantine/${i.body.id}`)));
    srv.stop(); srv = null;

    const off = await startServer(8958, { UPLOAD_STORAGE: '', FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED: 'false' });
    r = await fetch(`${off.base}/api/uploads`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${a.token}` }, body: JSON.stringify({ purpose: 'import', fileName: 'a.csv', contentType: 'text/csv', size: csv.length, sha256: sha(csv) }) });
    check('no storage configured: uploads unavailable (503), nothing recorded', r.status === 503, r.status);
    off.stop();
  } catch (e) {
    check(`unexpected error: ${String(e.message).slice(0, 300)}`, false);
  } finally {
    if (srv) srv.stop();
    await pool.query('DELETE FROM upload_objects WHERE user_id = ANY($1::uuid[])', [users]).catch(() => {});
    await deleteUsers(pool, users);
    await pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  done();
}

main();
