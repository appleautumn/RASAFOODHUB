/**
 * 每日营运页的画面。原本是独立的 Rasa Daily Operations Dashboard，搬进来时画面与算法照旧，
 * 资料改成读写 CRM 自己的资料库（src/opsdash.js）。
 *
 * mountDashboard(root) 画进 root，回传收尾用的函式。
 * dash（资料 + 计算 + 重画）与 claude（存档）由 runtime.js 提供。
 */
import html from "./dashboard.html";
import { createRuntime } from "./runtime.js";
import { parseReports } from "../../src/opsparse.js";

export function mountDashboard(root, { onStatus } = {}) {
root.innerHTML=html;
const {dash,claude,on,start,stop}=createRuntime(root,{onStatus});
const S={g:'D',k:null,a:'raise'};
const el=(t,x,c)=>{const e=document.createElement(t);if(x!=null)e.textContent=x;if(c)e.className=c;return e};
const f2=x=>(+x||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
dash.calc('items',{inputs:['expitems','expired','costs'],title:'Items to monitor',description:'Short code, full name and unit cost. Cost is the SQL cost in the expired records, or the cost entered for added items',fn:(expitems,expired,costs)=>{
 const c={},K={};for(const r of costs)K[r.code]=r.cost;for(const r of expired)c[r.product]=+r.unit_cost;
 const base=[['TYB','Tomyam Bihun'],['NGK','Nasi Goreng Kampung'],['SC','Chicken Slice Egg Mayo'],['SE','Egg Mayo Sandwich'],['B','Ikan Bilis Bun'],['T','Tuna Spicy Bun'],['CR','Cream Roll'],['SV','Savory Bun'],['CC','Cupcake'],['P(D)','Pizza Cheese Stick'],['B(D)','Ikan Bilis Bun 55g'],['CR(D)','Chocolate Roll'],['RCC(D)','Roti Cip Coklat']];
 return [...base.map(([code,name],i)=>({code,name,cost:K[code]??c[name]??0,main:i<4})),...expitems.map(r=>({code:r.code,name:r.name,cost:+r.cost||0,main:true}))]}});
// 按机器的过期数量 = 人工填的 + WhatsApp 群组来、在 Expiry 页确认过的。
// 同一天、同一台、同一种两边都有的，只算 WhatsApp 那份，不会重复加。
dash.calc('wa_rows',{inputs:['waexp','fleet'],fn:(waexp,fleet)=>{const P={};for(const f of fleet)P[f.mid]=f.place;return waexp.map(r=>({date:r.date,place:P[r.mid]||r.place||'Unknown',code:r.item,qty:+r.qty||0}))}});
dash.calc('exp_rows',{inputs:['expm','wa_rows'],fn:(expm,wa_rows)=>{const k=r=>[r.date,r.place,r.code].join('|'),W=new Set(wa_rows.map(k));
 return [...wa_rows,...expm.flatMap(d=>(typeof d.rows==='string'?JSON.parse(d.rows||'[]'):d.rows||[]).map(r=>({date:d.id,place:r.place,code:r.item,qty:+r.qty||0}))).filter(r=>!W.has(k(r)))]}});
dash.calc('exp_all',{inputs:['expired','exp_rows','items'],title:'All expired',description:'Uses the Drive total where a day has one, otherwise the quantities recorded by machine',fn:(expired,exp_rows,items)=>{
 const has=new Set(expired.map(r=>r.date)),I={},N={};for(const i of items){I[i.code]=i;N[i.name]=i}
 return [...expired.map(r=>({date:r.date,product:r.product,qty:+r.qty,value:N[r.product]?r.qty*N[r.product].cost:+r.value})),...exp_rows.filter(r=>!has.has(r.date)&&I[r.code]).map(r=>({date:r.date,product:I[r.code].name,qty:r.qty,value:r.qty*I[r.code].cost}))]}});
dash.calc('exp_matrix',{inputs:['exp_rows','exp_all','items'],title:'Expired by machine and item',description:'Pieces per period, machine and item, plus the total and the quantity not assigned to a machine',fn:(exp_rows,exp_all,items)=>{
 const N={},C={};for(const i of items){N[i.name]=i.code;C[i.code]=i.cost}
 const per=(d,g)=>{if(g==='M')return d.slice(0,7);if(g==='Y')return d.slice(0,4);if(g==='W'){const x=new Date(d+'T00:00:00Z');x.setUTCDate(x.getUTCDate()-(x.getUTCDay()+6)%7);return x.toISOString().slice(0,10)}return d};
 const R={},A={},S={};const add=(M,k,o,code,q)=>{const r=M[k]??={...o,total:0,value:0};r[code]=(r[code]||0)+q;r.total+=q;r.value+=q*(C[code]||0)};
 for(const g of ['D','W','M','Y']){for(const r of exp_rows){const p=g+'|'+per(r.date,g);add(R,p+'|'+r.place,{key:p+'|'+r.place,pkey:p,place:r.place,kind:'m'},r.code,r.qty);add(S,p,{},r.code,r.qty)}
  for(const r of exp_all){const p=g+'|'+per(r.date,g);if(N[r.product])add(A,p,{key:p+'|all',pkey:p,place:'Total',kind:'all'},N[r.product],r.qty)}}
 const left=Object.values(A).map(a=>{const s=S[a.pkey]||{},o={key:a.pkey+'|left',pkey:a.pkey,place:'Not assigned',kind:'left',total:0,value:0};for(const i of items){const q=(a[i.code]||0)-(s[i.code]||0);if(q){o[i.code]=q;o.total+=q;o.value+=q*i.cost}}return o});
 return [...Object.values(R).sort((a,b)=>b.total-a.total),...left,...Object.values(A)].map(r=>({...r,value:Math.round(r.value*100)/100}))}});
dash.calc('by_period',{inputs:['exp_all'],title:'Expired by period',description:'Total pieces and value per period',fn:(exp_all)=>{
 const out=[];for(const g of ['D','W','M','Y']){const m={};for(const r of exp_all){let p=r.date;if(g==='M')p=p.slice(0,7);if(g==='Y')p=p.slice(0,4);if(g==='W'){const d=new Date(r.date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);p=d.toISOString().slice(0,10)}
 const o=m[p]??={key:g+'|'+p,g,period:p,qty:0,value:0};o.qty+=+r.qty;o.value+=+r.value}
 const rows=Object.values(m).sort((a,b)=>a.period<b.period?-1:1);rows.forEach((o,i)=>{o.value=Math.round(o.value*100)/100;const b=rows[i-1];o.change=b&&b.value?Math.round((o.value/b.value-1)*100):null});out.push(...rows)}return out}});
dash.calc('by_product',{inputs:['exp_all'],title:'Expired by product',description:'Pieces and value per period and product',fn:(exp_all)=>{
 const m={};for(const r of exp_all)for(const g of ['D','W','M','Y']){let p=r.date;if(g==='M')p=p.slice(0,7);if(g==='Y')p=p.slice(0,4);if(g==='W'){const d=new Date(r.date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);p=d.toISOString().slice(0,10)}
 const k=g+'|'+p+'|'+r.product,o=m[k]??={key:k,pkey:g+'|'+p,product:r.product,qty:0,value:0};o.qty+=+r.qty;o.value+=+r.value}
 return Object.values(m).map(o=>({...o,value:Math.round(o.value*100)/100})).sort((a,b)=>b.value-a.value)}});
const lab=o=>o.g==='W'?'Week of '+o.period:o.period;
const list=()=>{const d=dash.data('by_period');return d.status==='ok'?d.data.filter(r=>r.g===S.g):[]};
const cur=()=>{const l=list();return l.find(r=>r.key===S.k)||l[l.length-1]};
const again=()=>['per','q','v','c','mx','prod'].forEach(n=>dash.draw(n));
const mark=(e,r,f)=>{e.dataset.source='by_period';e.dataset.field=f;e.dataset.where='key='+r.key};
root.querySelectorAll('[data-g]').forEach(b=>b.addEventListener('click',()=>{S.g=b.dataset.g;S.k=null;root.querySelectorAll('[data-g]').forEach(x=>x.setAttribute('aria-pressed',x===b));again()}));
root.querySelectorAll('[data-a]').forEach(b=>b.addEventListener('click',()=>{S.a=b.dataset.a;root.querySelectorAll('[data-a]').forEach(x=>x.setAttribute('aria-pressed',x===b));dash.draw('slots')}));
dash.draw('last',e=>{e.textContent=rowsOf('exp_all').map(r=>r.date).sort().pop()||'—'});
dash.draw('hl',e=>{const d=dash.data('highlights');e.replaceChildren(...(d.status==='ok'?d.data:[]).map(r=>{const li=el('li'),b=el('div');b.append(el('b',r.title),el('p',r.detail),el('p','Next step: '+r.action,'mu'));li.append(el('span',r.rank),b);return li}))});
dash.draw('per',e=>{const c=cur();e.replaceChildren(...list().slice().reverse().map(r=>new Option(lab(r),r.key)));if(c)e.value=c.key;e.onchange=()=>{S.k=e.value;again()}});
const num=(n,f,fmt)=>dash.draw(n,e=>{const c=cur();if(!c){e.textContent='—';return}const s=el('span',fmt(c[f]));if(c[f]!=null)mark(s,c,f);if(f==='change'&&c[f]!=null)s.style.color=c[f]>0?'var(--color-bad)':'var(--color-ok)';e.replaceChildren(s)});
num('q','qty',x=>(+x||0).toLocaleString('en-US'));num('v','value',x=>'RM'+f2(x));num('c','change',x=>x==null?'—':(x>0?'+':'')+x+'%');
dash.draw('prod',e=>{const c=cur(),d=dash.data('by_product');e.replaceChildren(...(c&&d.status==='ok'?d.data.filter(r=>r.pkey===c.key):[]).map(r=>{const t=el('tr');t.dataset.key=r.key;t.append(el('td',r.product),el('td',r.qty,'n'),el('td',f2(r.value),'n'));return t}))});
dash.draw('mx',e=>{const c=cur(),d=dash.data('exp_matrix'),its=dash.data('items');const rows=c&&d.status==='ok'?d.data.filter(r=>r.pkey===c.key):[];if(!rows.length||its.status!=='ok'){e.replaceChildren();return}
 const cols=its.data.filter(i=>i.main||rows.some(r=>r[i.code])),h=el('tr'),th=(x,f,n)=>{const c=el('th',x,n?'n':'');c.dataset.field=f;return c};
 h.append(th('Machine','place'),...cols.map(i=>th(i.code,i.code,1)),th('Total','total',1),th('RM','value',1));const hd=el('thead'),b=el('tbody');hd.append(h);
 if(!rows.some(r=>r.kind==='m')){const t=el('tr'),c=el('td','Nothing recorded by machine for this period yet.','mu');c.colSpan=cols.length+3;t.append(c);b.append(t)}
 for(const r of rows){const t=el('tr',null,r.kind==='all'?'sum':r.kind==='left'?'mu':'');t.dataset.key=r.key;t.append(el('td',r.place),...cols.map(i=>el('td',r[i.code]||'','n')),el('td',r.total,'n'),el('td',f2(r.value),'n'));b.append(t)}
 e.replaceChildren(hd,b)});
dash.draw('slots',e=>{const d=dash.data('slots');e.replaceChildren(...(d.status==='ok'?d.data.filter(r=>r.action===S.a):[]).map(r=>{const t=el('tr');t.dataset.key=r.key;t.append(el('td',r.machine),el('td',r.product),el('td',r.capacity,'n'),el('td',r.reason));return t}))});
dash.draw('so',e=>{const d=dash.data('soldout');e.replaceChildren(...(d.status==='ok'?d.data.slice().sort((a,b)=>b.sold_out-a.sold_out):[]).map(r=>{const t=el('tr');t.dataset.key=r.machine;t.append(el('td',r.machine),el('td',r.date),el('td',r.sold_out,'n'),el('td',r.items,'n'));return t}))});

// ---- calendar + machines ----
const Q=s=>root.querySelector(s),QA=s=>[...root.querySelectorAll(''+s)];
const iso=d=>d.toISOString().slice(0,10),day=s=>new Date(s+'T00:00:00Z'),plus=(s,n)=>{const d=day(s);d.setUTCDate(d.getUTCDate()+n);return iso(d)};
const now=()=>{const d=new Date();return iso(new Date(Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())))};
const mon=s=>plus(s,-((day(s).getUTCDay()+6)%7));
const thisWeek=()=>{const n=now(),w=day(n).getUTCDay();return w===6||w===0?plus(mon(n),7):mon(n)};
const dm=s=>s.length<10?s:+s.slice(8)+'/'+ +s.slice(5,7);
const WD=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const C={wk:thisWeek(),stop:null},X={mid:null};
dash.calc('fleet',{inputs:['machines','log','issues'],title:'Current machine details',description:'MACHINE LIST plus the latest records saved here',fn:(machines,log,issues)=>{
 const L=[...log].sort((a,b)=>(a.date+(a.at||''))<(b.date+(b.at||''))?-1:1);
 return machines.map(m=>{const o={mid:m.mid,machine_id:m.machine_id||'',place:m.place,full:m.full,device:m.device||'',tid:m.tid||'',software:m.software||'',remark:m.remark||'',qc:'',sim:'',open:0};
  for(const r of L)if(r.mid===m.mid){if(r.type==='move'&&r.to)o.place=r.to;if(r.type==='device'){o.device=r.device||o.device;o.tid=r.tid||''}if(r.type==='qc'&&r.qc)o.qc=r.qc;if(r.type==='sim'&&r.sim)o.sim=r.sim;if(r.type==='report'&&!r.done)o.open++}
  o.open+=issues.filter(i=>i.mid===m.mid&&i.status!=='restocked').length;
  return o})}});
dash.calc('stops',{inputs:['schedule','resched','fleet'],title:'Driver schedule',description:'SCHEDULE WORKING plus changes made here',fn:(schedule,resched,fleet)=>{
 const R={},F={};for(const r of resched)R[r.id]=r;for(const f of fleet)F[f.place]=f;
 return schedule.map(s=>{const r=R[s.id],f=F[s.place];return {id:s.id,date:r?r.to:s.date,from:s.date,moved:!!r,why:r&&r.why||'',driver:s.driver,place:s.place,mid:f?f.mid:'',open:f?f.open:0,ord:+s.ord}})}});
dash.calc('history',{inputs:['mhist','log','resched','stops','visits','issues'],title:'Machine history',description:'Changes in the Drive list plus records saved here',fn:(mhist,log,resched,stops,visits,issues)=>{
 const T={report:'Report',move:'Machine moved',device:'Payment device changed',sim:'Simcard',qc:'QC number',note:'Other'},S={};for(const s of stops)S[s.id]=s;
 const out=mhist.map(h=>({key:h.key,mid:h.mid,date:h.date,at:'',place:h.place,text:h.text,src:'drive',type:h.type,done:false}));
 for(const r of log){const v=[r.type==='move'&&'to '+r.to,r.type==='device'&&[r.device,r.tid&&'TID '+r.tid].filter(Boolean).join(', '),r.sim,r.qc].filter(Boolean).join(' ');
  out.push({key:r.id,mid:r.mid,date:r.date,at:r.at||'',place:r.type==='move'?r.to:r.place||'',text:(T[r.type]||'')+': '+[v,r.text].filter(Boolean).join('\n'),src:'log',type:r.type,done:!!r.done})}
 for(const r of resched){const s=S[r.id];if(s)out.push({key:'R'+r.id,mid:r.mid||s.mid,date:s.from,at:r.at||'',place:s.place,text:'Not visited, moved to '+r.to+(r.why?': '+r.why:''),src:'resched',type:'resched',done:false})}
 for(const v of visits){const s=S[v.id],a=x=>typeof x==='string'?JSON.parse(x||'[]'):x||[],d=a(v.todo).filter(x=>x.done).map(x=>x.t),p=a(v.photos).length;if(s&&v.done&&(d.length||p))out.push({key:'V'+v.id,mid:v.mid||s.mid,date:s.date,at:v.doneAt||'',place:s.place,text:'Restock done'+(p?' ('+p+(p>1?' photos)':' photo)'):'')+(d.length?'\nDone: '+d.join(', '):''),src:'visit',type:'visit',done:false})}
 const IT={empty_slot:'Empty slot',low_stock:'Running low',jammed:'Item stuck',display:'Screen or payment device',other:'Other'};
 for(const i of issues)if(i.mid)out.push({key:'I'+i.no,mid:i.mid,date:i.date,at:i.at||'',place:i.place,text:'Seen in photo #'+i.no+': '+[IT[i.type]||'Problem',i.slot&&'slot '+i.slot,i.product,i.detail].filter(Boolean).join(', ')+(i.status==='no_stock'?'\nNo stock, waiting for refill':''),src:'photo',type:'issue',done:i.status==='restocked'});
 return out.sort((a,b)=>(a.date+a.at)<(b.date+b.at)?1:-1)}});
const rowsOf=id=>{const d=dash.data(id);return d.status==='ok'?d.data:[]};
const stopNow=()=>rowsOf('stops').find(s=>s.id===C.stop);
const mach=()=>{const f=rowsOf('fleet');return f.find(m=>m.mid===X.mid)||f[0]};
const flag=ok=>QA('#unsaved').forEach(p=>{p.hidden=ok});
async function write(fn,btn){let ok=true;if(btn)btn.disabled=true;try{const db=await claude.use('db');if(!db)throw 0;await fn(db)}catch{ok=false}if(btn)btn.disabled=false;flag(ok);return ok}
const addLog=(row,btn)=>write(db=>db.collection('data/ops/log').add({...row,at:new Date().toISOString()}),btn);
const drawCal=()=>['week','wkname','sname','shist','todos','vstate','pics'].forEach(n=>dash.draw(n)),drawM=()=>['mpick','facts','mhist','fleet'].forEach(n=>dash.draw(n));
function openTab(id){QA('.tab').forEach(s=>{s.hidden=s.id!==id});QA('[data-tab]').forEach(b=>b.setAttribute('aria-selected',b.dataset.tab===id));}
QA('[data-tab]').forEach(b=>b.addEventListener('click',()=>openTab(b.dataset.tab)));
on('beforeprint',()=>QA('.tab').forEach(s=>{s.dataset.was=s.hidden?'1':'';s.hidden=false}));
on('afterprint',()=>QA('.tab').forEach(s=>{if(s.dataset.was==='1')s.hidden=true}));
dash.onData(()=>{const many=['log','resched','visits','inbox','expm'].some(i=>dash.data(i).truncated);QA('#toomany').forEach(p=>{p.hidden=!many});const s=stopNow();QA('#rs-undo').forEach(b=>{b.hidden=!(s&&s.moved)});visBtns()});
QA('[data-wk]').forEach(b=>b.addEventListener('click',()=>{const n=+b.dataset.wk;C.wk=n?plus(C.wk,7*n):thisWeek();drawCal()}));
dash.draw('wkname',e=>{e.textContent=dm(C.wk)+' to '+dm(plus(C.wk,4))+'/'+plus(C.wk,4).slice(0,4)});
function pick(id){C.stop=id;const s=stopNow();QA('#stop-panel').forEach(p=>{p.hidden=false});QA('#rep-text').concat(QA('#rs-why'),QA('#td-text'),QA('#ph')).forEach(i=>{i.value=''});QA('#rs-date').forEach(i=>{i.value=s?plus(s.date,day(s.date).getUTCDay()===5?3:1):''});QA('#rs-undo').forEach(b=>{b.hidden=!(s&&s.moved)});visBtns();QA('#rep-empty').concat(QA('#rs-empty'),QA('#rep-nomachine'),QA('#ph-err')).forEach(p=>{p.hidden=true});drawCal();QA('#stop-panel').forEach(p=>p.scrollIntoView({block:'nearest'}))}
dash.draw('week',e=>{const d=dash.data('stops');if(d.status!=='ok'){e.textContent=d.status==='error'?'The schedule could not be loaded.':'—';return}
 const days=[];for(let i=0;i<7;i++){const k=plus(C.wk,i),here=d.data.filter(s=>s.date===k),left=d.data.filter(s=>s.moved&&s.from===k&&s.date!==k);if(i>4&&!here.length&&!left.length)continue;
  const box=el('div',null,'day'+(k===now()?' now':''));box.append(el('h3',WD[day(k).getUTCDay()]+' '+dm(k)+(k===now()?' (today)':'')));
  if(!here.length&&!left.length)box.append(el('p','No visits','mu'));
  for(const drv of [...new Set([...here,...left].map(s=>s.driver))]){box.append(el('p',drv,'drv'));
   for(const s of [...here,...left].filter(s=>s.driver===drv).sort((a,b)=>a.ord-b.ord)){const b=el('button',null,'stop');b.type='button';b.setAttribute('aria-pressed',s.id===C.stop);const gone=s.date!==k;b.append(el('span',s.place,gone?'gone':''));
    if(gone)b.append(el('small','Not visited, moved to '+dm(s.date)));else if(s.moved)b.append(el('small','Moved from '+dm(s.from)));
    const v=gone?null:visit(s.id);if(v){for(const x of J(v.todo))b.append(el('small',(x.done?'✓ ':'To do: ')+x.t));if(v.done)b.append(el('small','✓ Restock done'+(J(v.photos).length?', with photo':''),'ok'))}
    const w=gone?0:waiting().filter(x=>x.place===s.place&&x.date===s.date&&x.kind==='report').length;if(w)b.append(el('small','Waiting to confirm: '+w,'bad'));
    if(!gone&&s.open)b.append(el('small','Open issues: '+s.open,'bad'));b.addEventListener('click',()=>pick(s.id));box.append(b)}}
  days.push(box)}
 e.replaceChildren(...days)});
dash.draw('sname',e=>{const s=stopNow();e.textContent=s?s.place+', '+WD[day(s.date).getUTCDay()]+' '+dm(s.date)+', '+s.driver:'—'});
function histRow(h){const t=el('tr');t.dataset.key=h.key;const x=el('td',h.text),a=el('td');if(h.done)x.append(el('div','Fixed','mu'));
 if(h.src==='log'){if(h.type==='report'){const b=el('button',h.done?'Mark as not fixed':'Mark as fixed','lnk');b.type='button';b.addEventListener('click',()=>write(db=>db.doc('data/ops/log/'+h.key).update({done:!h.done}),b));a.append(b,el('br'))}
  const k=el('button','Delete','lnk');k.type='button';let sure=false;k.addEventListener('click',()=>{if(!sure){sure=true;k.textContent='Confirm delete?';return}write(db=>db.doc('data/ops/log/'+h.key).delete(),k)});a.append(k)}
 t.append(el('td',h.date),el('td',h.place),x,a);return t}
const none=(txt)=>{const t=el('tr'),c=el('td',txt,'mu');c.colSpan=4;t.append(c);return t};
dash.draw('shist',e=>{const s=stopNow(),r=s&&s.mid?rowsOf('history').filter(h=>h.mid===s.mid).slice(0,5):[];e.replaceChildren(...(r.length?r.map(histRow):[none('No records yet')]))});
QA('#rep-save').forEach(b=>b.addEventListener('click',async()=>{const s=stopNow(),i=Q('#rep-text');if(!s||!i)return;const v=i.value.trim();QA('#rep-empty').forEach(p=>{p.hidden=!!v});QA('#rep-nomachine').forEach(p=>{p.hidden=!!s.mid});if(!v||!s.mid)return;if(await addLog({mid:s.mid,place:s.place,date:s.date,type:'report',text:v,done:false},b))i.value=''}));
QA('#rs-save').forEach(b=>b.addEventListener('click',()=>{const s=stopNow(),i=Q('#rs-date'),w=Q('#rs-why');if(!s||!i)return;const ok=!!i.value&&i.validity.valid;QA('#rs-empty').forEach(p=>{p.hidden=ok});if(!ok)return;const why=w?w.value.trim():'';
 write(db=>i.value===s.from?db.doc('data/ops/resched/'+s.id).delete():db.doc('data/ops/resched/'+s.id).set({to:i.value,from:s.from,mid:s.mid,place:s.place,why,at:new Date().toISOString()}),b).then(ok=>{if(ok){C.wk=mon(i.value);drawCal()}})}));
QA('#rs-undo').forEach(b=>b.addEventListener('click',()=>{const s=stopNow();if(s)write(db=>db.doc('data/ops/resched/'+s.id).delete(),b).then(ok=>{if(ok){C.wk=mon(s.from);drawCal()}})}));
QA('#to-machine').forEach(b=>b.addEventListener('click',()=>{const s=stopNow();if(s&&s.mid)X.mid=s.mid;openTab('machines');drawM()}));
dash.draw('mpick',e=>{const f=[...rowsOf('fleet')].sort((a,b)=>a.place<b.place?-1:1);if(!X.mid&&f.length)X.mid=(f.find(m=>m.place==='KLIA A')||f[0]).mid;e.replaceChildren(...f.map(m=>new Option(m.place+(m.machine_id?' · '+m.machine_id:''),m.mid)));if(X.mid)e.value=X.mid;e.onchange=()=>{X.mid=e.value;drawM()}});
dash.draw('facts',e=>{const m=mach();if(!m){e.replaceChildren();return}
 const add=(n,f)=>{const w=el('div'),d=el('dd'),v=el('span',m[f]||'Not filled in',m[f]?'':'mu');if(m[f]){v.dataset.source='fleet';v.dataset.field=f;v.dataset.where='mid='+encodeURIComponent(m.mid)}d.append(v);w.append(el('dt',n),d);return w};
 e.replaceChildren(add('Machine ID','machine_id'),add('Current location','place'),add('Payment device','device'),add('TID number','tid'),add('QC number','qc'),add('Simcard number','sim'),add('System','software'),...(m.remark?[add('Remark','remark')]:[]))});
dash.draw('mhist',e=>{const m=mach(),r=m?rowsOf('history').filter(h=>h.mid===m.mid):[];e.replaceChildren(...(r.length?r.map(histRow):[none('No records yet')]))});
dash.draw('fleet',e=>{e.replaceChildren(...[...rowsOf('fleet')].sort((a,b)=>b.open-a.open||(a.place<b.place?-1:1)).map(m=>{const t=el('tr');t.dataset.key=encodeURIComponent(m.mid);const c=el('td'),b=el('button',m.place,'lnk');b.type='button';b.addEventListener('click',()=>{X.mid=m.mid;drawM();QA('#machine').forEach(s=>s.scrollIntoView({block:'start'}))});c.append(b);t.append(c,el('td',m.machine_id),el('td',m.device),el('td',m.tid),el('td',m.qc),el('td',m.sim),el('td',m.open,'n'));return t}))});
const kind=()=>{const s=Q('#e-type');QA('[data-for]').forEach(l=>{l.hidden=!s||l.dataset.for!==s.value})};
QA('#e-type').forEach(s=>s.addEventListener('change',kind));kind();QA('#e-date').forEach(i=>{i.value=now()});
QA('#e-save').forEach(b=>b.addEventListener('click',async()=>{const m=mach(),g=i=>{const x=Q('#e-'+i);return x?x.value.trim():''};if(!m)return;const type=g('type'),date=g('date'),text=g('text'),r={mid:m.mid,place:m.place,date,type,text};
 if(type==='move')r.to=g('to');if(type==='device'){r.device=g('device');r.tid=g('tid')}if(type==='sim')r.sim=g('sim');if(type==='qc')r.qc=g('qc');if(type==='report')r.done=false;
 const need={move:r.to,device:r.device||r.tid,sim:r.sim,qc:r.qc}[type]??text;const ok=!!date&&!!need;QA('#e-empty').forEach(p=>{p.hidden=ok});if(!ok)return;
 if(await addLog(r,b))['text','to','device','tid','sim','qc'].flatMap(k=>QA('#e-'+k)).forEach(i=>{i.value=''})}));

// ---- before / after a visit ----
function J(v){if(typeof v==='string'){try{v=JSON.parse(v)}catch{v=[]}}return Array.isArray(v)?v:[]}
function visit(id){return rowsOf('visits').find(v=>v.id===id)}
function waiting(){return rowsOf('inbox').filter(r=>r.status==='pending')}
function visBtns(){const v=visit(C.stop),d=!!(v&&v.done);QA('#v-done').forEach(b=>{b.hidden=d});QA('#v-undo').forEach(b=>{b.hidden=!d})}
const saveVisit=(s,row,btn)=>{const path='data/ops/visits/'+s.id;return write(db=>visit(s.id)?db.doc(path).update(row):db.doc(path).set({place:s.place,mid:s.mid,todo:[],photos:[],done:false,...row}),btn)};
const todoOf=s=>{const v=visit(s.id);return v?J(v.todo).map(x=>({t:x.t,done:!!x.done})):[]};
const picsOf=s=>{const v=visit(s.id);return v?J(v.photos).filter(p=>/^[A-Za-z0-9_-]+$/.test(p)):[]};
dash.draw('todos',e=>{const s=stopNow(),l=s?todoOf(s):[];if(!l.length){e.replaceChildren(el('li','Nothing yet','mu'));return}
 e.replaceChildren(...l.map((x,i)=>{const li=el('li'),lb=el('label'),c=el('input'),k=el('button','Delete','lnk');c.type='checkbox';c.checked=x.done;c.addEventListener('change',()=>{const n=todoOf(s);if(n[i])n[i].done=c.checked;saveVisit(s,{todo:n},c)});lb.append(c,el('span',x.t));k.type='button';k.addEventListener('click',()=>saveVisit(s,{todo:todoOf(s).filter((_,j)=>j!==i)},k));li.append(lb,k);return li}))});
const addTodo=b=>{const s=stopNow(),i=Q('#td-text');if(!s||!i||!i.value.trim())return;saveVisit(s,{todo:[...todoOf(s),{t:i.value.trim(),done:false}]},b).then(ok=>{if(ok)i.value=''})};
QA('#td-add').forEach(b=>b.addEventListener('click',()=>addTodo(b)));QA('#td-text').forEach(i=>i.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();addTodo(Q('#td-add'))}}));
dash.draw('vstate',e=>{const v=visit(C.stop);e.textContent=v&&v.done?'Done'+(v.doneAt?', '+new Date(v.doneAt).toLocaleString('en-GB',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):''):'Not done yet'});
dash.draw('pics',e=>{const s=stopNow();e.replaceChildren(...(s?picsOf(s):[]).map(p=>{const w=el('div'),a=el('a'),m=el('img'),k=el('button','Delete','lnk');a.href=m.src='/api/opsdash/photos/'+p;a.target='_blank';a.rel='noopener';m.alt='Completion photo of '+s.place;a.append(m);k.type='button';let sure=false;k.addEventListener('click',async()=>{if(!sure){sure=true;k.textContent='Confirm delete?';return}if(await saveVisit(s,{photos:picsOf(s).filter(x=>x!==p)},k)){try{const as=await claude.use('assets');if(as)await as.delete(p)}catch{}}});w.append(a,k);return w}))});
QA('#v-done').forEach(b=>b.addEventListener('click',()=>{const s=stopNow();if(s)saveVisit(s,{done:true,doneAt:new Date().toISOString()},b)}));
QA('#v-undo').forEach(b=>b.addEventListener('click',()=>{const s=stopNow();if(s)saveVisit(s,{done:false},b)}));
async function shrink(f){try{const b=await createImageBitmap(f),k=Math.min(1,1600/Math.max(b.width,b.height)),c=document.createElement('canvas');c.width=Math.round(b.width*k);c.height=Math.round(b.height*k);c.getContext('2d').drawImage(b,0,0,c.width,c.height);return await new Promise(r=>c.toBlob(x=>r(x||f),'image/jpeg',.82))}catch{return f}}
QA('#ph').forEach(i=>i.addEventListener('change',async()=>{const s=stopNow(),fs=[...i.files];if(!s||!fs.length)return;i.disabled=true;let bad=false;const ids=[];
 try{const as=await claude.use('assets');if(!as)throw 0;for(const f of fs){try{ids.push((await as.upload(await shrink(f))).id)}catch{bad=true}}}catch{bad=true}
 if(ids.length&&!await saveVisit(s,{photos:[...picsOf(s),...ids],done:true,doneAt:new Date().toISOString()}))bad=true;i.disabled=false;i.value='';QA('#ph-err').forEach(p=>{p.hidden=!bad})}));
