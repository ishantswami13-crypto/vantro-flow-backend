'use strict';
// Offline build: no Gmail, for reading or sending. The code is not in this image.
const gone = () => { throw Object.assign(new Error('Email is not part of the offline version.'), { status: 404 }); };

module.exports = {
  gmailAccount: async () => null,
  gmailStatus: async () => ({ oauthConfigured: false, credentialsKeyConfigured: false, accounts: [] }),
  pollInbox: async () => ({ status: 'NOT_CONNECTED', newMessages: 0, workflowsRun: 0 }),
  pollAllInboxes: async () => ({ events: 0, failed: 0 }),
  sendFromGmail: async () => gone(),
};
