'use strict';
// lib/domain/modelInventory/reviewWord.js — the Word files of a full review, in
// the order they are used: the proposal, the list of what the lender must send,
// the interview questions, a progress note, a draft model risk policy, and the
// note that is signed when the report is handed over.

const { docx, el } = require('./docx');
const { day } = require('./pdfKit');
const { OTHER_RULES, RBI, FACTORS, TIERS, GAPS } = require('./catalog');
const { DOCS, PEOPLE, PEOPLE_NEEDED, TESTS, DAYS, workingDays, daysBetween } = require('./review');
const { QUESTIONS, STEPS } = require('./guide');

const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const GUIDE = `the RBI's ${RBI.title}, dated ${day(RBI.date)}`;

function requestLetter({ company, lead, started_on: start, due_on: due }) {
  return docx({ footer: `${company}. What we need for the model risk review.`, body: [
    el.title('What we need from you'),
    el.soft(`Model risk readiness review for ${company}. Led by ${lead}. Starts ${day(start)}, report by ${day(due)}.`),
    el.text(`We compare how you manage models with ${GUIDE}. To finish on time, please send what you have in the first three working days. A document that does not exist is useful to know too: write "none".`),
    el.h1('Documents'),
    el.table(['No', 'Document', 'Who will send it', 'Sent on'], DOCS.map((d, i) => [`D${i + 1}`, d.name, '[Name]', '[Date]']), [0.6, 5, 2, 1.4]),
    el.h1('People we would like to speak to'),
    el.text('About 45 minutes each. If one person holds two of these roles, one meeting is enough.'),
    el.table(['Role', 'Name', 'Good times'], PEOPLE.map((r) => [r, '[Name]', '[Times]']), [4, 3, 3]),
    el.h1('Models we will test'),
    el.text('We pick a small sample from your list of models, the riskiest first. For each one we check:'),
    el.bullets(TESTS.map((t) => `${t.ask}.`)),
    el.h1('Keeping your papers safe'),
    el.text('Take out customer names, phone numbers and account numbers before you send anything. We do not need them.'),
  ] });
}

