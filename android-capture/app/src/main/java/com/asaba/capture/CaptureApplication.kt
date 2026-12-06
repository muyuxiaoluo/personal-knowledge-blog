package com.asaba.capture

import android.app.Application
import android.util.Log

class CaptureApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        Thread {
            runCatching { InboxQueue(this).resumePending() }.onFailure {
                Log.w("AsabaCapture", "Pending deliveries could not be scheduled.")
            }
        }.start()
    }
}
