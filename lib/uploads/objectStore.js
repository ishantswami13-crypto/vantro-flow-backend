'use strict';
// Private object storage for direct uploads (Aegis IV).
//
// Providers:
//   supabase  Supabase Storage, a PRIVATE bucket (UPLOAD_BUCKET, default
//             'private-uploads'). The browser PUTs to a signed upload URL; the
//             server reads, moves and deletes with the service client;
//             downloads are 60-second signed URLs.
//   local     Files under UPLOAD_LOCAL_DIR, upload URL signed with HMAC and
//             served by this API (PUT /api/uploads/blob/:id). Development and
//             tests only: refused on the production deployment.
// UPLOAD_STORAGE selects one; unset -> uploads are unavailable (503).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

class StorageUnavailable extends Error {
  constructor(reason) { super('File uploads are not available on this server right now.'); this.code = 'UPLOAD_STORAGE_UNAVAILABLE'; this.status = 503; this.reason = reason; }
}

const PATH_RE = /^tenants\/[0-9a-f-]{36}\/(quarantine|files)\/[0-9a-f-]{36}$/;
function assertPath(p) { if (!PATH_RE.test(String(p))) throw new Error('objectStore: refused object path'); return p; }

function localStore(env) {
  const root = path.resolve(env.UPLOAD_LOCAL_DIR || path.join(require('os').tmpdir(), 'starlane-uploads'));
  const key = crypto.createHash('sha256').update(`starlane/uploads/local/v1|${env.UPLOAD_SIGNING_KEY || env.JWT_SECRET || ''}`).digest();
  const file = (p) => path.join(root, assertPath(p));
  const sign = (id, objectPath, exp, size) => crypto.createHmac('sha256', key).update(`${id}|${objectPath}|${exp}|${size}`).digest('hex');
  return {
    kind: 'local',
    async createUploadUrl({ id, objectPath, size, expiresAt, publicBase }) {
      const exp = Math.floor(expiresAt.getTime() / 1000);
      return { method: 'PUT', url: `${publicBase}/api/uploads/blob/${id}?exp=${exp}&sig=${sign(id, objectPath, exp, size)}`, headers: { 'Content-Type': 'application/octet-stream' } };
    },
    verifyUploadSignature({ id, objectPath, size, exp, sig }) {
      if (!/^[0-9a-f]{64}$/.test(String(sig)) || !/^\d{1,12}$/.test(String(exp))) return false;
      if (Number(exp) * 1000 < Date.now()) return false;
      return crypto.timingSafeEqual(Buffer.from(sign(id, objectPath, Number(exp), size), 'hex'), Buffer.from(sig, 'hex'));
    },
    async writeStream(objectPath, readable, maxBytes) {
      const target = file(objectPath);
      await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const tmp = `${target}.part-${crypto.randomBytes(4).toString('hex')}`;
      let size = 0;
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(tmp, { mode: 0o600 });
        readable.on('data', (c) => { size += c.length; if (size > maxBytes) { readable.destroy(); out.destroy(); reject(Object.assign(new Error('too large'), { code: 'TOO_LARGE' })); } });
        readable.on('error', reject); out.on('error', reject); out.on('finish', resolve);
        readable.pipe(out);
      }).catch(async (e) => { await fs.promises.rm(tmp, { force: true }); throw e; });
      await fs.promises.rename(tmp, target);
      return size;
    },
    async read(objectPath, maxBytes) {
      const st = await fs.promises.stat(file(objectPath)).catch(() => null);
      if (!st) return null;
      if (st.size > maxBytes) return { tooLarge: true, size: st.size };
      return { buffer: await fs.promises.readFile(file(objectPath)), size: st.size };
    },
    async move(from, to) { await fs.promises.mkdir(path.dirname(file(to)), { recursive: true, mode: 0o700 }); await fs.promises.rename(file(from), file(to)); },
    async remove(objectPath) { await fs.promises.rm(file(objectPath), { force: true }); },
    async downloadUrl() { return null; }, // served by the API itself
    localFile: file,
  };
}

function supabaseStore(env) {
  const { createClient } = require('@supabase/supabase-js');
  const url = env.SUPABASE_URL; const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_KEY;
  if (!url || !key) throw new StorageUnavailable('supabase_not_configured');
  const bucket = env.UPLOAD_BUCKET || 'private-uploads';
  const client = createClient(url, key, { auth: { persistSession: false } });
  const b = () => client.storage.from(bucket);
  return {
    kind: 'supabase', bucket,
    async createUploadUrl({ objectPath }) {
      const { data, error } = await b().createSignedUploadUrl(assertPath(objectPath));
      if (error || !data) throw new StorageUnavailable('signed_upload_failed');
      return { method: 'PUT', url: data.signedUrl, headers: {} };
    },
    async read(objectPath, maxBytes) {
      const { data, error } = await b().download(assertPath(objectPath));
      if (error || !data) return null;
      if (data.size > maxBytes) return { tooLarge: true, size: data.size };
      const buffer = Buffer.from(await data.arrayBuffer());
      return { buffer, size: buffer.length };
    },
    async move(from, to) { const { error } = await b().move(assertPath(from), assertPath(to)); if (error) throw new StorageUnavailable('move_failed'); },
    async remove(objectPath) { await b().remove([assertPath(objectPath)]); },
    async downloadUrl(objectPath, fileName) {
      const { data, error } = await b().createSignedUrl(assertPath(objectPath), 60, { download: fileName });
      if (error || !data) throw new StorageUnavailable('signed_download_failed');
      return data.signedUrl;
    },
  };
}

function fromEnv(env = process.env) {
  const kind = String(env.UPLOAD_STORAGE || '').trim().toLowerCase();
  if (kind === 'supabase') return supabaseStore(env);
  if (kind === 'local') {
    if (require('../config/deployEnv').isProductionDeployment()) throw new StorageUnavailable('local_storage_refused_in_production');
    return localStore(env);
  }
  throw new StorageUnavailable('not_configured');
}

module.exports = { fromEnv, localStore, supabaseStore, StorageUnavailable, PATH_RE };
