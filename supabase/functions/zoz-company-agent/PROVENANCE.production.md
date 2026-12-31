# PROVENANCE — `index.production.ts`

ملف إثبات مصدر اللقطة المرجعية [`index.production.ts`](./index.production.ts). هذه اللقطة **مرجعية فقط داخل Git** وليست مربوطة بمسار التشغيل أو النشر؛ ملف `index.ts` الشغّال في الجذر (2,052 سطر) لم يتغيّر.

## بيانات إصدار الإنتاج والباندل المرجعي

| البند | القيمة الموثّقة |
| --- | --- |
| الدالة | `zoz-company-agent` (مشروع Supabase: `oxyzxbkwhafzaztraowc`) |
| رقم إصدار الإنتاج الموثّق في المستودع | `v116` (`ACTIVE`) |
| تاريخ نشر الإصدار الموثّق | `2026-12-18T23:26:04.892Z` |
| SHA-256 لباندل الإنتاج (`ESZIP`) | `2b4c9dab07562fd855984a2a93d7800dcfc86495c2ea126f4a5b06697323544a` |
| حجم الباندل | `1,367,900` بايت |
| تاريخ استخراج الباندل إلى المستودع | `2026-12-19` (عبر commit `bb45b70`) |
| تاريخ نسخ `index.production.ts` إلى هذا الفرع | `2026-12-31` |
| المصدر الأصلي (TypeScript) | غير موجود في تاريخ Git؛ الملفات المستخرجة هي JavaScript بعد البناء (post-build JS) بدون type annotations |

> **تحفّظ مهم للأمانة العلمية:** لم يتم الاتصال بـSupabase API في هذه المهمة للتحقق من وجود إصدار أحدث من `v116` على الإنتاج أو مما إذا كان commit `166979a` قد نُشر فعلًا أم لا.

## الفرع اللي اتنسخت منه اللقطة

| البند | القيمة |
| --- | --- |
| الفرع | `fix/mehwar-book-customer-result-20261226` |
| الكوميت | `166979ac79222540f6f5db0106da344fd1a43c04` (`2026-12-26T09:25:46+02:00`) |
| المسار داخل الفرع | `supabase/functions/zoz-company-agent/v115/index.ts` |
| عدد السطور (الأصل المنسوخ) | `5,644` سطر (`276,058` بايت) |
| SHA-256 (الأصل المنسوخ) | `b81041e9997d7ae87f4aed39b26877345c89f5b33df582d104dc5af9a4ab6097` |
| عدد السطور في `index.production.ts` | `5,649` سطر (نفس المحتوى حرفيًا + 5 سطور تعليق توضيحي في أعلى الملف) |

> **ملاحظة تشغيلية:** يحتوي الملف على `import` نسبية مثل `./book_customer_result.ts` و`./delivery_gate.ts` و`./task_close.ts` و`./workers_ai.ts` و`./runtime_label.ts` و`./skills/*`، وهي ملفات موجودة تحت `v115/` (وملف `book_customer_result.ts` موجود على فرع `fix/mehwar-book-customer-result-20261226` فقط وليس على `main`)، لذلك `index.production.ts` لقطة حفظ مرجعية وليس ملفًا جاهزًا للاستبدال المباشر أو النشر.

## الفرق بين النسخ الموجودة

| النسخة / المسار | السطور | البايتات | SHA-256 | الوصف والفرق |
| --- | ---: | ---: | --- | --- |
| `main:.../index.ts` | 2,052 | 155,797 | `74249c13a0ed4e221503d18ecf19088eecf1c3e2fb8de26051cf1b1d6f557ec8` | النسخة القديمة في جذر الدالة (الأقصر، عليها `deno check` في CI). |
| `main:.../v115/index.deployed.ts` | 5,556 | 269,888 | `f66e108e82f6bd908fad829719221ba53c5f6bcceaf3788c4ed416a2d2f22558` | النسخة المستخرجة حرفيًا من باندل الإنتاج `v116` (`2b4c9dab…`). ما زالت تستخدم `encodeURIComponent(CF_MODEL)`. |
| `main:.../source_v115/index.ts` | 5,556 | 269,868 | `c0ab62ee61ab132f1f52fbd0e886ff717fe02b43af8bfcf51e938117aadba96e` | مطابقة لـ`v115/index.deployed.ts` باستثناء **سطر واحد** (السطر 1326): إزالة `encodeURIComponent` من `CF_MODEL` في رابط Workers AI (كوميت `40baea6`). |
| `main:.../source_v119/index.ts` | 5,560 | 270,193 | `2c263cfa10ad4449a888e11553680ef54d11737c7ee6b871b2b9800a700c550e` | مطابقة لـ`source_v115/index.ts` مع إضافة **4 سطور** بعد السطر 7: استيراد `parseModelJsonReply` و`STRICT_JSON_INSTRUCTION` من `../_shared/model-json.ts` (كوميت `b60da5f`). |
| `main:.../v115/index.ts` | 5,629 | 275,156 | `db166d38da8e1145cfd78022cdda7babf23031a88111879ef11f9511d9175383` | مبنية فوق `v115/index.deployed.ts` (`+98 / -25` سطر): بوابة التسليم (`delivery_gate`)، `task_close`، `workers_ai`، `runtime_label`، وقارئ درجة المراجعة. |
| `fix/mehwar-book-customer-result-20261226:.../v115/index.ts` (المنسوخة هنا) | 5,644 | 276,058 | `b81041e9997d7ae87f4aed39b26877345c89f5b33df582d104dc5af9a4ab6097` | مطابقة لـ`main:v115/index.ts` مع إضافة **15 سطرًا** (كوميت `166979a`): استيراد `bookCustomerResult`، إضافة `customer_result` في مخرجات الكتاب، وتسجيل `output.owner_review` لما البوابة تكمل المهمة (`+113 / -25` مقارنة بـ`v115/index.deployed.ts`، و`+113 / -29` مقارنة بـ`source_v119/index.ts`). |

## حالة التوثيق القديم

- تم تصحيح الجملة غير الدقيقة في [`source_v115/PROVENANCE.md`](./source_v115/PROVENANCE.md) و[`source_v119/PROVENANCE.md`](./source_v119/PROVENANCE.md) التي كانت تقول إن «مفيش فرع فوق 2,160 سطر»، مع الإبقاء على بقية سجل الاستخراج الأصلي كما هو.
- تنبيه جانبي: `source_v119/PROVENANCE.md` ما زال يحمل في عنوانه وجدوله نفس بيانات `source_v115` المنسوخة كما هي ولم يُعد كتابته بالكامل في هذا الـPR حفاظًا على نطاق المهمة.