// ---- WhatsApp messages -> waiting for Confirm ----
let waMsg='';dash.draw('wares',e=>{e.textContent=waMsg});
QA('#wa-date').forEach(i=>{i.value=now()});
QA('#wa-go').forEach(b=>b.addEventListener('click',async()=>{const i=Q('#wa-text'),d=Q('#wa-date');if(!i||!i.value.trim())return;const got=[...new Map(parseReports(i.value,d&&d.value||now(),rowsOf('fleet').map(m=>m.place)).map(r=>[r.id,r])).values()],have=new Set(rowsOf('inbox').map(r=>r.id)),add=got.filter(r=>!have.has(r.id));
 const ok=await write(async db=>{for(const {id,...r} of add)await db.doc('data/ops/inbox/'+id).set({...r,at:new Date().toISOString()})},b);
 waMsg=!ok?'':add.length?'Problems found: '+add.filter(r=>r.kind==='report').length+'. Restocks done: '+add.filter(r=>r.kind==='done').length+'. Please confirm above.':got.length?'These messages were already added.':'No problems found.';if(ok)i.value='';dash.draw('wares')}));
dash.draw('incount',e=>{e.textContent=dash.data('inbox').status==='ok'?waiting().length:'—'});
const draft={};
dash.draw('inbox',e=>{if(e.contains(document.activeElement)&&/^(INPUT|SELECT)$/.test(document.activeElement.tagName)&&e.childElementCount)return;const l=waiting().sort((a,b)=>(a.date+a.at)<(b.date+b.at)?1:-1);if(!l.length){e.replaceChildren(el('p','Nothing to confirm now.','mu'));return}
 const names=[...new Set([...rowsOf('fleet').map(m=>m.place),...l.map(r=>r.place)])].filter(Boolean).sort();
 e.replaceChildren(...l.map(r=>{const d=draft[r.id]??={place:r.place||'',date:r.date,text:r.text},w=el('div',null,'inb'),row=el('div',null,'row'),act=el('div',null,'row'),s=el('select',null,'dash-select'),dt=el('input'),tx=el('input'),y=el('button','Confirm','btn pri'),n=el('button',r.kind==='done'?'Discard':'Not a problem','btn'),er=el('p','Please choose a location and date first.','err');er.hidden=true;
  s.setAttribute('aria-label','Location');s.append(new Option('Choose location',''),...names.map(x=>new Option(x)));s.value=d.place;s.onchange=()=>{d.place=s.value};dt.type='date';dt.min='2026-01-01';dt.max='2035-12-31';dt.value=d.date;dt.setAttribute('aria-label','Date');dt.onchange=()=>{d.date=dt.value};
  row.append(s,dt);if(r.kind==='report'){tx.type='text';tx.value=d.text;tx.setAttribute('aria-label','Problem');tx.oninput=()=>{d.text=tx.value};row.append(tx)}else row.append(el('span','Restock done'));
  y.type=n.type='button';
  y.addEventListener('click',async()=>{const m=rowsOf('fleet').find(x=>x.place===d.place),st=r.kind==='done'?rowsOf('stops').find(x=>x.place===d.place&&x.date===d.date):null;er.hidden=!!(d.place&&d.date&&m);if(!er.hidden)return;if(r.kind==='done'&&!st){er.textContent='This location is not on the schedule for that day. Change the date or location.';er.hidden=false;return}
   const at=new Date().toISOString();if(r.kind==='done'&&!await saveVisit(st,{done:true,doneAt:at},y))return;
   await write(async db=>{if(r.kind==='report')await db.doc('data/ops/log/'+r.id).set({mid:m.mid,place:d.place,date:d.date,type:'report',text:d.text.trim()||r.text,done:false,who:r.who||'',at});await db.doc('data/ops/inbox/'+r.id).update({status:'confirmed',confirmedAt:at})},y)});
  n.addEventListener('click',()=>write(db=>db.doc('data/ops/inbox/'+r.id).update({status:'dismissed'}),n));act.append(y,n);
  w.append(el('p',[r.who,r.time].filter(Boolean).join(' ')+': '+r.raw,'q'));if(r.guess)w.append(el('p',r.place?'No location in this message, so the previous one was used. Please check.':'No location in this message. Please choose one.','mu'));w.append(row,act,er);return w}))});
