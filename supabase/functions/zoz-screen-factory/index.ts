import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

// Owner pause (row zoz_pro_agent_memory/company_autonomy_controls). Fail closed when unreadable.
async function autonomyStopReason(client:any,ownerId:string):Promise<string|null>{
  try{
    const {data,error}=await client.from("zoz_pro_agent_memory").select("content").eq("owner_id",ownerId).eq("memory_key","company_autonomy_controls").order("updated_at",{ascending:false}).limit(1);
    if(error)return "autonomy_controls_unreadable";
    const c=Array.isArray(data)&&data[0]?data[0].content:null;
    return c&&typeof c==="object"&&c.paused===true?"autonomy_paused":null;
  }catch{return "autonomy_controls_unreadable";}
}


// zoz-screen-factory v6 (draft, NOT DEPLOYED — owner order 2026-12-03 "امر التشغيل 2/5").
// Wires enqueue -> current source-writer adapter (zoz-app-factory-source-write) -> current
// build/test (native-product-factory.yml) with idempotency, lease/heartbeat, retry/recovery.
// No schema changes: lease/heartbeat/retry state lives in existing payload/result jsonb, and
// job.status stays inside the existing CHECK constraint (queued/awaiting_code_adapter/
// running/succeeded/failed/awaiting_owner_approval/cancelled); the build-wait sub-state is
// result.phase = "source_write" | "building".
// A screen is only marked implemented after the workflow concludes success AND a verifiable
// artifact is recorded on the job.

const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const OWNER="3361f235-cf85-4678-b7ab-87068f06c207";
const PROJECT="78093396-e284-48e6-a90b-f7397eef1a9e"; // default (MEHWAR) screen-factory project; actions accept an explicit project_id for isolated fixtures.
const WRITER_FUNCTION="zoz-app-factory-source-write";
const BUILD_WORKFLOW=".github/workflows/native-product-factory.yml";
const LEASE_MS=10*60*1000;          // a claimed job is owned by one worker for 10 minutes
const MAX_RETRIES=2;                // pre-commit (writer) failures retry at most twice
const RETRY_BACKOFF_MS=5*60*1000;   // linear backoff base between retries
const MAX_RUN_MISSES=20;            // ticks without finding a workflow run before failing
const clean=(v:unknown,n=300)=>String(v??"").replace(/[\u0000-\u001f]/g,"").trim().slice(0,n);

