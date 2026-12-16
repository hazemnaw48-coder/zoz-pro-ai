import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const BASE = (Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "");
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const BUCKET = "zoz-pro-intake";
const PATH = "public-preview/egyptian-blue-30s-voiceover.wav";
const SCRIPT = "تفتكر اللون الأزرق اللي بنشوفه على آثار مصر القديمة كان لازورد مطحون؟ مش دايمًا! المصري القديم ابتكر صبغة اسمها الأزرق المصري، ودي من أقدم الأصباغ الصناعية المعروفة. كانوا بيخلطوا الرمل الغني بالسيليكا مع مصدر للنحاس ومواد قلوية، وبعد التسخين في أفران مخصوصة بيتكوّن اللون الأزرق المميز. استخدموه في الخرز والتماثيل والزخارف. يعني اللون ده مش مجرد زينة؛ ده دليل على معرفة المصري القديم بالكيمياء والحرف من آلاف السنين!";
const KEYS = [Deno.env.get("GEMINI_API_KEY")||"",Deno.env.get("GEMINI_API_KEY_ZOZ_NOW")||"",Deno.env.get("GEMINI_API_KEY_ZOZ_MANAGER")||"",Deno.env.get("GEMINI_API_KEY_ZOZ_HAZEM")||""];
const ALLOWED_ACTION="render_once";
const PUBLISHABLE_KEY=Deno.env.get("SUPABASE_PUBLISHABLE_KEY")||Deno.env.get("SUPABASE_ANON_KEY")||"";
const OWNER_EMAIL="hazemnaw48@gmail.com";
// Authentication runs before any provider call, storage read or signed URL.
async function authorize(req:Request):Promise<boolean>{
 const token=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"").trim();
 if(token&&PUBLISHABLE_KEY){
  try{
   const r=await fetch(BASE+"/auth/v1/user",{headers:{apikey:PUBLISHABLE_KEY,authorization:"Bearer "+token},signal:AbortSignal.timeout(10000)});
   if(r.ok){const u=await r.json().catch(()=>null);if(u?.id&&String(u.email||"").toLowerCase()===OWNER_EMAIL&&u.email_confirmed_at)return true;}
  }catch{}
 }
 const internal=req.headers.get("x-zoz-autopilot-token")||"";
 if(internal&&SERVICE){
  try{
   const r=await fetch(BASE+"/rest/v1/rpc/zoz_check_autopilot_secret",{method:"POST",headers:{apikey:SERVICE,authorization:SERVICE.startsWith("sb_secret_")?"":"Bearer "+SERVICE,"content-type":"application/json"},body:JSON.stringify({p_token:internal}),signal:AbortSignal.timeout(10000)});
   if(r.ok){const v=await r.json().catch(()=>null);if(v===true)return true;}
  }catch{}
 }
 return false;
}
function json(x:unknown,s=200){return new Response(JSON.stringify(x),{status:s,headers:{"content-type":"application/json","cache-control":"no-store","access-control-allow-origin":"*","access-control-allow-headers":"content-type, authorization, apikey, x-zoz-autopilot-token","access-control-allow-methods":"POST,OPTIONS"}});}
async function sign(){const p=PATH.split("/").map(encodeURIComponent).join("/");const r=await fetch(BASE+"/storage/v1/object/sign/"+BUCKET+"/"+p,{method:"POST",headers:{apikey:SERVICE,authorization:SERVICE.startsWith("sb_secret_")?"":"Bearer "+SERVICE,"content-type":"application/json"},body:JSON.stringify({expiresIn:86400})});const d=await r.json().catch(()=>({}));if(!r.ok||!d.signedURL)throw new Error("signed url failed "+r.status);return d.signedURL.startsWith("http")?d.signedURL:BASE+d.signedURL;}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return json({ok:true});
 if(req.method!=="POST")return json({ok:false,error:"POST only"},405);
 if(!BASE||!SERVICE)return json({ok:false,error:"server configuration unavailable"},503);
 if(!await authorize(req))return json({ok:false,error:"Owner session or internal scheduler credential required."},401);
 const requestUrl=new URL(req.url);
 if(!requestUrl.pathname.replace(/\/+$/,"").endsWith("/zoz-pro-voiceover-render-once"))return json({ok:false,error:"Unknown route."},404);
 const requestedBody=await req.json().catch(()=>null);
 const requestedAction=requestedBody&&typeof requestedBody==="object"&&typeof requestedBody.action==="string"?requestedBody.action:ALLOWED_ACTION;
 if(requestedAction!==ALLOWED_ACTION)return json({ok:false,error:"Unsupported action."},400);
 try{
  const p=PATH.split("/").map(encodeURIComponent).join("/");
  const head=await fetch(BASE+"/storage/v1/object/"+BUCKET+"/"+p,{method:"HEAD",headers:{apikey:SERVICE,authorization:SERVICE.startsWith("sb_secret_")?"":"Bearer "+SERVICE}});
  if(head.ok)return json({ok:true,reused:true,audio_path:PATH,audio_url:await sign()});
  const failures:string[]=[];const seen=new Set<string>();
  for(let i=0;i<KEYS.length;i++){
   const key=KEYS[i];if(!key||seen.has(key))continue;seen.add(key);
   try{
    const r=await fetch("https://generativelanguage.googleapis.com/v1beta/interactions",{method:"POST",headers:{"content-type":"application/json","x-goog-api-key":key},body:JSON.stringify({model:"gemini-3.8-flash-lite-tts",input:[{type:"user_input",content:[{type:"text",text:SCRIPT,annotations:[{type:"speech_metadata",style:"Natural Egyptian Arabic (Masri), not Modern Standard Arabic. Male Egyptian documentary presenter, warm resonant confident voice, accurate pronunciation, conversational but polished. Read the entire supplied script faithfully; do not add or omit words. Target approximately 30 seconds. No music or sound effects."}]}]}],response_format:{type:"audio"},generation_config:{speech_config:[{voice:"Charon"}]}}),signal:AbortSignal.timeout(55000)});
    const data=await r.json().catch(()=>({}));if(!r.ok){failures.push("key "+(i+1)+" HTTP "+r.status);continue;}
    let encoded="";for(const step of Array.isArray(data.steps)?data.steps:[]){if(step?.type==="model_output"&&Array.isArray(step.content)){for(const item of step.content)if(item?.type==="audio"&&typeof item.data==="string")encoded=item.data;}}
    if(!encoded&&typeof data?.output_audio?.data==="string")encoded=data.output_audio.data;
    if(!encoded){failures.push("key "+(i+1)+" no audio");continue;}
    const raw=atob(encoded),bytes=new Uint8Array(raw.length);for(let j=0;j<raw.length;j++)bytes[j]=raw.charCodeAt(j);
    if(bytes.length<1000||String.fromCharCode(...bytes.slice(0,4))!=="RIFF"){failures.push("key "+(i+1)+" invalid wav");continue;}
    const put=await fetch(BASE+"/storage/v1/object/"+BUCKET+"/"+p,{method:"POST",headers:{apikey:SERVICE,authorization:SERVICE.startsWith("sb_secret_")?"":"Bearer "+SERVICE,"content-type":"application/octet-stream","x-upsert":"false"},body:bytes});
    if(!put.ok)throw new Error("storage write failed "+put.status);
    return json({ok:true,reused:false,audio_path:PATH,audio_bytes:bytes.length,audio_url:await sign(),speech_provider:"gemini-3.8-flash-lite-tts",note:"Preview audio only; nothing published."});
   }catch(e){failures.push("key "+(i+1)+": "+(e instanceof Error?e.message:"request failed"));}
  }
  return json({ok:false,error:"TTS failed: "+failures.join("; ").slice(0,500)},502);
 }catch(e){return json({ok:false,error:e instanceof Error?e.message:"render failed"},502);}
});