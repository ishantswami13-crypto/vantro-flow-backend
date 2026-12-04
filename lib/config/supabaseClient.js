// FILE: lib/config/supabaseClient.js
const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = process.env.SUPABASE_URL;
// The server must use the service-role key. SUPABASE_KEY was read first
// before Aegis, and staging setup put the PUBLIC anon key there, which made
// the backend depend on the anon role reading every table it queries (the
// same access anyone with that key has through the REST API). The
// service-role key now wins whenever it is set.
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;

const { keyRole } = require('./supabaseKeyRole');

// Detect obvious placeholder Supabase credentials (e.g. the checked-in
// .env.example values). When these look like placeholders and a real
// DATABASE_URL is configured, fall back to the pg-backed shim
// (lib/config/pgSupabaseShim.js) instead of instantiating a Supabase client
// that would try to resolve a non-existent https://your-project.supabase.co
// host at query time.
function looksLikePlaceholder(url, key) {
  if (!url || !key) return true;
  const placeholderMarkers = ['your-project', 'your-service-role-key', 'placeholder', 'example'];
  const lowerUrl = url.toLowerCase();
  const lowerKey = key.toLowerCase();
  return placeholderMarkers.some(m => lowerUrl.includes(m) || lowerKey.includes(m));
}

function looksLikeRealDatabaseUrl(databaseUrl) {
  if (!databaseUrl) return false;
  if (!/^postgres(ql)?:\/\//i.test(databaseUrl)) return false;
  const lower = databaseUrl.toLowerCase();
  return !['your-project', 'placeholder', 'example', 'user:password@host'].some(m => lower.includes(m));
}

// Supabase query builders are thenables without .catch(). Code across
// server.js calls `supabase.from(...)...catch(() => {})` (best-effort
// writes), which throws "catch is not a function" on the real client and
// turned successful operations (OTP verification, reminder bookkeeping)
// into 500s or skipped writes. Give the builder a standard catch that
// behaves exactly like Promise.prototype.catch. The pg shim already has one.
try {
  const { PostgrestBuilder } = require('@supabase/postgrest-js');
  if (PostgrestBuilder && PostgrestBuilder.prototype && typeof PostgrestBuilder.prototype.catch !== 'function') {
    Object.defineProperty(PostgrestBuilder.prototype, 'catch', {
      value: function catchLikePromise(onRejected) { return this.then(undefined, onRejected); },
      writable: true,
      configurable: true,
    });
  }
} catch { /* postgrest-js not resolvable: nothing to patch */ }

let supabase = null;

if (!looksLikePlaceholder(supabaseUrl, supabaseKey)) {
  const role = keyRole(supabaseKey);
  if (role === 'anon' || role === 'authenticated') {
    console.error(`[security] The Supabase key in use is a public ${role} key, not the service-role key. Set SUPABASE_SERVICE_ROLE_KEY. With row-level security on (migration 101) public keys read nothing.`);
  }
  supabase = createClient(supabaseUrl, supabaseKey);
} else if (looksLikeRealDatabaseUrl(process.env.DATABASE_URL)) {
  const { makeShim } = require('./pgSupabaseShim');
  supabase = makeShim(process.env.DATABASE_URL);
} else if (supabaseUrl && supabaseKey) {
  // Neither real Supabase creds nor a real DATABASE_URL are available —
  // preserve prior behavior (attempt a real client) so errors surface clearly.
  supabase = createClient(supabaseUrl, supabaseKey);
}

module.exports = { supabase, keyRole };