function policyDraft({ company, settings: s, today }) {
  const m = s.months, forced = [s.alwaysHigh.decidesAndHarms && 'makes the decision itself and can refuse credit, set a wrong price or start recovery action', s.alwaysHigh.bigMoneyRegulated && 'affects a main portfolio, provisions or capital and is used directly for a regulated duty'].filter(Boolean);
  return docx({ footer: `${company}. Model risk policy. Draft of ${day(today)}, not approved.`, body: [
    el.title('Model risk policy'),
    el.soft(`${company}. Draft of ${day(today)}. Not approved by the Board.`),
    el.text('This draft was made in Halvor from your own settings. Fill in the parts marked in yellow, and have your legal and risk teams check it against the guidance before it goes to the Board. The numbers in brackets are the paragraphs of the guidance that each part answers.'),

    el.h1('1. What this policy is for (4, 8 to 10)'),
    el.text(`This policy sets how ${company} finds, approves, checks and retires the models it uses. It follows ${GUIDE}. It covers every model, whether we built it or bought it, including credit bureau scores, vendor scores, spreadsheets that decide something, and AI.`),

    el.h1('2. What counts as a model (7(3))'),
    el.text('A model takes data, applies a method that involves estimates or judgement, and gives a result that we use. A fixed rule with set limits is not a model. We write down for each entry which one it is and why. Rules that matter still get an owner and a yearly check. When in doubt, we treat it as a model.'),

    el.h1('3. Who does what (3, 6, 11 to 15, 43)'),
    el.table(['Who', 'Duty'], [
      ['The Board', 'Approves this policy, how much model risk we accept, and how tiers are set.'],
      ['[Name of the Board committee]', 'Approves the risk indicators. Looks at the tiers and at the validations of high-risk models at least once a year.'],
      ['[Name of the senior management committee]', 'Approves high-risk models, generative AI models and every exception before use.'],
      ['Model owner', 'Answers for the model and its results, also when a vendor built it. Keeps its record complete.'],
      ['Model developer', 'Builds and documents the model. Does not validate it.'],
      ['Model validation: [Name of the team]', 'Checks models. Does not build, own or use the models it checks.'],
      ['Internal audit', 'Checks that this policy is followed.'],
    ], [3, 6]),
    el.text('The first line owns and uses models, the second line sets the rules and validates, and the third line audits. They stay separate.'),

    el.h1('4. The list of models (20 to 23, 52)'),
    el.text('We keep one list of every model, live and retired. No model may be used unless it is on the list. Each entry has an owner, developer, validator, approver, risk tier, intended use, dates, links to other models and past findings. Retired models stay on the list for [number] years. Documents must let a new person understand the model and, for AI, repeat its results.'),

    el.h1('5. Risk tiers (17, 19)'),
    el.text(`Each model is scored from 1 to 3 on ${FACTORS.length} points in three groups. The total runs from 0 to 100.`),
    el.table(['Group', 'Points', 'Weight'], Object.keys(s.weights).map((g) => [g, FACTORS.filter((f) => f.group === g).map((f) => f.name).join(', '), pct(s.weights[g])]), [2, 6, 1.2]),
    ...(s.meanings ? [el.lead('What the points mean in our company:'), el.table(['Point', 'Meaning'], Object.entries(s.meanings), [3, 6.2])] : []),
    el.bullets([`High: ${s.cutoffs.High} or more.`, `Medium: ${s.cutoffs.Medium} to ${s.cutoffs.High - 1}.`, `Low: below ${s.cutoffs.Medium}.`, ...forced.map((f) => `Always High, whatever the total: a model that ${f}.`)]),
    el.text('A named person approves each tier or changes it, with a written reason. Tiers are reviewed at least once a year. The weights and cut-offs are our own choice, because the guidance gives none.'),

    el.h1('6. Validation (28, 30)'),
    el.text('Independent people validate each model before it goes live, after it goes live, after a big change, and then at set times:'),
    el.table(['Tier', 'Validate at least every', 'Check its results every', 'Test switching it off every'], TIERS.map((t) => [t, `${m[t].validate} months`, `${m[t].check} months`, `${m[t].switchOff} months`]), [2, 3, 3, 3]),
    el.text('A model may go live without a complete validation only as an exception. The senior committee approves it, sets extra controls and gives it an end date.'),

    el.h1('7. Findings (31, 32)'),
    el.text('Each finding gets a severity, an owner and a date. Results go to the right committee or its delegate within three months of the end of the validation. Only a named person may accept a risk instead of fixing it, with a reason.'),

    el.h1('8. Going live and watching results (35, 36)'),
    el.text('Risk, technology and security teams agree before a model goes live. After that we compare recent results with the sample the model was built on, at least as often as the table in part 6 says. A model outside its limits gets a finding. Models with an exception are watched more closely.'),

    el.h1('9. Changes (37 to 40)'),
    el.text('No change is made before it is approved. A big change needs a new validation. A big change is one that alters the method, the data used, the intended use or the result for many customers: [add your own measure]. We keep every version with its approval.'),

    el.h1('10. Fallback, switching off and retiring (41, 42, 50, 56)'),
    el.text('Each model has a named person who may switch it off, and a written fallback that has been tested. When a model fails or is retired, we tell everyone who depends on it.'),

    el.h1('11. Models we buy (43 to 47)'),
    el.bullets(['We answer for the results of a bought model as if it were ours.', 'Before we buy, we check the vendor, whether the model fits our customers, and our fallback.', 'Contracts give us documents, audit rights for us and the supervisor, notice of changes, a service that keeps running, and a way out.', 'If a vendor will not show how a model works, we test it another way: benchmarks, back-testing, stability checks or a second model.', `One vendor should supply no more than ${pct(s.limits.oneVendor)} of our live models.`]),

    el.h1('12. AI (48 to 59)'),
    el.bullets(['We name the type of each AI model and match the controls to its risk.', 'Each AI model has a stated level of explanation. It is higher where the model decides something important.', 'We test for unfair results between customer groups and fix what we find.', 'We test for made-up answers, drift, misuse, prompt injection and leaks, also under stress.', 'Models that change by themselves have tighter limits.', 'AI agents get the least access they need. Each action is recorded.', 'Trained people stay in charge and can overrule any result.']),

    el.text('The people who work with the results of an AI model are trained before they start and [once a year] after that: what it is for, what it must not be used for, how to tell that it is wrong, and whom to tell (58). We keep the date, the names and how we checked that they understood.'),

    el.h1('13. Customers (24, 55)'),
    el.text('We do not use models that harm customers. We tell customers when they deal with AI and what its limits are, and offer a person when they ask. Complaints about a model go through our grievance process.'),

    el.h1('14. How much model risk we accept (8 to 10)'),
    el.table(['Measure', 'Limit'], [['Live models with validation missing or overdue', pct(s.limits.overdueValidation)], ['Live models with an exception', pct(s.limits.exceptions)], ['Live models from one vendor', pct(s.limits.oneVendor)], ['Live models outside their performance limits', pct(s.limits.outside)], ['Live models with a serious or repeated incident in 12 months', pct(s.limits.incidents)], ['[Add your own measure]', '[Limit]']], [6, 2]),
    el.text('A limit that is passed goes to the Board committee with a plan.'),

    el.h1('15. Reporting and review'),
    el.text('The Board committee gets a report on models every [three] months: the list by tier, overdue checks, open findings, exceptions and limits passed. The Board reviews this policy at least once a year.'),
    el.h1('Approval'),
    el.table(['Approved by', 'Meeting', 'Date', 'Next review'], [['The Board of Directors', '[Number]', '[Date]', '[Date]']], [3, 2, 2, 2]),
    el.soft(`The guidance: ${RBI.title}, ${day(RBI.date)}, shortened to our own words. This draft is a starting point. It is not legal advice, and adopting it does not make a lender compliant. ${OTHER_RULES}`),
  ] });
}