function leaseState(now:Date,workerId:string){
  return {owner:workerId,acquired_at:now.toISOString(),expires_at:new Date(now.getTime()+LEASE_MS).toISOString(),heartbeat_at:now.toISOString()};
}
function leaseExpired(job:any,now:Date){
  const exp=job?.result?.lease?.expires_at;
  return !exp||Number.isNaN(Date.parse(exp))||Date.parse(exp)<now.getTime();
}
async function githubToken(admin:any){
  const {data,error}=await admin.rpc("zoz_get_external_tool_secret",{p_owner_id:OWNER,p_tool_key:"github"});
  if(error||!data)throw new Error("github_private_source_credential_missing");
  let t=typeof data==="string"?data:"";
  try{const v=JSON.parse(t);t=typeof v==="string"?v:(v.token||v.access_token||v.api_key||v.secret||v.default||"");}catch{}
  if(t.length<20)throw new Error("github_credential_invalid");
  return t;
}
async function gh(token:string,path:string,method="GET",body?:unknown){
  const r=await fetch("https://api.github.com"+path,{method,headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json","User-Agent":"ZOZ-Screen-Factory"},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(25000)});
  const t=await r.text();let d:any={};try{d=t?JSON.parse(t):{};}catch{}
  if(!r.ok)throw new Error("github_"+r.status+"_"+clean(d.message,180));
  return d;
}
// Pre-commit failures retry (new attempt can still succeed); post-commit failures are
// terminal because the writer's request_id idempotency would replay the same commit.
async function failJob(admin:any,job:any,code:string,message:string,now:Date,retryable:boolean){
  const retries=Number(job.payload?.retry_count||0);
  if(retryable&&retries<MAX_RETRIES){
    const next=new Date(now.getTime()+RETRY_BACKOFF_MS*(retries+1)).toISOString();
    await admin.from("zoz_pro_screen_factory_jobs").update({status:"queued",error_code:code,error_message:clean(message,300),payload:{...(job.payload||{}),retry_count:retries+1},result:{...(job.result||{}),lease:null,phase:null,next_retry_at:next,last_error:{code,message:clean(message,300),at:now.toISOString()}}}).eq("id",job.id).eq("owner_id",OWNER);
    return {retried:true,retry_count:retries+1,next_retry_at:next};
  }
  await admin.from("zoz_pro_screen_factory_jobs").update({status:"failed",error_code:code,error_message:clean(message,300),completed_at:now.toISOString(),result:{...(job.result||{}),lease:null,last_error:{code,message:clean(message,300),at:now.toISOString()}}}).eq("id",job.id).eq("owner_id",OWNER);
  return {retried:false,failed:true};
}

Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({ok:false,error:"method_not_allowed"},405);
 try{
  const url=Deno.env.get("SUPABASE_URL")||"", anon=Deno.env.get("SUPABASE_ANON_KEY")||"", service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
  if(!url||!anon||!service)return reply({ok:false,error:"server_not_configured"},503);
  const auth=req.headers.get("Authorization")||"", token=auth.replace(/^Bearer\s+/i,"");
  if(!token)return reply({ok:false,error:"unauthorized"},401);
  const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
  const {data:{user},error}=await userClient.auth.getUser(token);
  if(error||!user)return reply({ok:false,error:"unauthorized"},401);
  if(user.id!==OWNER)return reply({ok:false,error:"owner_only"},403);
  const admin=createClient(url,service,{auth:{persistSession:false}});
  const body=await req.json(), action=String(body.action||"list");
  if(action!=="list"){const stop=await autonomyStopReason(admin,OWNER);if(stop)return reply({ok:false,error:stop,paused:stop==="autonomy_paused"},stop==="autonomy_paused"?423:503);}
  const projectId=/^[0-9a-f-]{36}$/i.test(String(body.project_id||""))?String(body.project_id):PROJECT;

  if(action==="list"){
   const [screens,jobs,project]=await Promise.all([
    admin.from("zoz_pro_screen_factory_screens").select("id,screen_key,title_ar,route_path,implementation_status,source_file_path,preview_url,version_number,notes,updated_at").eq("owner_id",OWNER).eq("project_id",projectId).order("screen_key"),
    admin.from("zoz_pro_screen_factory_jobs").select("id,screen_id,job_type,status,execution_adapter,branch_name,commit_sha,workflow_run_url,result,error_code,created_at,completed_at").eq("owner_id",OWNER).eq("project_id",projectId).order("created_at",{ascending:false}).limit(25),
    admin.from("zoz_pro_android_app_projects").select("repository,branch,metadata").eq("owner_id",OWNER).eq("id",projectId).single()
   ]);
   if(screens.error||jobs.error||project.error||!project.data)return reply({ok:false,error:"database_read_failed"},500);
   const control=project.data.metadata?.control_plane||{};
   const privateSourceVerified=Boolean(project.data.repository)&&control.private_source_repository_status==="verified_private";
   const sourceWriterConnected=control.source_writer_status==="connected";
   const canExecute=privateSourceVerified&&sourceWriterConnected;
   return reply({
    ok:true,screens:screens.data||[],jobs:jobs.data||[],
    source_gate:{repository_configured:Boolean(project.data.repository),branch_configured:Boolean(project.data.branch),private_source_verified:privateSourceVerified,source_writer_connected:sourceWriterConnected,can_execute:canExecute},
    adapter_status:canExecute?"private_source_writer_ready":"blocked_private_source_or_writer_missing"
   });
  }

  if(action==="enqueue"){
   const key=String(body.screen_key||"").toLowerCase(), type=String(body.job_type||"implement_screen");
   const allowed=["register_design","implement_screen","integrate_backend","qa_review","build_preview"];
   if(!/^[a-z][a-z0-9_-]{1,79}$/.test(key)||!allowed.includes(type))return reply({ok:false,error:"invalid_job"});
   const {data:screen,error:screenError}=await admin.from("zoz_pro_screen_factory_screens").select("id,screen_key,title_ar,source_file_path,implementation_status").eq("owner_id",OWNER).eq("project_id",projectId).eq("screen_key",key).maybeSingle();
   if(screenError||!screen)return reply({ok:false,error:"screen_not_found"},404);
   if(type!=="register_design"){
    const {data:project,error:projectError}=await admin.from("zoz_pro_android_app_projects").select("repository,branch,metadata").eq("owner_id",OWNER).eq("id",projectId).single();
    if(projectError||!project)return reply({ok:false,error:"project_source_check_failed"},500);
    const control=project.metadata?.control_plane||{};
    const privateSourceVerified=Boolean(project.repository)&&control.private_source_repository_status==="verified_private";
    if(!privateSourceVerified)return reply({ok:false,error:"private_source_repository_required",execution_blocked:true,required_status:"verified_private"},409);
    if(control.source_writer_status!=="connected")return reply({ok:false,error:"source_writer_adapter_not_connected",execution_blocked:true},409);
   }
   const idempotency=String(body.idempotency_key||crypto.randomUUID()).slice(0,120);
   const {data:existing}=await admin.from("zoz_pro_screen_factory_jobs").select("id,status").eq("owner_id",OWNER).eq("idempotency_key",idempotency).maybeSingle();
   if(existing)return reply({ok:true,job:existing,reused:true});
   const {data:job,error:insertError}=await admin.from("zoz_pro_screen_factory_jobs").insert({owner_id:OWNER,project_id:projectId,screen_id:screen.id,job_type:type,payload:{screen_key:key,source_file_path:screen.source_file_path,design_source:"approved_stitch_design",requested_via:"screen_factory_ui",source_policy:"private_only",retry_count:0},status:"awaiting_code_adapter",execution_adapter:type==="register_design"?"design_registry_only":"zoz_private_source_writer",idempotency_key:idempotency}).select("id,screen_id,job_type,status,execution_adapter,created_at").single();
   if(insertError||!job)return reply({ok:false,error:"job_insert_failed"},500);
   await admin.from("zoz_pro_screen_factory_screens").update({last_job_id:job.id,updated_at:new Date().toISOString()}).eq("id",screen.id).eq("owner_id",OWNER);
   // Wiring: with auto_execute the freshly enqueued job immediately enters the
   // source-writer -> build pipeline instead of waiting for a separate execute call.
   if(body.auto_execute===true&&type!=="register_design"){
    const run=await executeJob(admin,url,auth,String(job.id),projectId);
    return reply({ok:true,job,execution:run},run.ok?200:502);
   }
   return reply({ok:true,job});
  }

  if(action==="execute"){
   const jobId=String(body.job_id||"");
   if(!/^[0-9a-f-]{36}$/i.test(jobId))return reply({ok:false,error:"valid_job_id_required"},400);
   const run=await executeJob(admin,url,auth,jobId,projectId);
   return reply(run,run.ok?200:(run.error==="job_not_claimable"?409:502));
  }

  if(action==="tick"){
   // Heartbeat + progress: advance running jobs, finalize finished builds.
   const limit=Math.min(Math.max(Number(body.limit)||5,1),10);
   const {data:jobs,error:jobsError}=await admin.from("zoz_pro_screen_factory_jobs").select("*").eq("owner_id",OWNER).eq("project_id",projectId).eq("status","running").order("created_at",{ascending:true}).limit(limit);
   if(jobsError)return reply({ok:false,error:"database_read_failed"},500);
   const results=[];
   for(const job of jobs||[])results.push(await advanceJob(admin,job));
   return reply({ok:true,advanced:results});
  }

  if(action==="recover"){
   // Recovery: requeue running jobs whose lease expired (worker died) and report due retries.
   const now=new Date();
   const {data:jobs,error:jobsError}=await admin.from("zoz_pro_screen_factory_jobs").select("*").eq("owner_id",OWNER).eq("project_id",projectId).in("status",["running","queued"]).order("created_at",{ascending:true}).limit(50);
   if(jobsError)return reply({ok:false,error:"database_read_failed"},500);
   const recovered=[],due=[];
   for(const job of jobs||[]){
    if(job.status==="running"&&leaseExpired(job,now)){
     const recoveries=Number(job.payload?.recovery_count||0);
     await admin.from("zoz_pro_screen_factory_jobs").update({status:"queued",payload:{...(job.payload||{}),recovery_count:recoveries+1},result:{...(job.result||{}),lease:null,recovered_at:now.toISOString(),recovery_reason:"lease_expired"}}).eq("id",job.id).eq("owner_id",OWNER);
     recovered.push({id:job.id,recovery_count:recoveries+1});
    }else if(job.status==="queued"){
     const next=job.result?.next_retry_at;
     if(!next||Date.parse(next)<=now.getTime())due.push(job.id);
    }
   }
   return reply({ok:true,recovered,due_for_execute:due});
  }

  return reply({ok:false,error:"unsupported_action"},400);
 }catch(e){return reply({ok:false,error:e instanceof Error?e.message:"internal_error"},500)}
});

