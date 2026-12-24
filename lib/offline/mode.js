'use strict';
// lib/offline/mode.js — the offline build (deploy/offline): Halvor inside a
// customer's own network, on one machine, with no way out to the internet.
//
// HALVOR_OFFLINE=true switches it on. It is set by the container, never by an
// owner. In this mode the parts of the API that exist only to talk to an
// outside service are not there: they answer 404 instead of failing slowly.
// The network itself is refused in egressGuard.js, so this list is about a
// clear answer, not about safety.

const isOffline = (env = process.env) => env.HALVOR_OFFLINE === 'true';

// Matched on whole path segments, so /api/hooks does not cover /api/hooksmith.
const REMOVED = [
  '/api/outreach', '/api/integrations', '/api/hooks',                 // email engine, Gmail, webhooks, outside APIs
  '/api/payments/create-link', '/api/payments/webhook',               // card payments
  '/api/voice', '/api/whatsapp', '/api/notifications',                // calls, messages, web push
  '/api/auth/oauth', '/api/auth/phone', '/api/auth/resend-otp', '/api/auth/verify-otp',
  '/api/access',                                                      // public access requests
  '/api/ai', '/api/ai-chat', '/api/ai-insights', '/api/ai-deep-analysis', '/api/ai-financial-monitor', // hosted AI models
  '/api/scan-document', '/api/purchases/scan', '/api/sales/scan', '/api/transactions/scan',
];

// Accounts are made and reset by whoever runs the server (deploy/offline):
// there is no email to prove who is asking.
const ADMIN_ONLY = ['/api/auth/signup', '/api/auth/forgot-password', '/api/auth/reset-password'];

// Express matches paths without regard to case or a doubled/trailing slash, so
// the list has to as well.
const under = (path, prefixes) => {
  const p = String(path).toLowerCase().replace(/\/{2,}/g, '/');
  return prefixes.some((x) => p === x || p.startsWith(`${x}/`));
};

function offlineRoutes(req, res, next) {
  if (under(req.path, ADMIN_ONLY)) {
    return res.status(403).json({ error: 'Accounts and passwords on this server are managed by its administrator.', code: 'ADMIN_MANAGED' });
  }
  if (under(req.path, REMOVED)) {
    return res.status(404).json({ error: 'This feature is not part of the offline version.', code: 'NOT_IN_OFFLINE_BUILD' });
  }
  return next();
}

module.exports = { isOffline, offlineRoutes, REMOVED, ADMIN_ONLY };
