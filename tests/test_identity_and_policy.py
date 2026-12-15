"""Tests for the ZOZ AI identity + Google/YouTube privacy patch, and for
model-payload secret exclusion. Run: python3 tests/test_identity_and_policy.py"""
import pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
fails, passes = [], 0

def check(name, cond, detail=""):
    global passes
    if cond: passes += 1
    else: fails.append(f"{name}: {detail}")

def read(p): return (ROOT / p).read_text(encoding="utf-8")

# --- identity: consent-facing surfaces say ZOZ AI ---
for page in ["index.html", "privacy-policy.html", "terms-of-service.html"]:
    t = read(page)
    check(f"{page} shows ZOZ AI", "ZOZ AI" in t, "no 'ZOZ AI'")
    check(f"{page} has no 'ZOZ Pro Content Center'", "ZOZ Pro Content Center" not in t)
check("index title", "<title>ZOZ AI — مركز التشغيل</title>" in read("index.html"))
check("index h1", "<h1>ZOZ AI — مركز التشغيل المباشر</h1>" in read("index.html"))
for page in ["channel-control.html", "analysis-production.html"]:
    check(f"{page} banned heading gone",
          "ZOZ Pro — مركز التحليل ورفع الفيديو" not in read(page)
          and "ZOZ Pro — مركز تحليل وإنتاج م" not in read(page))

# --- policy: required Google disclosures ---
pol = read("privacy-policy.html")
required = [
    ("Limited Use sentence",
     "use and transfer of information received from Google APIs to any other app will adhere to"),
    ("Google API Services User Data Policy link",
     "developers.google.com/terms/api-services-user-data-policy"),
    ("Anthropic named with its gate", "Anthropic (Claude)"),
    ("Gemini fallback named", "Google Gemini"),
    ("analytics baseline listed", "analytics baseline"),
    ("tokens excluded", "OAuth access tokens, refresh tokens, the Google client secret and API keys"),
    ("retention stated", "remain in the application database until the operator deletes them"),
    ("no 'local only' claim", "locally"),
]
for name, needle in required:
    present = needle in pol
    if name == "no 'local only' claim":
        check(name, not present, "policy still says 'locally'")
    else:
        check(name, present, f"missing {needle!r}")

# --- model payload: no secrets leave the service ---
src = read("supabase/functions/zoz-pro-youtube-analytics/index.ts")
calls = re.findall(r"configuredScriptDraft\(\{(.*?)\}\)", src, re.S)
check("found configuredScriptDraft call sites", len(calls) >= 2, f"found {len(calls)}")
forbidden = ["access_token", "refresh_token", "client_secret", "api_key", "apiKey", "GOOGLE_CLIENT_SECRET"]
for i, payload in enumerate(calls):
    for bad in forbidden:
        check(f"payload {i} excludes {bad}", bad not in payload, f"payload contains {bad}")

# the token columns exist in the DB but must not be read into the draft payload
tok_read = re.findall(r"zoz_pro_youtube_analytics_tokens[^\"]*select=([^\"&]*)", src)
check("token table never selects tokens for the model", tok_read == [] or
      all("refresh_token" not in s or "configuredScriptDraft" not in src for s in tok_read),
      f"token selects: {tok_read}")

print(f"PASS {passes}  FAIL {len(fails)}")
for f in fails: print("  FAIL", f)
sys.exit(1 if fails else 0)
