#!/usr/bin/env node
'use strict';
// Writes the SYNTHETIC "Apex Industrial Supplies" Tally demo dataset.
// Apex is a fictional company; every name, number and date here is invented.
//
//   tally-connector/demo-apex-daybook.xml          TallyPrime-shaped Day Book
//                                                   (Sales with credit periods,
//                                                   Receipts against bills)
//   tally-connector/demo-apex-bills-receivable.xml TallyPrime-shaped Bills
//                                                   Receivable (bills unpaid on 31-Mar-2026)
//   bench/deep-core/datasets/apex-tally/            operations exports (stock,
//                                                   kit BOM, PO and SO outstanding)
//                                                   + a later PO export
//
// The XML follows the shapes the bridge already parses (tally-connector/
// sample-*.xml). Like those samples it is NOT checked against a real
// TallyPrime export. Run: node scripts/deep-core/tally-demo-data.js

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '../..');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const ymd = (iso) => iso.replace(/-/g, '');

// ---- Accounting (Tally) -------------------------------------------------
const OPENING = [
  // bill date, ref, party, pending, due
  ['10-Feb-2026', 'S/1988', 'Shakti Agro Equipment', 56200, '12-Mar-2026'],
  ['20-Mar-2026', 'S/2011', 'Rathod Engineering Works', 48250, '19-Apr-2026'],
];
// Sales: date, no, party, amount, credit days
const SALES = [
  ['2026-06-01', 'S/2390', 'Gujarat Hydraulic Systems', 210000, 30],
  ['2026-07-12', 'S/2401', 'Narmada Valves & Fittings Pvt Ltd', 685000, 30],
  ['2026-08-20', 'S/2433', 'Narmada Valves & Fittings Pvt Ltd', 540500, 45],
  ['2026-10-02', 'S/2470', 'Narmada Valves & Fittings Pvt Ltd', 510000, 30],
  ['2026-10-11', 'S/2450', 'Kaveri Pumps Ltd', 434900, 30],
  ['2026-10-23', 'S/2488', 'Gujarat Hydraulic Systems', 176500, 30],
  ['2026-11-15', 'S/2505', 'Om Precision Components', 177650, 30],
  ['2026-11-20', 'S/2512', 'Narmada Valves & Fittings Pvt Ltd', 615150, 30],
  ['2026-11-28', 'S/2520', 'Kaveri Pumps Ltd', 204900, 30],
];
// Receipts: date, no, party, amount, against bill
const RECEIPTS = [
  ['2026-07-03', 'R/611', 'Gujarat Hydraulic Systems', 210000, 'S/2390'],
  ['2026-10-30', 'R/655', 'Narmada Valves & Fittings Pvt Ltd', 100000, 'S/2433'],
  ['2026-11-06', 'R/662', 'Rathod Engineering Works', 48250, 'S/2011'],
];

function salesXml([date, no, party, amt, days], i) {
  return `  <TALLYMESSAGE vchtype="Sales">
   <VOUCHER REMOTEID="apex-s${i}" VCHTYPE="Sales" ACTION="Create">
    <DATE>${ymd(date)}</DATE>
    <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
    <VOUCHERNUMBER>${no}</VOUCHERNUMBER>
    <PARTYLEDGERNAME>${esc(party)}</PARTYLEDGERNAME>
    <ALLLEDGERENTRIES.LIST>
     <LEDGERNAME>${esc(party)}</LEDGERNAME>
     <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
     <AMOUNT>-${amt.toFixed(2)}</AMOUNT>
     <BILLALLOCATIONS.LIST>
      <NAME>${no}</NAME>
      <BILLCREDITPERIOD>${days} Days</BILLCREDITPERIOD>
      <BILLTYPE>New Ref</BILLTYPE>
      <AMOUNT>-${amt.toFixed(2)}</AMOUNT>
     </BILLALLOCATIONS.LIST>
    </ALLLEDGERENTRIES.LIST>
    <ALLLEDGERENTRIES.LIST>
     <LEDGERNAME>Sales @ 18%</LEDGERNAME>
     <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
     <AMOUNT>${(amt / 1.18).toFixed(2)}</AMOUNT>
    </ALLLEDGERENTRIES.LIST>
   </VOUCHER>
  </TALLYMESSAGE>`;
}
function receiptXml([date, no, party, amt, ref], i) {
  return `  <TALLYMESSAGE vchtype="Receipt">
   <VOUCHER REMOTEID="apex-r${i}" VCHTYPE="Receipt" ACTION="Create">
    <DATE>${ymd(date)}</DATE>
    <VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME>
    <VOUCHERNUMBER>${no}</VOUCHERNUMBER>
    <PARTYLEDGERNAME>${esc(party)}</PARTYLEDGERNAME>
    <LEDGERENTRIES.LIST>
     <LEDGERNAME>${esc(party)}</LEDGERNAME>
     <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
     <AMOUNT>${amt.toFixed(2)}</AMOUNT>
     <BILLALLOCATIONS.LIST>
      <NAME>${ref}</NAME>
      <BILLTYPE>Agst Ref</BILLTYPE>
      <AMOUNT>${amt.toFixed(2)}</AMOUNT>
     </BILLALLOCATIONS.LIST>
    </LEDGERENTRIES.LIST>
    <LEDGERENTRIES.LIST>
     <LEDGERNAME>HDFC Bank</LEDGERNAME>
     <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
     <AMOUNT>-${amt.toFixed(2)}</AMOUNT>
    </LEDGERENTRIES.LIST>
   </VOUCHER>
  </TALLYMESSAGE>`;
}