visBtns();

// ---- expired by machine: entry ----
const E={date:now(),draft:null,extra:[]};let xMsg='';
const savedX=()=>{const d=rowsOf('expm').find(r=>r.id===E.date);return d?J(d.rows):[]};
const gridX=()=>{if(!E.draft){E.draft={};for(const r of savedX())(E.draft[r.place]??={})[r.item]=+r.qty}return E.draft};
const placesX=()=>{const s=rowsOf('stops').filter(s=>s.date===E.date&&s.mid).sort((a,b)=>a.ord-b.ord).map(s=>s.place);return [...new Set([...s,...rowsOf('wa_rows').filter(r=>r.date===E.date).map(r=>r.place),...Object.keys(gridX()),...E.extra])]};
const drawX=()=>['xgrid','xadd','xmsg'].forEach(n=>dash.draw(n));
QA('#x-date').forEach(i=>{i.value=E.date;i.addEventListener('change',()=>{if(!i.value||!i.validity.valid)return;E.date=i.value;E.draft=null;E.extra=[];E.dirty=false;xMsg='';drawX()})});
dash.draw('xmsg',e=>{e.textContent=xMsg});
dash.draw('xadd',e=>{const have=new Set(placesX());e.replaceChildren(new Option('Choose machine',''),...rowsOf('fleet').map(m=>m.place).filter(p=>!have.has(p)&&!p.startsWith('(')).sort().map(p=>new Option(p)));e.onchange=()=>{if(e.value){E.extra.push(e.value);drawX()}}});
dash.draw('xgrid',e=>{if(e.contains(document.activeElement))return;if(['items','stops','expm','wa_rows'].some(i=>dash.data(i).status!=='ok')){e.replaceChildren();return}if(!E.dirty)E.draft=null;
 const its=rowsOf('items'),g=gridX(),ps=placesX(),h=el('tr'),hd=el('thead'),b=el('tbody');h.append(el('th','Machine'),...its.map(i=>el('th',i.code,'n')),el('th','Total','n'));hd.append(h);
 if(!ps.length){const t=el('tr'),c=el('td','No visits on this day. Use “Add machine”.','mu');c.colSpan=its.length+2;t.append(c);b.append(t)}
 for(const p of ps){const t=el('tr'),sum=el('td','','n'),tot=()=>{sum.textContent=Object.values(g[p]||{}).reduce((a,x)=>a+x,0)||''};t.append(el('td',p));
  for(const i of its){const c=el('td',null,'n'),n=el('input');n.type='number';n.min='0';n.step='1';n.inputMode='numeric';n.value=(g[p]||{})[i.code]||'';const w=rowsOf('wa_rows').filter(r=>r.date===E.date&&r.place===p&&r.code===i.code).reduce((a,r)=>a+r.qty,0);if(w){n.placeholder='WA '+w;n.title='Already recorded from WhatsApp: '+w}n.setAttribute('aria-label',p+' '+i.name);n.oninput=()=>{const v=Math.max(0,Math.round(+n.value||0));(g[p]??={})[i.code]=v;E.dirty=true;tot()};c.append(n);t.append(c)}
  tot();t.append(sum);b.append(t)}
 e.replaceChildren(hd,b)});
