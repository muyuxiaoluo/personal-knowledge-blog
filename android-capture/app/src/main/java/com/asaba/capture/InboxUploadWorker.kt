package com.asaba.capture

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.io.IOException

class InboxUploadWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val id = inputData.getString("clientId") ?: return Result.failure()
        val queue = InboxQueue(applicationContext)
        return try {
            val record = queue.pending(id, inputData.getInt("run", -1)) ?: return Result.success()
            val config = try {
                ConfigStore(applicationContext).savedConfig()
            } catch (error: IllegalArgumentException) {
                queue.complete(record, error.message ?: "请检查服务器配置。")
                return Result.failure()
            } catch (error: IllegalStateException) {
                queue.complete(record, error.message ?: "无法读取已保存的口令。")
                return Result.failure()
            }
            val image = if (record.hasImage) queue.imageFile(id) else null
            val outcome = InboxClient.upload(config, id, record.kind, record.text, image)
            if (outcome.retryable && runAttemptCount < MAX_RETRIES) return Result.retry()
            queue.complete(record, outcome.error)
            if (outcome.error == null) Result.success() else Result.failure()
        } catch (_: IOException) {
            if (runAttemptCount < MAX_RETRIES) Result.retry() else Result.failure()
        }
    }

    private companion object {
        const val MAX_RETRIES = 5
    }
}
