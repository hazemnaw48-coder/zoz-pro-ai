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

const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-zoz-autopilot-token","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(b:unknown,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
const OWNER="3361f235-cf85-4678-b7ab-87068f06c207";
const PROJECT="78093396-e284-48e6-a90b-f7397eef1a9e";
const REPO="mehwar-saas";
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({ok:false,error:"post_required"},405);
 const url=Deno.env.get("SUPABASE_URL")||"",anon=Deno.env.get("SUPABASE_ANON_KEY")||"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
 if(!url||!anon||!service)return reply({ok:false,error:"server_config"},503);
 const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const ownerAuth=req.headers.get("Authorization")||"",ownerToken=ownerAuth.replace(/^Bearer\s+/i,"");
 let authorized=false;
 if(ownerToken&&ownerToken!==ownerAuth){
  const c=createClient(url,anon,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await c.auth.getUser(ownerToken);
  authorized=!error&&data.user?.id===OWNER&&!!data.user.email_confirmed_at;
 }
 if(!authorized){
  const presented=req.headers.get("x-zoz-autopilot-token")||"";
  const {data,error}=await admin.rpc("zoz_check_autopilot_secret",{p_token:presented});
  authorized=!error&&data===true;
 }
 if(!authorized)return reply({ok:false,error:"owner_or_internal_factory_auth_required"},401);
 {const stop=await autonomyStopReason(admin,OWNER);if(stop)return reply({ok:false,error:stop,paused:stop==="autonomy_paused"},stop==="autonomy_paused"?423:503);}
 const {data:secret,error:secretError}=await admin.rpc("zoz_get_external_tool_secret",{p_owner_id:OWNER,p_tool_key:"github"});
 if(secretError||!secret)return reply({ok:false,error:"github_credential_missing"},503);
 const ghHeaders={Authorization:"Bearer "+secret,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"};
 const me=await fetch("https://api.github.com/user",{headers:ghHeaders});
 if(!me.ok)return reply({ok:false,error:"github_auth_or_scope_invalid",github_status:me.status},502);
 const identity=await me.json();
 if(String(identity.login||"").toLowerCase()!=="hazemnaw48-coder")return reply({ok:false,error:"github_account_mismatch"},403);
 let repo:any=null,created=false;
 const check=await fetch("https://api.github.com/repos/"+identity.login+"/"+REPO,{headers:ghHeaders});
 if(check.ok)repo=await check.json();
 else if(check.status===404){
  const create=await fetch("https://api.github.com/user/repos",{method:"POST",headers:{...ghHeaders,"Content-Type":"application/json"},body:JSON.stringify({name:REPO,description:"مِحور | MEHWAR — private source repository for ZOZ internal software factory",private:true,auto_init:true,has_issues:true,has_projects:false,has_wiki:false})});
  if(!create.ok){const d=await create.json().catch(()=>({}));return reply({ok:false,error:"private_repository_creation_failed",github_status:create.status,detail:String(d.message||"").slice(0,250)},502)}
  repo=await create.json();created=true;
 }
 if(!repo||repo.private!==true)return reply({ok:false,error:"repository_not_private"},409);
 const branch=repo.default_branch||"main";
 const {data:project,error:projectError}=await admin.from("zoz_pro_android_app_projects").select("id,repository,branch,metadata").eq("id",PROJECT).eq("owner_id",OWNER).single();
 if(projectError||!project)return reply({ok:false,error:"factory_project_record_missing"},500);
 const metadata={...(project.metadata||{}),control_plane:{...((project.metadata||{}).control_plane||{}),private_source_repository_status:"verified_private",source_writer_status:"credential_verified_pending_writer_implementation",repository_full_name:repo.full_name,repository_created_by_factory:true,repository_created_at:new Date().toISOString()}};
 const {error:updateError}=await admin.from("zoz_pro_android_app_projects").update({repository:repo.html_url,branch,metadata,lifecycle_status:"source_provisioned",updated_at:new Date().toISOString()}).eq("id",PROJECT).eq("owner_id",OWNER);
 if(updateError)return reply({ok:false,error:"repository_created_but_project_link_update_failed",repository:repo.html_url},500);
 return reply({ok:true,repository:repo.html_url,private:repo.private,branch,created,account:identity.login,writer_status:metadata.control_plane.source_writer_status});
});