function interviewGuide({ company, lead }) {
  const para = new Map(GAPS.map((g) => [g.key, g.paragraph]));
  return docx({ footer: `${company}. Questions for the interviews.`, body: [
    el.title('Questions for the interviews'),
    el.soft(`Model risk readiness review for ${company}. Led by ${lead}.`),
    el.bullets(['Ask what happened last time, not what the policy says.', 'After a claim, ask: "Can you show me?" What people say is not enough for "Met".', 'Write down the name of any document they mention, and ask for it the same day.', 'Read your notes back at the end. They go into the report next to the name.']),
    ...QUESTIONS.flatMap(({ role, questions }) => [
      el.h1(role), el.lead('Name: [Name]. Date: [Date].'),
      el.table(['Question', 'Paragraph', 'Notes'], questions.map((q) => [q.ask, [...new Set(q.about.map((k) => para.get(k)))].join('; '), '']), [4, 1.6, 4]),
    ]),
    el.soft(`The paragraph numbers are those of ${GUIDE}. The questions are ours.`),
  ] });
}

const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const NATIONAL_SAY = '26 January, 15 August and 2 October';

/** Where the work stands, for the lender's contact. It gives no results: those come in the checked report. */
function progressNote({ review: r, snapshot: s, progress: p, left, today }) {
  const off = r.days_off || [], due = new Map(p.steps.map((x) => [x.key, x.due_on])), closed = (part) => !left.some((l) => l.part === part);
  const asked = s.documents.filter((d) => d.status === 'Asked'), late = daysBetween(due.get('documents'), today, off);
  const met = new Set(s.people.map((x) => x.job.toLowerCase())), short = PEOPLE_NEEDED - s.people.length, roles = PEOPLE.filter((x) => !met.has(x.toLowerCase()));
  const silent = closed('requirements') ? s.requirements.filter((q) => s.plan.includes(q.key) && !q.response).length : 0;
  const where = r.started_on > today ? `Starts ${day(r.started_on)}` : `Working day ${p.day} of ${p.days}`;
  const tested = s.sample.filter((m) => TESTS.every((t) => m.results[t.key])).length;
  const DONE = {
    documents: `${s.documents.length - asked.length} of ${s.documents.length} documents settled`, people: `${many(s.people.length, 'person', 'people')} interviewed`, sample: `${many(tested, 'model')} tested`,
    requirements: `${s.counts.total - s.counts['Not judged']} of ${s.counts.total} requirements judged`, report: r.stage === 'Open' ? 'The report is written and sent for checking' : 'The report is written and being checked', check: 'A second person checks the report',
  };
  return docx({ footer: `${r.company}. Progress note, ${day(today)}.`, body: [
    el.title('Where the review stands'),
    el.soft(`Model risk readiness review for ${r.company}. Led by ${r.lead}. ${day(today)}. ${where}. Report by ${day(r.due_on)}.`),
    el.h1('What we need from you'),
    ...(asked.length || short > 0 || silent ? [] : [el.text('Nothing right now.')]),
    ...(asked.length ? [
      el.lead(`${many(asked.length, 'document')} ${late ? `${asked.length === 1 ? 'was' : 'were'} due by` : 'to send by'} ${day(due.get('documents'))}. If one does not exist, just say so.`),
      el.table(['No', 'Document', 'Who will send it', 'When'], asked.map((d) => [d.no, d.name, '[Name]', '[Date]']), [0.6, 5, 2, 1.4]),
      ...(late ? [el.text(`That is ${many(late, 'working day')} late. If the rest arrive today, expect the report by ${day(workingDays(r.due_on, late, off))} instead of ${day(r.due_on)}.`)] : []),
    ] : []),
    ...(short > 0 ? [
      el.lead(`At least ${many(short, 'more person', 'more people')} to meet ${due.get('people') < today ? 'as soon as you can' : `by ${day(due.get('people'))}`}, about 45 minutes each. Still to choose from:`),
      el.table(['Role', 'Name', 'Good times'], roles.map((x) => [x, '[Name]', '[Times]']), [4, 3, 3]),
    ] : []),
    ...(silent ? [el.text(`A reply to ${many(silent, 'point')}. They are in the Excel file we sent on [Date]. Please give an owner, a date and your view for each. Your reply is printed in the report next to the point.`)] : []),
    el.h1('What is done'),
    el.table(['Step', 'By', 'State'], p.steps.map((x) => [DONE[x.key], day(x.due_on), { Done: 'Done', Late: 'Late', 'To do': 'To do' }[x.state]]), [5.6, 2, 1.4]),
    ...(off.length ? [el.text(`Days we do not count: ${off.map(day).join(', ')}.`)] : []),
    el.soft('This note gives no results. They come in the report, once a second person has checked it.'),
  ] });
}

