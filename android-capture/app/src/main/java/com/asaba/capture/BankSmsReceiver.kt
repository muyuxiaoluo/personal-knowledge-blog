package com.asaba.capture

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony

class BankSmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val config = ConfigStore(context)
        if (!config.bankSmsEnabled) return
        val parts = Telephony.Sms.Intents.getMessagesFromIntent(intent).orEmpty().filterNotNull()
        val sender = parts.firstOrNull()?.originatingAddress.orEmpty()
        val body = parts.joinToString("") { it.messageBody.orEmpty() }
        val summary = ExpenseFilter.matchBankSms(sender, body) ?: return
        val pending = goAsync()
        captureExecutor.execute {
            try {
                if (config.bankSmsEnabled) enqueueExpense(context.applicationContext, summary)
            } finally {
                pending.finish()
            }
        }
    }
}
