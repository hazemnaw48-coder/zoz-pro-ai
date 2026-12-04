package com.zozpro.notifagent.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import com.zozpro.notifagent.ReplyDispatcher
import com.zozpro.notifagent.Runtime
import com.zozpro.notifagent.core.AgentConfig
import com.zozpro.notifagent.core.Analytics
import com.zozpro.notifagent.core.ApprovalGate
import com.zozpro.notifagent.core.CaptureMode
import com.zozpro.notifagent.core.Category
import com.zozpro.notifagent.core.Drafts
import com.zozpro.notifagent.core.Lang
import com.zozpro.notifagent.core.LogEntry
import com.zozpro.notifagent.core.Priority
import com.zozpro.notifagent.core.ReplyAttempt
import com.zozpro.notifagent.core.ReplyGate
import com.zozpro.notifagent.core.SafetyPolicy
import com.zozpro.notifagent.core.Status
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Arabic-only, right-to-left interface. Every number shown comes from local data. */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val rt = Runtime.get(this)
        setContent {
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                MaterialTheme(colorScheme = NabdTheme.colors, typography = NabdTheme.typography) { AppScreen(rt) }
            }
        }
    }

    private fun accessGranted(): Boolean = NotificationManagerCompat.getEnabledListenerPackages(this).contains(packageName)
    private fun version(): String = try { packageManager.getPackageInfo(packageName, 0).versionName ?: "?" } catch (_: Exception) { "?" }
    private fun fmt(ms: Long): String = if (ms <= 0) "لا يوجد" else SimpleDateFormat("HH:mm dd/MM", Locale.forLanguageTag("ar-u-nu-latn")).format(Date(ms))
    private fun dur(ms: Long): String = if (ms < 1000) "أقل من ثانية" else (ms / 1000).toString() + " ثانية"

    private fun prio(p: Priority) = when (p) { Priority.HIGH -> "عالية"; Priority.NORMAL -> "عادية"; Priority.LOW -> "منخفضة" }
    private fun status(s: Status) = when (s) { Status.DRAFT -> "مسودة"; Status.APPROVED -> "معتمدة"; Status.REJECTED -> "مرفوضة" }
    private fun reason(r: String) = when {
        r == "media" -> "رسالة وسائط فقط"
        r.startsWith("category") -> "تصنيف حساس أو غير واضح"
        r == "link" -> "تحتوي رابطًا"
        r == "long number" -> "تحتوي رقمًا طويلًا"
        r == "sensitive data" -> "تحتوي بيانات حساسة"
        else -> "غير واضحة"
    }

    @Composable
    private fun AppScreen(rt: Runtime) {
        var tab by remember { mutableIntStateOf(0) }
        var cfg by remember { mutableStateOf(rt.settings.load()) }
        var entries by remember { mutableStateOf(rt.log.all()) }
        var attempts by remember { mutableStateOf(rt.attempts.all()) }
        var access by remember { mutableStateOf(accessGranted()) }
        var open by remember { mutableStateOf<LogEntry?>(null) }
        var lastResult by remember { mutableStateOf<String?>(null) }
        fun refresh() { cfg = rt.settings.load(); entries = rt.log.all(); attempts = rt.attempts.all(); access = accessGranted() }

        Column(Modifier.fillMaxSize().padding(top = 24.dp)) {
            ScrollableTabRow(selectedTabIndex = tab, edgePadding = 8.dp) {
                listOf("الرئيسية", "السجل", "التحليلات", "الإعدادات", "النظام", "الخصوصية").forEachIndexed { i, t ->
                    Tab(selected = tab == i, onClick = { tab = i; refresh() }, text = { Text(t) })
                }
            }
            when (tab) {
                0 -> Home(cfg, access, entries, attempts, onStop = { rt.setCapture(false); refresh() }, onToggle = { rt.setCapture(it); refresh() },
                    onAccess = { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }, onRefresh = { refresh() })
                1 -> LogScreen(entries, attempts, open, cfg, lastResult, onOpen = { open = it; lastResult = null }, onClose = { open = null; refresh() },
                    onApprove = { e -> rt.log.put(ApprovalGate.approve(e, System.currentTimeMillis())); open = rt.log.all().firstOrNull { it.id == e.id }; refresh() },
                    onReject = { e -> rt.log.put(ApprovalGate.reject(e, System.currentTimeMillis())); open = rt.log.all().firstOrNull { it.id == e.id }; refresh() },
                    onCopy = { text ->
                        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("reply", text))
                    },
                    onSend = { e ->
                        val r = rt.replyGate.send(e, rt.settings.load(), System.currentTimeMillis(), ReplyDispatcher.sender(applicationContext))
                        lastResult = r.ar; open = rt.log.all().firstOrNull { it.id == e.id }; refresh()
                    })
                2 -> AnalyticsScreen(entries, attempts, onExport = {
                    val send = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_SUBJECT, "سجل محاولات الرد - نبض")
                        putExtra(Intent.EXTRA_TEXT, Analytics.csv(attempts))
                    }
                    startActivity(Intent.createChooser(send, "تصدير سجل المحاولات"))
                })
                3 -> SettingsScreen(cfg, onChange = { rt.settings.save(it); refresh() },
                    onWipe = { rt.log.clear(); rt.attempts.clear(); open = null; refresh() })
                4 -> SystemScreen(cfg, access, rt, version(), onAccess = { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) })
                5 -> ConsentScreen(rt, onChanged = { refresh() })
                else -> SystemScreen(cfg, access, rt, version(), onAccess = { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) })
            }
        }
    }

    @Composable
    private fun Home(
        cfg: AgentConfig, access: Boolean, entries: List<LogEntry>, attempts: List<ReplyAttempt>,
        onStop: () -> Unit, onToggle: (Boolean) -> Unit, onAccess: () -> Unit, onRefresh: () -> Unit
    ) {
        val st = Analytics.compute(entries, attempts, System.currentTimeMillis())
        Column(Modifier.padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("نبض", style = MaterialTheme.typography.titleLarge)
            Text("يقرأ إشعارات واتساب وواتساب للأعمال على هذا الهاتف فقط، ويحفظ كل شيء محليًا. لا يرفع أي رسالة إلى أي خادم.")
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(if (cfg.captureEnabled) "الالتقاط يعمل" else "الالتقاط متوقف")
                Switch(checked = cfg.captureEnabled, onCheckedChange = onToggle)
            }
            Text(if (access) "إذن الوصول للإشعارات: ممنوح" else "إذن الوصول للإشعارات: غير ممنوح، لا يمكن الالتقاط")
            if (!access) Button(onClick = onAccess) { Text("فتح إعدادات إذن الإشعارات") }
            Text("التلقائي للأعمال: " + (if (cfg.businessAutoEnabled) "مفعّل للقائمة المسموحة فقط" else "متوقف") + " — واتساب العادي يدوي فقط")
            Text("عناصر محفوظة: ${st.savedItems}")
            Text("تحتاج مراجعتك يدويًا: ${st.needsReview}")
            Text("ردود أُرسلت آخر 24 ساعة: ${st.sentLast24h}")
            val recent = attempts.takeLast(5).reversed()
            Text("آخر محاولات الرد (بدون نص الرسائل):")
            if (recent.isEmpty()) Text("لا توجد محاولات") else recent.forEach { Text("${fmt(it.timeMs)}  ${it.conversation}: ${it.result.ar}") }
            Button(onClick = onStop, enabled = cfg.captureEnabled || cfg.replyEnabled, modifier = Modifier.fillMaxWidth()) { Text("إيقاف فوري") }
            OutlinedButton(onClick = onRefresh) { Text("تحديث") }
        }
    }

    @Composable
    private fun LogScreen(
        entries: List<LogEntry>, attempts: List<ReplyAttempt>, open: LogEntry?, cfg: AgentConfig, lastResult: String?,
        onOpen: (LogEntry) -> Unit, onClose: () -> Unit, onApprove: (LogEntry) -> Unit, onReject: (LogEntry) -> Unit,
        onCopy: (String) -> Unit, onSend: (LogEntry) -> Unit
    ) {
        var confirmSend by remember { mutableStateOf(false) }
        if (open != null) {
            val mine = attempts.filter { it.entryId == open.id }.reversed()
            val why = SafetyPolicy.review(open)
            Column(Modifier.padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(open.conversation + " (" + open.app.label + ")", style = MaterialTheme.typography.titleMedium)
                Text(open.category.ar + " | الأولوية: " + prio(open.priority) + " | الحالة: " + status(open.status))
                Text("الملخص: " + open.summary)
                Text("آخر الرسائل:")
                open.messages.takeLast(5).forEach { Text("• ${it.sender}: ${if (it.isMedia) "[وسائط]" else it.text}") }
                if (why != null) Text("لن يُرد عليها تلقائيًا: " + reason(why) + ". تحتاج قرارك.")
                Text("اقتراح الرد (مسودة):")
                Text(open.replyDraft)
                open.taskDraft?.let { Text("مسودة مهمة: $it") }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { onApprove(open) }, enabled = open.status != Status.APPROVED) { Text("اعتماد المسودة") }
                    OutlinedButton(onClick = { onReject(open) }, enabled = open.status != Status.REJECTED) { Text("رفض") }
                }
                val copyable = ApprovalGate.copyableReply(open)
                OutlinedButton(onClick = { copyable?.let(onCopy) }, enabled = copyable != null) { Text("نسخ الرد (بعد الاعتماد)") }
                if (open.status == Status.APPROVED && cfg.replyEnabled) {
                    if (!confirmSend) OutlinedButton(onClick = { confirmSend = true }) { Text("إرسال هذا الرد عبر إشعار واتساب") }
                    else Button(onClick = { confirmSend = false; onSend(open) }) { Text("تأكيد الإرسال الآن إلى ${open.conversation}") }
                }
                lastResult?.let { Text("نتيجة المحاولة: $it") }
                Text("محاولات هذه الرسالة:")
                if (mine.isEmpty()) Text("لا توجد") else mine.forEach { Text("${fmt(it.timeMs)} ${if (it.auto) "تلقائي" else "يدوي"}: ${it.result.ar}") }
                Text("الإرسال يتم فقط عبر إجراء الرد الرسمي في إشعار واتساب. إن لم يكن الإجراء متاحًا أو انتهى الإشعار فلن يُرسل شيء.")
                OutlinedButton(onClick = onClose) { Text("رجوع") }
            }
            return
        }
        if (entries.isEmpty()) { Text("لا توجد عناصر بعد", Modifier.padding(16.dp)); return }
        LazyColumn(Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(entries, key = { it.id }) { e ->
                Card(Modifier.fillMaxWidth().clickable { onOpen(e) }) {
                    Column(Modifier.padding(12.dp)) {
                        Text(e.conversation + "  [" + e.category.ar + " | " + prio(e.priority) + " | " + status(e.status) + "]")
                        Text(e.summary)
                    }
                }
            }
        }
    }

    @Composable
    private fun AnalyticsScreen(entries: List<LogEntry>, attempts: List<ReplyAttempt>, onExport: () -> Unit) {
        val s = Analytics.compute(entries, attempts, System.currentTimeMillis())
        Column(Modifier.padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("التحليلات (من بيانات هذا الهاتف فقط)", style = MaterialTheme.typography.titleMedium)
            Text("العناصر المحفوظة: ${s.savedItems}")
            Text("المحادثات: ${s.conversations}")
            Text("الرسائل المحفوظة: ${s.messages} (آخر 24 ساعة: ${s.messagesLast24h})")
            Text("الردود المقترحة: ${s.suggestedReplies}")
            Text("ردود أُرسلت تلقائيًا: ${s.autoSent}")
            Text("ردود أُرسلت يدويًا: ${s.manualSent}")
            Text("محاولات فاشلة: ${s.failed}")
            Text("محاولات ممنوعة بالسياسة أو الحدود: ${s.blocked}")
            Text("تحتاج مراجعة يدوية الآن: ${s.needsReview}")
            Text("متوسط زمن الاستجابة التلقائي: " + (s.avgResponseMs?.let { dur(it) } ?: "لا توجد بيانات"))
            Text("نسبة نجاح الإرسال: " + (s.successRatePercent?.let { "$it%" } ?: "لا توجد بيانات"))
            Text("التصنيفات:")
            if (s.byCategory.isEmpty()) Text("لا توجد بيانات") else s.byCategory.entries.sortedByDescending { it.value }.forEach { Text("• ${it.key.ar}: ${it.value}") }
            Text("المحاولات الأخيرة:")
            attempts.takeLast(15).reversed().forEach { Text("${fmt(it.timeMs)} ${it.conversation} ${if (it.auto) "تلقائي" else "يدوي"}: ${it.result.ar}") }
            Button(onClick = onExport, enabled = attempts.isNotEmpty()) { Text("تصدير سجل المحاولات (بدون نص الرسائل)") }
            Text("التصدير لا يتم إلا بضغطتك، ويفتح قائمة المشاركة. لا يوجد رفع تلقائي.")
        }
    }

    @Composable
    private fun SettingsScreen(cfg: AgentConfig, onChange: (AgentConfig) -> Unit, onWipe: () -> Unit) {
        var newName by remember { mutableStateOf("") }
        var newAllowed by remember { mutableStateOf("") }
        var newBizAllowed by remember { mutableStateOf("") }
        var confirmWipe by remember { mutableStateOf(false) }
        Column(Modifier.padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("التطبيقات", style = MaterialTheme.typography.titleMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CaptureMode.values().forEach { m ->
                    val label = when (m) { CaptureMode.BOTH -> "الاثنان"; CaptureMode.WHATSAPP_ONLY -> "واتساب"; CaptureMode.BUSINESS_ONLY -> "الأعمال" }
                    if (cfg.mode == m) Button(onClick = { }) { Text("✓ $label") } else OutlinedButton(onClick = { onChange(cfg.copy(mode = m)) }) { Text(label) }
                }
            }
            Text("محادثات مستثناة (لا تُلتقط)", style = MaterialTheme.typography.titleMedium)
            cfg.excluded.forEach { n -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Text(n); OutlinedButton(onClick = { onChange(cfg.copy(excluded = cfg.excluded - n)) }) { Text("إزالة") } } }
            OutlinedTextField(value = newName, onValueChange = { newName = it }, label = { Text("الاسم كما يظهر في واتساب") })
            Button(onClick = { if (newName.isNotBlank()) { onChange(cfg.copy(excluded = cfg.excluded + newName.trim())); newName = "" } }) { Text("إضافة استثناء") }

            Text("الرد (يدوي وتلقائي)", style = MaterialTheme.typography.titleMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(if (cfg.replyEnabled) "الإرسال اليدوي بضغطة: مفعّل" else "الإرسال اليدوي بضغطة: متوقف")
                Switch(checked = cfg.replyEnabled, onCheckedChange = { onChange(cfg.copy(replyEnabled = it)) })
            }
            Text("الرد التلقائي في واتساب للأعمال فقط، وبحدود: كل 5 دقائق للمحادثة، 6 في الساعة، 20 في اليوم. واتساب العادي لا رد تلقائي فيه أبدًا.")
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(if (cfg.businessAutoEnabled) "التلقائي للأعمال: مفعّل للقائمة أدناه فقط" else "التلقائي للأعمال: متوقف (الافتراضي)")
                Switch(checked = cfg.businessAutoEnabled, onCheckedChange = { onChange(cfg.copy(businessAutoEnabled = it)) })
            }
            Text("محادثات الأعمال المسموح بالرد التلقائي عليها (الاسم كما يظهر في الإشعار).")
            cfg.businessAutoAllowlist.forEach { n -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Text(n); OutlinedButton(onClick = { onChange(cfg.copy(businessAutoAllowlist = cfg.businessAutoAllowlist - n)) }) { Text("إزالة") } } }
            OutlinedTextField(value = newBizAllowed, onValueChange = { newBizAllowed = it }, label = { Text("اسم محادثة أعمال") })
            Button(onClick = { if (newBizAllowed.isNotBlank()) { onChange(cfg.copy(businessAutoAllowlist = cfg.businessAutoAllowlist + newBizAllowed.trim())); newBizAllowed = "" } }) { Text("سماح بهذه المحادثة") }
            Text("المحادثات الفردية المسموح بالرد عليها (اسم المحادثة كما في واتساب). لا رد على المجموعات أبدًا.")
            cfg.replyWhitelist.forEach { n -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Text(n); OutlinedButton(onClick = { onChange(cfg.copy(replyWhitelist = cfg.replyWhitelist - n)) }) { Text("إزالة") } } }
            OutlinedTextField(value = newAllowed, onValueChange = { newAllowed = it }, label = { Text("اسم محادثة مسموحة") })
            Button(onClick = { if (newAllowed.isNotBlank()) { onChange(cfg.copy(replyWhitelist = cfg.replyWhitelist + newAllowed.trim())); newAllowed = "" } }) { Text("سماح بهذه المحادثة") }


            Text("قوالب الرد بالعربية", style = MaterialTheme.typography.titleMedium)
            Text("القالب لا يقبل روابط ولا أرقامًا ولا ذكر مال، وبحد أقصى 280 حرفًا. القالب المرفوض يُستبدل بالافتراضي.")
            Category.values().filter { it != Category.MEDIA }.forEach { cat ->
                val key = cat.name + ":" + Lang.AR.name
                var text by remember(cfg.templates[key]) { mutableStateOf(cfg.templates[key] ?: Drafts.reply(cat, Lang.AR)) }
                val problem = ReplyGate.textProblem(text)
                OutlinedTextField(value = text, onValueChange = { text = it }, label = { Text(cat.ar) }, isError = problem != null, modifier = Modifier.fillMaxWidth())
                if (problem != null) Text("النص مرفوض: لا روابط ولا أرقام ولا مال، حتى 280 حرفًا.")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { onChange(cfg.copy(templates = cfg.templates + (key to text.trim()))) }, enabled = problem == null) { Text("حفظ") }
                    OutlinedButton(onClick = { onChange(cfg.copy(templates = cfg.templates - key)) }, enabled = cfg.templates.containsKey(key)) { Text("استعادة الافتراضي") }
                }
            }

            Text("الاحتفاظ بالبيانات", style = MaterialTheme.typography.titleMedium)
            Text("مدة الاحتفاظ بالسجل: ${cfg.retentionDays} يومًا")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(1, 7, 30).forEach { d ->
                    if (cfg.retentionDays == d) Button(onClick = { }) { Text("✓ $d") } else OutlinedButton(onClick = { onChange(cfg.copy(retentionDays = d)) }) { Text("$d") }
                }
            }
            if (!confirmWipe) OutlinedButton(onClick = { confirmWipe = true }) { Text("حذف كل السجل وسجل المحاولات") }
            else Button(onClick = { onWipe(); confirmWipe = false }) { Text("تأكيد الحذف النهائي") }
        }
    }

    @Composable
    private fun SystemScreen(cfg: AgentConfig, access: Boolean, rt: Runtime, version: String, onAccess: () -> Unit) {
        Column(Modifier.padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("الأذونات", style = MaterialTheme.typography.titleMedium)
            Text("المطلوب إذن واحد فقط: الوصول إلى الإشعارات، ويمنحه المستخدم من إعدادات النظام.")
            Text(if (access) "الحالة: ممنوح" else "الحالة: غير ممنوح")
            Button(onClick = onAccess) { Text("فتح إعدادات إذن الإشعارات") }
            Text("غير مستخدم: الإنترنت، إمكانية الوصول، الوصول لكل الملفات، إشعارات التطبيق.")
            Text("الحالة والتشخيص", style = MaterialTheme.typography.titleMedium)
            Text("الإصدار: $version")
            Text("الالتقاط: " + (if (cfg.captureEnabled) "يعمل" else "متوقف"))
            Text("الرد اليدوي: " + (if (cfg.replyEnabled) "مفعّل" else "متوقف"))
            Text("التلقائي للأعمال: " + (if (cfg.businessAutoEnabled) "مفعّل" else "متوقف"))
            Text("آخر إشعار واتساب وصل أثناء تشغيل الخدمة: " + fmt(rt.lastNotificationMs))
            Text("إجراءات الرد الحية المحفوظة في الذاكرة: ${ReplyDispatcher.liveCount()}")
            Text("آخر خطأ داخلي: " + (rt.lastError ?: "لا يوجد"))
            Text("الخصوصية", style = MaterialTheme.typography.titleMedium)
            Text("كل البيانات تُحفظ محليًا في مساحة التطبيق الخاصة كنص عادي غير مشفر. لا يُرفع أي محتوى رسائل. لا مفاتيح ولا أسرار داخل التطبيق.")
            Text("تنبيه: الرد الآلي على واتساب قد يخالف شروط الاستخدام ويعرّض الحساب للتقييد. القرار والمسؤولية لصاحب الحساب. لا رسائل جماعية ولا رسائل غير مطلوبة.")
        }
    }
}
