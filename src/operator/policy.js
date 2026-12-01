// WhatsApp operator policy: sender normalization, command classification, approval scopes.
// Fail closed: anything that matches a sensitive pattern is sensitive, even inside a compound command.
import { createHash } from "node:crypto";

export const SAFE_KINDS = ["status", "read", "analyze", "build_branch", "run_tests", "preview", "report", "followup"];
export const SENSITIVE_KINDS = ["merge", "deploy", "production_write", "oauth", "social_publish", "delete", "spend", "workers_change"];

export const KIND_LABELS = {
  status: "حالة", read: "قراءة", analyze: "تحليل", build_branch: "بناء على فرع", run_tests: "اختبارات",
  preview: "Preview", report: "تقرير", followup: "متابعة",
  merge: "دمج", deploy: "نشر/Deploy", production_write: "كتابة أو Migration على الإنتاج", oauth: "OAuth",
  social_publish: "نشر اجتماعي", delete: "حذف", spend: "إنفاق", workers_change: "تغيير Workers/Autopilot",
};

const SENSITIVE_PATTERNS = [
  ["merge", /\bmerge\b|ادمج|دمج|اعمل\s*merge/i],
  ["deploy", /\bdeploy|\brelease\b|\bgo\s*live\b|ديبلوي|اطلق|أطلق|اطلاق|إطلاق|ارفع.*(انتاج|إنتاج|production)/i],
  ["production_write", /migration|migrate|ميجريشن|هجرة\s*البيانات|(write|اكتب|عدّل|عدل|حدّث|حدث).*(production|الانتاج|الإنتاج|prod\b)|(production|الانتاج|الإنتاج).*(write|اكتب|عدّل|عدل|حدّث|حدث)/i],
  ["oauth", /oauth|\btoken\b|\bsecret\b|api\s*key|توكن|مفتاح\s*api|اربط\s*حساب|ربط\s*الحساب|صلاحيات\s*الحساب/i],
  ["social_publish", /\bpublish\b|\bpost\s+(to|on)\b|انشر|نشر|ارفع.*(تيك|يوتيوب|انستا|فيسبوك|tiktok|youtube|instagram|facebook)/i],
  ["delete", /\bdelete\b|\bremove\b|\bdrop\b|\bpurge\b|احذف|حذف|امسح|مسح|ازل|أزل/i],
  ["spend", /\bpay\b|\bpayment\b|\bbuy\b|\bpurchase\b|\bsubscribe\b|\bupgrade\b|ادفع|دفع|اشتر|اشتراك|ترقية|انفق|إنفاق/i],
  ["workers_change", /worker|autopilot|cron|عامل|الوركر|وركر|الطيار\s*الآلي|اوتوبايلوت|أوتوبايلوت|فعّل|فعل\s*ال/i],
];

const SAFE_PATTERNS = [
  ["status", /^\s*(status|حالة|الحالة|ايه\s*الوضع|إيه\s*الوضع|وضع)/i],
  ["run_tests", /\btests?\b|اختبر|اختبار|اختبارات/i],
  ["build_branch", /\bbuild\b|\bimplement\b|\bbranch\b|ابن|ابنِ|فرع|نفّذ|نفذ/i],
  ["preview", /\bpreview\b|معاينة|بريفيو/i],
  ["analyze", /analy[sz]e|review|حلل|تحليل|راجع|مراجعة/i],
  ["report", /\breport\b|تقرير|ملخص|summary/i],
  ["followup", /follow|تابع|متابعة|تتبع/i],
  ["read", /\bread\b|\bshow\b|\blist\b|اقرأ|اعرض|وريني|ورّيني/i],
];

export function normalizePhone(value) {
  const digits = String(value ?? "").replace(/[^\d]/g, "");
  if (digits.length < 8 || digits.length > 15) return "";
  return "+" + digits;
}

export function classifyCommand(text) {
  const t = String(text ?? "").normalize("NFKC").trim();
  if (!t) return { klass: "invalid", kind: null, reason: "empty" };
  if (t.length > 2000) return { klass: "invalid", kind: null, reason: "too_long" };
  const sensitive = SENSITIVE_PATTERNS.filter(([, re]) => re.test(t)).map(([k]) => k);
  if (sensitive.length) return { klass: "sensitive", kind: sensitive[0], kinds: sensitive };
  for (const [kind, re] of SAFE_PATTERNS) if (re.test(t)) return { klass: "safe", kind };
  return { klass: "unknown", kind: null, reason: "unclassified" };
}

export function actionHash(job) {
  return createHash("sha256").update(JSON.stringify([job.id, job.kind, job.kinds ?? [], job.text])).digest("hex");
}

const APPROVE_RE = /^\s*(approve|وافق|موافقة|أوافق|اوافق)\s+([A-Z0-9]{6})\s*$/i;
const REJECT_RE = /^\s*(reject|ارفض|رفض)\s+([A-Z0-9]{6})\s*$/i;
export function parseApproval(text) {
  const t = String(text ?? "").normalize("NFKC");
  let m = APPROVE_RE.exec(t);
  if (m) return { decision: "approve", code: m[2].toUpperCase() };
  m = REJECT_RE.exec(t);
  if (m) return { decision: "reject", code: m[2].toUpperCase() };
  return null;
}
