'use strict';
// Offline build: Halvor sends no email. The code that did is not in this image.
module.exports = {
  configured: () => false,
  sendEmail: async () => ({ sent: false, reason: 'not_in_offline_build' }),
};