/** Signed when the report is handed over. It says only what the closed review can back up. */
function deliveryNote({ snapshot: s, final: f, seller, from, today, demo }) {
  const by = new Map(s.requirements.map((r) => [r.key, r])), plan = s.plan.map((k) => by.get(k)), first = plan.filter((r) => r.when === 'First'), c = s.counts;
  return docx({ footer: `${s.company}. Delivery of the model risk readiness review.${demo ? ' Made-up company.' : ''}`, body: [
    el.title('Delivery note'),
    el.soft(`${demo ? 'An example with a made-up company. ' : ''}Model risk readiness review for ${s.company}. From ${from}, ${seller}. ${day(today)}.`),
    el.h1('What you receive'),
    el.table(['Item', 'What it holds', 'Received'], [
      ['Report for the Board (PDF)', `Closed on ${day(f.on)}. ${c.total} requirements: ${c.Met} met, ${c['Partly met']} partly met, ${c['Not met']} not met, ${c['Not applicable']} not applicable. ${f.second ? `Checked by ${f.checkedBy}, who did not prepare it.` : `Closed by ${f.checkedBy}. No second person checked it.`}`, '[Yes or no]'],
      ['Plan, in the report', plan.length ? `${many(plan.length, 'point')} in order. ${plan.filter((r) => r.owner).length} with an owner, ${plan.filter((r) => r.due_on).length} with an agreed date.` : 'No point is open.', '[Yes or no]'],
      ['Tests of models, in the report', `${many(s.sample.length, 'model')}, ${TESTS.length} checks on each.`, '[Yes or no]'],
      ['List of models, in Halvor', `${many(s.inventory.entries, 'entry', 'entries')}, ${s.inventory.live} live, ${s.inventory.high} of them high risk.`, '[Yes or no]'],
      ['Draft model risk policy (Word)', 'For your legal and risk teams to edit. The Board has not approved it.', '[Yes or no]'],
      ['Slides for the Board (PowerPoint)', 'The result, the plan and what the Board must decide.', '[Yes or no]'],
      ['Meeting to go through the results', '[Date and who joined]', '[Yes or no]'],
    ], [3, 5.4, 1.4]),
    ...(first.length ? [
      el.h1('What to start with'),
      el.lead(`${first.length > 5 ? `The first 5 of ${first.length} points` : many(first.length, 'point')} for the next 30 days:`),
      el.table(['Action', 'Owner', 'By'], first.slice(0, 5).map((r) => [r.action, r.owner || '[Name]', r.due_on ? day(r.due_on) : '[Date]']), [5.6, 2.4, 1.6]),
    ] : []),
    el.h1('What signing means'),
    el.bullets([
      `${s.company} received the items marked "yes" on the date below. It does not mean that it agrees with every judgement.`,
      'If part of the fee is due on delivery, this is the date it counts from. [Invoice number and amount]',
      `The report cannot be changed after it was closed.${f.seal ? ` To check that, type line ${f.seal.line} and this code under Record check in Halvor: ${f.seal.hash}.` : ''}`,
      'The report shows how things stood on the day it was closed. It is not legal advice, and it does not make a lender compliant.',
    ]),
    el.h1('Your papers'),
    el.text('You can ask for one file with everything that is in Halvor, and then for its deletion, with a record of what was deleted. [Date for the copy and the deletion, or that you go on using Halvor]'),
    el.table(['For', 'Name and role', 'Signature', 'Date'], [[s.company, '[Name and role]', '', '[Date]'], [seller, from, '', '[Date]']], [3, 3, 3, 2]),
  ] });
}