QA('#x-save').forEach(b=>b.addEventListener('click',async()=>{const g=gridX(),date=E.date,rows=Object.entries(g).flatMap(([place,o])=>Object.entries(o).filter(([,q])=>q>0).map(([item,qty])=>({place,item,qty})));
 const ok=await write(db=>db.doc('data/ops/expired/'+date).set({date,rows,at:new Date().toISOString()}),b);if(ok)E.dirty=false;xMsg=ok?'Saved for '+dm(date)+': '+rows.reduce((a,r)=>a+r.qty,0)+' pcs.':'';drawX()}));
QA('#i-save').forEach(b=>b.addEventListener('click',async()=>{const g=i=>{const x=Q('#i-'+i);return x?x.value.trim():''},code=g('code').toUpperCase(),name=g('name'),cost=g('cost');const its=rowsOf('items'),ok=!!code&&!!name&&cost!==''&&+cost>=0&&!['KEY','PKEY'].includes(code)&&!its.some(i=>i.code===code||i.name.toLowerCase()===name.toLowerCase());QA('#i-err').forEach(p=>{p.hidden=ok});if(!ok)return;
 if(await write(db=>db.collection('data/ops/expitems').add({code,name,cost:+cost,at:new Date().toISOString()}),b)){['code','name','cost'].forEach(k=>QA('#i-'+k).forEach(i=>{i.value=''}));drawX()}}));

