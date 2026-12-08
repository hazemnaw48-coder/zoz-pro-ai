package com.zozpro.flowbridge.notif

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import com.zozpro.flowbridge.notif.core.Category
import com.zozpro.flowbridge.notif.core.Suggester
import com.zozpro.flowbridge.notif.core.needsOwner
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Separate, optional screen. Local display and suggested drafts only. Nothing here sends anything. */
class NotificationViewerActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                androidx.compose.runtime.CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                    ViewerScreen()
                }
            }
        }
    }
}

private data class AppRow(val pkg: String, val label: String)

/** Starting suggestions only. More apps appear after they post a notification while capture is on. */
private val STARTERS = listOf(
    AppRow("com.whatsapp", "WhatsApp"),
    AppRow("com.whatsapp.w4b", "WhatsApp Business"),
)

@Composable
private fun ViewerScreen() {
    val ctx = LocalContext.current
    val settings = NotifRuntime.settings(ctx)
    val engine = NotifRuntime.engine(ctx)
    var tick by remember { mutableIntStateOf(0) }
    var reveal by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf("") }
    @Suppress("UNUSED_EXPRESSION") tick

    val access = NotificationManagerCompat.getEnabledListenerPackages(ctx).contains(ctx.packageName)
    val apps = (STARTERS + settings.seen().map { AppRow(it.key, it.value) })
        .filter { it.pkg != ctx.packageName }.distinctBy { it.pkg }.sortedBy { it.label }
    val fmt = SimpleDateFormat("MM-dd HH:mm", Locale.US)

    LazyColumn(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Text("عارض الإشعارات المحلي (اختياري)", style = MaterialTheme.typography.headlineSmall)
            Text(
                "لماذا نطلب وصول الإشعارات؟ ليعرض لك هذا التطبيق، على هذا الهاتف فقط، مصدر الإشعار ووقته وعنوانه ونصه كما يتيحه أندرويد " +
                    "للتطبيقات التي تختارها أنت، ويقترح مسودة رد تنسخها وترسلها بنفسك. لا يرسل رسائل ولا يرد ولا ينقر ولا يمرّر شيئًا خارج الهاتف. " +
                    "لا يستخدم خدمة إمكانية الوصول لهذا الغرض. قد تُخفي بعض التطبيقات النص، وقد لا تظهر كل الرسائل. " +
                    "المحتوى الحساس (رموز التحقق وكلمات المرور وأرقام البطاقات) لا يُسجَّل. الاحتفاظ قصير ويمكنك الإيقاف والمسح في أي وقت.",
            )
        }
        item {
            Text(if (access) "وصول الإشعارات: مفعّل" else "وصول الإشعارات: غير مفعّل (يُمنح من إعدادات أندرويد فقط)")
            Button(onClick = { ctx.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }) {
                Text("فتح إعدادات وصول الإشعارات")
            }
        }
        item {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Switch(checked = settings.captureEnabled, onCheckedChange = {
                    if (it) { settings.captureEnabled = true } else { engine.stopCapture() }
                    tick++
                })
                Text("الاستشعار " + if (settings.captureEnabled) "يعمل" else "متوقف (افتراضي)")
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { engine.wipeLog(); settings.clearSeen(); note = "تم مسح السجل"; tick++ }) { Text("مسح السجل") }
                listOf(1, 6, 24).forEach { h ->
                    OutlinedButton(onClick = { settings.retentionHours = h; tick++ }) {
                        Text("احتفاظ $h س" + if (settings.retentionHours == h) " ✓" else "")
                    }
                }
            }
            if (note.isNotEmpty()) Text(note)
        }
        item {
            Text("تجهيز الإرسال الاختباري (متوقف افتراضيًا)", style = MaterialTheme.typography.titleMedium)
            Text(
                "هذه النسخة لا ترسل شيئًا عبر الشبكة: تبني الحمولة محليًا فقط وتُسقطها. الوجهة ثابتة في الكود " +
                    "ولا يمكن تعديلها من هنا، ولا يوجد أي مفتاح في التطبيق. رموز التحقق وأرقام البطاقات تُرفض قبل أي بناء للحمولة. " +
                    "لا نص رسالة إلا إذا شغّلت الخيار الثاني بنفسك.",
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Switch(checked = settings.forwardEnabled, onCheckedChange = { settings.forwardEnabled = it; tick++ })
                Text("تجهيز الحمولة " + if (settings.forwardEnabled) "مفعّل" else "متوقف (افتراضي)")
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Switch(checked = settings.forwardTextMode, onCheckedChange = { settings.forwardTextMode = it; tick++ })
                Text("تضمين نص الرسالة (افتراضيًا لا)")
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Switch(checked = settings.forwardKillSwitch, onCheckedChange = { settings.forwardKillSwitch = it; tick++ })
                Text("مفتاح إيقاف فوري " + if (settings.forwardKillSwitch) "مفعّل" else "غير مفعّل")
                Text("آخر محاولة إرسال: " + (if (settings.forwardLastResult.isBlank()) "لا شيء" else settings.forwardLastResult))
                var pairCode by remember { mutableStateOf("") }
                var pairStatus by remember { mutableStateOf("") }
                val pairScope = rememberCoroutineScope()
                val pairCtx = LocalContext.current
                OutlinedTextField(
                    value = pairCode,
                    onValueChange = { pairCode = it.uppercase().take(16) },
                    label = { Text("رمز الاقتران") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Button(onClick = {
                    val code = pairCode.trim()
                    if (code.isNotEmpty()) {
                        pairStatus = "جارٍ الاقتران"
                        pairScope.launch {
                            val r = withContext(Dispatchers.IO) { Pairing.enroll(pairCtx, code) }
                            pairStatus = r
                            if (r == "paired") pairCode = ""
                            tick++
                        }
                    }
                }) { Text("اقتران الجهاز") }
                Text(
                    "حالة الاقتران: " + when {
                        pairStatus.isNotBlank() -> pairStatus
                        Pairing.isPaired(pairCtx) -> "مقترن"
                        else -> "غير مقترن"
                    },
                )
            }
        }
        item { Text("التطبيقات (كلها متوقفة افتراضيًا)", style = MaterialTheme.typography.titleMedium) }
        items(apps, key = { it.pkg }) { app ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Switch(checked = settings.isSelected(app.pkg), onCheckedChange = { settings.setSelected(app.pkg, it); tick++ })
                Column { Text(app.label); Text(app.pkg, style = MaterialTheme.typography.bodySmall) }
            }
        }
        item {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Switch(checked = reveal, onCheckedChange = { reveal = it })
                Text("إظهار المحتوى (مخفي افتراضيًا)")
            }
            Text("الإشعارات", style = MaterialTheme.typography.titleMedium)
        }
        val rows = engine.entries().takeLast(50).reversed()
        items(rows.size) { i ->
            val e = rows[i]
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("${e.label} - ${fmt.format(Date(e.postTime))}")
                when {
                    e.category == Category.SENSITIVE -> Text("محتوى حساس: لم يُسجَّل")
                    !e.contentAvailable -> Text("المحتوى غير متاح من هذا الإشعار")
                    reveal -> Text(e.title + ": " + e.text)
                    else -> Text("•••• (مخفي)")
                }
                if (e.category.needsOwner) {
                    Text("يحتاج قرارك أنت (لا مسودة)")
                } else if (e.contentAvailable) {
                    val s = Suggester.suggest(e.category, e.title + " " + e.text)
                    if (s != null) {
                        Text("مسودة مقترحة: $s")
                        OutlinedButton(onClick = {
                            (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager)
                                .setPrimaryClip(ClipData.newPlainText("draft", s))
                            note = "نُسخت المسودة. الإرسال يدوي منك."
                            tick++
                        }) { Text("نسخ المسودة") }
                    }
                }
            }
        }
        item { Text("سجل التدقيق", style = MaterialTheme.typography.titleMedium) }
        val aud = engine.audit.read().takeLast(30).reversed()
        items(aud.size) { i -> Text(aud[i].joinToString("  ")) }
    }
}
