import http from 'node:http';

const OWNER_ID='3361f235-cf85-4678-b7ab-87068f06c207';
const OTHER_ID='11111111-2222-3333-4444-555555555555';
const AUTOPILOT='test-autopilot-secret';
let calls=[];          // every backend call this test made
let external=[];       // any fetch that left the mock

function send(res,code,obj){const b=obj===undefined?'':JSON.stringify(obj);res.writeHead(code,{'content-type':'application/json'});res.end(b);}

const server=http.createServer((req,res)=>{
  let body='';
  req.on('data',c=>body+=c);
  req.on('end',()=>{
    const url=new URL(req.url,'http://x');
    const p=url.pathname;
    calls.push({m:req.method,p,body:body.slice(0,120)});
    if(p==='/auth/v1/user'){
      const a=req.headers['authorization']||'';
      if(a==='Bearer owner-token')return send(res,200,{id:OWNER_ID,email:'hazemnaw48@gmail.com',email_confirmed_at:'2026-01-01T00:00:00Z'});
      if(a==='Bearer stranger-token')return send(res,200,{id:OTHER_ID,email:'stranger@example.com',email_confirmed_at:'2026-01-01T00:00:00Z'});
      return send(res,401,{msg:'invalid token'});
    }
    if(p==='/rest/v1/rpc/zoz_check_autopilot_secret'){
      let t=null; try{t=JSON.parse(body).p_token}catch{}
      return send(res,200,t===AUTOPILOT);
    }
    if(p==='/rest/v1/rpc/zoz_internal_owner_id') return send(res,200,OWNER_ID);
    if(p==='/rest/v1/rpc/zoz_pro_tiktok_get_app_credentials') return send(res,200,{client_key:'test-client-key',client_secret:'test-client-secret'});
    if(p==='/rest/v1/zoz_pro_social_channels'){
      if(url.search.includes('connection_status=eq.connected'))return send(res,200,[]);
      return send(res,200,[{slot_key:'tiktok_1',display_name:'Hazem Now',handle:'@hazem',platform_user_id:'openid-1',connection_status:'connected',scopes:['user.info.basic'],token_expires_at:'2030-01-01T00:00:00Z',capabilities:[],metadata:{},last_synced_at:null}]);
    }
    if(p==='/rest/v1/zoz_pro_video_intake_assets') return send(res,200,[]);
    if(p.startsWith('/rest/v1/')){ if(req.method==='POST')return send(res,201,[{id:'99999999-8888-7777-6666-555555555555'}]); return send(res,204,undefined);}
    if(p.startsWith('/storage/v1/')) return send(res,404,{error:'not found'});
    return send(res,404,{error:'unmocked '+p});
  });
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const port=server.address().port;
const BASE=`http://127.0.0.1:${port}`;

// Count anything that leaves the mock (TikTok API, Gemini, any provider) and refuse it.
const realFetch=globalThis.fetch;
globalThis.fetch=(input,init)=>{
  const u=typeof input==='string'?input:input.url;
  if(!u.startsWith(BASE)){ external.push(u); return Promise.reject(new Error('external fetch blocked: '+u)); }
  return realFetch(input,init);
};

Object.assign(process.env,{
  SUPABASE_URL:BASE,
  SUPABASE_SERVICE_ROLE_KEY:'test-service-key',
  SUPABASE_ANON_KEY:'test-anon-key',
  ZOZ_OWNER_EMAIL:'hazemnaw48@gmail.com',
});
globalThis.Deno={env:{get:k=>process.env[k]??''},serve:h=>{globalThis.__handler=h;}};
await import('file://'+process.env.FN_PATH);
const handler=globalThis.__handler;

async function call(body,headers){
  calls=[]; external=[];
  const req=new Request(BASE+'/functions/v1/zoz-pro-tiktok',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const r=await handler(req);
  const t=await r.text();
  const rpc=calls.filter(c=>c.p.startsWith('/rest/v1/rpc/')).length;
  const rpcOther=calls.filter(c=>c.p.startsWith('/rest/v1/rpc/')&&!c.p.endsWith('zoz_check_autopilot_secret')).length;
  const tables=calls.filter(c=>c.p.startsWith('/rest/v1/')&&!c.p.startsWith('/rest/v1/rpc/')).length;
  const storage=calls.filter(c=>c.p.startsWith('/storage/v1/')).length;
  return {status:r.status,body:t.slice(0,90),rpc,rpcOther,tables,storage,external:external.length};
}
const AUT={'x-zoz-autopilot-token':AUTOPILOT};
const OWNER={'authorization':'Bearer owner-token'};
const STRANGER={'authorization':'Bearer stranger-token'};
const A={action:'analytics',slot_key:'tiktok_1'};

const tests=[
  {n:'بلا مصادقة / analytics', body:A, h:{}, want:401},
  {n:'جلسة غير المالك / accounts', body:{action:'accounts'}, h:STRANGER, want:401},
  {n:'جلسة المالك / analytics', body:A, h:OWNER, want:409},
  {n:'جلسة المالك / accounts', body:{action:'accounts'}, h:OWNER, want:200},
  {n:'السر / analytics', body:A, h:AUT, want:403, zeroData:true},
  {n:'السر / accounts', body:{action:'accounts'}, h:AUT, want:403, zeroData:true},
  {n:'السر / assets', body:{action:'assets'}, h:AUT, want:403, zeroData:true},
  {n:'السر / start', body:{action:'start'}, h:AUT, want:403, zeroData:true},
  {n:'السر / upload_inbox', body:{action:'upload_inbox'}, h:AUT, want:403, zeroData:true},
  {n:'السر / upload_status', body:{action:'upload_status'}, h:AUT, want:403, zeroData:true},
  {n:'السر / بلا action إطلاقًا', body:{slot_key:'tiktok_1'}, h:AUT, want:403, zeroData:true},
  {n:'سر خاطئ / analytics', body:A, h:{'x-zoz-autopilot-token':'wrong-secret'}, want:401},
];

let pass=0, fail=0;
const label=process.env.LABEL;
for(const t of tests){
  const r=await call(t.body,t.h);
  const checks=[['status',r.status===t.want,`${r.status} (متوقع ${t.want})`]];
  if(t.zeroData){
    checks.push(['جداول',r.tables===0,`${r.tables}`]);
    checks.push(['تخزين',r.storage===0,`${r.storage}`]);
    checks.push(['مزوّد خارجي',r.external===0,`${r.external}`]);
    checks.push(['RPC غير فحص السر',r.rpcOther===0,`${r.rpcOther}`]);
    checks.push(['RPC فحص السر',r.rpc===1,`${r.rpc}`]);
  }
  const ok=checks.every(c=>c[1]);
  ok?pass++:fail++;
  console.log(`${label} | ${ok?'PASS':'FAIL'} | ${t.n.padEnd(30)} | ${checks.map(c=>`${c[0]}:${c[2]}`).join(' · ')}`);
}
console.log(`${label} | الإجمالي ${tests.length} · ناجح ${pass} · فاشل ${fail}`);
server.close();
process.exit(fail===0?0:1);
