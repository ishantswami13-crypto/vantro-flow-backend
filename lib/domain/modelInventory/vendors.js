'use strict';
// lib/domain/modelInventory/vendors.js — the companies behind bought models:
// which models each one supplies, what we need from it, and what it has sent.
// The list of things to ask for is our own way of meeting the paragraphs.

const { docx, el } = require('./docx');
const { day } = require('./pdfKit');
const { RBI } = require('./catalog');

const ROLES = ['Vendor', 'Credit bureau', 'Lending partner', 'Cloud or AI provider'];
const STATUS = ['Not asked', 'Asked', 'Received', 'Refused'];
const WAIT_DAYS = 30;
// key, paragraph, short name on screen, question in the letter
const ITEMS = [
  ['company', '44', 'Who the company is', 'Who owns your company, since when has it sold this model, and which other lenders use it? Please send your last audited accounts.'],
  ['docs', '23, 45', 'How the model works', 'What is the model for, what goes into it, which method does it use, and what are its known limits? What must it not be used for?'],
  ['validation', '43', 'Latest independent validation', 'When was the model last validated by people who did not build it, and what did they find? Please send the report.'],
  ['results', '43', 'Results on customers like ours', 'How well does the model do on customers like ours? Please send the Gini, or the error rates, for each of the last twelve months.'],
  ['fairness', '49(3)', 'Tests for unequal treatment', 'How do you test that the model does not treat groups of customers unfairly, and what were the last results?'],
  ['changes', '46, 47', 'Notice before a change', 'How long before a change to the model will you tell us, and how can we test the new version first?'],
  ['audit', '45', 'Audit rights in the contract', 'Which clause of our contract lets us, and the supervisor, audit the model?'],
  ['continuity', '45', 'Keeping the service running', 'Which clause covers keeping the service running, such as after an outage or if your company closes? What is the plan, and when was it last tested?'],
  ['incidents', '45, 57', 'Word of an incident', 'If the model or its data goes wrong, or is attacked, within how many hours will you tell us, and which clause says so? We may have to tell a regulator within hours.'],
  ['exit', '45', 'A way out', 'If we stop using the model, how much notice is needed, and how do we get our data back?'],
  ['data', '53', 'What data it keeps', 'Which data about our customers do you keep, where, for how long, and who can see it? Do you train models on it?'],
  ['security', '44, 54(i)', 'Proof of security', 'How do you protect the model and our data from attack? Please send your latest certificate or report, such as ISO 27001, SOC 2 or a CERT-In audit, and say what it covers.'],
  ['others', '46, 47', 'Others it relies on', 'Which other companies, models and cloud services does this model depend on?'],
  ['stop', '56(ii)', 'How to stop it', 'Whom do we call to stop the model at any hour, and how fast does it stop?'],
].map(([key, paragraph, name, question]) => ({ key, paragraph, name, question }));

const low = (s) => String(s || '').trim().toLowerCase();
const isLive = (m) => m.status === 'Live' || m.status === 'Live with exception';
const known = (m) => m.kind !== 'Rule' && m.status !== 'Decommissioned' && low(m.vendor) && m.vendor !== 'Not public';
const { fedBy } = require('./logic');
/** The things that paragraph 45 wants in the contract, by their question. */
const IN_CONTRACT = ['docs', 'audit', 'continuity', 'exit'], YEAR_DAYS = 365;
const refusedOf = (v) => ITEMS.filter((i) => IN_CONTRACT.includes(i.key) && v.items?.[i.key]?.status === 'Refused').map((i) => i.name.charAt(0).toLowerCase() + i.name.slice(1));
/** What each company refused to give, by every way its name is written: Map lower-case text → names. */
const refusals = (records) => new Map(records.flatMap((r) => { const no = refusedOf(r); return no.length ? r.covers.map((c) => [c, no]) : []; }));
const RANK = { High: 0, Medium: 1, Low: 2 };

/** Name of the company behind each way a vendor is written: Map lower-case text → record name. */
const aliases = (records) => new Map(records.flatMap((r) => r.covers.map((c) => [c, r.name])));

