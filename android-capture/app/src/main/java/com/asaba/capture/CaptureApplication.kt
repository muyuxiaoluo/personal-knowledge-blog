package com.asaba.capture

import android.app.Application
import android.content.Context
import android.util.Log
import java.util.concurrent.Executors

class CaptureApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        captureExecutor.execute {
            runCatching { InboxQueue(this).resumePending() }.onFailure {
                Log.w("AsabaCapture", "Pending deliveries could not be scheduled.")
            }
        }
    }
}

internal val captureExecutor = Executors.newSingleThreadExecutor()
private val deduplicator = Deduplicator()

internal fun enqueueExpense(context: Context, summary: String) {
    if (deduplicator.isDuplicate("expense", summary)) return
    runCatching { InboxQueue(context).enqueue("expense", summary.limitCodePoints(8000)) }.onFailure {
        Log.w("AsabaCapture", "Expense could not be queued.")
    }
}
