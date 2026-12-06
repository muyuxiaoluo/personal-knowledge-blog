package com.asaba.capture

import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLException

internal data class UploadOutcome(val error: String? = null, val retryable: Boolean = false)

internal object InboxClient {
    fun upload(config: InboxConfig, clientId: String, kind: String, text: String, attachment: File? = null,
        attachmentMime: String? = null): UploadOutcome {
        val payload = JSONObject().put("clientId", clientId).put("kind", kind)
            .put("source", "shortcut").put("text", text)
        if (attachmentMime != null) {
            if (attachment == null) return UploadOutcome("待投递附件已丢失，请重新选择。")
            try {
                payload.put("imageBase64", Base64.encodeToString(attachment.readBytes(), Base64.NO_WRAP))
                    .put("imageMimeType", attachmentMime)
            } catch (_: IOException) {
                return UploadOutcome("待投递附件已丢失，请重新选择。")
            }
        }
        val bytes = payload.toString().toByteArray(Charsets.UTF_8)
        val connection = URL("${config.baseUrl}/v4/inbox/items").openConnection() as HttpsURLConnection
        return try {
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 20_000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.setRequestProperty("X-Inbox-Token", config.token)
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { it.write(bytes) }
            when (val status = connection.responseCode) {
                in 200..299 -> UploadOutcome()
                401 -> UploadOutcome("口令无效（HTTP 401）。")
                408, 429, in 500..599 -> UploadOutcome("服务器暂时无法投递（HTTP $status）。", retryable = true)
                else -> UploadOutcome("服务器拒绝投递（HTTP $status）。")
            }
        } catch (_: SSLException) {
            UploadOutcome("HTTPS 连接失败，请检查服务器证书。")
        } catch (_: IOException) {
            UploadOutcome("网络错误，无法连接服务器。", retryable = true)
        } finally {
            connection.disconnect()
        }
    }
}
