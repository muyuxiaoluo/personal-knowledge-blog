package com.asaba.capture

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.net.URI
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class InboxConfig(val baseUrl: String, val token: String)

internal class ConfigStore(context: Context) {
    private val prefs = context.getSharedPreferences("capture_config", Context.MODE_PRIVATE)

    val baseUrl: String get() = prefs.getString("base_url", "").orEmpty()
    val hasToken: Boolean get() = prefs.contains("token_ciphertext")

    var notificationsEnabled: Boolean
        get() = prefs.getBoolean("capture_notifications", false)
        set(value) { prefs.edit().putBoolean("capture_notifications", value).apply() }

    var bankSmsEnabled: Boolean
        get() = prefs.getBoolean("capture_bank_sms", false)
        set(value) { prefs.edit().putBoolean("capture_bank_sms", value).apply() }

    var allowedPackages: Set<String>
        get() = prefs.getStringSet("allowed_packages", ExpenseFilter.appNames.keys).orEmpty().toSet()
        set(value) { prefs.edit().putStringSet("allowed_packages", value).apply() }

    fun savedConfig(): InboxConfig = synchronized(cryptoLock) { resolve(baseUrl, "") }

    fun resolve(address: String, newToken: String): InboxConfig {
        val url = validateAddress(address)
        val token = newToken.trim().ifEmpty { readToken() }
        require(token.isNotEmpty() && token.all { it in '!'..'~' }) { "请填写有效的只写口令。" }
        return InboxConfig(url, token)
    }

    fun save(config: InboxConfig) = synchronized(cryptoLock) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey(create = true))
        val ciphertext = cipher.doFinal(config.token.toByteArray(Charsets.UTF_8))
        check(prefs.edit()
            .putString("base_url", config.baseUrl)
            .putString("token_iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
            .putString("token_ciphertext", Base64.encodeToString(ciphertext, Base64.NO_WRAP))
            .commit()) { "配置保存失败。" }
    }

    private fun readToken(): String = synchronized(cryptoLock) {
        val ciphertext = prefs.getString("token_ciphertext", null) ?: return@synchronized ""
        try {
            val iv = Base64.decode(prefs.getString("token_iv", null), Base64.NO_WRAP)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secretKey(create = false), GCMParameterSpec(128, iv))
            cipher.doFinal(Base64.decode(ciphertext, Base64.NO_WRAP)).toString(Charsets.UTF_8)
        } catch (_: Exception) {
            throw IllegalStateException("无法读取已保存的口令，请重新填写。")
        }
    }

    private fun secretKey(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        check(create)
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build())
            generateKey()
        }
    }

    private companion object {
        val cryptoLock = Any()
        const val KEY_ALIAS = "asaba_inbox_token"
        const val TRANSFORMATION = "AES/GCM/NoPadding"

        fun validateAddress(address: String): String {
            val url = address.trim().trimEnd('/')
            val uri = runCatching { URI(url) }.getOrNull()
            require(url.startsWith("https://") && uri?.host != null && uri.rawUserInfo == null &&
                uri.rawQuery == null && uri.rawFragment == null &&
                (uri.port == -1 || uri.port in 1..65535)) { "请输入有效的 https:// 服务器地址。" }
            return url
        }
    }
}
