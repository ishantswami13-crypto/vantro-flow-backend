'use strict';
// lib/config/supabaseKeyRole.js (Aegis): which role a Supabase key acts as.
/**
 * The Postgres role a Supabase API key acts as, from its public claims only
 * (never logged, never verified here): 'service_role', 'anon',
 * 'authenticated', or 'unknown'. New-format keys say it in the prefix.
 */
function keyRole(key) {
  const k = String(key || '');
  if (k.startsWith('sb_secret_')) return 'service_role';
  if (k.startsWith('sb_publishable_')) return 'anon';
  const part = k.split('.')[1];
  if (!part) return 'unknown';
  try { const role = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')).role; return typeof role === 'string' ? role : 'unknown'; } catch { return 'unknown'; }
}

module.exports = { keyRole };
