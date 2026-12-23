package com.zozpro.flowbridge.companion

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

/** Settings and history for the WhatsApp Companion. Phase 1: suggestions only, nothing is ever sent. */
class CompanionActivity : ComponentActivity() {
    private val resumeTick = mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { MaterialTheme { CompanionScreen(this, resumeTick.intValue) } }
    }

    override fun onResume() {
        super.onResume()
        resumeTick.intValue = resumeTick.intValue + 1
    }

    companion object {
        fun isListenerEnabled(context: Context): Boolean {
            val flat = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners") ?: return false
            val me = ComponentName(context, WhatsAppNotificationListener::class.java)
            return flat.split(":").any { ComponentName.unflattenFromString(it) == me }
        }
    }
}

@Composable
private fun CompanionScreen(context: Context, tick: Int) {
    var config by remember { mutableStateOf(CompanionSettings.load(context)) }
    var history by remember(tick) { mutableStateOf(CompanionStore.list(context)) }
    val listenerOn = remember(tick) { CompanionActivity.isListenerEnabled(context) }
    var showReason by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var newExcluded by remember { mutableStateOf("") }

    fun update(c: CompanionConfig) { config = c; CompanionSettings.save(context, c) }

    Column(
        Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("ZOZ WhatsApp Companion", style = MaterialTheme.typography.headlineSmall)
        Text("المرحلة 1: ملخص واقتراح رد فقط. لا يتم إرسال أي رد، ولا يُستخدم Accessibility، ولا تُقرأ بيانات واتساب الداخلية.")

        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("إذن قراءة الإشعارات: " + if (listenerOn) "مفعّل" else "غير مفعّل")
                if (!listenerOn) {
                    Button(onClick = { showReason = true }) { Text("تفعيل الإذن") }
                } else {
                    OutlinedButton(onClick = { context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }) { Text("إدارة الإذن في إعدادات النظام") }
                }
            }
        }

        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
                    Text("الالتقاط الفوري (إيقاف فوري)")
                    Switch(checked = config.captureEnabled, onCheckedChange = { update(config.copy(captureEnabled = it)) })
                }
                Text("المصدر")
                ModeRow("واتساب وواتساب بيزنس", config.mode == CaptureMode.BOTH) { update(config.copy(mode = CaptureMode.BOTH)) }
                ModeRow("واتساب فقط", config.mode == CaptureMode.WHATSAPP_ONLY) { update(config.copy(mode = CaptureMode.WHATSAPP_ONLY)) }
                ModeRow("واتساب بيزنس فقط", config.mode == CaptureMode.BUSINESS_ONLY) { update(config.copy(mode = CaptureMode.BUSINESS_ONLY)) }
            }
        }

        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("استثناء محادثات أو أشخاص (بالاسم كما يظهر في الإشعار)")
                config.excluded.sorted().forEach { name ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(name)
                        TextButton(onClick = { update(config.copy(excluded = config.excluded - name)) }) { Text("إزالة") }
                    }
                }
                OutlinedTextField(value = newExcluded, onValueChange = { newExcluded = it }, label = { Text("اسم المحادثة أو الشخص") }, modifier = Modifier.fillMaxWidth())
                Button(onClick = {
                    val n = newExcluded.trim()
                    if (n.isNotEmpty()) { update(config.copy(excluded = config.excluded + n)); CompanionStore.removeBySender(context, n); history = CompanionStore.list(context); newExcluded = "" }
                }) { Text("استثناء") }
            }
        }

        Text("آخر الاقتراحات (محلية على هذا الجهاز)", style = MaterialTheme.typography.titleMedium)
        if (history.isEmpty()) Text("لا توجد اقتراحات بعد.")
        history.forEach { h ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("${h.app} - ${h.sender}", style = MaterialTheme.typography.labelLarge)
                    Text(h.summary)
                    if (!h.reply.isNullOrBlank()) Text("اقتراح الرد: " + h.reply)
                }
            }
        }
        OutlinedButton(onClick = { confirmDelete = true }) { Text("حذف السجل المحلي") }

        Spacer(Modifier.height(8.dp))
        Text("حدود معروفة", style = MaterialTheme.typography.titleMedium)
        Text(
            "لا يمكن ضمان التقاط كل رسالة: الإشعارات الصامتة أو المكتومة، وإخفاء محتوى الإشعار في إعدادات النظام أو واتساب، " +
                "والرسائل أثناء فتح المحادثة، والوسائط والصوت (يظهر وصف عام فقط)، وقيود البطارية والخلفية في الجهاز."
        )
    }

    if (showReason) {
        AlertDialog(
            onDismissRequest = { showReason = false },
            title = { Text("لماذا نطلب هذا الإذن؟") },
            text = {
                Text(
                    "للسماح لـ ZOZ بقراءة نص إشعارات واتساب واسم المرسل كما يعرضها أندرويد فقط، لتلخيص الرسالة واقتراح رد. " +
                        "لا نقرأ قاعدة بيانات واتساب، ولا نضغط أو نرسل أي شيء. يمكنك إيقاف الالتقاط أو سحب الإذن في أي وقت."
                )
            },
            confirmButton = {
                TextButton(onClick = { showReason = false; context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }) { Text("متابعة إلى الإعدادات") }
            },
            dismissButton = { TextButton(onClick = { showReason = false }) { Text("إلغاء") } }
        )
    }
    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("حذف السجل المحلي؟") },
            text = { Text("سيتم حذف كل الملخصات والاقتراحات المحفوظة على هذا الجهاز.") },
            confirmButton = { TextButton(onClick = { CompanionStore.deleteAll(context); history = emptyList(); confirmDelete = false }) { Text("حذف") } },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("إلغاء") } }
        )
    }
}

@Composable
private fun ModeRow(label: String, selected: Boolean, onSelect: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected = selected, onClick = onSelect)
        Text(label)
    }
}