// Claim one job under a lease and drive it through the current source-writer adapter,
// which commits screen source to the private repository and dispatches the current
// build/test workflow. Idempotent: the writer receives request_id = job id and
// short-circuits a repeated call; claiming is a conditional status update.
async function executeJob(admin:any,url:string,auth:string,jobId:string,projectId:string){
 const now=new Date(),workerId="screen-factory-"+crypto.randomUUID().slice(0,8);
 const {data:job,error:jobError}=await admin.from("zoz_pro_screen_factory_jobs").select("*").eq("owner_id",OWNER).eq("id",jobId).maybeSingle();
 if(jobError||!job)return {ok:false,error:"job_not_found"};
 if(job.project_id!==projectId)return {ok:false,error:"job_project_mismatch"};
 if(["succeeded","failed","cancelled","awaiting_owner_approval"].includes(String(job.status)))return {ok:false,error:"job_not_claimable",status:job.status};
 if(job.status==="running"&&!leaseExpired(job,now))return {ok:false,error:"job_not_claimable",status:job.status,lease:job.result?.lease||null};
 if(job.status==="queued"&&job.result?.next_retry_at&&Date.parse(job.result.next_retry_at)>now.getTime())return {ok:false,error:"job_not_claimable",status:"queued",next_retry_at:job.result.next_retry_at};
 // Sequential build gate: the factory workflow cancels an in-progress run for the same branch+product
 // (concurrency group native-product-<ref>-<product_key>, cancel-in-progress). Never start a writer
 // call for one screen while a sibling job of this project still owns a live build.
 if(String(job.result?.phase||"")!=="building"){
  const {data:siblings}=await admin.from("zoz_pro_screen_factory_jobs").select("id,result").eq("owner_id",OWNER).eq("project_id",projectId).eq("status","running").neq("id",job.id).limit(25);
  const live=(siblings||[]).find((x:any)=>x.result?.phase==="building"&&x.result?.lease?.expires_at&&Date.parse(String(x.result.lease.expires_at))>now.getTime());
  if(live)return {ok:false,error:"build_in_progress",gated:true,blocking_job_id:live.id,status:job.status};
 }
 const {data:claimed}=await admin.from("zoz_pro_screen_factory_jobs").update({status:"running",started_at:now.toISOString(),error_code:null,error_message:null,result:{...(job.result||{}),lease:leaseState(now,workerId),phase:"source_write",attempt_started_at:now.toISOString()}}).eq("id",job.id).eq("owner_id",OWNER).in("status",["awaiting_code_adapter","queued","running"]).select("id").maybeSingle();
 if(!claimed)return {ok:false,error:"job_not_claimable",status:job.status};
 const {data:screen,error:screenError}=await admin.from("zoz_pro_screen_factory_screens").select("id,screen_key,title_ar,source_file_path,specification,data_contract,acceptance_criteria,implementation_status").eq("owner_id",OWNER).eq("id",job.screen_id).maybeSingle();
 if(screenError||!screen){const f=await failJob(admin,job,"screen_read_failed","screen row unavailable",now,false);return {ok:false,error:"screen_read_failed",...f};}
 let writerResponse:any=null;
 try{
  const resp=await fetch(url+"/functions/v1/"+WRITER_FUNCTION,{method:"POST",headers:{Authorization:auth,"Content-Type":"application/json"},body:JSON.stringify({project_id:projectId,request_id:job.id,factory_job:true,screen:{screen_key:screen.screen_key,title_ar:screen.title_ar,source_file_path:screen.source_file_path||job.payload?.source_file_path||"",specification:screen.specification||{},data_contract:screen.data_contract||{},acceptance_criteria:screen.acceptance_criteria||{},job_type:job.job_type},}),signal:AbortSignal.timeout(120000)});
  writerResponse=await resp.json().catch(()=>({}));
  if(!resp.ok||writerResponse?.ok!==true)throw new Error("writer_"+resp.status+"_"+clean(writerResponse?.error||"writer_failed",180));
 }catch(e){
  const f=await failJob(admin,{...job,status:"running"},e instanceof Error&&e.message.startsWith("writer_")?"source_writer_rejected":"source_writer_unreachable",e instanceof Error?e.message:"writer call failed",now,true);
  return {ok:false,error:"source_writer_failed",...f};
 }
 const buildingAt=new Date();
 const result={...(job.result||{}),lease:{owner:workerId,acquired_at:now.toISOString(),expires_at:new Date(buildingAt.getTime()+LEASE_MS).toISOString(),heartbeat_at:buildingAt.toISOString()},phase:"building",run_misses:0,writer:{request_id:job.id,model:writerResponse.model||null,files:writerResponse.files||[],workflow_dispatch:writerResponse.workflow_dispatch||null,build_record_id:writerResponse.build_record?.id||null},idempotent:writerResponse.idempotent===true};
 await admin.from("zoz_pro_screen_factory_jobs").update({status:"running",branch_name:writerResponse.branch||null,commit_sha:writerResponse.commit||writerResponse.source_commit||null,workflow_run_id:writerResponse.build_record?.workflow_run_id||null,workflow_run_url:writerResponse.build_record?.workflow_run_url||null,result}).eq("id",job.id).eq("owner_id",OWNER);
 return {ok:true,job_id:job.id,status:"running",phase:"building",branch:writerResponse.branch||null,commit_sha:writerResponse.commit||writerResponse.source_commit||null,workflow_dispatch:writerResponse.workflow_dispatch||null,idempotent:writerResponse.idempotent===true};
}

