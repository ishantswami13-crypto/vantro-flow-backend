// Robustness probe for the Apex Tally demo exports (SYNTHETIC): the same
// four files with Tally-style variations. The probe steward CONFIRMS every
// proposal (worst case: a person who clicks yes), so a wrong role that is
// confirmed shows up here. Run: node bench/deep-core/tally-variants.js
const fs=require('fs'),path=require('path');
const ROOT=require('path').join(__dirname,'../..');
const { readLedgerFile } = require(ROOT+'/lib/domain/decisions/ledgerImport');
const { run } = require(ROOT+'/lib/domain/semantics/pipeline');
const DS=ROOT+'/bench/deep-core/datasets/apex-tally';
const man=JSON.parse(fs.readFileSync(DS+'/manifest.json'));
const raw=(f)=>fs.readFileSync(path.join(DS,f),'utf8');
const files=['1-apex-stock-summary.csv','2-apex-kit-bom.csv','3-apex-po-outstanding.csv','4-apex-so-outstanding.csv'];
const later='later/3-apex-po-outstanding.csv';
const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const V={
 baseline:(f,t)=>t,
 tallyDates:(f,t)=>t.replace(/(\d{4})-(\d{2})-(\d{2})/g,(m,y,mo,d)=>`${+d}-${months[mo-1]}-${y.slice(2)}`),
 titleRows:(f,t)=>`Apex Industrial Supplies Pvt Ltd\n${f}\n1-Apr-26 to 8-Dec-26\n${t}`,
 particularsParty:(f,t)=>f.startsWith('4')?t.replace('SO No,Ln,Party,','SO No,Ln,Particulars,'):t,
 vagueHeaders:(f,t)=>t.replace(/Due on/g,'Dt').replace('PO No','Vch No').replace('SO No','Vch No'),
 noLineCol:(f,t)=>f.match(/^[34]|later/)?t.split('\n').map(l=>{const c=l.match(/("[^"]*"|[^,]*)(,|$)/g);return l?c.filter((x,i)=>i!==1).join('').replace(/,$/,''):l}).join('\n'):t,
 shuffledRows:(f,t)=>{const l=t.trim().split('\n');return [l[0],...l.slice(1).reverse()].join('\n')+'\n'},
};
const answer=(q)=>({decision:'CONFIRM',reason:'probe steward confirms'});
// harder variants
const H={
 itemByName:(f,t)=>f.startsWith('4')?t.replace(/MTR-5HP/g,'Motor 5HP 3-phase').replace(/PMP-SET/g,'Pump Set 5HP (assembled)').replace(/VLV-50/g,'Gate Valve 50mm').replace('Item Code','Name of Item'):t,
 drCrSuffix:(f,t)=>f.startsWith('4')?t.replace(/"([\d,]+\.\d\d)"/g,'"$1 Dr"').replace(/,(15000|62000|24900)\b/g,',$1 Dr'):t,
 rupeeSymbol:(f,t)=>f.match(/^[34]|later/)?t.replace(/"([\d,]+\.\d\d)"/g,'"₹$1"'):t,
 noCurrencyCol:(f,t)=>f.match(/^[34]|later/)?t.replace(/,Ccy/,'').replace(/,INR/g,''):t,
};
for(const [name,fn] of Object.entries(H)){ V[name]=fn; }

setImmediate(()=>{for(const [name,fn] of Object.entries(V)){
  try{
    const tables=files.map(f=>{const r=readLedgerFile(Buffer.from(fn(f,raw(f))),f);return{name:f,headers:r.headers,rows:r.rows}});
    const l=readLedgerFile(Buffer.from(fn('3-later',raw(later))),'3.csv');
    const res=run({tenantId:'t',tables,snapshot:{of:files[2],day:man.snapshot.day,headers:l.headers,rows:l.rows},asOfDay:man.asOfDay,people:{steward:{id:'s',tenantId:'t',roles:['data_steward']},maker:{id:'m',tenantId:'t',roles:['operations']},checker:{id:'c',tenantId:'t',roles:['owner']}},answerQuestion:answer,assumptions:man.assumptions});
    const s2=res.trace.steps.find(s=>s.n===2);const s3=res.trace.steps.find(s=>s.n===3);
    const f=(s3&&s3.findings||[]).find(x=>x.type.startsWith('COMMIT'));
    console.log(name.padEnd(17),'ok',res.ok,'q',s2&&s2.questionsAsked,'roles',s2&&s2.tables.map(t=>t.role+':'+t.roleStatus).join(' '),'Q',JSON.stringify(res.trace.steps.find(s=>s.n===2).answered.map(a=>a.question)),'atRisk',f?f.amount:'-', res.ok?'':'STOP '+res.stoppedAt+' '+res.reason);
  }catch(e){console.log(name.padEnd(17),"ERROR",e.message.slice(0,120), (e.stack.split("\n")[1]||"").trim())}
}
});
