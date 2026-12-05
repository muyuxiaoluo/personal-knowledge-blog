package com.asaba.capture

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

class ExpenseNotificationService : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val config = ConfigStore(this)
        if (!config.notificationsEnabled) return
        val allowed = config.allowedPackages
        if (sbn.packageName !in allowed) return
        val extras = sbn.notification.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
        val shortText = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty()
        val longText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString().orEmpty()
        val text = if (longText.contains(shortText)) longText else "$shortText $longText".trim()
        val summary = ExpenseFilter.matchNotification(sbn.packageName, title, text, allowed) ?: return
        captureExecutor.execute {
            if (config.notificationsEnabled && sbn.packageName in config.allowedPackages) {
                enqueueExpense(applicationContext, summary)
            }
        }
    }
}
