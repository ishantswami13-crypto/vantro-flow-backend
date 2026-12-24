'use strict';
// lib/http/longJob.js — for work that can take minutes, such as asking a local
// AI model. Browsers and proxies drop a request that stays silent that long,
// so after 20 seconds the answer is 202 { job }, and the page asks again at
// GET <jobs path>/:id until the real answer comes. Jobs live in memory: after
// a restart the page is told to try again.

const crypto = require('crypto');

function longJobs({ who, waitMs = 20_000, keepMs = 30 * 60_000, busy = 'The AI is still working on your last request. Wait until it is done.' }) {
  const jobs = new Map();
  const answer = async (job, res) => {
    let timer;
    await Promise.race([job.done, new Promise((go) => { timer = setTimeout(go, waitMs); })]);
    clearTimeout(timer);
    if (!job.out) return res.status(202).json({ job: job.id });
    jobs.delete(job.id);
    return res.status(job.out.status).json(job.out.body);
  };
  return {
    /** Wraps a route handler. One job at a time for each person. */
    start: (handler) => async (req, res) => {
      const owner = who(req);
      for (const [id, j] of jobs) {
        if (Date.now() - j.at > keepMs || (j.out && j.owner === owner)) jobs.delete(id);
        else if (j.owner === owner) return res.status(409).json({ error: busy, code: 'AI_BUSY' });
      }
      const job = { id: crypto.randomUUID(), owner, at: Date.now(), out: null };
      const kept = { code: 200, status(c) { this.code = c; return this; }, json(body) { job.out = { status: this.code, body }; return this; } };
      job.done = Promise.resolve().then(() => handler(req, kept)).catch((err) => {
        console.error('[longJob]', err);
        job.out = { status: 500, body: { error: 'Something went wrong. Try again.' } };
      });
      jobs.set(job.id, job);
      return answer(job, res);
    },
    read: async (req, res) => {
      const job = jobs.get(req.params.id);
      if (!job || job.owner !== who(req)) return res.status(404).json({ error: 'This work was interrupted. Try again.' });
      return answer(job, res);
    },
  };
}

module.exports = { longJobs };
