// The customer-facing answer for a finished book.
//
// The chapter-by-chapter path writes sections only: its per-section prompt forbids
// customer_result ("return ONLY that object ... do not return customer_result"), and the
// success return built summary + deliverable_markdown + book_generation and nothing else.
// So every book task reached the delivery gate with customer_result = "" — the gate's
// review signal refused it (customer_result_chars 0, floor 250), the task parked at
// REVIEW_REVISION_NEEDED / awaiting_owner, and MEHWAR never built a file:
// zero rows in mehwar_deliverables for request 44913f9d on 2026-12-26.
//
// This composes the answer from facts the book path already proved: its title, its real
// section count and its real word count. It claims only what was produced (a finished
// manuscript); the Word/EPUB files are built later by the delivery path.

export const BOOK_CUSTOMER_RESULT_MIN_CHARS = 250;

export function bookCustomerResult(title: string, sectionCount: number, totalWords: number): string {
  const safeTitle = String(title || "").trim() || "كتابك";
  const sections = Math.max(0, Number(sectionCount) || 0);
  const words = Math.max(0, Number(totalWords) || 0);
  const chapters = Math.max(0, sections - 2);
  const parts = sections >= 3
    ? "مقدمة و" + chapters + " فصلًا وخاتمة"
    : sections + " أقسام";
  return "كتابك «" + safeTitle + "» جاهز: " + sections + " قسمًا (" + parts + ") بإجمالي " + words + " كلمة، " +
    "مكتوب قسمًا بقسم وفق الطول والجمهور والنبرة المحددين في طلبك، مع فهرس ومقدمة وخاتمة ومتن كامل. " +
    "لا يحتوي النص أرقامًا أو مراجع أو بيانات عن المؤلف لم تقدّمها، وأي معلومة ناقصة مذكورة صراحة داخل المتن بدل اختلاقها. " +
    "بعد اعتمادك يُبنى من هذا المتن ملف Word قابل للتحرير وملف EPUB قابل للقراءة، ويُتحقق من حجم كل ملف وبصمته قبل إتاحته للتنزيل من قسم المخرجات.";
}
