'use strict';
// lib/routes/modelGateway.js — POST /api/model-gateway/:modelId
//
// The enforced switch-off, for models whose callers send their requests here
// instead of straight to the model. While the model is on, the request goes to
// the model and its answer comes back. Once someone switches it off, the next
// request is sent to the fallback address, or refused if there is none.
//
// Callers prove themselves with the model's own key (X-Halvor-Key), not a
// sign-in. If the state cannot be read, nothing is let through. Request and
// answer bodies are never stored; only counts are.

const express = require('express');
const { gatewayOn, allowedOrigins, gatewayUrl, sameKey } = require('../domain/modelInventory/gateway');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ANSWER = 10 * 1024 * 1024;

async function readCapped(res) {
  const parts = [];
  let n = 0;
  for await (const chunk of res.body || []) {
    n += chunk.length;
    if (n > MAX_ANSWER) throw new Error('answer too large');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

function modelGatewayRouter({ getPool, isEnabled, timeoutMs = 30000 }) {
  const router = express.Router();
  router.post('/:id', (req, res, next) => (isEnabled('model_inventory_enabled') && gatewayOn() ? next() : res.status(404).json({ error: 'Not found' })),
    express.raw({ type: () => true, limit: '2mb' }), async (req, res) => {
      const refuse = (status, code, error, extra) => res.status(status).json({ error, code, ...extra });
      const key = req.get('x-halvor-key');
      if (!UUID.test(req.params.id) || !key || key.length > 200) return refuse(401, 'BAD_KEY', 'The model or its key is not right.');
      let g, off, target;
      try {
        const pool = getPool();
        const r = await pool.query(
          `SELECT g.user_id, g.model_id, g.url, g.fallback_url, g.key_hash, m.fallback, u.email AS owner_email, m.status = 'Decommissioned' AS retired,
                  COALESCE((SELECT s.action FROM mi_switch_actions s WHERE s.user_id = g.user_id AND s.model_id = g.model_id ORDER BY s.id DESC LIMIT 1), 'on') AS state
             FROM mi_gateways g JOIN mi_models m ON m.id = g.model_id AND m.user_id = g.user_id JOIN users u ON u.id = g.user_id WHERE g.model_id = $1`, [req.params.id]);
        g = r.rows[0];
        if (!g || !sameKey(key, g.key_hash)) return refuse(401, 'BAD_KEY', 'The model or its key is not right.');
        off = g.state !== 'on' || g.retired;
        target = off ? g.fallback_url : g.url;
        // The list of allowed addresses may have been cut since this was saved.
        if (target && gatewayUrl(target, 'Address', allowedOrigins(g.owner_email)).error) return refuse(503, 'ADDRESS_NOT_ALLOWED', 'This address is no longer allowed.');
        await pool.query(
          `INSERT INTO mi_gateway_counts (model_id, user_id, hour, outcome, n) VALUES ($1, $2, date_trunc('hour', NOW()), $3, 1)
           ON CONFLICT (model_id, hour, outcome) DO UPDATE SET n = mi_gateway_counts.n + 1, last_at = NOW()`, [g.model_id, g.user_id, off ? (target ? 'fallback' : 'blocked') : 'passed']);
      } catch (err) {
        console.error('[model-gateway] state unreadable, call refused:', err.message);
        return refuse(503, 'STATE_UNKNOWN', 'Halvor cannot confirm that this model is switched on, so the call was stopped.');
      }
      if (!target) return refuse(503, 'MODEL_SWITCHED_OFF', g.retired ? 'This model is out of use.' : 'This model is switched off.', { fallback: g.fallback || null });

      const headers = { 'content-type': req.get('content-type') || 'application/json', accept: req.get('accept') || '*/*' };
      // The model's own credential goes to the model only, never to a fallback on another address.
      const credential = !off || new URL(target).origin === new URL(g.url).origin ? req.get('authorization') : req.get('x-fallback-authorization');
      if (credential) headers.authorization = credential;
      if (req.get('x-request-id')) headers['x-request-id'] = req.get('x-request-id');
      try {
        const up = await fetch(target, { method: 'POST', headers, body: Buffer.isBuffer(req.body) ? req.body : undefined, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
        if (up.status >= 300 && up.status < 400) return refuse(502, 'MODEL_REDIRECTED', 'The model answered with a redirect, which is not followed.');
        const answer = await readCapped(up);
        res.status(up.status).set({ 'Content-Type': up.headers.get('content-type') || 'application/octet-stream', 'X-Halvor-Route': off ? 'fallback' : 'model', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox', 'Cache-Control': 'no-store' });
        return res.send(answer);
      } catch (err) {
        const late = err.name === 'TimeoutError';
        return refuse(late ? 504 : 502, late ? 'MODEL_TIMEOUT' : 'MODEL_UNREACHABLE', late ? 'The model did not answer in time.' : 'The model could not be reached.');
      }
    });
  // Body too large and the like: a plain refusal, not a stack trace.
  router.use((err, req, res, _next) => res.status(err.status || 400).json({ error: 'The request could not be read.', code: 'BAD_REQUEST' }));
  return router;
}

module.exports = { modelGatewayRouter };
