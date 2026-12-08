package com.zozpro.flowbridge.notif.outbox

import android.content.Context
import android.content.SharedPreferences
import com.zozpro.flowbridge.notif.NotifKey
import com.zozpro.flowbridge.notif.core.AesGcmCodec
import com.zozpro.flowbridge.notif.core.Codec
import java.util.UUID

/**
 * Holds this device's credential, sealed with a non-exportable Android Keystore key (AES-256-GCM).
 * The clear credential never touches disk, logs or a message. Only the sealed blob is stored.
 */
class AndroidCredentialStore(
    ctx: Context,
    private val codec: Codec = AesGcmCodec { NotifKey.get() },
) {
    private val prefs: SharedPreferences =
        ctx.applicationContext.getSharedPreferences("zoz_notif_pairing", Context.MODE_PRIVATE)

    /** A stable, revocable id for this install. Not a secret. */
    fun deviceId(): String {
        prefs.getString("device_id", null)?.let { return it }
        val id = "dev-" + UUID.randomUUID().toString().replace("-", "").take(24)
        prefs.edit().putString("device_id", id).apply()
        return id
    }

    fun credential(): String? = prefs.getString("credential_sealed", null)?.let { codec.open(it) }

    fun saveCredential(credential: String) {
        prefs.edit().putString("credential_sealed", codec.seal(credential)).apply()
    }

    fun clear() {
        prefs.edit().remove("credential_sealed").apply()
    }
}
