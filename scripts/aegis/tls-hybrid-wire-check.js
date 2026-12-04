#!/usr/bin/env node
// Project Aegis: independent check of TLS 1.3 key agreement. Reads the
// ClientHello supported_groups / key_shares and the ServerHello selected
// group from the bytes on the wire (a loopback relay), instead of trusting
// the TLS library's own report (Node's getEphemeralKeyInfo() returns {} for
// hybrid groups). Needs k.pem / c.pem in the working directory:
//   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -keyout k.pem -out c.pem -days 1 -nodes -subj /CN=localhost
// Codepoints: X25519MLKEM768 0x11EC, SecP256r1MLKEM768 0x11EB, SecP384r1MLKEM1024 0x11ED.
const tls=require('tls'),net=require('net'),fs=require('fs');
const NAMES={0x001d:'x25519',0x0017:'secp256r1',0x0018:'secp384r1',0x11ec:'X25519MLKEM768',0x11eb:'SecP256r1MLKEM768',0x11ed:'SecP384r1MLKEM1024',0x0200:'MLKEM512',0x0201:'MLKEM768',0x0202:'MLKEM1024'};
function exts(buf,off,end){const out={};while(off+4<=end){const t=buf.readUInt16BE(off),l=buf.readUInt16BE(off+2);out[t]=buf.subarray(off+4,off+4+l);off+=4+l;}return out;}
function parseHello(rec){ // rec: TLS record starting at byte 0
  if(rec[0]!==22) return null; const hs=rec.subarray(5); const type=hs[0]; let p=4+2+32; const sid=hs[p]; p+=1+sid;
  if(type===1){const cs=hs.readUInt16BE(p);p+=2+cs;const cm=hs[p];p+=1+cm;const el=hs.readUInt16BE(p);p+=2;const e=exts(hs,p,p+el);
    const g=e[10];const groups=[];for(let i=2;i<g.length;i+=2)groups.push(NAMES[g.readUInt16BE(i)]||'0x'+g.readUInt16BE(i).toString(16));
    const ks=e[51];const shares=[];let q=2;while(q<ks.length){const gid=ks.readUInt16BE(q),l=ks.readUInt16BE(q+2);shares.push(`${NAMES[gid]||gid}(${l}B)`);q+=4+l;}
    return {type:'ClientHello',supported_groups:groups,key_shares:shares};}
  if(type===2){p+=2;p+=1;const el=hs.readUInt16BE(p);p+=2;const e=exts(hs,p,p+el);const ks=e[51];const gid=ks.readUInt16BE(0);
    return {type:'ServerHello',selected_group:NAMES[gid]||gid,key_share_bytes:ks.length>2?ks.readUInt16BE(2):0};}
}
async function run(label,serverGroups,clientGroups){return new Promise(res=>{
  const seen=[];
  const srv=tls.createServer({key:fs.readFileSync('k.pem'),cert:fs.readFileSync('c.pem'),...(serverGroups?{ecdhCurve:serverGroups}:{})},s=>s.end('ok'));
  srv.listen(0,()=>{const relay=net.createServer(cs=>{const up=net.connect(srv.address().port,'127.0.0.1');
      let c1=true,s1=true;cs.on('data',d=>{if(c1){c1=false;seen.push(parseHello(d));}up.write(d)});up.on('data',d=>{if(s1){s1=false;seen.push(parseHello(d));}cs.write(d)});
      cs.on('error',()=>{});up.on('error',()=>{});cs.on('close',()=>up.destroy());up.on('close',()=>cs.destroy());});
    relay.listen(0,()=>{const c=tls.connect({port:relay.address().port,host:'127.0.0.1',ca:fs.readFileSync('c.pem'),servername:'localhost',...(clientGroups?{ecdhCurve:clientGroups}:{})},()=>{
        const r={label,protocol:c.getProtocol(),wire:seen};c.destroy();srv.close();relay.close();res(r);});
      c.on('error',e=>{srv.close();relay.close();res({label,error:e.message.split('\n')[0],wire:seen})});});});});}
(async()=>{const out=[];
 out.push(await run('node-defaults(client+server)',null,null));
 out.push(await run('server classical-only (X25519:P-256)', 'X25519:P-256', null));
 out.push(await run('client requires hybrid, server classical','X25519:P-256','X25519MLKEM768'));
 out.push(await run('SecP256r1MLKEM768 both','SecP256r1MLKEM768','SecP256r1MLKEM768'));
 out.push(await run('SecP384r1MLKEM1024 both','SecP384r1MLKEM1024','SecP384r1MLKEM1024'));
 out.push({runtime:{node:process.version,openssl:process.versions.openssl}});
 console.log(JSON.stringify(out,null,1));})();
