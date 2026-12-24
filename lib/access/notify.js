// FILE: lib/access/notify.js
// Transactional email for the access flow. Returns true only when the provider
// accepted it, so callers can tell admins honestly whether the applicant was
// emailed.
const { sendEmail } = require('../email/resend');

async function sendAccessEmail({ to, subject, text }) {
  if (!to) return false;
  try {
    const from = process.env.ACCESS_EMAIL_FROM || process.env.EMAIL_FROM || 'Halvor <onboarding@resend.dev>';
    return (await sendEmail({ from, to, subject, text, timeoutMs: 8000 })).sent;
  } catch {
    return false;
  }
}

module.exports = { sendAccessEmail };
