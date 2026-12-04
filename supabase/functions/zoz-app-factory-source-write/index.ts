import { createClient } from "npm:@supabase/supabase-js@2";

// Owner pause (row zoz_pro_agent_memory/company_autonomy_controls). Fail closed when unreadable.
async function autonomyStopReason(client:any,ownerId:string):Promise<string|null>{
  try{
    const {data,error}=await client.from("zoz_pro_agent_memory").select("content").eq("owner_id",ownerId).eq("memory_key","company_autonomy_controls").order("updated_at",{ascending:false}).limit(1);
    if(error)return "autonomy_controls_unreadable";
    const c=Array.isArray(data)&&data[0]?data[0].content:null;
    return c&&typeof c==="object"&&c.paused===true?"autonomy_paused":null;
  }catch{return "autonomy_controls_unreadable";}
}


// zoz-app-factory-source-write v5 (draft, NOT DEPLOYED — owner order 2026-12-03 "امر التشغيل 2/5").
// Adds a screen-job mode so zoz-screen-factory can drive per-screen source writes through
// this current adapter instead of a new factory. The legacy whole-product mode is unchanged.
// Screen mode gates on the project's control_plane verification, writes only the screen's
// source file(s), keeps request_id idempotency (request_id = screen-factory job id), then
// dispatches the current build/test workflow (native-product-factory.yml).

