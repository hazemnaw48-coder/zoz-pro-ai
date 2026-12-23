package com.zozpro.flowbridge

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class CapturedNotification(
    val id: String,
    val packageName: String,
    val sourceLabel: String,
    val sender: String,
    val preview: String,
    val postedAt: Long,
    val dismissed: Boolean = false
)

object NotificationInboxStore {
    private const val PREFS = "zoz_notification_inbox"
    private const val DATA_KEY = "encrypted_entries"
    private const val KEY_ALIAS = "zoz_notification_inbox_v1"
    private const val RETENTION_MS = 24L * 60L * 60L * 1000L
    private val lock = Any()

    fun isMonitoringEnabled(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("monitoring_enabled", false)

    fun setMonitoringEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("monitoring_enabled", enabled).apply()
    }

    fun entries(context: Context): List<CapturedNotification> = synchronized(lock) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val raw = prefs.getString(DATA_KEY, null) ?: return emptyList()
        val bytes = runCatching { decrypt(raw) }.getOrNull() ?: return emptyList()
        val now = System.currentTimeMillis()
        val array = runCatching { JSONArray(String(bytes, StandardCharsets.UTF_8)) }.getOrNull() ?: return emptyList()
        val result = (0 until array.length()).mapNotNull { index ->
            val item = array.optJSONObject(index) ?: return@mapNotNull null
            CapturedNotification(
                id = item.optString("id"),
                packageName = item.optString("package"),
                sourceLabel = item.optString("source"),
                sender = item.optString("sender"),
                preview = item.optString("preview"),
                postedAt = item.optLong("postedAt"),
                dismissed = item.optBoolean("dismissed")
            ).takeIf { it.id.isNotBlank() && now - it.postedAt in 0..RETENTION_MS }
        }.sortedByDescending { it.postedAt }
        if (result.size != array.length()) write(context, result)
        result
    }

    fun upsert(context: Context, entry: CapturedNotification) = synchronized(lock) {
        val updated = listOf(entry) + entries(context).filterNot { it.id == entry.id }
        write(context, updated.sortedByDescending { it.postedAt }.take(100))
    }

    fun markDismissed(context: Context, id: String) = synchronized(lock) {
        write(context, entries(context).map { if (it.id == id) it.copy(dismissed = true) else it })
    }

    fun clear(context: Context) = synchronized(lock) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(DATA_KEY).commit()
    }

    private fun write(context: Context, entries: List<CapturedNotification>) {
        val array = JSONArray()
        entries.forEach { entry ->
            array.put(JSONObject()
                .put("id", entry.id).put("package", entry.packageName)
                .put("source", entry.sourceLabel).put("sender", entry.sender)
                .put("preview", entry.preview).put("postedAt", entry.postedAt)
                .put("dismissed", entry.dismissed))
        }
        val encrypted = encrypt(array.toString().toByteArray(StandardCharsets.UTF_8))
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(DATA_KEY, encrypted).commit()
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(
            KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).build())
        return generator.generateKey()
    }

    private fun encrypt(plain: ByteArray): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        return Base64.encodeToString(cipher.iv + cipher.doFinal(plain), Base64.NO_WRAP)
    }

    private fun decrypt(encoded: String): ByteArray {
        val payload = Base64.decode(encoded, Base64.NO_WRAP)
        require(payload.size > 12)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, payload.copyOfRange(0, 12)))
        return cipher.doFinal(payload.copyOfRange(12, payload.size))
    }
}

object NotificationSanitizer {
    private val sensitive = Regex("(?i)(otp|one[- ]?time|verification code|security code|password|passcode|cvv|رمز التحقق|كود التفعيل|رمز الدخول|كلمة المرور|الرقم السري)")
    private val cardLike = Regex("(?<!\\d)(?:\\d[ -]?){13,19}(?!\\d)")

    fun safePreview(value: String): String {
        val text = value.trim().take(2000)
        if (text.isBlank()) return ""
        return if (sensitive.containsMatchIn(text) || cardLike.containsMatchIn(text)) "محتوى حساس مخفي" else text
    }

    fun isSupportedPackage(packageName: String): Boolean =
        packageName == "com.whatsapp" || packageName == "com.whatsapp.w4b"
}
