// Arabic status messages. Success wording is produced only for state "succeeded" (which requires evidence).
import { KIND_LABELS } from "./policy.js";

const label = (job) => KIND_LABELS[job.kind] ?? job.kind ?? "أمر";
export function formatJobMessage(job, { now = 0 } = {}) {
  const id = job.id;
  switch (job.state) {
    case "queued":
      return `استلمت الأمر وسجّلته كمهمة ${id} (${label(job)}). في الطابور، لم يبدأ التنفيذ بعد.`;
    case "running":
      return `بدأت المهمة ${id} (${label(job)}). المحاولة ${job.attempts}/${job.maxAttempts}. لم تكتمل بعد.`;
    case "awaiting_approval":
      return [
        `المهمة ${id} حساسة (${label(job)}) ولن تُنفَّذ قبل موافقتك المنفصلة والصريحة.`,
        `للموافقة على هذه المهمة فقط أرسل: وافق ${job.approval.code}`,
        `للرفض: ارفض ${job.approval.code}`,
        "لم يُنفَّذ شيء حتى الآن.",
      ].join("\n");
    case "retry_wait":
      return `تعثرت المهمة ${id} (${job.error}). المحاولة ${job.attempts}/${job.maxAttempts}. سأعيد المحاولة بعد ${Math.max(0, Math.round((job.nextRunAt - now) / 1000))} ثانية.`;
    case "succeeded":
      return `تم التحقق: المهمة ${id} (${label(job)}) نجحت.\nالدليل:\n- ${job.result.evidence.join("\n- ")}`;
    case "unverified":
      return `المهمة ${id} انتهت لكن بدون دليل تحقق، فلا أعتبرها ناجحة. يلزم فحص يدوي.`;
    case "failed":
      return `فشلت المهمة ${id}: ${job.error}. لن تُعاد المحاولة تلقائيًا.`;
    case "dead_letter":
      return `المهمة ${id} فشلت بعد ${job.attempts} محاولات ونُقلت إلى الطابور الميت: ${job.error}. تحتاج قرارك.`;
    case "rejected":
      return `تم رفض المهمة ${id}. لم يُنفَّذ شيء.`;
    case "expired":
      return `انتهت صلاحية طلب الموافقة على المهمة ${id}. لم يُنفَّذ شيء. أعد إرسال الأمر إن ما زلت تريده.`;
    case "needs_clarification":
      return `لم أفهم الأمر بما يكفي لتصنيفه (${id}). لم يُنفَّذ شيء. وضّح المطلوب: حالة، قراءة، تحليل، بناء على فرع، اختبارات، Preview، أو تقرير.`;
    default:
      return `المهمة ${id}: ${job.state}`;
  }
}