// ---- sale by machine ----
dash.calc('sale_m',{inputs:['sales'],title:'Daily sales by machine',description:'TCN and Vendsys sales compared with the average of the last 4 same weekdays',fn:(sales)=>{
 const R=d=>typeof d.rows==='string'?JSON.parse(d.rows||'[]'):d.rows||[],by={},doc={},first={};const back=(d,n)=>{const x=new Date(d+'T00:00:00Z');x.setUTCDate(x.getUTCDate()-n);return x.toISOString().slice(0,10)};
 for(const d of sales){doc[d.id]=d;for(const r of R(d)){const o=(by[r.p]??={})[d.id]??={a:0,n:0,f:0,s:r.s};o.a+=+r.a;o.n+=+r.n;o.f+=+r.f||0;o.s=r.s;if(!first[r.p]||d.id<first[r.p])first[r.p]=d.id}}
 const out=[];for(const d of sales){const part=new Date(new Date(d.at).getTime()+288e5).toISOString().slice(0,10)===d.id;
  for(const p in by){if(first[p]>d.id)continue;const v=by[p][d.id],xs=[];for(let k=1;k<5;k++){const e=back(d.id,7*k),q=doc[e];if(!q||e<first[p])continue;const w=by[p][e];if(!w&&(q.tcn==='missing'||q.vendsys==='missing'))continue;xs.push(w?w.a:0)}
   if(!v&&(d.tcn==='missing'||d.vendsys==='missing'))continue;
   const u=xs.length>1?xs.reduce((a,b)=>a+b,0)/xs.length:null,a=v?v.a:0;const last=v?v.s:Object.entries(by[p]).sort((x,y)=>x[0]<y[0]?1:-1)[0][1].s;
   out.push({key:d.id+'|'+p,day:d.id,place:p,sys:last,sale:Math.round(a*100)/100,usual:u===null?null:Math.round(u*100)/100,diff:u&&!part?Math.round((a/u-1)*100):null,qty:v?v.n:0,bad:v?v.f:0,low:!part&&u!==null&&u>=5&&a<u/2,partial:part})}}
 return out.sort((a,b)=>(b.low-a.low)||(b.low?(b.usual-b.sale)-(a.usual-a.sale):b.sale-a.sale))}});
