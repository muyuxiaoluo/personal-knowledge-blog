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
    val hasImage: Boolean,
    val createdAt: String = Instant.now().toString(),
    val status: String = "pending",
    val error: String? = null,
    val run: Int = 0,
    val hidden: Boolean = false,
) {
    val summary: String get() = text.ifBlank { "餐食图片" }.limitCodePoints(160)

    fun toJson() = JSONObject().put("clientId", clientId).put("kind", kind).put("text", text)
        .put("hasImage", hasImage).put("createdAt", createdAt).put("run", run).put("hidden", hidden)
        .put("summary", summary).put("status", status).put("error", error ?: JSONObject.NULL)

    companion object {
        fun fromJson(json: JSONObject) = InboxRecord(
            json.getString("clientId"), json.getString("kind"), json.getString("text"), json.getBoolean("hasImage"),
            json.getString("createdAt"), json.getString("status"),
            if (json.isNull("error")) null else json.getString("error"), json.getInt("run"), json.getBoolean("hidden"),
        )
    }
}

internal class InboxQueue(private val context: Context) {
    private val journal = AtomicFile(File(context.filesDir, "inbox-history.json"))

    fun enqueue(kind: String, text: String, image: Uri? = null, clientId: String = UUID.randomUUID().toString()) {
        require(text.isNotBlank() || image != null) { "请填写正文或附上一张图片。" }
        require(text.codePointCount(0, text.length) <= 8000) { "正文最多 8000 字。" }
        val stagedPhoto = if (image != null) File.createTempFile("meal-", ".tmp", context.cacheDir) else null
        val record = try {
            if (image != null && stagedPhoto != null) ImageCompressor.writeJpeg(context.contentResolver, image, stagedPhoto)
            synchronized(lock) {
                val records = read()
                records.firstOrNull { it.clientId == clientId }?.let { return@synchronized it }
                val newRecord = InboxRecord(clientId, kind, text, image != null)
                val photo = imageFile(clientId)
                if (stagedPhoto != null) {
                    photo.parentFile?.mkdirs()
                    check(stagedPhoto.renameTo(photo)) { "无法保存待投递图片。" }
                }
                try {
                    persist(listOf(newRecord) + records)
                    newRecord
                } catch (error: Exception) {
                    photo.delete()
                    throw error
                }
            }
        } finally {
            stagedPhoto?.delete()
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

    fun imageFile(clientId: String) = File(context.cacheDir, "pending/$clientId.jpg")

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
        val keptImages = kept.filter { it.hasImage && it.status != "sent" }.map { it.clientId }.toSet()
        records.filter { it.hasImage && it.clientId !in keptImages }.forEach { imageFile(it.clientId).delete() }
        changes.postValue(Unit)
    }

    companion object {
        private const val HISTORY_LIMIT = 20
        private val lock = Any()
        val changes = MutableLiveData<Unit>()
    }
}
