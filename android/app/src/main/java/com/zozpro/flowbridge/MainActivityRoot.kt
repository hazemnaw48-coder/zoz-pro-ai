package com.zozpro.flowbridge

import android.content.Intent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp

@Composable
fun MainActivityRoot(voiceoverDeepLinkRequest: Int, resumeRevision: Int) {
    val context = LocalContext.current
    Box(Modifier.fillMaxSize()) {
        AppScopeControlScreen(voiceoverDeepLinkRequest, resumeRevision)
        FloatingActionButton(
            onClick = { context.startActivity(Intent(context, NotificationInboxActivity::class.java)) },
            modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp)
        ) { Text("الرسائل") }
    }
}
