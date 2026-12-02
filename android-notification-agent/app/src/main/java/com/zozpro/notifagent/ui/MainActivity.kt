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
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import com.zozpro.notifagent.Runtime
import com.zozpro.notifagent.core.AgentConfig
import com.zozpro.notifagent.core.ApprovalGate
import com.zozpro.notifagent.core.CaptureMode
import com.zozpro.notifagent.core.Lang
import com.zozpro.notifagent.core.LogEntry
import com.zozpro.notifagent.core.ReplyResult
import com.zozpro.notifagent.ReplyDispatcher
import com.zozpro.notifagent.core.Status

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val rt = Runtime.get(this)
        setContent { MaterialTheme { AppScreen(rt) } }
    }

    private fun accessGranted(): Boolean = NotificationManagerCompat.getEnabledListenerPackages(this).contains(packageName)

    @Composable
    private fun AppScreen(rt: Runtime) {
        var tab by remember { mutableIntStateOf(0) }
        var cfg by remember { mutableStateOf(rt.settings.load()) }
        var entries by remember { mutableStateOf(rt.log.all()) }
        var access by remember { mutableStateOf(accessGranted()) }
        var attempts by remember { mutableStateOf(rt.attempts.all()) }
        var open by remember { mutableStateOf<LogEntry?>(null) }
        var lastResult by remember { mutableStateOf<String?>(null) }
        fun refresh() { cfg = rt.settings.load(); entries = rt.log.all(); access = accessGranted(); attempts = rt.attempts.all() }

        Column(Modifier.fillMaxSize().padding(top = 24.dp)) {
            TabRow(selectedTabIndex = tab) {
                listOf("Home / الرئيسية", "Log / السجل", "Settings / الإعدادات").forEachIndexed { i, t ->
                    Tab(selected = tab == i, onClick = { tab = i; refresh() }, text = { Text(t) })
                }
            }
            when (tab) {
                0 -> Home(cfg, access, entries.size, attempts.takeLast(5).reversed().joinToString("\n") { it.conversation + " " + it.result.name }, onToggle = { rt.setCapture(it); refresh() }, onAccess = {
                    startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                }, onRefresh = { refresh() })
                1 -> LogScreen(entries, open, onOpen = { open = it }, onClose = { open = null; refresh() },
                    onApprove = { e -> rt.log.put(ApprovalGate.approve(e, System.currentTimeMillis())); open = rt.log.all().firstOrNull { it.id == e.id }; refresh() },
                    onReject = { e -> rt.log.put(ApprovalGate.reject(e, System.currentTimeMillis())); open = rt.log.all().firstOrNull { it.id == e.id }; refresh() },
                    cfg = cfg, lastResult = lastResult,
                    onSend = { e ->
                        val r = rt.replyGate.send(e, rt.settings.load(), System.currentTimeMillis(), ReplyDispatcher.sender(applicationContext))
                        lastResult = r.name; refresh()
                    },
                    onCopy = { text ->
                        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("reply", text))
                    })
                else -> SettingsScreen(cfg, onChange = { rt.settings.save(it); refresh() }, onWipe = { rt.log.clear(); open = null; refresh() })
            }
        }
    }

    @Composable
    private fun Home(cfg: AgentConfig, access: Boolean, count: Int, recent: String, onToggle: (Boolean) -> Unit, onAccess: () -> Unit, onRefresh: () -> Unit) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("ZOZ Notification Agent (V1, local only)", style = MaterialTheme.typography.titleMedium)
            Text("Reads WhatsApp / WhatsApp Business notifications on this phone only. Nothing is sent, uploaded or replied automatically. " +
                "يقرأ إشعارات واتساب على هذا الهاتف فقط. لا إرسال ولا رفع ولا ردود تلقائية.")
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(if (cfg.captureEnabled) "Capture ON / الالتقاط يعمل" else "Capture OFF / الالتقاط متوقف")
                Switch(checked = cfg.captureEnabled, onCheckedChange = onToggle)
            }
            Text(if (access) "Notification access: granted / الإذن ممنوح" else "Notification access: NOT granted / الإذن غير ممنوح (التقاط متعذر)")
            Button(onClick = onAccess) { Text("Open notification access settings / فتح إعدادات الإذن") }
            Text("Saved items: $count")
            Text("Reply attempts (last 5, no text stored): " + recent.ifEmpty { "none" })
            OutlinedButton(onClick = { onToggle(false) }, enabled = cfg.captureEnabled, modifier = Modifier.fillMaxWidth()) {
                Text("STOP NOW / إيقاف فوري")
            }
            OutlinedButton(onClick = onRefresh) { Text("Refresh") }
        }
    }

    @Composable
    private fun LogScreen(
        entries: List<LogEntry>, open: LogEntry?, onOpen: (LogEntry) -> Unit, onClose: () -> Unit,
        onApprove: (LogEntry) -> Unit, onReject: (LogEntry) -> Unit, onCopy: (String) -> Unit,
        cfg: AgentConfig, lastResult: String?, onSend: (LogEntry) -> Unit
    ) {
        var confirmSend by remember { mutableStateOf(false) }
        if (open != null) {
            val ar = open.lang == Lang.AR
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(open.conversation + " (" + open.app.label + ")", style = MaterialTheme.typography.titleMedium)
                Text((if (ar) open.category.ar else open.category.en) + " / " + open.priority.name + " / " + open.status.name)
                Text(open.summary)
                Text(if (ar) "اقتراح رد (مسودة):" else "Suggested reply (draft):")
                Text(open.replyDraft)
                open.taskDraft?.let { Text((if (ar) "مسودة مهمة: " else "Task draft: ") + it) }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { onApprove(open) }, enabled = open.status != Status.APPROVED) { Text("Approve draft / اعتماد") }
                    OutlinedButton(onClick = { onReject(open) }, enabled = open.status != Status.REJECTED) { Text("Reject / رفض") }
                }
                val copyable = ApprovalGate.copyableReply(open)
                Button(onClick = { copyable?.let(onCopy) }, enabled = copyable != null) { Text("Copy reply (paste it yourself in WhatsApp) / نسخ الرد") }
                if (open.status == Status.APPROVED && cfg.replyEnabled) {
                    if (!confirmSend) {
                        OutlinedButton(onClick = { confirmSend = true }) { Text("Send this reply in WhatsApp (one tap, one message) / إرسال") }
                    } else {
                        Button(onClick = { confirmSend = false; onSend(open) }) { Text("Confirm send now to ${open.conversation} / تأكيد الإرسال") }
                    }
                }
                lastResult?.let { Text("Last attempt: $it") }
                Text("Nothing is sent automatically. Sending needs your approval and your tap, for whitelisted one-to-one chats only. If the notification is gone, it fails and sends nothing. / لا إرسال تلقائي.")
                Text("Without the send tap, you send from the official WhatsApp app. / أو أرسل يدويًا من واتساب.")
                OutlinedButton(onClick = onClose) { Text("Back / رجوع") }
            }
            return
        }
        if (entries.isEmpty()) {
            Text("No items yet / لا توجد عناصر", Modifier.padding(16.dp))
            return
        }
        LazyColumn(Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(entries, key = { it.id }) { e ->
                Card(Modifier.fillMaxWidth().clickable { onOpen(e) }) {
                    Column(Modifier.padding(12.dp)) {
                        Text(e.conversation + "  [" + (if (e.lang == Lang.AR) e.category.ar else e.category.en) + "/" + e.priority.name + "]")
                        Text(e.summary)
                    }
                }
            }
        }
    }

    @Composable
    private fun SettingsScreen(cfg: AgentConfig, onChange: (AgentConfig) -> Unit, onWipe: () -> Unit) {
        var newName by remember { mutableStateOf("") }
        var newAllowed by remember { mutableStateOf("") }
        var confirmWipe by remember { mutableStateOf(false) }
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Apps / التطبيقات")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CaptureMode.values().forEach { m ->
                    val label = when (m) { CaptureMode.BOTH -> "Both"; CaptureMode.WHATSAPP_ONLY -> "WhatsApp"; CaptureMode.BUSINESS_ONLY -> "Business" }
                    if (cfg.mode == m) Button(onClick = { }) { Text("\u2713 $label") }
                    else OutlinedButton(onClick = { onChange(cfg.copy(mode = m)) }) { Text(label) }
                }
            }
            Text("Excluded chats or people / محادثات مستثناة")
            cfg.excluded.forEach { n ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(n)
                    OutlinedButton(onClick = { onChange(cfg.copy(excluded = cfg.excluded - n)) }) { Text("Remove") }
                }
            }
            OutlinedTextField(value = newName, onValueChange = { newName = it }, label = { Text("Name exactly as WhatsApp shows it") })
            Button(onClick = { if (newName.isNotBlank()) { onChange(cfg.copy(excluded = cfg.excluded + newName.trim())); newName = "" } }) { Text("Add exclusion / إضافة") }
            Text("Keep history for ${cfg.retentionDays} days / مدة الاحتفاظ")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(1, 7, 30).forEach { d ->
                    if (cfg.retentionDays == d) Button(onClick = { }) { Text("\u2713 $d d") }
                    else OutlinedButton(onClick = { onChange(cfg.copy(retentionDays = d)) }) { Text("$d d") }
                }
            }
            Text("Reply by hand (V2) / الرد اليدوي", style = MaterialTheme.typography.titleSmall)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(if (cfg.replyEnabled) "Reply tap ON / مفعّل" else "Reply tap OFF / متوقف (الافتراضي)")
                Switch(checked = cfg.replyEnabled, onCheckedChange = { onChange(cfg.copy(replyEnabled = it)) })
            }
            Text("Allowed chats (one-to-one only, name exactly as WhatsApp shows it) / محادثات مسموحة")
            cfg.replyWhitelist.forEach { n ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(n)
                    OutlinedButton(onClick = { onChange(cfg.copy(replyWhitelist = cfg.replyWhitelist - n)) }) { Text("Remove") }
                }
            }
            OutlinedTextField(value = newAllowed, onValueChange = { newAllowed = it }, label = { Text("Allowed chat name") })
            Button(onClick = { if (newAllowed.isNotBlank()) { onChange(cfg.copy(replyWhitelist = cfg.replyWhitelist + newAllowed.trim())); newAllowed = "" } }) { Text("Allow chat / سماح") }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(if (cfg.autoEnabled) "الرد التلقائي (V3): مفعّل" else "الرد التلقائي (V3): متوقف (الافتراضي)")
                Switch(checked = cfg.autoEnabled, onCheckedChange = { onChange(cfg.copy(autoEnabled = it)) })
            }
            Text("يرد فقط على المحادثات الفردية المسموحة أعلاه، والحالات الحساسة أو الملتبسة تنتظر مراجعتك. حد يومي ${cfg.autoDailyMax} وفاصل ${cfg.autoGapMinutes} دقائق لكل محادثة.")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { onChange(cfg.copy(autoDailyMax = (cfg.autoDailyMax - 5).coerceAtLeast(1))) }) { Text("حد يومي -5") }
                OutlinedButton(onClick = { onChange(cfg.copy(autoDailyMax = (cfg.autoDailyMax + 5).coerceAtMost(100))) }) { Text("حد يومي +5") }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { onChange(cfg.copy(autoGapMinutes = (cfg.autoGapMinutes - 1).coerceAtLeast(1))) }) { Text("فاصل -1") }
                OutlinedButton(onClick = { onChange(cfg.copy(autoGapMinutes = (cfg.autoGapMinutes + 1).coerceAtMost(120))) }) { Text("فاصل +1") }
            }
            Text("History is stored only in this app's private storage, as plain text (not encrypted in V1). / السجل محلي وغير مشفر في V1.")
            if (!confirmWipe) {
                OutlinedButton(onClick = { confirmWipe = true }) { Text("Delete all history / حذف السجل") }
            } else {
                Button(onClick = { onWipe(); confirmWipe = false }) { Text("Confirm delete / تأكيد الحذف") }
            }
        }
    }
}
