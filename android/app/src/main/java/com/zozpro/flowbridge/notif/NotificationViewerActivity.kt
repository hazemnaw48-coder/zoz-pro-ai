package com.zozpro.flowbridge.notif

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.zozpro.flowbridge.notif.core.Category
import com.zozpro.flowbridge.notif.core.DraftPolicy
import com.zozpro.flowbridge.notif.core.Importer
import com.zozpro.flowbridge.notif.core.Suggester
import com.zozpro.flowbridge.notif.core.needsOwner
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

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

@Composable
private fun ViewerScreen() {
    val ctx = LocalContext.current
    val settings = NotifRuntime.settings(ctx)
    val engine = NotifRuntime.engine(ctx)
    var tick by remember { mutableIntStateOf(0) }
    var reveal by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf("") }
    @Suppress("UNUSED_EXPRESSION") tick

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            val text = runCatching {
                ctx.contentResolver.openInputStream(uri)?.use { ins ->
                    val buf = ByteArray(Importer.MAX_CHARS * 3)
                    var n = 0
                    while (n < buf.size) { val r = ins.read(buf, n, buf.size - n); if (r < 0) break; n += r }
                    String(buf, 0, n, Charsets.UTF_8)
                }
            }.getOrNull().orEmpty()
            val res = engine.ingestManual(Importer.parse(text), "import")
            val posted = DraftNotifier.post(ctx, DraftPolicy.drafts(res.stored, settings.draftNotifications))
            note = "تم الاستيراد محليًا: ${res.stored.size}، مكرر: ${res.duplicates}، حساس لم يُحفظ: ${res.sensitive}" +
                if (posted > 0) "، مسودات: $posted" else ""
            tick++
        }
    }
    val fmt = SimpleDateFormat("MM-dd HH:mm", Locale.US)

    LazyColumn(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Text("عارض محلي للنصوص (اختياري)", style = MaterialTheme.typography.headlineSmall)
            Text(
                "هذا التطبيق لا يقرأ إشعاراتك ولا يستخدم خدمة إمكانية الوصول لهذا الغرض. أنت من يعطيه النص: شارك نصًا إليه من أي تطبيق، " +
                    "أو اختر ملف محادثة مُصدَّر. يُحفظ نص مقنَّع على هذا الهاتف فقط ويُقترح عليك مسودة رد تنسخها وترسلها بنفسك. " +
                    "لا يرسل ولا يرد ولا ينقر ولا يمرّر شيئًا خارج الهاتف. المحتوى الحساس (رموز التحقق وكلمات المرور وأرقام البطاقات) لا يُحفظ.",
            )
            Button(onClick = { picker.launch(arrayOf("text/*")) }) { Text("اختيار ملف محادثة (نص)") }
        }
        item {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Switch(checked = settings.draftNotifications, onCheckedChange = { settings.draftNotifications = it; tick++ })
                Text("إشعارات المسودات المقترحة " + if (settings.draftNotifications) "تعمل" else "متوقفة (افتراضي)")
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { engine.wipeLog(); note = "تم مسح السجل"; tick++ }) { Text("مسح السجل") }
                listOf(1, 6, 24).forEach { h ->
                    OutlinedButton(onClick = { settings.retentionHours = h; tick++ }) {
                        Text("احتفاظ $h س" + if (settings.retentionHours == h) " ✓" else "")
                    }
                }
            }
            if (note.isNotEmpty()) Text(note)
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
