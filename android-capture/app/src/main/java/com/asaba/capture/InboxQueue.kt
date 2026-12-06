package com.asaba.capture

import android.content.Context
import android.net.Uri
import android.util.AtomicFile
import androidx.lifecycle.MutableLiveData
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.workDataOf
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit

internal data class InboxRecord(
    val clientId: String,
    val kind: String,
    val text: String,
    val attachmentMime: String?,
    val createdAt: String = Instant.now().toString(),
    val status: String = "pending",
    val error: String? = null,
    val run: Int = 0,
    val hidden: Boolean = false,
) {
    val summary: String get() {
        val content = text.ifBlank { "餐食图片" }
        return content.substring(0, content.offsetByCodePoints(0, minOf(160, content.codePointCount(0, content.length))))
    }

    fun toJson() = JSONObject().put("clientId", clientId).put("kind", kind).put("text", text)
        .put("hasImage", attachmentMime == "image/jpeg").put("attachmentMime", attachmentMime ?: JSONObject.NULL)
        .put("createdAt", createdAt).put("run", run).put("hidden", hidden)
        .put("summary", summary).put("status", status).put("error", error ?: JSONObject.NULL)

    companion object {
        fun fromJson(json: JSONObject) = InboxRecord(
            json.getString("clientId"), json.getString("kind"), json.getString("text"),
            json.opt("attachmentMime") as? String ?: "image/jpeg".takeIf { json.optBoolean("hasImage") },
            json.getString("createdAt"), json.getString("status"),
            if (json.isNull("error")) null else json.getString("error"), json.getInt("run"), json.getBoolean("hidden"),
        )
    }
}

internal class InboxQueue(private val context: Context) {
    private val journal = AtomicFile(File(context.filesDir, "inbox-history.json"))

    fun enqueue(kind: String, text: String, attachment: Uri? = null, clientId: String = UUID.randomUUID().toString(), billName: String? = null) {
        require(text.isNotBlank() || attachment != null) { "请填写正文或选择附件。" }
        require(kind != "bill" || (attachment != null && billName != null)) { "请选择账单文件。" }
        require(text.codePointCount(0, text.length) <= 8000) { "正文最多 8000 字。" }
        val staged = if (attachment != null) File.createTempFile("attachment-", ".tmp", context.cacheDir) else null
        val record = try {
            val mime = if (attachment == null || staged == null) null else if (kind == "bill") {
                val input = context.contentResolver.openInputStream(attachment) ?: throw FileNotFoundException()
                input.use { stream -> staged.outputStream().use { BillFile.copy(requireNotNull(billName), stream, it).mime } }
            } else {
                ImageCompressor.writeJpeg(context.contentResolver, attachment, staged)
                "image/jpeg"
            }
            synchronized(lock) {
                val records = read()
                records.firstOrNull { it.clientId == clientId }?.let { return@synchronized it }
                val newRecord = InboxRecord(clientId, kind, text, mime)
                val file = attachmentFile(newRecord)
                if (staged != null && file != null) {
                    file.parentFile?.mkdirs()
                    check(staged.renameTo(file)) { "无法保存待投递附件。" }
                }
                try {
                    persist(listOf(newRecord) + records)
                    newRecord
                } catch (error: Exception) {
                    file?.delete()
                    throw error
                }
            }
        } finally {
            staged?.delete()
        }
        if (record.status == "pending") schedule(record)
    }

    fun retry(clientId: String) {
        val updated = synchronized(lock) {
            val records = read()
            val old = records.firstOrNull { it.clientId == clientId && it.status == "failed" } ?: return
            val pending = old.copy(status = "pending", error = null, run = old.run + 1)
            persist(records.map { if (it.clientId == clientId) pending else it })
            pending
        }
        schedule(updated)
    }

    fun resumePending() {
        val pending = synchronized(lock) { read().filter { it.status == "pending" } }
        pending.forEach(::schedule)
    }

    fun history(): List<InboxRecord> = synchronized(lock) { read().filterNot { it.hidden }.take(HISTORY_LIMIT) }

    fun clearHistory() = synchronized(lock) {
        persist(read().map { it.copy(hidden = true) })
    }

    fun pending(clientId: String, run: Int): InboxRecord? = synchronized(lock) {
        read().firstOrNull { it.clientId == clientId && it.run == run && it.status == "pending" }
    }

    fun complete(record: InboxRecord, error: String?) = synchronized(lock) {
        val records = read()
        persist(records.map {
            if (it.clientId == record.clientId && it.run == record.run && it.status == "pending") {
                it.copy(status = if (error == null) "sent" else "failed", error = error)
            } else {
                it
            }
        })
    }

    fun attachmentFile(record: InboxRecord): File? {
        val extension = if (record.attachmentMime == "image/jpeg") "jpg"
            else BillFile.entries.find { it.mime == record.attachmentMime }?.extension ?: return null
        return File(context.cacheDir, "pending/${record.clientId}.$extension")
    }

    private fun schedule(record: InboxRecord) {
        val request = OneTimeWorkRequestBuilder<InboxUploadWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .setInputData(workDataOf("clientId" to record.clientId, "run" to record.run))
            .build()
        WorkManager.getInstance(context)
            .enqueueUniqueWork("inbox-${record.clientId}-${record.run}", ExistingWorkPolicy.KEEP, request)
            .result.get()
    }

    private fun read(): List<InboxRecord> {
        val bytes = try {
            journal.readFully()
        } catch (error: FileNotFoundException) {
            if (journal.baseFile.exists()) throw error
            return emptyList()
        }
        val array = JSONArray(bytes.toString(Charsets.UTF_8))
        return List(array.length()) { InboxRecord.fromJson(array.getJSONObject(it)) }
    }

    private fun persist(records: List<InboxRecord>) {
        val visible = records.filterNot { it.hidden }.take(HISTORY_LIMIT).map { it.clientId }.toSet()
        // Pending work survives history clearing and overflow. Terminal records need only the visible window.
        val kept = records.filter { it.status == "pending" || it.clientId in visible }
        val bytes = JSONArray(kept.map { it.toJson() }).toString().toByteArray(Charsets.UTF_8)
        val stream = journal.startWrite()
        try {
            stream.write(bytes)
            journal.finishWrite(stream)
        } catch (error: Exception) {
            journal.failWrite(stream)
            throw error
        }
        val keptAttachments = kept.filter { it.attachmentMime != null && it.status != "sent" }.map { it.clientId }.toSet()
        records.filter { it.attachmentMime != null && it.clientId !in keptAttachments }.forEach { attachmentFile(it)?.delete() }
        changes.postValue(Unit)
    }

    companion object {
        private const val HISTORY_LIMIT = 20
        private val lock = Any()
        val changes = MutableLiveData<Unit>()
    }
}
