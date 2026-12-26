'use strict';
// lib/email/resend.js — the one place that sends Halvor's own account email
// (sign-in codes, password resets, access decisions), through Resend.
//
// The offline build does not ship this file: deploy/offline/stubs puts a
// version with no sending code in its place.

const configured = () => !!process.env.RESEND_API_KEY;

/** @returns {Promise<{sent: boolean, reason?: string}>} Throws only on a network failure. */
async function sendEmail({ from, to, subject, html, text, timeoutMs }) {
  if (!configured()) return { sent: false, reason: 'not_configured' };
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    body: JSON.stringify({ from, to, subject, ...(html ? { html } : {}), ...(text ? { text } : {}) }),
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  // The reason (e.g. a sandbox sender that may only mail the account owner) is
  // safe to log; the message and the recipient never are.
  return res.ok && data.id ? { sent: true } : { sent: false, reason: `failed (${res.status}${data.name ? ` ${data.name}` : ''})` };
}

module.exports = { configured, sendEmail };