// Heartbeat a running job and, when its build phase's workflow run is finished, verify the
// artifact and only then mark the screen implemented.
async function advanceJob(admin:any,job:any){
 const now=new Date();
 if(leaseExpired(job,now))return {id:job.id,status:job.status,note:"lease_expired_needs_recover"};
 if(job.result?.phase!=="building"){
  const hb={owner:job.result?.lease?.owner||"unknown",acquired_at:job.result?.lease?.acquired_at||now.toISOString(),expires_at:new Date(now.getTime()+LEASE_MS).toISOString(),heartbeat_at:now.toISOString()};
  await admin.from("zoz_pro_screen_factory_jobs").update({result:{...(job.result||{}),lease:hb}}).eq("id",job.id).eq("owner_id",OWNER);
  return {id:job.id,status:job.status,phase:job.result?.phase||null,note:"heartbeat_only"};
 }
 const token=await githubToken(admin);
 const {data:project,error:projectError}=await admin.from("zoz_pro_android_app_projects").select("repository,branch,metadata").eq("owner_id",OWNER).eq("id",job.project_id).single();
 if(projectError||!project)return {id:job.id,error:"project_read_failed"};
 const repoFull=String(project.metadata?.control_plane?.repository_full_name||"")||String(project.repository||"").replace(/^https:\/\/github\.com\//,"");
 if(!repoFull)return {id:job.id,error:"repository_unresolved"};
 const commit=String(job.commit_sha||"");
 let run:any=null;
 if(job.workflow_run_id){
  run=await gh(token,"/repos/"+repoFull+"/actions/runs/"+job.workflow_run_id).catch(()=>null);
 }
 if(!run&&commit){
  const runs=await gh(token,"/repos/"+repoFull+"/actions/runs?head_sha="+encodeURIComponent(commit)+"&per_page=10").catch(()=>null);
  run=(runs?.workflow_runs||[]).find((x:any)=>x.path===BUILD_WORKFLOW)||runs?.workflow_runs?.[0]||null;
 }
 const heartbeat={owner:job.result?.lease?.owner||"unknown",acquired_at:job.result?.lease?.acquired_at||now.toISOString(),expires_at:new Date(now.getTime()+LEASE_MS).toISOString(),heartbeat_at:now.toISOString()};
 if(!run){
  const misses=Number(job.result?.run_misses||0)+1;
  if(misses>MAX_RUN_MISSES){
   const f=await failJob(admin,job,"build_run_missing","no workflow run found for commit "+commit,now,false);
   return {id:job.id,status:f.failed?"failed":"queued",error:"build_run_missing",...f};
  }
  await admin.from("zoz_pro_screen_factory_jobs").update({result:{...(job.result||{}),lease:heartbeat,run_misses:misses}}).eq("id",job.id).eq("owner_id",OWNER);
  return {id:job.id,status:job.status,note:"heartbeat_run_not_found_yet",run_misses:misses};
 }
 if(run.status!=="completed"){
  await admin.from("zoz_pro_screen_factory_jobs").update({workflow_run_id:String(run.id),workflow_run_url:run.html_url||null,result:{...(job.result||{}),lease:heartbeat,run_status:run.status,run_misses:0}}).eq("id",job.id).eq("owner_id",OWNER);
  return {id:job.id,status:"running",phase:"building",workflow_run_id:run.id,run_status:run.status};
 }
 if(run.conclusion!=="success"){
  const f=await failJob(admin,job,"build_"+String(run.conclusion||"failed"),"workflow "+run.id+" concluded "+run.conclusion,now,false);
  await syncBuildRecord(admin,job,run,null,"failed");
  return {id:job.id,status:f.failed?"failed":"queued",workflow_run_id:run.id,conclusion:run.conclusion,...f};
 }
 // Tests passed (lint + build + smoke steps are required steps of the current workflow);
 // verify a real artifact before touching the screen.
 const productKey=String(project.metadata?.product_key||project.metadata?.control_plane?.product_key||"");
 const platform=String(project.metadata?.platform||project.metadata?.product_platform||"android_web");
 const artifacts=await gh(token,"/repos/"+repoFull+"/actions/runs/"+run.id+"/artifacts?per_page=30").catch(()=>null);
 const expectedPrefix=(productKey?productKey+"-"+platform+"-":"");
 const artifact=(artifacts?.artifacts||[]).find((a:any)=>!a.expired&&(expectedPrefix?String(a.name).startsWith(expectedPrefix):true))||null;
 if(!artifact){
  const f=await failJob(admin,job,"artifact_missing","workflow "+run.id+" succeeded but no verifiable artifact found",now,false);
  await syncBuildRecord(admin,job,run,null,"artifact_missing");
  return {id:job.id,status:f.failed?"failed":"queued",workflow_run_id:run.id,conclusion:"success",artifact:"missing",...f};
 }
 const doneAt=new Date().toISOString();
 const verification={artifact_id:String(artifact.id),artifact_name:artifact.name,artifact_size_bytes:artifact.size_in_bytes,artifact_created_at:artifact.created_at,workflow_run_id:String(run.id),workflow_run_url:run.html_url,conclusion:run.conclusion,verified_at:doneAt};
 await admin.from("zoz_pro_screen_factory_jobs").update({status:"succeeded",workflow_run_id:String(run.id),workflow_run_url:run.html_url||null,completed_at:doneAt,result:{...(job.result||{}),lease:null,phase:"done",verification,run_status:"completed"}}).eq("id",job.id).eq("owner_id",OWNER);
 await syncBuildRecord(admin,job,run,artifact,"succeeded");
 await admin.from("zoz_pro_screen_factory_screens").update({implementation_status:"implemented",last_job_id:job.id,updated_at:doneAt}).eq("id",job.screen_id).eq("owner_id",OWNER).eq("project_id",job.project_id);
 return {id:job.id,status:"succeeded",workflow_run_id:run.id,artifact_id:artifact.id,artifact_name:artifact.name,screen_marked:"implemented"};
}

async function syncBuildRecord(admin:any,job:any,run:any,artifact:any,status:string){
 const buildId=job.result?.writer?.build_record_id;
 if(!buildId)return;
 try{await admin.from("zoz_pro_android_app_builds").update({workflow_run_id:String(run.id),workflow_run_url:run.html_url||null,build_status:status,artifact_id:artifact?String(artifact.id):null,artifact_name:artifact?artifact.name:null,completed_at:new Date().toISOString()}).eq("id",buildId).eq("owner_id",OWNER);}catch{}
}