dash.calc('sale_day',{inputs:['sale_m'],title:'Total daily sales',description:'Daily sales of all machines, number of machines with very low sales and number of problem transactions',fn:(sale_m)=>{const m={};for(const r of sale_m){const o=m[r.day]??={day:r.day,sale:0,low:0,bad:0,partial:r.partial};o.sale+=r.sale;o.low+=r.low?1:0;o.bad+=r.bad}return Object.values(m).map(o=>({...o,sale:Math.round(o.sale*100)/100})).sort((a,b)=>a.day<b.day?1:-1)}});
const Z={d:null};
const sDay=()=>{const l=rowsOf('sale_day');return l.find(r=>r.day===Z.d)||l.find(r=>!r.partial)||l[0]};
const drawS=()=>['sday','stot','slow','sbad','stab'].forEach(n=>dash.draw(n));
dash.draw('sday',e=>{const c=sDay(),y=plus(now(),-1);e.replaceChildren(...rowsOf('sale_day').map(r=>new Option(r.day+' '+WD[day(r.day).getUTCDay()]+(r.day===now()?' (today, not finished)':r.day===y?' (yesterday)':''),r.day)));if(c)e.value=c.day;e.onchange=()=>{Z.d=e.value;drawS()}});
const sNum=(n,f,fmt)=>dash.draw(n,e=>{const c=sDay();if(!c){e.textContent='—';return}const s=el('span',fmt(c[f]));s.dataset.source='sale_day';s.dataset.field=f;s.dataset.where='day='+c.day;e.replaceChildren(s)});
sNum('stot','sale',x=>'RM'+f2(x));sNum('slow','low',String);sNum('sbad','bad',String);
dash.draw('stab',e=>{const c=sDay();e.replaceChildren(...(c?rowsOf('sale_m').filter(r=>r.day===c.day):[]).map(r=>{const t=el('tr');t.dataset.key=r.key;const df=el('td',r.diff===null?'':(r.diff>0?'+':'')+r.diff,'n');if(r.low)df.style.color='var(--color-bad)';const p=el('td',r.place);if(r.low)p.style.color='var(--color-bad)';t.append(p,el('td',f2(r.sale),'n'),el('td',r.usual===null?'':f2(r.usual),'n'),df,el('td',r.qty,'n'),el('td',r.bad||'','n'),el('td',r.sys));return t}))});
dash.draw('sat',e=>{const a=rowsOf('sales').map(r=>r.at||'').sort().pop();e.textContent=a?new Date(a).toLocaleString('en-GB',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—'});
dash.draw('snone',e=>{const h=new Set(rowsOf('sale_m').map(r=>r.place)),f=rowsOf('fleet').filter(m=>!m.place.startsWith('(')&&!h.has(m.place)).map(m=>m.place);e.textContent=h.size?f.join(', ')||'none':'—'});
start();
return stop;
}
