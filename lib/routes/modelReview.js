'use strict';
// lib/routes/modelReview.js — the full readiness review. Mounted by modelInventory.js.
//
//   GET    /full-reviews                       every review, newest first
//   POST   /full-reviews                       start one
//   GET    /full-reviews/:id                   one review with all its parts and what is left to do
//   PATCH  /full-reviews/:id                   company, lead, due date, days off, conclusion
//   DELETE /full-reviews/:id                   only while it is not final
//   PUT    /full-reviews/:id/items/:kind/:key  a document, person, sampled model or judgement ("new" makes a key)
//   DELETE /full-reviews/:id/items/:kind/:key  take a line out
//   POST   /full-reviews/:id/documents/:key/file  the fingerprint of a received file; the file itself is not kept
//   POST   /full-reviews/:id/step              send for checking, send back, or close as final
//   POST   /full-reviews/:id/apply             copy a final review to the gap tracker
//   GET    /full-reviews/:id/points            the open points in Excel, for the lender to reply
//   POST   /full-reviews/:id/replies[?apply=1] read that file back; saves only with apply=1
//   GET    /full-reviews/:id/slides            PowerPoint slides for the Board meeting
//   GET    /full-reviews/:id/(report|request|policy|interviews|progress)  one PDF, then Word files
//   POST   /full-reviews/:id/delivery          the note to sign with a final report; off unless FEATURE_REVIEW_PROPOSAL_ENABLED
//   POST   /full-reviews/proposal              a proposal in Word; nothing is kept. Off unless FEATURE_REVIEW_PROPOSAL_ENABLED
//   POST   /full-reviews/assurance             answers for the lender's IT and legal teams, in the same way

const crypto = require('crypto');
const multer = require('multer');
const V = require('../domain/modelInventory/validate');
const R = require('../domain/modelInventory/review');
const C = require('../domain/modelInventory/catalog');
const logic = require('../domain/modelInventory/logic');
const { reviewReport } = require('../domain/modelInventory/reviewReport');
const { requestLetter, policyDraft, interviewGuide, progressNote, deliveryNote, proposal } = require('../domain/modelInventory/reviewWord');
const { pointsWorkbook, readReplies } = require('../domain/modelInventory/reviewReplies');
const { reviewSlides } = require('../domain/modelInventory/reviewSlides');
const { assurance } = require('../domain/modelInventory/assurance');
const AI = require('../domain/modelInventory/localAi');
const Guide = require('../domain/modelInventory/guide');
const { fileType } = require('../domain/modelInventory/proof');
const { gapLines, gapChanges } = require('./modelTeam');
const { isEnabled } = require('../featureFlags');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const EXCEL = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SLIDES = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const COLS = `id, company, lead, to_char(started_on, 'YYYY-MM-DD') AS started_on, to_char(due_on, 'YYYY-MM-DD') AS due_on, days_off, conclusion, stage, sent_email, sent_back, created_at`;
const MAX_LINES = 200;

const loadItems = async (db, id) => (await db.query(`SELECT kind, item_key, body FROM mi_review_items WHERE review_id = $1 ORDER BY kind, item_key`, [id])).rows;
const putItem = (db, userId, reviewId, kind, key, body, email) => db.query(
  `INSERT INTO mi_review_items (review_id, user_id, kind, item_key, body, account_email) VALUES ($1, $2, $3, $4, $5, $6)
   ON CONFLICT (review_id, kind, item_key) DO UPDATE SET body = EXCLUDED.body, account_email = EXCLUDED.account_email, updated_at = NOW()`, [reviewId, userId, kind, key, JSON.stringify(body), email]);
const shownBy = (evidence) => new Set(evidence.rows.filter((r) => r.state === 'Shown').map((r) => r.key));
/** The last final review closed before this one. */
const earlierThan = async (db, userId, reviewId) => (await db.query(
  `SELECT f.snapshot FROM mi_review_finals f WHERE f.user_id = $1 AND f.review_id <> $2 AND f.created_at < COALESCE((SELECT x.created_at FROM mi_review_finals x WHERE x.review_id = $2), NOW()) ORDER BY f.created_at DESC LIMIT 1`, [userId, reviewId])).rows[0]?.snapshot || null;

