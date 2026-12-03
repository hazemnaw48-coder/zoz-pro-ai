package com.zozpro.flowbridge.notif

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import com.zozpro.flowbridge.notif.core.DraftPolicy
import com.zozpro.flowbridge.notif.core.Importer

/**
 * Receives text the user shares to this app. UI-less: stores a masked local copy and finishes.
 * The shared text is treated as data only. Nothing is sent, replied or forwarded.
 */
class ShareReceiverActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val text = if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain")
            intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty() else ""
        val msg = if (text.isBlank()) "لا يوجد نص للحفظ" else {
            val settings = NotifRuntime.settings(this)
            val res = NotifRuntime.engine(this).ingestManual(Importer.fromShared(text), "share")
            val posted = DraftNotifier.post(this, DraftPolicy.drafts(res.stored, settings.draftNotifications))
            "حُفظ محليًا: ${res.stored.size}" + if (res.sensitive > 0) " (حساس لم يُحفظ: ${res.sensitive})" else "" +
                if (posted > 0) " - مسودات: $posted" else ""
        }
        Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
        finish()
    }
}