const OWNER="3361f235-cf85-4678-b7ab-87068f06c207";
const REPO="hazemnaw48-coder/zoz-content-production-studio-source";
const WORKFLOW=".github/workflows/native-product-factory.yml";
const cors={"Access-Control-Allow-Origin":"https://hazemnaw48-coder.github.io","Access-Control-Allow-Headers":"authorization, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const reply=(d:unknown,s=200)=>new Response(JSON.stringify(d),{status:s,headers:cors});
const clean=(v:unknown,n=1000)=>String(v??"").replace(/[\u0000-\u001f]/g,"").trim().slice(0,n);
async function gh(token:string,path:string,method="GET",body?:unknown){
 const r=await fetch("https://api.github.com"+path,{method,headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json","User-Agent":"ZOZ-Factory-Source-Writer"},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(25000)});
 const t=await r.text();let d:any={};try{d=t?JSON.parse(t):{}}catch{}
 if(!r.ok)throw new Error("github_"+r.status+"_"+clean(d.message,180));
 return d;
}
async function generate(name:string,purpose:string,meta:any,platform:string,screen:any){
 const keys=["GEMINI_API_KEY","GEMINI_API_KEY_ZOZ_NOW","GEMINI_API_KEY_ZOZ_MANAGER","GEMINI_API_KEY_ZOZ_HAZEM"].map(k=>Deno.env.get(k)||"").filter(Boolean);
 if(!keys.length)throw new Error("factory_model_key_missing");
 const screenBlock=screen?[
  "This request implements ONE registered factory screen inside the product. Keep the rest of the product coherent around it.",
  "Screen key: "+clean(screen.screen_key,80),
  "Screen title: "+clean(screen.title_ar,120),
  "Screen specification: "+clean(JSON.stringify(screen.specification||{}),3000),
  "Screen data contract: "+clean(JSON.stringify(screen.data_contract||{}),2000),
  "Screen acceptance criteria: "+clean(JSON.stringify(screen.acceptance_criteria||{}),2000)
 ].join("\n"):"";
 const prompt=[
 "You are the code implementation agent in the ZOZ private application factory. Produce complete working React 19 + TypeScript UI source for this product, not a splash screen.",
 "Implement requirements and workflows with functional local state, create/edit/delete/search/filter/navigation where appropriate, mobile-first Arabic RTL design, accessible labels and responsive layout. Use no new dependencies, no external CDN, no secrets, no eval, no dangerouslySetInnerHTML.",
 "The backend credentials and schema are not supplied. Do not pretend data is server-persisted or real customer operations; show a clear development/local-data indicator and document exact backend/RLS integrations still needed. No fake API or hard-coded claims of production.",
 "Return strict JSON only with exactly two files: {\"files\":[{\"path\":\"src/App.tsx\",\"content\":\"...\"},{\"path\":\"src/style.css\",\"content\":\"...\"}]}. No markdown. Each file <=25000 chars.",
 "src/App.tsx MUST end with a default export of the root component (export default function App or export default App); the product scaffold main.tsx does import App from './App'. Responses without a default export are rejected before commit.",
 "Name: "+clean(name,100),"Platform: "+clean(platform,30),"Problem: "+clean(purpose,1200),
 "Audience: "+clean(meta.audience,500),"Feature requirements: "+clean(meta.requested_features,4000),
 "Visual direction: "+clean(meta.visual_direction,1000),"Integrations: "+clean(meta.integrations,1200),
 "Privacy notes: "+clean(meta.data_security_notes,1200),
 screenBlock
 ].filter(Boolean).join("\n\n");
 let last="generation_failed";
 for(const model of ["gemini-3.8-flash","gemini-3.5-flash-lite"]){
  for(const key of [...new Set(keys)].slice(0,2)){
   try{
    const r=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+model+":generateContent?key="+encodeURIComponent(key),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{responseMimeType:"application/json",maxOutputTokens:8192,temperature:0.2}}),signal:AbortSignal.timeout(35000)});
    const d=await r.json().catch(()=>({}));if(!r.ok){last="model_http_"+r.status;continue;}
    const raw=String(d?.candidates?.[0]?.content?.parts?.map((x:any)=>x.text||"").join("\n")||"");const a=raw.indexOf("{"),b=raw.lastIndexOf("}");
    if(a<0||b<=a){last="invalid_model_json";continue;}
    const parsed=JSON.parse(raw.slice(a,b+1)),files:any[]=[];
    for(const x of Array.isArray(parsed.files)?parsed.files:[]){
     const path=String(x.path||""),content=String(x.content||"");
     if(["src/App.tsx","src/style.css"].includes(path)&&content.trim()&&content.length<=25000)files.push({path,content});
    }
    if(files.length===2&&files.some(x=>x.path==="src/App.tsx")&&files.some(x=>x.path==="src/style.css")){
     const app=files.find(x=>x.path==="src/App.tsx");
     if(/export\s+default/.test(String(app.content)))return {files,model};
     last="codegen_contract_violation_no_default_export";continue;
    }
    last="required_source_files_missing";
   }catch(e){last=clean(e instanceof Error?e.message:"generation_failed",160);}
  }
 }
 throw new Error("factory_codegen_"+last);
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({ok:false,error:"post_required"},405);
 try{
  const url=Deno.env.get("SUPABASE_URL")||"",anon=Deno.env.get("SUPABASE_ANON_KEY")||"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
  if(!url||!anon||!service)return reply({ok:false,error:"server_config_missing"},503);
  const auth=req.headers.get("Authorization")||"",token=auth.replace(/^Bearer\s+/i,"");
  if(!token||token===auth)return reply({ok:false,error:"sign_in_required"},401);
  const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await userClient.auth.getUser(token);const user=data?.user;
  if(error||!user||user.id!==OWNER||String(user.email||"").toLowerCase()!=="hazemnaw48@gmail.com"||!user.email_confirmed_at)return reply({ok:false,error:"owner_only"},403);
  const body=await req.json().catch(()=>({})),projectId=clean(body.project_id,80),requestId=clean(body.request_id,120)||crypto.randomUUID();
  if(!/^[0-9a-f-]{36}$/i.test(projectId))return reply({ok:false,error:"valid_project_id_required"},400);
  const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 {const stop=await autonomyStopReason(admin,user.id);if(stop)return reply({ok:false,error:stop,paused:stop==="autonomy_paused"},stop==="autonomy_paused"?423:503);}
  const {data:p,error:pe}=await admin.from("zoz_pro_android_app_projects").select("id,project_key,display_name,purpose,package_name,repository,branch,current_version,metadata").eq("id",projectId).eq("owner_id",user.id).maybeSingle();
  if(pe||!p)return reply({ok:false,error:"project_not_found_or_not_owned"},404);
  const meta=p.metadata&&typeof p.metadata==="object"?p.metadata:{};
  // Two accepted shapes, both private-source only:
  //  1. legacy factory product request (unchanged behavior);
  //  2. screen-factory job: factory_job=true + a valid screen payload + a project whose
  //     control plane has verified the private source repository.
  const screenReq=body.screen&&typeof body.screen==="object"?body.screen:null;
  const isScreenJob=body.factory_job===true&&!!screenReq&&/^[a-z][a-z0-9_-]{1,79}$/.test(String(screenReq.screen_key||""));
  const control=meta.control_plane&&typeof meta.control_plane==="object"?meta.control_plane:{};
  const legacyOk=meta.request_type==="owner_app_factory_request"&&Boolean(meta.source_provision_status||meta.source_commit);
  const screenJobOk=isScreenJob&&control.private_source_repository_status==="verified_private";
  if(p.repository!=="https://github.com/"+REPO||!String(p.branch||"").startsWith("products/")||(!legacyOk&&!screenJobOk)){
   return reply({ok:false,error:"project_is_not_a_factory_generated_private_product",write_blocked:true},409);
  }
  if(meta.last_factory_generation_request_id===requestId)return reply({ok:true,idempotent:true,source_commit:meta.last_factory_generation_commit,build_status:meta.last_factory_generation_status||"queued"},200);
  const secret=await admin.rpc("zoz_get_external_tool_secret",{p_owner_id:user.id,p_tool_key:"github"});
  if(secret.error||!secret.data)return reply({ok:false,error:"github_private_source_credential_missing"},503);
  let tokenValue=typeof secret.data==="string"?secret.data:"";
  try{const v=JSON.parse(tokenValue);tokenValue=typeof v==="string"?v:(v.token||v.access_token||v.api_key||v.secret||v.default||"");}catch{}
  if(tokenValue.length<20)return reply({ok:false,error:"github_credential_invalid"},503);
  const repo=await gh(tokenValue,"/repos/"+REPO);if(repo.private!==true||repo.owner?.login?.toLowerCase()!=="hazemnaw48-coder")return reply({ok:false,error:"private_owner_repo_verification_failed"},409);
  const branch=String(p.branch),folder=String(meta.product_folder||branch.slice("products/".length));
  if(!/^products\/[a-z0-9][a-z0-9-]{1,50}$/.test(branch)||folder!==branch.slice("products/".length))return reply({ok:false,error:"product_path_validation_failed"},409);
  const ref=await gh(tokenValue,"/repos/"+REPO+"/git/ref/heads/"+encodeURIComponent(branch)),baseSha=String(ref.object?.sha||"");
  if(!baseSha)return reply({ok:false,error:"branch_head_unavailable"},409);
  const code=await generate(clean(p.display_name,100),clean(p.purpose,1200),meta,clean(meta.platform||"android_web",30),screenJobOk?screenReq:null);
  const baseCommit=await gh(tokenValue,"/repos/"+REPO+"/git/commits/"+baseSha),entries:any[]=[];
  for(const file of code.files){
   const blob=await gh(tokenValue,"/repos/"+REPO+"/git/blobs","POST",{content:file.content,encoding:"utf-8"});
   entries.push({path:folder+"/"+file.path,mode:"100644",type:"blob",sha:blob.sha});
  }
  const tree=await gh(tokenValue,"/repos/"+REPO+"/git/trees","POST",{base_tree:baseCommit.tree.sha,tree:entries});
  const commitMessage=screenJobOk?"factory("+p.project_key+"): implement screen "+clean(screenReq.screen_key,80):"factory("+p.project_key+"): generate and update product UI source";
  const commit=await gh(tokenValue,"/repos/"+REPO+"/git/commits","POST",{message:commitMessage,tree:tree.sha,parents:[baseSha]});
  await gh(tokenValue,"/repos/"+REPO+"/git/refs/heads/"+encodeURIComponent(branch),"PATCH",{sha:commit.sha,force:false});
  let dispatch="accepted";
  try{await gh(tokenValue,"/repos/"+REPO+"/actions/workflows/"+WORKFLOW+"/dispatches","POST",{ref:branch,inputs:{product_path:folder,product_key:String(meta.product_key||p.project_key),platform:String(meta.platform||"android_web")}});}
  catch(e){dispatch="failed:"+clean(e instanceof Error?e.message:"dispatch_failed",160);}
  const now=new Date().toISOString(),newMeta={...meta,last_factory_generation_request_id:requestId,last_factory_generation_commit:commit.sha,last_factory_generation_model:code.model,last_factory_generation_files:code.files.map(x=>x.path),last_factory_generation_at:now,last_factory_workflow_dispatch:dispatch,last_factory_generation_status:"queued",latest_build_run:null,production_ready:false,...(screenJobOk?{last_factory_screen_job:{job_id:requestId,screen_key:String(screenReq.screen_key),at:now}}:{})};
  await admin.from("zoz_pro_android_app_projects").update({metadata:newMeta,updated_at:now}).eq("id",projectId).eq("owner_id",user.id);
  const {data:build}=await admin.from("zoz_pro_android_app_builds").insert({owner_id:user.id,project_id:projectId,version_name:clean(p.current_version||"0.1.0",40),branch,commit_sha:commit.sha,workflow_run_id:null,workflow_run_url:null,build_status:dispatch==="accepted"?"queued":"dispatch_failed",artifact_name:String(meta.product_key||p.project_key)+"-"+String(meta.platform||"android_web"),artifact_id:null,artifact_url:null,artifact_sha256:null,metadata:{factory_code_generation:true,model:code.model,files:code.files.map(x=>x.path),workflow:WORKFLOW,dispatch,...(screenJobOk?{factory_job_id:requestId,screen_key:String(screenReq.screen_key)}:{})},completed_at:null}).select("id,build_status").maybeSingle();
  try{await admin.from("zoz_pro_managed_app_audit").insert({owner_id:user.id,app_id:meta.managed_app_id||null,actor_type:"owner",actor_ref:user.id,event_type:screenJobOk?"factory.screen_source_generated_and_committed":"factory.source_generated_and_committed",status:dispatch==="accepted"?"succeeded":"pending",details:{project_id:projectId,branch,commit:commit.sha,files:code.files.map(x=>x.path),build_record_id:build?.id||null,workflow_dispatch:dispatch,...(screenJobOk?{screen_key:String(screenReq.screen_key),factory_job_id:requestId}:{})}});}catch{}
  return reply({ok:true,source_written:true,commit:commit.sha,branch,files:code.files.map(x=>x.path),model:code.model,workflow_dispatch:dispatch,build_record:build||null,...(screenJobOk?{screen_key:String(screenReq.screen_key),factory_job_id:requestId}:{}),production_ready:false},201);
 }catch(e){return reply({ok:false,error:clean(e instanceof Error?e.message:"factory_source_write_failed",300)},500);}
});