function addReviewRoutes(router, { pool, uid, email, safely, tx, event, hand, position, Refused }) {
  const taker = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
  const upload = { single: (field) => (req, res, next) => taker.single(field)(req, res, (err) => (err instanceof multer.MulterError ? res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 20 MB.' : 'Send one file.' }) : next(err))) };
  const need = (r) => { if (r.error) throw new Refused(400, r.error, r.field ? { field: r.field } : undefined); return r.value; };
  const text = (b, key, label, max, o) => need({ ...V.text(b?.[key], label, max, o), field: key });
  const date = (v, label, field) => V.isoDate(v) || need({ error: `${label} must be a date.`, field });

  const file = (res, buf, type, name) => { res.set({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name}"` }); res.send(buf); };
  const find = async (db, userId, id, lock = false) => {
    const r = UUID.test(id) && (await db.query(`SELECT ${COLS} FROM mi_reviews WHERE id = $1 AND user_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, userId])).rows[0];
    if (!r) throw new Refused(404, 'Review not found.');
    return r;
  };
  const openOnly = (r) => { if (r.stage !== 'Open') throw new Refused(409, r.stage === 'Final' ? 'This review is final, so it cannot be changed.' : 'This review is being checked. Send it back first to change it.', { code: 'REVIEW_LOCKED' }); };
  const finalOf = async (db, reviewId) => {
    const f = (await db.query(`SELECT f.*, r.sent_email, to_char(f.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS on, l.seq::int AS line, l.hash FROM mi_review_finals f JOIN mi_reviews r ON r.id = f.review_id LEFT JOIN mi_ledger l ON l.user_id = f.user_id AND l.line_table = 'mi_review_finals' AND l.line_id = f.id::text WHERE f.review_id = $1`, [reviewId])).rows[0];
    return f ? { snapshot: f.snapshot, checkedBy: f.checked_by, second: !!f.account_email && !!f.sent_email && f.account_email !== f.sent_email, on: f.on, seal: f.line ? { line: f.line, hash: f.hash } : null } : null;
  };

  const detail = async (req, id) => {
    const userId = uid(req), review = await find(pool, userId, id), done = review.stage === 'Final' ? await finalOf(pool, id) : null;
    const lists = { ratings: R.RATINGS, basis: R.BASIS, when: R.WHEN.map((k) => ({ key: k, say: R.WHEN_SAY[k] })), docStatus: R.DOC_STATUS, testResult: R.TEST_RESULT, tests: R.TESTS, roles: R.PEOPLE, docGaps: Object.fromEntries(R.DOCS.map((d) => [d.key, d.gaps])), guide: Guide.GUIDE, questions: Guide.QUESTIONS };
    const base = { review: { ...review, mine: !!review.sent_email && review.sent_email === email(req) }, access: req.mi.access, proposal: isEnabled('review_proposal_enabled'), lists, today: logic.todayIST() };
    if (done) { const { snapshot, ...final } = done; return { ...base, final, snapshot, left: [], models: [], suggested: [], items: {} }; }
    const [items, pos, earlier] = await Promise.all([loadItems(pool, id), position(req), earlierThan(pool, userId, id)]);
    const live = pos.models.filter((m) => m.kind !== 'Rule' && logic.isLive(m));
    const left = R.left({ review, items, models: pos.models, shown: shownBy(pos.evidence) });
    return {
      ...base, final: null, progress: Guide.plan({ review, left, today: base.today }), left, snapshot: R.compose({ review, items, models: pos.models, evidence: pos.evidence, earlier, today: pos.today }), shown: [...shownBy(pos.evidence)],
      models: live.map((m) => ({ id: m.id, name: m.name, model_ref: m.model_ref, tier: m.tier })), suggested: R.suggestSample(pos.models),
    };
  };

  router.get('/full-reviews', safely(async (req, res) => {
    const userId = uid(req);
    const [r, who] = await Promise.all([
      pool.query(`SELECT r.id, r.company, r.lead, r.stage, to_char(r.started_on, 'YYYY-MM-DD') AS started_on, to_char(r.due_on, 'YYYY-MM-DD') AS due_on, f.snapshot->'counts' AS counts,
          (SELECT count(*)::int FROM mi_review_items i WHERE i.review_id = r.id AND i.kind = 'requirement') AS judged
        FROM mi_reviews r LEFT JOIN mi_review_finals f ON f.review_id = r.id WHERE r.user_id = $1 ORDER BY r.created_at DESC LIMIT 100`, [userId]),
      pool.query(`SELECT business_name FROM users WHERE id = $1`, [userId]),
    ]);
    const today = logic.todayIST();
    res.json({ reviews: r.rows, total: C.GAPS.length, company: who.rows[0]?.business_name || '', today, due: R.workingDays(today, R.DAYS), days: R.DAYS, access: req.mi.access, proposal: isEnabled('review_proposal_enabled') });
  }));

  router.post('/full-reviews', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, company = text(b, 'company', 'The company', 300, { required: true }), lead = text(b, 'lead', 'Who leads the review', 200, { required: true });
    const start = date(b.started_on || logic.todayIST(), 'The start', 'started_on'), off = need(R.daysOff(b.days_off)), due = date(b.due_on || R.workingDays(start, R.DAYS, off), 'The report date', 'due_on');
    if (due < start) throw new Refused(400, 'The report date is before the start.', { field: 'due_on' });
    const id = await tx(async (db) => {
      const r = await db.query(`INSERT INTO mi_reviews (user_id, company, lead, started_on, due_on, days_off) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [userId, company, lead, start, due, JSON.stringify(off)]);
      await event(db, userId, req, 'review', null, { did: 'started', review_id: r.rows[0].id, company, lead });
      return r.rows[0].id;
    });
    res.status(201).json(await detail(req, id));
  }));

  router.post('/full-reviews/proposal', safely(async (req, res) => {
    if (!isEnabled('review_proposal_enabled')) throw new Refused(404, 'Not found');
    const b = req.body || {}, today = logic.todayIST(), need1 = (k, l) => text(b, k, l, 300, { required: true });
    const v = { company: need1('company', 'The lender'), contact: text(b, 'contact', 'The contact', 300), seller: need1('seller', 'Your company'), from: need1('from', 'Your name'), start: date(b.start || today, 'The start', 'start'), off: need(R.daysOff(b.days_off)) };
    const fee = Number(String(b.fee ?? '').replace(/[₹,\s]/g, '') || NaN);
    if (!Number.isInteger(fee) || fee < 1 || fee > 1e9) throw new Refused(400, 'Give the fee in whole rupees.', { field: 'fee' });
    file(res, proposal({ ...v, fee, today }), WORD, 'readiness-review-proposal.docx');
  }));

  router.post('/full-reviews/assurance', safely(async (req, res) => {
    if (!isEnabled('review_proposal_enabled')) throw new Refused(404, 'Not found');
    const need1 = (k, l) => text(req.body || {}, k, l, 300, { required: true });
    file(res, assurance({ company: need1('company', 'The lender'), seller: need1('seller', 'Your company'), from: need1('from', 'Your name'), today: logic.todayIST(), ai: AI.config().available }), WORD, 'answers-for-it-and-legal.docx');
  }));

  router.get('/full-reviews/:id', safely(async (req, res) => { res.json(await detail(req, req.params.id)); }));

  router.patch('/full-reviews/:id', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {};
    await tx(async (db) => {
      const r = await find(db, userId, req.params.id, true);
      openOnly(r);
      const off = b.days_off === undefined ? r.days_off : need(R.daysOff(b.days_off));
      const v = {
        company: b.company === undefined ? r.company : text(b, 'company', 'The company', 300, { required: true }), lead: b.lead === undefined ? r.lead : text(b, 'lead', 'Who leads the review', 200, { required: true }),
        due_on: b.due_on === undefined ? R.movedDue(r, off) : date(b.due_on, 'The report date', 'due_on'), conclusion: b.conclusion === undefined ? r.conclusion : text(b, 'conclusion', 'The conclusion', 4000, { long: true }),
      };
      if (v.due_on < r.started_on) throw new Refused(400, 'The report date is before the start.', { field: 'due_on' });
      await db.query(`UPDATE mi_reviews SET company = $3, lead = $4, due_on = $5, conclusion = $6, days_off = $7 WHERE id = $1 AND user_id = $2`, [r.id, userId, v.company, v.lead, v.due_on, v.conclusion, JSON.stringify(off)]);
    });
    res.json(await detail(req, req.params.id));
  }));

  router.delete('/full-reviews/:id', safely(async (req, res) => {
    const userId = uid(req);
    await tx(async (db) => {
      const r = await find(db, userId, req.params.id, true);
      openOnly(r);
      await event(db, userId, req, 'review', null, { did: 'deleted', review_id: r.id, company: r.company });
      await db.query(`DELETE FROM mi_reviews WHERE id = $1 AND user_id = $2`, [r.id, userId]);
    });
    res.json({ success: true });
  }));

  const keyOf = (kind, key) => {
    if (!R.KINDS.includes(kind)) throw new Refused(404, 'Not found');
    const own = kind === 'document' || kind === 'person';
    if (key === 'new' && own) return crypto.randomUUID();
    if (kind === 'requirement' ? C.GAPS.some((g) => g.key === key) : UUID.test(key) || (kind === 'document' && R.DOCS.some((d) => d.key === key))) return key.toLowerCase();
    throw new Refused(404, 'Not found');
  };

  router.put('/full-reviews/:id/items/:kind/:key', safely(async (req, res) => {
    const userId = uid(req), { kind } = req.params, key = keyOf(kind, req.params.key);
    const pos = kind === 'requirement' ? await position(req) : null;
    await tx(async (db) => {
      const r = await find(db, userId, req.params.id, true);
      openOnly(r);
      const items = await loadItems(db, r.id), by = R.grouped(items);
      if (!by[kind].has(key) && by[kind].size >= MAX_LINES) throw new Refused(400, `A review holds up to ${MAX_LINES} of these.`);
      if (kind === 'sample') {
        const m = (await db.query(`SELECT kind FROM mi_models WHERE id = $1 AND user_id = $2`, [key, userId])).rows[0];
        if (!m) throw new Refused(404, 'Model not found.');
        if (m.kind === 'Rule') throw new Refused(400, 'This is a fixed rule, not a model.');
      }
      const v = need(R.item(kind, key, req.body || {}, {
        documents: by.document, shown: pos ? shownBy(pos.evidence) : new Set(), sampled: [...by.sample.values()].some((s) => R.TESTS.every((t) => s.results[t.key])),
        file: kind === 'document' && req.body?.status === 'Received' ? by.document.get(key)?.file : null,
      }));
      await putItem(db, userId, r.id, kind, key, v, email(req));
    });
    res.json(await detail(req, req.params.id));
  }));

  router.delete('/full-reviews/:id/items/:kind/:key', safely(async (req, res) => {
    const userId = uid(req), { kind } = req.params, key = keyOf(kind, req.params.key);
    await tx(async (db) => {
      const r = await find(db, userId, req.params.id, true);
      openOnly(r);
      await db.query(`DELETE FROM mi_review_items WHERE review_id = $1 AND kind = $2 AND item_key = $3`, [r.id, kind, key]);
    });
    res.json(await detail(req, req.params.id));
  }));

  router.post('/full-reviews/:id/documents/:key/file', upload.single('file'), safely(async (req, res) => {
    const userId = uid(req), key = keyOf('document', req.params.key);
    if (!req.file) throw new Refused(400, 'Choose a file.');
    const name = V.text(Buffer.from(req.file.originalname || 'document', 'latin1').toString('utf8'), 'File name', 200).value || 'document';
    const type = fileType(name, req.file.buffer);
    if (type.error) throw new Refused(400, type.error, { field: 'file' });
    await tx(async (db) => {
      const r = await find(db, userId, req.params.id, true);
      openOnly(r);
      const was = R.grouped(await loadItems(db, r.id)).document.get(key), known = R.DOCS.find((d) => d.key === key);
      if (!was && !known) throw new Refused(404, 'Document not found.');
      await putItem(db, userId, r.id, 'document', key, { name: known ? known.name : was.name, note: was?.note || null, status: 'Received', on: (was?.status === 'Received' && was.on) || logic.todayIST(), file: { name, sha256: crypto.createHash('sha256').update(req.file.buffer).digest('hex') } }, email(req));
    });
    res.json(await detail(req, req.params.id));
  }));

  router.post('/full-reviews/:id/step', safely(async (req, res) => {
    const userId = uid(req), b = req.body || {}, me = email(req), pos = b.to === 'back' ? null : await position(req);
    await tx(async (db) => {
      await db.query('SELECT mi_ledger_lock($1)', [userId]);
      const r = await find(db, userId, req.params.id, true);
      const wants = { send: 'Open', back: 'Checking', final: 'Checking' }[b.to];
      if (!wants) throw new Refused(400, 'Choose to send it for checking, send it back or close it.');
      if (r.stage !== wants) throw new Refused(409, 'Someone else moved this review on. Load the page again.', { code: 'STATE_CHANGED' });
      const items = pos ? await loadItems(db, r.id) : [];
      const todo = pos ? R.left({ review: r, items, models: pos.models, shown: shownBy(pos.evidence) }) : [];
      if (todo.length) throw new Refused(400, `Not ready yet. ${todo[0].text}`, { left: todo });
      if (b.to === 'send') await db.query(`UPDATE mi_reviews SET stage = 'Checking', sent_email = $3, sent_back = NULL WHERE id = $1 AND user_id = $2`, [r.id, userId, me]);
      if (b.to === 'back') await db.query(`UPDATE mi_reviews SET stage = 'Open', sent_email = NULL, sent_back = $3 WHERE id = $1 AND user_id = $2`, [r.id, userId, text(b, 'note', 'What to change', 2000, { required: true, long: true })]);
      if (b.to === 'final') {
        const by = text(b, 'checked_by', 'Your name', 200, { required: true });
        if (by.toLowerCase() === r.lead.toLowerCase() && me !== r.sent_email) throw new Refused(400, 'The person who led the review cannot also check it.', { field: 'checked_by' });
        const snapshot = R.compose({ review: r, items, models: pos.models, evidence: pos.evidence, earlier: await earlierThan(db, userId, r.id), today: pos.today });
        await db.query(`INSERT INTO mi_review_finals (review_id, user_id, snapshot, checked_by, account_email) VALUES ($1, $2, $3, $4, $5)`, [r.id, userId, JSON.stringify(snapshot), by, me]);
        await db.query(`UPDATE mi_reviews SET stage = 'Final' WHERE id = $1 AND user_id = $2`, [r.id, userId]);
      }
      await event(db, userId, req, 'review', null, { did: { send: 'sent for checking', back: 'sent back', final: 'closed as final' }[b.to], review_id: r.id, company: r.company });
    });
    res.json(await detail(req, req.params.id));
  }));

  router.post('/full-reviews/:id/apply', safely(async (req, res) => {
    const userId = uid(req);
    const lines = await tx(async (db) => {
      const r = await find(db, userId, req.params.id), f = await finalOf(db, r.id);
      if (!f) throw new Refused(409, 'Close the review as final first.');
      const before = await gapLines(db, userId);
      let n = 0;
      for (const g of R.toGaps(f.snapshot)) {
        // Only fills what is empty, and moves the status only where nobody has worked yet.
        const x = await db.query(`INSERT INTO mi_gaps (user_id, gap_key, status, owner, due_on, missing, evidence) VALUES ($1, $2, $3, $4, $5, $6, $7)
          ON CONFLICT (user_id, gap_key) DO UPDATE SET status = CASE WHEN mi_gaps.status = 'Not started' THEN EXCLUDED.status ELSE mi_gaps.status END, owner = COALESCE(mi_gaps.owner, EXCLUDED.owner), due_on = COALESCE(mi_gaps.due_on, EXCLUDED.due_on),
            missing = COALESCE(mi_gaps.missing, EXCLUDED.missing), evidence = COALESCE(mi_gaps.evidence, EXCLUDED.evidence), updated_at = NOW()
          WHERE (mi_gaps.status = 'Not started' AND EXCLUDED.status <> 'Not started') OR (mi_gaps.owner IS NULL AND EXCLUDED.owner IS NOT NULL) OR (mi_gaps.due_on IS NULL AND EXCLUDED.due_on IS NOT NULL)
            OR (mi_gaps.missing IS NULL AND EXCLUDED.missing IS NOT NULL) OR (mi_gaps.evidence IS NULL AND EXCLUDED.evidence IS NOT NULL)`, [userId, g.key, g.status, g.owner, g.due_on, g.missing, g.evidence]);
        n += x.rowCount;
      }
      await event(db, userId, req, 'review', null, { did: 'copied to the gap tracker', review_id: r.id, lines: n, changes: gapChanges(before, await gapLines(db, userId)) });
      return n;
    });
    res.json({ changed: lines });
  }));

  /** What was saved when it was closed, or the draft as it stands now. */
  const composed = async (db, req, review) => {
    const f = await finalOf(db, review.id);
    if (f) return { final: f, snapshot: f.snapshot };
    const pos = await position(req);
    return { final: null, snapshot: R.compose({ review, items: await loadItems(db, review.id), models: pos.models, evidence: pos.evidence, earlier: await earlierThan(db, uid(req), review.id), today: pos.today }) };
  };

  router.get('/full-reviews/:id/points', safely(async (req, res) => {
    const review = await find(pool, uid(req), req.params.id), { snapshot } = await composed(pool, req, review);
    if (!snapshot.plan.length) throw new Refused(409, 'There is no point to reply to yet. Judge the requirements first.');
    file(res, pointsWorkbook({ snapshot, id: review.id }), EXCEL, 'points-for-your-reply.xlsx');
  }));

  // Two steps with the same file, as in the import of models: first what would change, then ?apply=1.
  router.post('/full-reviews/:id/replies', upload.single('file'), safely(async (req, res) => {
    if (!req.file) throw new Refused(400, 'Choose a file.');
    const userId = uid(req), apply = req.query.apply === '1';
    const out = await tx(async (db) => {
      const review = await find(db, userId, req.params.id, true);
      openOnly(review);
      const read = await readReplies(req.file.buffer, { ...(await composed(db, req, review)), id: review.id, today: logic.todayIST() });
      if (read.error) throw new Refused(400, read.error);
      const fingerprint = crypto.createHash('sha256').update(req.file.buffer).update(JSON.stringify(read)).digest('hex');
      if (!apply) return { ...read, fingerprint };
      if (req.body?.fingerprint !== fingerprint) throw new Refused(409, 'The review or the file changed since the preview. Check it again.', { code: 'PREVIEW_STALE' });
      const now = R.grouped(await loadItems(db, review.id)).requirement;
      for (const c of read.changes) await putItem(db, userId, review.id, 'requirement', c.key, { ...now.get(c.key), ...c.set }, email(req));
      if (read.changes.length) await event(db, userId, req, 'review', null, { did: 'read replies from the lender', review_id: review.id, points: read.changes.length });
      return null;
    });
    res.json(out || await detail(req, req.params.id));
  }));

  router.get('/full-reviews/:id/slides', safely(async (req, res) => {
    const { snapshot, final } = await composed(pool, req, await find(pool, uid(req), req.params.id));
    await hand(req, res, { kind: 'file_made', what: 'Slides of the review', file: `readiness-review-slides-${snapshot.on}${final ? '' : '-draft'}.pptx`, type: SLIDES, bytes: reviewSlides({ snapshot, final, demo: !!req.mi.demo }) });
  }));

  const reviewFiles = async (req, id) => {
    const { snapshot, final } = await composed(pool, req, await find(pool, uid(req), id));
    return { snapshot, final, report: await reviewReport({ snapshot, final, demo: !!req.mi.demo }) };
  };
  router.get('/full-reviews/:id/report', safely(async (req, res) => {
    const { snapshot, final: f, report } = await reviewFiles(req, req.params.id);
    await hand(req, res, { kind: 'file_made', what: 'Report of the review', file: `readiness-review-${snapshot.on}${f ? '' : '-draft'}.pdf`, type: 'application/pdf', bytes: report });
  }));
  router.get('/full-reviews/:id/request', safely(async (req, res) => { file(res, requestLetter(await find(pool, uid(req), req.params.id)), WORD, 'what-we-need-from-you.docx'); }));
  router.get('/full-reviews/:id/interviews', safely(async (req, res) => { file(res, interviewGuide(await find(pool, uid(req), req.params.id)), WORD, 'interview-questions.docx'); }));
  router.get('/full-reviews/:id/progress', safely(async (req, res) => {
    const review = await find(pool, uid(req), req.params.id);
    if (review.stage === 'Final') throw new Refused(409, 'This review is final, so there is no progress to report.');
    const d = await detail(req, review.id);
    file(res, progressNote(d), WORD, `progress-note-${d.today}.docx`);
  }));
  router.post('/full-reviews/:id/delivery', safely(async (req, res) => {
    if (!isEnabled('review_proposal_enabled')) throw new Refused(404, 'Not found');
    const f = await finalOf(pool, (await find(pool, uid(req), req.params.id)).id);
    if (!f) throw new Refused(409, 'Close the review as final first.');
    const need1 = (k, l) => text(req.body || {}, k, l, 300, { required: true });
    file(res, deliveryNote({ snapshot: f.snapshot, final: f, seller: need1('seller', 'Your company'), from: need1('from', 'Your name'), today: logic.todayIST(), demo: !!req.mi.demo }), WORD, 'delivery-note.docx');
  }));
  router.get('/full-reviews/:id/policy', safely(async (req, res) => {
    const r = await find(pool, uid(req), req.params.id), { settings, today } = await position(req);
    file(res, policyDraft({ company: r.company, settings, today }), WORD, 'model-risk-policy-draft.docx');
  }));
  return { reviewFiles };
}

module.exports = { addReviewRoutes, putItem };