const daybook = `<ENVELOPE>
 <!-- SYNTHETIC. Apex Industrial Supplies Pvt Ltd is fictional. Shaped like a
      TallyPrime Day Book export with bill-wise details (same shape as
      sample-daybook-billwise.xml); not checked against a real TallyPrime export. -->
 <BODY><IMPORTDATA><REQUESTDATA>
${SALES.map(salesXml).join('\n')}
${RECEIPTS.map(receiptXml).join('\n')}
 </REQUESTDATA></IMPORTDATA></BODY>
</ENVELOPE>
`;
const bills = `<ENVELOPE>
 <!-- SYNTHETIC. Bills of the fictional Apex Industrial Supplies still unpaid on
      31-Mar-2026, shaped like sample-bills-receivable.xml. -->
${OPENING.map(([d, ref, party, amt, due]) => ` <BILLFIXED>
  <BILLDATE>${d}</BILLDATE>
  <BILLREF>${ref}</BILLREF>
  <BILLPARTY>${esc(party)}</BILLPARTY>
 </BILLFIXED>
 <BILLCL>-${amt.toFixed(2)}</BILLCL>
 <BILLDUE>${due}</BILLDUE>
 <BILLOVERDUE>0</BILLOVERDUE>`).join('\n')}
</ENVELOPE>
`;

// ---- Operations exports (CSV saved from Tally reports, headers as the
// business's staff named them) ---------------------------------------------
const stock = [
  'Item Code,Particulars,Unit,Closing Qty,Std Rate',
  'MTR-5HP,Motor 5HP 3-phase,nos,6,"24,900.00"',
  'VLV-50,Gate Valve 50mm,nos,180,"3,450.00"',
  'SEAL-M,Mechanical Seal 35mm,nos,40,850',
  'PMP-SET,Pump Set 5HP (assembled),set,0,"62,000.00"',
];
const bom = ['Kit Item,Component,Qty per Kit', 'PMP-SET,MTR-5HP,1', 'PMP-SET,VLV-50,2', 'PMP-SET,SEAL-M,1'];
const po = (eta) => [
  'PO No,Ln,Supplier,Item Code,Ordered,Received,Due on,Rate,Ccy',
  `PO/26-27/311,1,Shree Motors,MTR-5HP,40,0,${eta},"18,500.00",INR`,
  'PO/26-27/312,1,Valvex Industries,VLV-50,200,0,2026-12-12,"2,400.00",INR',
  'PO/26-27/313,1,Shree Motors,SEAL-M,60,20,2026-12-11,520,INR',
];
const so = [
  'SO No,Ln,Party,Item Code,Qty,Pending,Rate,Ccy,Due on',
  'SO/26-27/0419,1,Kaveri Pumps Ltd,MTR-5HP,10,10,"24,900.00",INR,2026-12-14',
  'SO/26-27/0418,1,Narmada Valves & Fittings Pvt Ltd,PMP-SET,12,12,"62,000.00",INR,2026-12-15',
  'SO/26-27/0421,1,Gujarat Hydraulic Systems,VLV-50,30,30,"3,450.00",INR,2026-12-16',
  'SO/26-27/0422,1,Shakti Agro Equipment,VLV-50,25,25,"2,300.00",INR,2026-12-18',
  'SO/26-27/0420,1,Om Precision Components,MTR-5HP,8,8,"24,900.00",INR,2026-12-23',
];
const manifest = {
  name: 'Apex Industrial Supplies Pvt Ltd (SYNTHETIC Tally demo)',
  note: 'Fictional company. Operations exports as saved from Tally reports; a later PO export moves PO/26-27/311 (Shree Motors, 40 motors) from 10 Dec to 19 Dec 2026.',
  asOfDay: '2026-12-08',
  snapshot: { of: '3-apex-po-outstanding.csv', day: '2026-12-09', file: 'later/3-apex-po-outstanding.csv' },
  baseCurrency: 'INR',
  answers: {
    'field:3-apex-po-outstanding.csv:expected_date': { decision: 'CONFIRM', reason: 'Due on is the date the supplier promised delivery' },
    'field:4-apex-so-outstanding.csv:promised_date': { decision: 'CONFIRM', reason: 'Due on is the date promised to the customer' },
  },
  assumptions: {
    expedite: { available: true, newDay: '2026-12-12', cost: 38000, note: 'ILLUSTRATIVE quote: Shree Motors ships the 40 motors by express road freight for 38,000' },
    altSource: { available: true, leadDays: 2, unitPremium: 2100, supplier: 'a Rajkot motor dealer', note: 'ILLUSTRATIVE: 2,100 per motor above the Shree Motors price' },
  },
};

function write(rel, text) {
  const p = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return rel;
}
if (require.main === module) {
  const ds = 'bench/deep-core/datasets/apex-tally';
  const out = [
    write('tally-connector/demo-apex-daybook.xml', daybook),
    write('tally-connector/demo-apex-bills-receivable.xml', bills),
    write(`${ds}/1-apex-stock-summary.csv`, `${stock.join('\n')}\n`),
    write(`${ds}/2-apex-kit-bom.csv`, `${bom.join('\n')}\n`),
    write(`${ds}/3-apex-po-outstanding.csv`, `${po('2026-12-10').join('\n')}\n`),
    write(`${ds}/later/3-apex-po-outstanding.csv`, `${po('2026-12-19').join('\n')}\n`),
    write(`${ds}/4-apex-so-outstanding.csv`, `${so.join('\n')}\n`),
    write(`${ds}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`),
  ];
  console.log(`SYNTHETIC dataset written:\n  ${out.join('\n  ')}`);
}
module.exports = { OPENING, SALES, RECEIPTS };
