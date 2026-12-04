package com.zozpro.notifagent.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.zozpro.notifagent.Runtime
import com.zozpro.notifagent.core.Health
import com.zozpro.notifagent.core.MetadataOutbox
import com.zozpro.notifagent.core.UploadConsent
import com.zozpro.notifagent.core.UploadScope

/**
 * Phase A1 screen: shows the upload state, the exact payload that would be sent, and requires an explicit
 * acknowledgement before anything can be switched on. This build has no transport, so nothing leaves the phone.
 */
@Composable
fun ConsentScreen(rt: Runtime, onChanged: () -> Unit) {
    var cfg by remember { mutableStateOf(rt.settings.load()) }
    var acked by remember { mutableStateOf(false) }
    val now = System.currentTimeMillis()
    val entries = rt.log.all()
    val health = Health.snapshot(entries, rt.attempts.all(), cfg, rt.lastError, now)
    val preview = MetadataOutbox.preview(entries, cfg, health, now)

    Column(Modifier.fillMaxWidth().padding(16.dp).verticalScroll(rememberScrollState())) {
        Text("الخصوصية والرفع", style = MaterialTheme.typography.titleLarge)
        Text("الحالة الحالية: " + cfg.uploadScope.ar)
        Text("لا يوجد اتصال شبكي في هذه النسخة. الشاشة تعرض فقط ما سيكون مرشحًا للإرسال لو فُتح الرفع لاحقًا.")
        Card(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
            Column(Modifier.padding(12.dp)) {
                Text("معاينة الحزمة (أعداد وإحصاءات فقط، بدون أي نص رسالة):")
                Text(preview)
            }
        }
        Text("لا يُرسل أي شيء قبل ضغطك على زر التأكيد ثم زر التشغيل.")
        OutlinedButton(
            onClick = { acked = !acked },
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp)
        ) { Text(if (acked) "تم التأكيد: " + UploadConsent.ACK_AR else "أضغط للتأكيد على نص الموافقة") }
        OutlinedButton(
            onClick = {
                if (acked) { rt.enableUpload(UploadScope.HEARTBEAT_ONLY, UploadConsent.ACK_AR); cfg = rt.settings.load(); onChanged() }
            },
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp)
        ) { Text("تشغيل: نبض فقط") }
        OutlinedButton(
            onClick = {
                if (acked) { rt.enableUpload(UploadScope.HEARTBEAT_AND_COUNTS, UploadConsent.ACK_AR); cfg = rt.settings.load(); onChanged() }
            },
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp)
        ) { Text("تشغيل: نبض وأعداد") }
        OutlinedButton(
            onClick = { rt.disableUpload(); cfg = rt.settings.load(); onChanged() },
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp)
        ) { Text("إيقاف الرفع الآن") }
        Text("الإيقاف يعمل دائمًا وفورًا، حتى بدون إنترنت.")
    }
}
