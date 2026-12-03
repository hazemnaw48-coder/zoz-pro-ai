package com.zozpro.nabdhub.ui

import android.content.Intent
import android.content.pm.PackageManager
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import com.zozpro.nabdhub.Runtime
import com.zozpro.nabdhub.core.AppPolicy
import com.zozpro.nabdhub.core.HttpsForwarder
import com.zozpro.nabdhub.core.Payload

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme(colorScheme = androidx.compose.material3.darkColorScheme()) {
                androidx.compose.runtime.CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                    HubScreen()
                }
            }
        }
    }
}

private data class AppRow(val pkg: String, val label: String)

private fun suggested(row: AppRow): Boolean =
    row.pkg == "com.whatsapp.w4b" || row.pkg == "com.openai.chatgpt" || row.label.contains("peach", ignoreCase = true)

@Composable
private fun HubScreen() {
    val ctx = LocalContext.current
    val settings = Runtime.settings(ctx)
    val engine = Runtime.engine(ctx)
    var tick by remember { mutableIntStateOf(0) }
    var reveal by remember { mutableStateOf(false) }
    var endpoint by remember { mutableStateOf(settings.endpoint) }
    var deviceId by remember { mutableStateOf(settings.deviceId) }
    var secretInput by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    @Suppress("UNUSED_EXPRESSION") tick

    val access = NotificationManagerCompat.getEnabledListenerPackages(ctx).contains(ctx.packageName)
    val pm = ctx.packageManager
    val launcher = pm.queryIntentActivities(
        Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), PackageManager.MATCH_ALL,
    ).map { AppRow(it.activityInfo.packageName, it.loadLabel(pm).toString()) }
    val seen = settings.seen().map { AppRow(it.key, it.value) }
    val apps = (launcher + seen).filter { it.pkg != ctx.packageName }.distinctBy { it.pkg }
        .sortedWith(compareByDescending<AppRow> { suggested(it) }.thenBy { it.label })

    LazyColumn(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Text("نبض - مدير الإشعارات", style = MaterialTheme.typography.headlineSmall)
            Text(
                "يقرأ هذا التطبيق إشعارات التطبيقات التي تختارها أنت فقط، بعد موافقتك من إعدادات أندرويد. " +
                    "لا يرد على أحد ولا يرسل رسائل ولا ينفذ إجراءات. لا يمرّر شيئًا خارج الجهاز إلا لتطبيق فعّلت له التمرير، " +
                    "وبعد ضبط عنوان HTTPS ومفتاح. قد تُخفي بعض التطبيقات نص الإشعار، ولا يفترض التطبيق توفره. " +
                    "السجل المحلي غير مشفّر. هذه نسخة تجريبية.",
            )
        }
        item {
            Text(if (access) "وصول الإشعارات: مفعّل" else "وصول الإشعارات: غير مفعّل")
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
                Text("الالتقاط " + if (settings.captureEnabled) "يعمل" else "متوقف")
            }
            OutlinedButton(onClick = { engine.wipeLog(); tick++ }) { Text("مسح السجل") }
        }
        item { Text("التطبيقات (اختر ما تريد، كل شيء متوقف افتراضيًا)", style = MaterialTheme.typography.titleMedium) }
        items(apps, key = { it.pkg }) { app ->
            val p = settings.policy(app.pkg) ?: AppPolicy()
            Column(Modifier.fillMaxWidth()) {
                Text(app.label + if (suggested(app)) "  (مقترح)" else "")
                Text(app.pkg, style = MaterialTheme.typography.bodySmall)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Switch(checked = p.consented, onCheckedChange = {
                        settings.setPolicy(app.pkg, if (it) p.copy(consented = true) else AppPolicy()); tick++
                    })
                    Text("التقاط إشعارات هذا التطبيق")
                }
                if (p.consented) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Switch(checked = p.forward, onCheckedChange = {
                            settings.setPolicy(app.pkg, p.copy(forward = it, forwardContent = p.forwardContent && it)); tick++
                        })
                        Text("تمرير إلى ZOZ/MEHWAR (بيانات وصفية فقط ما لم تفعّل المحتوى)")
                    }
                    if (p.forward) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Switch(checked = p.forwardContent, onCheckedChange = {
                                settings.setPolicy(app.pkg, p.copy(forwardContent = it)); tick++
                            })
                            Text("تمرير العنوان/المحتوى أيضًا")
                        }
                    }
                }
            }
        }
        item {
            Text("قناة التمرير (غير موصولة حتى يُحدَّد عنوان استقبال معتمد)", style = MaterialTheme.typography.titleMedium)
            OutlinedTextField(value = endpoint, onValueChange = { endpoint = it }, label = { Text("عنوان HTTPS") }, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = deviceId, onValueChange = { deviceId = it }, label = { Text("معرّف الجهاز (من التسجيل)") }, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(
                value = secretInput, onValueChange = { secretInput = it }, label = { Text("مفتاح الجهاز base64url (يُخزَّن مشفّرًا)") },
                visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth(),
            )
            Button(onClick = {
                val secret = if (secretInput.isEmpty()) null else Payload.decodeSecret(secretInput)
                if (endpoint.isNotBlank() && !HttpsForwarder.isIngestUrl(endpoint)) {
                    note = "العنوان يجب أن يكون https وينتهي بمسار الاستقبال المعتمد"
                } else if (deviceId.isNotBlank() && !Payload.isDeviceId(deviceId)) {
                    note = "معرّف الجهاز غير صالح"
                } else if (secretInput.isNotEmpty() && secret == null) {
                    note = "المفتاح غير صالح (يجب 32 بايت بترميز base64url)"
                } else {
                    settings.endpoint = endpoint
                    settings.deviceId = deviceId.trim()
                    if (secret != null) { settings.setSecret(secret); secretInput = "" }
                    note = "تم الحفظ"
                }
            }) { Text("حفظ") }
            if (note.isNotEmpty()) Text(note)
        }
        item {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Switch(checked = reveal, onCheckedChange = { reveal = it })
                Text("إظهار المحتوى (مخفي افتراضيًا)")
            }
            Text("السجل", style = MaterialTheme.typography.titleMedium)
        }
        val rows = engine.log.read().takeLast(50).reversed()
        items(rows.size) { i ->
            val r = rows[i]
            Column {
                Text("${r.getOrElse(2) { "" }} - ${r.getOrElse(3) { "" }}")
                val avail = r.getOrElse(6) { "false" } == "true"
                Text(
                    if (!avail) "المحتوى غير متاح من هذا الإشعار"
                    else if (reveal) r.getOrElse(4) { "" } + ": " + r.getOrElse(5) { "" }
                    else "•••• (مخفي)",
                )
            }
        }
        item { Text("سجل التدقيق", style = MaterialTheme.typography.titleMedium) }
        val aud = engine.audit.read().takeLast(30).reversed()
        items(aud.size) { i -> Text(aud[i].joinToString("  ")) }
    }
}
