'use strict';
// lib/domain/modelInventory/starter.js — models that digital lenders often use,
// so a first list takes minutes. Our own list, not the RBI's. Each one is added
// as "To confirm": the lender still decides if it is a model, and scores it.

// The type is set only where it can hardly be anything else. A loan score can be a scorecard or machine learning, so
// the lender says which. Without a type, a bot would be given the tests of a scorecard.
// key, area, name, what it does (goes in as the intended use), type, do customers deal with it directly
const LIST = [
  ['bureau', 'Credit', 'Credit bureau score', 'Ranks an applicant by past loans and repayments. A score that you buy counts too.', 'Statistical', 'Vendor'],
  ['application', 'Credit', 'Loan application score', 'Decides, or helps decide, who gets a loan.', null, 'In-house'],
  ['newcredit', 'Credit', 'Score for people new to credit', 'Ranks applicants who have no loan history, from other data.', null, null],
  ['limit', 'Credit', 'Loan amount or limit model', 'Sets how much a customer can borrow.', null, 'In-house'],
  ['pricing', 'Credit', 'Interest rate model', 'Sets the price of a loan from its risk.', null, 'In-house'],
  ['income', 'Credit', 'Income estimate', 'Works out income from bank statements, GST or other records.', null, null],
  ['partner', 'Credit', 'Score from a lending partner', 'Ranks applicants that a sourcing or co-lending partner sends to you.', null, 'Vendor'],
  ['facematch', 'Onboarding and fraud', 'Face match and liveness check', 'Compares a live photo with an identity document.', 'Vision or biometric', 'Vendor'],
  ['documents', 'Onboarding and fraud', 'Document reader', 'Reads identity papers, bank statements or salary slips.', null, 'Vendor'],
  ['fraud', 'Onboarding and fraud', 'Application fraud score', 'Flags applications that may be false.', null, 'Vendor'],
  ['device', 'Onboarding and fraud', 'Device or behaviour risk score', 'Judges risk from the phone, the location or how the form was filled in.', null, 'Vendor'],
  ['aml', 'Onboarding and fraud', 'Money laundering alerts', 'Flags customers or payments for a person to check.', null, null],
  ['policy', 'Credit', 'Credit policy rules', 'Fixed limits that accept, refuse or refer an application, such as age, income or past defaults.', null, 'In-house', null, 'Rule'],
  ['property', 'Security', 'Property value estimate', 'Works out what a house, flat or plot is worth.', null, null],
  ['gold', 'Security', 'Gold purity or value estimate', 'Works out how pure pledged gold is, or what it is worth.', null, null],
  ['margin', 'Security', 'Price fall and margin model', 'Decides how much to lend against security whose price moves, and when to ask for more.', null, 'In-house'],
  ['ltv', 'Security', 'Loan to value calculation', 'Divides the loan by the value of the security and stops at a fixed limit.', null, 'In-house', null, 'Rule'],
  ['auction', 'Collections', 'Recovery or auction value estimate', 'Estimates what comes back from a repossessed vehicle, pledged gold or a property.', null, null],
  ['priority', 'Collections', 'Collections priority score', 'Decides who is called first about a late payment.', null, 'In-house'],
  ['earlywarning', 'Collections', 'Early warning score', 'Flags customers who may soon miss a payment.', null, 'In-house'],
  ['voicebot', 'Collections', 'Voice bot for reminders', 'Calls customers about a payment.', 'Generative AI', 'Vendor', 'Yes'],
  ['chatbot', 'Customers', 'Customer chatbot', 'Answers questions from customers.', 'Generative AI', 'Vendor', 'Yes'],
  ['offers', 'Customers', 'Offer or top-up model', 'Chooses who is offered another loan.', null, 'In-house'],
  ['ecl', 'Finance and portfolio', 'Expected credit loss model', 'Works out how much to set aside for loans that may go bad.', 'Statistical', 'In-house'],
  ['stress', 'Finance and portfolio', 'Portfolio stress model', 'Estimates losses if times get worse.', 'Statistical', 'In-house'],
  ['liquidity', 'Finance and portfolio', 'Liquidity forecast', 'Forecasts the money that comes in and goes out, and the gap in each time band.', 'Statistical', 'In-house'],
  ['prepayment', 'Finance and portfolio', 'Prepayment and real maturity model', 'Estimates how early customers repay, and so how long loans really last.', 'Statistical', 'In-house'],
  ['ratechange', 'Finance and portfolio', 'Interest rate risk model', 'Works out what a change in interest rates does to income and value.', 'Statistical', 'In-house'],
  ['assistant', 'Finance and portfolio', 'AI assistant used by staff', 'Writes, sums up or searches for staff, such as a credit note.', 'Generative AI', 'Vendor'],
].map(([key, area, name, use, type, source, facing, kind]) => ({ key, area, name, use, type, source, facing: facing || null, kind: kind || null }));

module.exports = { LIST };