const rupees = (n) => `₹${n.toLocaleString('en-IN')}`;
/** A proposal for the paid review. What Halvor cannot know stays in yellow for the sender to fill in. */
function proposal({ company, contact, from, seller, fee, start, off = [], today }) {
  const first = Math.ceil(fee / 2), due = workingDays(start, DAYS, off);
  return docx({ footer: `Proposal from ${seller} to ${company}, ${day(today)}.`, body: [
    el.title('Model risk readiness review'),
    el.soft(`A proposal for ${company}. ${contact ? `For ${contact}. ` : ''}From ${from}, ${seller}. ${day(today)}.`),
    el.text(`The question we will answer: how far is ${company} from ${GUIDE}, and what should be fixed first?`),
    el.table(['The review in short', ''], [['Length', `${DAYS} working days, Monday to Friday. Not counted: ${NATIONAL_SAY}${off.length ? `, and ${off.map(day).join(', ')}` : ''}. Any other public holiday is extra.`], ['Dates', `${day(start)} to ${day(due)}, if the documents arrive in the first three days`], ['Fee', `${rupees(fee)}, plus GST if it applies`], ['Payment', `${rupees(first)} on signing, ${rupees(fee - first)} when we deliver the report`]], [2, 6]),

    el.h1('What you get'),
    el.bullets([`A judgement on ${GAPS.length} requirements that we drew from the guidance: met, partly met, not met or not applicable. Each one names the paragraph and what the judgement rests on.`, 'A report for your Board as a PDF, with a conclusion in plain words.', 'A list of what to fix, in order, with the owner and date you agree for each point.', `Tests of a sample of your live models, the riskiest first. We run ${TESTS.length} checks on each.`, 'A list of your models with a risk tier for each, in Halvor.', 'A draft model risk policy in Word, ready for your legal and risk teams to edit.', 'A meeting to go through the results. [Agree the length and who joins]']),

    el.h1('How the days are used'),
    el.table(['By day', 'Date', 'What is done'], STEPS.map(([, at, name]) => [String(at), day(workingDays(start, at, off)), name]), [1, 2, 6]),
    el.text('If documents or people come later, the report date moves by the same number of days. We tell you on the day we see it.'),

    el.h1('What we need from you'),
    el.bullets(['One contact who can reach every team.', `The documents on our list of ${DOCS.length}. Where one does not exist, just say so.`, `About 45 minutes each with: ${PEOPLE.map((x) => x.toLowerCase()).join(', ')}. One person may hold two of these roles.`]),

    el.h1('How we judge'),
    el.text('What people tell us is never enough for "met". We need a document, a tested model or a record. You see each point and can reply before the report is final, and your reply is printed next to it. A second person checks the work before it is closed: [Name and background of the second person].'),

    el.h1('What this review is not'),
    el.bullets(['It is not legal advice, and it does not make you compliant. The RBI has not approved us or our method.', 'It is not a validation of your models. We check that validations exist and hold up on a sample.', 'It shows how things stood on the day of the report. Later changes are not covered.']),

    el.h1('Your papers'),
    el.bullets(['We need no customer names, phone numbers, account numbers or model code. Please take them out before you send anything.', 'Halvor records the name and fingerprint of each document, not the document itself.', 'When the work ends you get one file with everything that is in Halvor. We then delete it, and you get a record of what was deleted and when.', 'We keep the files you send at [Place] and delete them by [Date]. The record of deletion says so too.', 'We keep what we learn about you confidential. [Attach the confidentiality agreement]']),

    el.h1('About us'),
    el.text('[Who you are, who will do the work and what they have done before. Say how many of these reviews you have finished. If this is the first one, say so.]'),

    el.h1('Agreement'),
    el.text(`The report belongs to ${company} once it is paid for. ${seller} keeps its method and software. [Limit of liability, law and court: agree with your lawyer]`),
    el.table(['For', 'Name and role', 'Signature', 'Date'], [[company, '[Name and role]', '', '[Date]'], [seller, from, '', '[Date]']], [3, 3, 3, 2]),
  ] });
}

module.exports = { requestLetter, policyDraft, interviewGuide, progressNote, deliveryNote, proposal };
