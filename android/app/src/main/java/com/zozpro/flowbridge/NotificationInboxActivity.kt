package com.zozpro.flowbridge

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.CompositionLocalProvider

class NotificationInboxActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { NotificationInboxScreen() }
    }
}

@Composable
private fun NotificationInboxScreen() {
    val context = LocalContext.current
    var access by remember { mutableStateOf(WhatsAppNotificationListener.isAccessGranted(context)) }
    var monitoring by remember { mutableStateOf(NotificationInboxStore.isMonitoringEnabled(context)) }
    var entries by remember { mutableStateOf(NotificationInboxStore.entries(context)) }
    val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    LaunchedEffect(Unit) {
        if (Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
        MaterialTheme {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("مركز الرسائل الواردة", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                    Text("عرض محلي لمعاينات إشعارات WhatsApp وWhatsApp Business. لا رد تلقائي ولا إرسال ولا رفع إلى الخادم.")
                    Card(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(if (access) "صلاحية قراءة الإشعارات مفعّلة" else "صلاحية قراءة الإشعارات غير مفعّلة", fontWeight = FontWeight.Bold)
                            Button(onClick = {
                                context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                            }, modifier = Modifier.fillMaxWidth()) { Text("إعداد صلاحية إشعارات Android") }
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Column(Modifier.weight(1f)) {
                                    Text("استقبال الرسائل")
                                    Text("يعمل بعد منح الصلاحية وتشغيل المفتاح.", style = MaterialTheme.typography.bodySmall)
                                }
                                Switch(checked = monitoring, enabled = access, onCheckedChange = {
                                    monitoring = it
                                    NotificationInboxStore.setMonitoringEnabled(context, it)
                                })
                            }
                            Text("المصادر المدعومة حاليًا: WhatsApp وWhatsApp Business")
                        }
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("آخر الرسائل (" + entries.size + ")", fontWeight = FontWeight.Bold)
                        OutlinedButton(onClick = {
                            access = WhatsAppNotificationListener.isAccessGranted(context)
                            entries = NotificationInboxStore.entries(context)
                        }) { Text("تحديث") }
                    }
                    if (entries.isEmpty()) {
                        Text("لا توجد رسائل محفوظة. ستظهر معاينات الإشعارات التي يتيحها Android هنا.")
                    } else {
                        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(entries, key = { it.id }) { entry ->
                                Card(Modifier.fillMaxWidth()) {
                                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                        Text(entry.sourceLabel + if (entry.dismissed) " · أُزيل إشعارها" else "", fontWeight = FontWeight.Bold)
                                        if (entry.sender.isNotBlank()) Text(entry.sender)
                                        Text(entry.preview)
                                        Text(java.text.DateFormat.getDateTimeInstance().format(java.util.Date(entry.postedAt)),
                                            style = MaterialTheme.typography.bodySmall)
                                    }
                                }
                            }
                        }
                    }
                    OutlinedButton(onClick = {
                        NotificationInboxStore.clear(context)
                        entries = emptyList()
                    }, modifier = Modifier.fillMaxWidth()) { Text("مسح سجل الرسائل فورًا") }
                    Text("الاحتفاظ محليًا حتى 24 ساعة. لا تُقرأ المحادثات القديمة أو الرسائل التي لا تظهر في الإشعار.",
                        style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}
