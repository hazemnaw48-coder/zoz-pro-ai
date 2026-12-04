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

const OWNER_EMAIL = "hazemnaw48@gmail.com";
const SOURCE_REPO = "hazemnaw48-coder/zoz-content-production-studio-source";
const FACTORY_WORKFLOW = ".github/workflows/native-product-factory.yml";
const cors = {
  "Access-Control-Allow-Origin": "https://hazemnaw48-coder.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });
const clean = (v: unknown, n = 500) => String(v ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, n);
const b64 = (value: string) => {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const slugify = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28) || "digital-product";
async function github(token: string, path: string, method = "GET", body?: unknown) {
  const response = await fetch("https://api.github.com" + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "ZOZ-Native-Product-Factory"
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20000)
  });
  const text = await response.text();
  let data: any = {};
  try { data = text ? JSON.parse(text) : {}; } catch {}
  if (!response.ok) throw new Error("github_" + response.status + "_" + clean(data.message || "request_failed", 180));
  return { status: response.status, data };
}
function templateFiles(name: string, key: string, folder: string, platform: string, packageName: string, purpose: string) {
  const safeName = JSON.stringify(name);
  const safePurpose = JSON.stringify(purpose);
  const safePackage = JSON.stringify(packageName);
  const manifest = {
    product_key: key, display_name: name, workspace_path: folder,
    repository: SOURCE_REPO, branch: "products/" + folder.split("/").pop(),
    platform, package_name: packageName, version: "0.1.0",
    created_by: "ZOZ Native Product Factory", source_status: "factory_scaffold",
    production_ready: false, requested_problem: purpose
  };
  return {
    "product.json": JSON.stringify(manifest, null, 2) + "\n",
    "package.json": JSON.stringify({
      name: key, version: "0.1.0", private: true, type: "module",
      scripts: { dev: "vite --host 0.0.0.0", build: "tsc --noEmit && vite build", lint: "tsc --noEmit", preview: "vite preview --host 0.0.0.0" },
      dependencies: { "@capacitor/android": "^8.0.0", "@capacitor/core": "^8.0.0", react: "^19.2.0", "react-dom": "^19.2.0" },
      devDependencies: { "@capacitor/cli": "^8.0.0", "@types/react": "^19.2.0", "@types/react-dom": "^19.2.0", "@vitejs/plugin-react": "^5.2.0", typescript: "~5.9.3", vite: "^7.2.2" }
    }, null, 2) + "\n",
    "index.html": `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><meta name="theme-color" content="#0f172a"/><title>${name}</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n`,
    "vite.config.ts": `import { defineConfig } from "vite"; import react from "@vitejs/plugin-react"; export default defineConfig({plugins:[react()],base:"./"});\n`,
    "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", useDefineForClassFields: true, lib: ["ES2022","DOM","DOM.Iterable"], module: "ESNext", skipLibCheck: true, moduleResolution: "Bundler", allowImportingTsExtensions: true, resolveJsonModule: true, isolatedModules: true, noEmit: true, jsx: "react-jsx", strict: true }, include: ["src"] }, null, 2) + "\n",
    "capacitor.config.ts": `import type { CapacitorConfig } from "@capacitor/cli"; const config: CapacitorConfig = { appId: ${safePackage}, appName: ${safeName}, webDir: "dist" }; export default config;\n`,
    "src/main.tsx": `import React from "react"; import { createRoot } from "react-dom/client"; import App from "./App"; import "./style.css"; createRoot(document.getElementById("root")!).render(<React.StrictMode><App/></React.StrictMode>);\n`,
    "src/App.tsx": `export default function App(){return <main className="shell"><header><span className="brand">ZOZ · PRODUCT FACTORY</span><span className="status">مصدر أولي — قيد التطوير</span></header><section className="hero"><p className="eyebrow">منتج رقمي جديد</p><h1>${name}</h1><p className="problem">${purpose}</p><div className="panel"><h2>تم إنشاء مساحة المنتج من مصنعنا</h2><p>المصدر الخاص، فرع المنتج، وسجل البناء مرتبطون بالمصنع. هذه نسخة تأسيسية؛ لا تُعد إصدارًا تجاريًا حتى اكتمال الوظائف والاختبارات والمراجعة.</p><div className="meta">المعرّف: ${key}</div></div></section><footer>تم الإنشاء بواسطة ZOZ Native Product Factory · لا يوجد نشر للعملاء بعد</footer></main>}\n`,
    "src/style.css": `:root{font-family:system-ui,"Cairo",sans-serif;color:#e5edf8;background:#0b1220}*{box-sizing:border-box}body{margin:0}.shell{max-width:960px;margin:auto;padding:24px}.brand,.eyebrow{color:#5eead4;font-weight:700;letter-spacing:.04em}.status{color:#fbbf24;font-size:12px}header{display:flex;justify-content:space-between;gap:16px;align-items:center;border-bottom:1px solid #263449;padding:12px 0}.hero{padding:10vh 0}h1{font-size:clamp(34px,7vw,68px);margin:12px 0}.problem{font-size:18px;line-height:1.9;color:#bac9dc;max-width:760px}.panel{margin-top:36px;border:1px solid #263449;background:#121e30;border-radius:18px;padding:24px;line-height:1.8}.meta,footer{color:#8da2bc;font-size:13px}footer{padding:24px 0;border-top:1px solid #263449}\n`,
    "README.md": `# ${name}\n\nProduct created by the ZOZ Native Product Factory.\n\n- Product key: ${key}\n- Workspace: ${folder}\n- Platform: ${platform}\n- Requested problem: ${purpose}\n\nThis is a controlled starter scaffold, not a completed customer product. Implement the approved requirements, tests, Supabase policies, and release gates on this branch.\n`
  };
}
async function generateProductCode(name: string, purpose: string, metadata: Record<string, any>, platform: string) {
  const keys = ["GEMINI_API_KEY","GEMINI_API_KEY_ZOZ_NOW","GEMINI_API_KEY_ZOZ_MANAGER","GEMINI_API_KEY_ZOZ_HAZEM"].map(k=>Deno.env.get(k)||"").filter(Boolean);
  if (!keys.length) return { status:"unavailable_no_model_key", files:{} as Record<string,string>, model:null };
  const prompt = [
    "You are the implementation engineer inside the ZOZ private product factory.",
    "Create a real polished Arabic-first RTL React + TypeScript product UI from the supplied requirements. React 19, Vite 7, strict TypeScript, no new dependencies, no external CDN, no API secrets.",
    "Implement core user workflows with client-side state: add/edit/search/filter/navigation. Do not create only a landing page. Do not claim backend persistence or production readiness. If credentials/schema are absent, clearly label data as local demo and list missing integration.",
    "Return strict JSON only: {\"summary\":\"...\",\"files\":[{\"path\":\"src/App.tsx\",\"content\":\"...\"},{\"path\":\"src/style.css\",\"content\":\"...\"}]}. No markdown fences.",
    "Only return these two files. Total code under 26000 chars. No eval, dangerouslySetInnerHTML, remote scripts, or secret storage.",
    "Product: " + clean(name,100),
    "Platform: " + clean(platform,30),
    "Problem: " + clean(purpose,1200),
    "Audience: " + clean(metadata.audience,500),
    "Features: " + clean(metadata.requested_features,4000),
    "Visual direction: " + clean(metadata.visual_direction,1000),
    "Integrations: " + clean(metadata.integrations,1200),
    "Privacy: " + clean(metadata.data_security_notes,1200),
    "Mobile-first responsive design, accessible controls, empty/loading/error states, professional visual hierarchy, RTL."
  ].join("\n\n");
  let last="generation_failed";
  for (const model of ["gemini-3.8-flash","gemini-3.5-flash-lite"]) {
    for (const key of [...new Set(keys)]) {
      try {
        const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+model+":generateContent?key="+encodeURIComponent(key),{
          method:"POST",headers:{"content-type":"application/json"},
          body:JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{responseMimeType:"application/json",maxOutputTokens:8192,temperature:0.25}}),
          signal:AbortSignal.timeout(45000)
        });
        const data=await response.json().catch(()=>({}));
        if(!response.ok){last="model_http_"+response.status;continue;}
        const raw=String(data?.candidates?.[0]?.content?.parts?.map((x:any)=>x.text||"").join("\n")||"");
        const start=raw.indexOf("{"),end=raw.lastIndexOf("}");
        if(start<0||end<=start){last="invalid_model_json";continue;}
        const parsed=JSON.parse(raw.slice(start,end+1)),files:Record<string,string>={};
        for(const file of Array.isArray(parsed.files)?parsed.files:[]){
          const path=String(file.path||""),content=String(file.content||"");
          if(["src/App.tsx","src/style.css"].includes(path)&&content.trim()&&content.length<=26000)files[path]=content;
        }
        if(!files["src/App.tsx"]||!files["src/style.css"]){last="required_ui_files_missing";continue;}
        return {status:"generated_ui_source",files,model};
      }catch(e){last=clean(e instanceof Error?e.message:"generation_failed",160);}
    }
  }
  return {status:last,files:{} as Record<string,string>,model:null};
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ ok: false, error: "post_required" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL") || "", anon = Deno.env.get("SUPABASE_ANON_KEY") || "", service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!url || !anon || !service) return reply({ ok: false, error: "factory_server_config_missing" }, 503);
    const auth = req.headers.get("Authorization") || "", bearer = auth.replace(/^Bearer\s+/i, "");
    if (!bearer || bearer === auth) return reply({ ok: false, error: "sign_in_required" }, 401);
    const userClient = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: authData, error: authError } = await userClient.auth.getUser(bearer);
    const user = authData?.user;
    if (authError || !user || user.id !== "3361f235-cf85-4678-b7ab-87068f06c207" || (user.email || "").toLowerCase() !== OWNER_EMAIL || !user.email_confirmed_at) return reply({ ok: false, error: "owner_only" }, 403);
    { const stopClient = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } }); const stop = await autonomyStopReason(stopClient, user.id); if(stop)return reply({ok:false,error:stop,paused:stop==="autonomy_paused"},stop==="autonomy_paused"?423:503); }
    const body = await req.json().catch(() => ({}));
    const projectId = clean(body.project_id, 80);
    if (!/^[0-9a-f-]{36}$/i.test(projectId)) return reply({ ok: false, error: "valid_project_id_required" }, 400);
    const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: project, error: projectError } = await admin.from("zoz_pro_android_app_projects")
      .select("id,project_key,display_name,package_name,purpose,metadata,repository,branch,lifecycle_status")
      .eq("id", projectId).eq("owner_id", user.id).maybeSingle();
    if (projectError || !project) return reply({ ok: false, error: "project_not_found_or_not_owned" }, 404);
    const metadata = project.metadata || {};
    const platform = clean(metadata.platform || "android_web", 24);
    if (!["android","web","android_web"].includes(platform)) {
      await admin.from("zoz_pro_android_app_projects").update({ lifecycle_status: "specified", metadata: { ...metadata, source_provision_status: "blocked_platform_not_supported", source_provision_error: "This factory build runner currently supports web, Android, or Android+web. Other platforms stay in feasibility/specification mode." }, updated_at: new Date().toISOString() }).eq("id", projectId);
      return reply({ ok: true, source_created: false, build_started: false, status: "planning_only", reason: "platform_not_supported_by_current_runner" }, 202);
    }
    const { data: githubSecret, error: secretError } = await admin.rpc("zoz_get_external_tool_secret", { p_owner_id: user.id, p_tool_key: "github" });
    if (secretError || !githubSecret) return reply({ ok: false, error: "github_private_source_credential_missing", project_id: projectId, source_created: false }, 503);
    let githubToken = typeof githubSecret === "string" ? githubSecret : "";
    try { const parsed = JSON.parse(githubToken); if (typeof parsed === "string") githubToken = parsed; else githubToken = parsed.token || parsed.access_token || parsed.api_key || parsed.secret || parsed.default || ""; } catch {}
    if (githubToken.length < 20) return reply({ ok: false, error: "github_private_source_credential_invalid" }, 503);
    const repo = await github(githubToken, "/repos/" + SOURCE_REPO);
    if (repo.data.private !== true || repo.data.owner?.login?.toLowerCase() !== "hazemnaw48-coder") return reply({ ok: false, error: "source_repo_must_be_owner_private_repo" }, 409);
    const defaultBranch = clean(repo.data.default_branch || "main", 80);
    const base = await github(githubToken, "/repos/" + SOURCE_REPO + "/git/ref/heads/" + encodeURIComponent(defaultBranch));
    const baseSha = base.data.object?.sha;
    if (!baseSha) throw new Error("default_branch_commit_missing");
    const tail = projectId.replace(/-/g, "").slice(0, 6);
    const productSlug = (slugify(project.display_name) + "-" + tail).slice(0, 38);
    const productKey = "factory-" + productSlug;
    const branch = "products/" + productSlug;
    const folder = "products/" + productSlug;
    const packageName = clean(project.package_name || ("com.zoz." + productSlug.replace(/-/g, "")), 180);
    const branchCheck = await github(githubToken, "/repos/" + SOURCE_REPO + "/git/ref/heads/" + encodeURIComponent(branch)).catch(() => null);
    if (branchCheck) {
      const manifestResponse = await github(githubToken, "/repos/" + SOURCE_REPO + "/contents/" + folder + "/product.json?ref=" + encodeURIComponent(branch)).catch(() => null);
      let existingManifest:any=null;
      try { if (manifestResponse?.data?.content) existingManifest=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(String(manifestResponse.data.content).replace(/\n/g,"")),c=>c.charCodeAt(0)))); } catch {}
      if (!existingManifest || existingManifest.product_key !== productKey || existingManifest.workspace_path !== folder) {
        return reply({ ok:false,error:"existing_private_branch_manifest_mismatch",branch,project_id:projectId,do_not_overwrite:true },409);
      }
      const existingCommit=String(branchCheck.data?.object?.sha||"");
      const existingRuns=await github(githubToken,"/repos/"+SOURCE_REPO+"/actions/runs?branch="+encodeURIComponent(branch)+"&per_page=10").catch(()=>null);
      const existingRun=existingRuns?.data?.workflow_runs?.find((x:any)=>x.head_sha===existingCommit)||existingRuns?.data?.workflow_runs?.[0]||null;
      const recoveredAt=new Date().toISOString();
      const recoveredMetadata={...metadata,product_key:productKey,product_folder:folder,product_platform:platform,source_provision_status:"private_source_reused_verified",source_writer_status:"github_api_verified_write",source_repo_visibility:"private",source_commit:existingCommit,factory_workflow:FACTORY_WORKFLOW,build_trigger:"idempotent_recovery",production_ready:false,provisioned_at:metadata.provisioned_at||recoveredAt};
      await admin.from("zoz_pro_android_app_projects").update({repository:"https://github.com/"+SOURCE_REPO,branch,lifecycle_status:"testing",current_version:"0.1.0",metadata:recoveredMetadata,updated_at:recoveredAt}).eq("id",projectId).eq("owner_id",user.id);
      return reply({ok:true,source_created:false,source_reused:true,build_started:Boolean(existingRun),product_key:productKey,product_folder:folder,repository:"https://github.com/"+SOURCE_REPO,branch,source_commit:existingCommit,workflow:FACTORY_WORKFLOW,build:existingRun?{run_id:existingRun.id,status:existingRun.status,conclusion:existingRun.conclusion,url:existingRun.html_url}:{status:"not_found_yet"},release_state:"existing_factory_source_recovered_no_duplicate"},200);
    }
    const files = templateFiles(clean(project.display_name, 100), productKey, folder, platform, packageName, clean(project.purpose, 1200));
    const codegen = await generateProductCode(clean(project.display_name, 100), clean(project.purpose, 1200), metadata, platform);
    for (const [path, content] of Object.entries(codegen.files)) files[path] = content;
    const entries: any[] = [];
    for (const [path, content] of Object.entries(files)) {
      const blob = await github(githubToken, "/repos/" + SOURCE_REPO + "/git/blobs", "POST", { content, encoding: "utf-8" });
      entries.push({ path: folder + "/" + path, mode: "100644", type: "blob", sha: blob.data.sha });
    }
    const tree = await github(githubToken, "/repos/" + SOURCE_REPO + "/git/trees", "POST", { base_tree: repo.data.default_branch === defaultBranch ? (await github(githubToken, "/repos/" + SOURCE_REPO + "/git/commits/" + baseSha)).data.tree.sha : undefined, tree: entries });
    const commit = await github(githubToken, "/repos/" + SOURCE_REPO + "/git/commits", "POST", { message: "factory(" + productKey + "): create isolated product scaffold", tree: tree.data.sha, parents: [baseSha] });
    await github(githubToken, "/repos/" + SOURCE_REPO + "/git/refs", "POST", { ref: "refs/heads/" + branch, sha: commit.data.sha });
    let dispatchStatus = "push_event_triggered_or_pending";
    try {
      await github(githubToken, "/repos/" + SOURCE_REPO + "/actions/workflows/native-product-factory.yml/dispatches", "POST", {
        ref: branch, inputs: { product_path: folder, product_key: productKey, platform }
      });
      dispatchStatus = "workflow_dispatch_accepted";
    } catch (dispatchError) {
      dispatchStatus = "workflow_dispatch_failed_push_event_fallback:" + clean(dispatchError instanceof Error ? dispatchError.message : "dispatch_failed", 140);
    }
    const provisionedAt = new Date().toISOString();
    const updatedMetadata = { ...metadata, product_key: productKey, product_folder: folder, product_platform: platform, source_provision_status: "private_source_created", source_writer_status: "github_api_verified_write", source_repo_visibility: "private", source_commit: commit.data.sha, factory_workflow: FACTORY_WORKFLOW, build_trigger: dispatchStatus, code_scaffold_generated: true, generated_ui_source: codegen.status === "generated_ui_source", code_generation_status: codegen.status, generated_file_paths: Object.keys(codegen.files), code_generation_model: codegen.model, production_ready: false, provisioned_at: provisionedAt };
    const { error: updateError } = await admin.from("zoz_pro_android_app_projects").update({ repository: "https://github.com/" + SOURCE_REPO, branch, lifecycle_status: "testing", current_version: "0.1.0", metadata: updatedMetadata, updated_at: provisionedAt }).eq("id", projectId).eq("owner_id", user.id);
    if (updateError) throw new Error("source_created_but_project_record_update_failed");
    await admin.from("zoz_pro_managed_apps").update({ control_enabled: false, adapter_key: "factory-generated-v1", metadata: { source_project_id: projectId, project_key: productKey, source_repository: SOURCE_REPO, source_branch: branch, source_folder: folder, source_commit: commit.data.sha, factory_build_pipeline: FACTORY_WORKFLOW, native_control_status: "source_and_build_registered_control_commands_disabled_until_product_adapter_verified" }, updated_at: provisionedAt }).eq("owner_id", user.id).eq("app_key", project.project_key.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 80));
    const runQuery = await github(githubToken, "/repos/" + SOURCE_REPO + "/actions/runs?branch=" + encodeURIComponent(branch) + "&per_page=10").catch(() => null);
    const run = runQuery?.data?.workflow_runs?.find((x: any) => x.head_sha === commit.data.sha && x.path === FACTORY_WORKFLOW) || null;
    const { data: build } = await admin.from("zoz_pro_android_app_builds").insert({
      owner_id: user.id, project_id: projectId, version_name: "0.1.0", branch, commit_sha: commit.data.sha,
      workflow_run_id: run?.id ? String(run.id) : null, workflow_run_url: run?.html_url || null,
      build_status: run?.status === "completed" ? (run.conclusion === "success" ? "succeeded" : "failed") : (dispatchStatus === "workflow_dispatch_accepted" ? "queued" : "dispatch_failed"),
      artifact_name: productKey + "-" + platform, artifact_id: null, artifact_url: null, artifact_sha256: null,
      metadata: { factory_scaffold: true, files_created: Object.keys(files), workflow: FACTORY_WORKFLOW, source_commit: commit.data.sha, code_generation_status: codegen.status, generated_ui_source: codegen.status === "generated_ui_source", code_generation_model: codegen.model },
      completed_at: run?.status === "completed" ? new Date().toISOString() : null
    }).select("id,build_status,workflow_run_id,workflow_run_url").maybeSingle();
    await admin.from("zoz_pro_android_app_projects").update({ metadata: { ...updatedMetadata, factory_build_record_id: build?.id || null, factory_build_run_id: run?.id || null, factory_build_status: run?.status || "queued" }, updated_at: new Date().toISOString() }).eq("id", projectId);
    return reply({ ok: true, source_created: true, build_started: dispatchStatus === "workflow_dispatch_accepted", product_key: productKey, product_folder: folder, repository: "https://github.com/" + SOURCE_REPO, branch, source_commit: commit.data.sha, workflow: FACTORY_WORKFLOW, build: build || { status: dispatchStatus === "workflow_dispatch_accepted" ? "queued" : "dispatch_failed" }, workflow_dispatch: dispatchStatus, code_generation: { status: codegen.status, generated_files: Object.keys(codegen.files), model: codegen.model }, release_state: dispatchStatus === "workflow_dispatch_accepted" ? "factory_source_and_ci_started_not_customer_ready" : "source_created_build_dispatch_failed" }, 201);
  } catch (e) {
    return reply({ ok: false, error: clean(e instanceof Error ? e.message : "factory_provision_failed", 300), source_created: false, build_started: false }, 500);
  }
});