/** Saved vendors and the vendors only named in the inventory, with their models and what to do next. */
function vendorList(records, models, settings, today) {
  const live = models.filter((m) => m.kind !== 'Rule' && isLive(m)).length;
  const rows = new Map(records.map((r) => [r.id, { ...r, key: r.id, models: [] }]));
  const by = new Map(records.flatMap((r) => r.covers.map((c) => [c, r.id])));
  for (const m of models.filter(known)) {
    const text = low(m.vendor), id = by.get(text) || text;
    if (!rows.has(id)) rows.set(id, { id: null, key: text, name: m.vendor.trim(), role: null, covers: [text], contact: null, note: null, items: {}, models: [] });
    rows.get(id).models.push({ id: m.id, name: m.name, model_ref: m.model_ref, tier: m.tier, status: m.status, live: isLive(m), contract: m.vendor_contract });
  }
  const say = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const inUse = models.filter((m) => m.kind !== 'Rule' && isLive(m));
  return [...rows.values()].map((v) => {
    // A model that takes this company's score as an input stops too when that score does.
    const mine = models.filter((m) => v.models.some((x) => x.id === m.id)), fed = fedBy(inUse, mine, [v.name, ...v.covers]).map((m) => ({ id: m.id, name: m.name, model_ref: m.model_ref, tier: m.tier }));
    const st = (k) => v.items[k]?.status || 'Not asked', liveN = v.models.filter((m) => m.live).length, share = live ? (liveN + fed.length) / live : 0;
    const waiting = ITEMS.filter((i) => st(i.key) === 'Asked' && v.items[i.key].on && (Date.parse(today) - Date.parse(v.items[i.key].on)) / 864e5 > WAIT_DAYS);
    const shut = ITEMS.filter((i) => ['docs', 'validation', 'results'].includes(i.key) && st(i.key) === 'Refused'), notAsked = ITEMS.filter((i) => st(i.key) === 'Not asked');
    const points = [];
    if (shut.length) points.push(`It will not send: ${shut.map((i) => i.name.toLowerCase()).join(', ')}. Test the model yourself, with back-testing or a second model (paragraph 43).`);
    if (waiting.length) points.push(`No answer for over ${WAIT_DAYS} days: ${waiting.map((i) => i.name.toLowerCase()).join(', ')}.`);
    const no = refusedOf(v), sure = v.models.filter((m) => m.live && m.contract === 'Yes').length;
    if (no.length) points.push(`It refused: ${no.join(', ')}. Paragraph 45 wants these in the contract.${sure ? ` The record says that the contract of ${say(sure, 'live model')} gives them, so read it again.` : ''} Write down what you do instead, such as using the model for less.`);
    const stale = liveN ? ITEMS.filter((i) => st(i.key) === 'Received' && v.items[i.key].on && (Date.parse(today) - Date.parse(v.items[i.key].on)) / 864e5 > YEAR_DAYS) : [];
    if (stale.length) points.push(`Answered more than a year ago: ${stale.map((i) => i.name.toLowerCase()).join(', ')}. Ask again.`);
    const gap = v.models.filter((m) => m.live && m.contract !== 'Yes').length;
    if (gap) points.push(`${say(gap, 'live model has', 'live models have')} a contract gap: documents, audit, continuity or exit.`);
    if (share > settings.limits.oneVendor + 1e-9) points.push(`${Math.round(share * 100)}% of your live models rely on it${fed.length ? `, ${say(fed.length, 'of them', 'of them')} through an input` : ''}. Your limit is ${Math.round(settings.limits.oneVendor * 100)}%.`);
    if (v.models.length && notAsked.length) points.push(notAsked.length === ITEMS.length ? 'Nothing was asked yet. Send the questions.' : `${say(notAsked.length, 'thing')} not asked yet.`);
    v.models.sort((a, b) => (RANK[a.tier] ?? 3) - (RANK[b.tier] ?? 3) || a.name.localeCompare(b.name));
    return { ...v, live: liveN, fed, share, received: ITEMS.filter((i) => st(i.key) === 'Received').length, points };
  }).sort((a, b) => b.live - a.live || b.models.length - a.models.length || a.name.localeCompare(b.name));
}

/** The letter for the vendor, with a space for each answer. Halvor sends nothing. */
function questionLetter({ company, vendor, today }) {
  const old = (x) => !!x.on && (Date.parse(today) - Date.parse(x.on)) / 864e5 > YEAR_DAYS, open = ITEMS.filter((i) => vendor.items[i.key]?.status !== 'Received' || old(vendor.items[i.key]));
  const ask = open.length ? open : ITEMS;
  return docx({ footer: `${company}. Questions for ${vendor.name}.`, body: [
    el.title(`Questions for ${vendor.name}`),
    el.soft(`From ${company}. ${day(today)}. Please answer by [Date].`),
    el.text(`We use the ${vendor.models.length === 1 ? 'model' : 'models'} below from you. The RBI's ${RBI.title}, dated ${day(RBI.date)}, asks lenders to answer for the results of every model they use, also when they bought it. To do that we need your help.`),
    el.h1('Your models that we use'),
    vendor.models.length ? el.table(['ID', 'Model', 'Status'], vendor.models.map((m) => [m.model_ref, m.name, m.status]), [1.2, 5, 2]) : el.text('[Names of the models]'),
    el.h1('Our questions'),
    el.text('If the answers differ from model to model, please answer for each one. If something does not exist, write "none". If you cannot share it, say so and tell us why. Please do not send any customer names, phone numbers or account numbers. Send your answers to [Name and contact of the person at our company].'),
    el.table(['No', 'Question', 'Your answer, or the name of the file'], ask.map((i, n) => [String(n + 1), i.question, '']), [0.5, 5, 4]),
    el.table(['Answered by', 'Role', 'Date'], [['[Name]', '[Role]', '[Date]']], [4, 3, 2]),
  ] });
}

module.exports = { ROLES, STATUS, ITEMS, aliases, refusals, vendorList, questionLetter, low };
