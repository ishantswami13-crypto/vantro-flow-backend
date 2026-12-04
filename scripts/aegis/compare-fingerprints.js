#!/usr/bin/env node
'use strict';
// scripts/aegis/compare-fingerprints.js staging.json production.json
// Reads two env-fingerprint.js outputs and says, check by check, whether
// staging is isolated from production. Exit 0 only when every check passes.
// Reads two local files; no network, no writes.
const fs = require('fs');

function compare(stg, prd) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: ok === null ? null : !!ok, detail });
  const keyed = typeof stg.fingerprints === 'string' && stg.fingerprints.startsWith('hmac') && stg.fingerprints === prd.fingerprints;
  const sameDb = (a, b) => a && b && a.host === b.host && a.database === b.database && (a.supabaseRef || null) === (b.supabaseRef || null);
  add('separate database', stg.database && prd.database && !sameDb(stg.database, prd.database), `${stg.database?.host}/${stg.database?.database} vs ${prd.database?.host}/${prd.database?.database}`);
  add('separate Supabase project', stg.supabase?.projectRef && prd.supabase?.projectRef ? stg.supabase.projectRef !== prd.supabase.projectRef : null, `${stg.supabase?.projectRef} vs ${prd.supabase?.projectRef}`);
  add('staging does not use a production connection string', !(stg.readOnlyDatabase && sameDb(stg.readOnlyDatabase, prd.database)) && !sameDb(stg.database, prd.readOnlyDatabase), 'DATABASE_URL / NEON_READONLY_URL cross-check');
  add('separate upload storage', stg.storage?.mode === 'supabase' && prd.storage?.mode === 'supabase' ? stg.storage.projectRef !== prd.storage.projectRef : (stg.storage?.mode === 'local' ? true : null), `${stg.storage?.mode}:${stg.storage?.projectRef} vs ${prd.storage?.mode}:${prd.storage?.projectRef}`);
  add('server keys act as service_role', stg.supabase?.serverKeyRole === 'service_role' && prd.supabase?.serverKeyRole === 'service_role', `${stg.supabase?.serverKeyRole} / ${prd.supabase?.serverKeyRole}`);
  if (!keyed) add('no secret shared between environments', null, 'fingerprints are presence-only or used different salts: run both with the same FINGERPRINT_SALT');
  else {
    const shared = Object.keys(stg.secretFingerprints || {}).filter((k) => stg.secretFingerprints[k] && stg.secretFingerprints[k] === prd.secretFingerprints?.[k]);
    add('no secret shared between environments', shared.length === 0, shared.length ? `shared: ${shared.join(', ')}` : 'none shared');
    const enc = ['OUTBOUND_CREDENTIALS_KEY', 'JWT_SECRET', 'UPLOAD_SIGNING_KEY'];
    add('separate encryption and signing keys', enc.every((k) => stg.secretFingerprints?.[k] && stg.secretFingerprints[k] !== prd.secretFingerprints?.[k]), enc.map((k) => `${k}:${stg.secretFingerprints?.[k] ? 'set' : 'MISSING'}`).join(' '));
  }
  add('staging cannot message anyone', !stg.safety?.externalMessaging && !stg.safety?.twilioNumberSet, `externalMessaging=${stg.safety?.externalMessaging} twilioNumber=${stg.safety?.twilioNumberSet}`);
  add('staging takes no live payments', !stg.safety?.razorpayLiveKey && !stg.safety?.razorpayxLiveKey, `razorpay live=${stg.safety?.razorpayLiveKey} razorpayx live=${stg.safety?.razorpayxLiveKey}`);
  add('production external messaging state (informational)', null, `externalMessaging=${prd.safety?.externalMessaging}`);
  add('model providers (informational)', null, `staging: ${stg.models?.switch} [${(stg.models?.configured || []).join(',')}]; production: ${prd.models?.switch} [${(prd.models?.configured || []).join(',')}]`);
  return checks;
}

if (require.main === module) {
  const [a, b] = process.argv.slice(2);
  if (!a || !b) { console.error('usage: compare-fingerprints.js staging.json production.json'); process.exit(2); }
  const checks = compare(JSON.parse(fs.readFileSync(a, 'utf8')), JSON.parse(fs.readFileSync(b, 'utf8')));
  for (const c of checks) console.log(`${c.ok === true ? 'PASS' : c.ok === false ? 'FAIL' : 'INFO/UNKNOWN'}  ${c.name}  (${c.detail})`);
  process.exit(checks.some((c) => c.ok === false) ? 1 : 0);
}
module.exports = { compare };
