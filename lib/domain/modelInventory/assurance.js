'use strict';
// lib/domain/modelInventory/assurance.js — answers for the lender's IT, legal
// and purchase teams, as a Word file. What Halvor does is stated as it is, also
// where the answer is no. What only the seller knows is left in yellow.

const { docx, el } = require('./docx');
const { day } = require('./pdfKit');

/** { company, seller, from, today, ai } — `ai` is whether an AI model is set up on this server. */
function assurance({ company, seller, from, today, ai }) {
  const qa = (rows) => el.table(['Question', 'Answer'], rows, [3, 6]);
  return docx({ footer: `Answers from ${seller} for ${company}, ${day(today)}.`, body: [
    el.title('Answers for your IT, legal and purchase teams'),
    el.soft(`Model risk readiness review for ${company}. From ${from}, ${seller}. ${day(today)}.`),
    el.text('These are the questions a lender usually asks before it signs. We say "no" where the answer is no.'),

    el.h1('What is not in place'),
    el.bullets([
      'There is no single sign-on with your company accounts. People sign in to Halvor with their own email address, password and code.',
      'Halvor does not encrypt single fields. It relies on the encryption of the database and its disks: [Name the host and what it encrypts].',
      'Security certificate, such as ISO 27001 or SOC 2: [None yet. Change this only if you hold one].',
      'Security test by an outside firm: [None yet. Change this only if you have a report].',
      `Other lenders that have used this review: [Say how many. If ${company} is the first, say so].`,
    ]),

    el.h1('What we receive and keep'),
    qa([
      ['Do you need customer data?', 'No. Please take out customer names, phone numbers, account numbers and model code before you send anything.'],
      ['What does Halvor hold?', 'Your list of models, the names and work emails of the people involved, notes from interviews, test results, our judgements and your replies.'],
      ['Do you store our documents?', 'Halvor keeps the name and the SHA-256 fingerprint of a document in the review, not the document. Our reviewer keeps the files you send at [Place].'],
      ['What if you check scores from a file?', 'The rows are used for the check and not kept. Only the results are. Send scores and outcomes without names or account numbers.'],
      ['Who owns it?', `${company} owns what it sends us, and the report once it is paid for.`],
    ]),

    el.h1('Where it is and who can see it'),
    qa([
      ['Where is the data?', '[Country, city and name of the host for the application, the database and the backups]'],
      ['Can it stay inside our network?', 'Halvor can also run on one Linux machine of yours with no connection to the internet. [Confirm the version and the date before you offer this]'],
      ['Which other companies handle it?', '[List each one: hosting, database, email, and what each one sees]'],
      ['Do you mix our data with that of other lenders?', 'Each lender has its own account, and every request is limited to that account. Lenders on the shared service use the same database. On your own machine there is only you.'],
      ['Who on your side can see it?', '[Names and roles]. People with full rights to the database can read it too: [Names and roles].'],
    ]),

    el.h1('Access and records'),
    qa([
      ['Is there a second step at sign-in?', 'Yes, each person can turn on a code from an authenticator app, and an Admin can make it a rule for the whole team. It needs no SMS and no internet. Each code works once. Ten recovery codes cover a lost phone. A browser that is already signed in stays so until that session ends, at most 30 days.'],
      ['How are rights set?', 'Four levels: Viewer, Editor, Approver and Admin. A new person joins with a code that works once and only for one email address.'],
      ['Can one person approve their own work?', 'You can switch on a rule that a second person must approve risk tiers and changes. The review report says whether a second person checked it.'],
      ['Is there a history?', 'Yes. Decisions, changes and exports are kept with the date and the sign-in. Each line holds the fingerprint of the line before it, so a later change shows. Someone with full control of the database could rebuild it, so keep the seal that is printed on each report.'],
      ['How are passwords kept?', 'As bcrypt hashes. The shortest password allowed is 8 characters. Repeated wrong passwords are blocked for up to 15 minutes, and repeated wrong codes for longer each time.'],
      ['Is the connection encrypted?', '[Yes, by HTTPS. Check the address you give the lender]'],
    ]),

    el.h1('AI'),
    qa([
      ['Do you send our data to an AI company?', 'Not from the model inventory or the review. The only AI there is an open model on the same server or the same private network.'],
      ['Is AI in use now?', ai ? 'A local model is set up on this server. It stays off for your account until an Admin switches it on, and it can be switched off at any time.' : 'No. No AI model is set up on this server.'],
      ['Does AI decide anything?', 'No. It can draft text or suggest a value with the quote it came from. A named person accepts or turns down each one. People make every judgement in the review.'],
      ['Do you train AI on our data?', 'Halvor does not train models.'],
    ]),

    el.h1('When something goes wrong'),
    qa([
      ['How will you tell us about a security incident?', 'By phone and email to your contact within [number] hours of finding it. [Name and phone number]'],
      ['Are there backups?', '[How often, how long they are kept, and when a restore was last tested]'],
      ['Who do we call?', '[Name, phone number and hours]'],
    ]),

    el.h1('When the work ends'),
    qa([
      ['Can we take everything with us?', 'Yes. One download holds the inventory in Excel, all reports, and every record as JSON files that other systems can read.'],
      ['Will you delete our data?', 'Yes, by [Date]. Halvor deletes only after that copy was made, counts again, and prints a record of what was deleted, by whom and when.'],
      ['What stays?', 'That one record of the deletion, and your sign-in accounts until you ask us to close them. Database backups run out after [number] days.'],
      ['And the files you were sent?', 'We delete them from [Place] on the same day and write that on the record of deletion.'],
    ]),

    el.h1('The contract'),
    qa([
      ['Will you sign our confidentiality agreement?', '[Yes, or name what you would need to change]'],
      ['May we, our auditor or the RBI look at your work?', '[Yes, with your terms]'],
      ['Do the RBI rules on outsourcing apply to this review?', `${company} decides that with its own legal team. We will give the documents and rights that you need for it. [Check with your lawyer]`],
      ['Company details', '[Registered name, address, company number, GST number, insurance]'],
    ]),
    el.soft(`${seller} fills in the parts in yellow and answers for all of it. The rest describes the software as it was on ${day(today)}.`),
  ] });
}

module.exports = { assurance };
