package com.asaba.capture

object ExpenseFilter {
    val appNames = mapOf(
        "com.tencent.mm" to "微信",
        "com.eg.android.AlipayGphone" to "支付宝",
        "com.unionpay" to "云闪付",
    )

    private val verificationWords = listOf("验证码", "动态码", "校验码", "确认码", "登录码", "OTP")
    private val smsBlockedWords = verificationWords + listOf("密码", "安全码", "退订")
    private val paymentWords = listOf("付款", "支付成功", "消费", "扣款", "支出", "交易金额", "实付", "消费提醒")
    private val bankWords = listOf("银行", "尾号", "信用卡", "储蓄卡", "借记卡", "账户")
    private val spendingWords = listOf("支出", "消费", "扣款", "刷卡", "付款", "交易", "支付")
    private const val number = "[0-9]+(?:[,，][0-9]{3})*(?:[.．][0-9]+)?"
    private val amount = Regex(
        "(?:$number\\s*(?:元|RMB|CNY|[￥¥])|(?:RMB|CNY|[￥¥])\\s*$number|[0-9]+[.．][0-9]+)",
        RegexOption.IGNORE_CASE,
    )

    fun matchNotification(packageName: String, title: String, text: String, allowedPackages: Set<String>): String? {
        if (packageName !in allowedPackages) return null
        val content = listOf(title.trim(), text.trim()).filter { it.isNotEmpty() }.joinToString(" ")
        if (verificationWords.any { content.contains(it, ignoreCase = true) }) return null
        if (paymentWords.none { content.contains(it) }) return null
        val app = appNames[packageName] ?: packageName
        return "[$app] $content".limitCodePoints(500)
    }

    @Suppress("UNUSED_PARAMETER") // SMS sender IDs do not establish that a message came from a bank.
    fun matchBankSms(sender: String, body: String): String? {
        if (smsBlockedWords.any { body.contains(it, ignoreCase = true) }) return null
        if (bankWords.none { body.contains(it) } || spendingWords.none { body.contains(it) }) return null
        if (!amount.containsMatchIn(body)) return null
        return "[银行短信] ${body.trim()}"
    }
}

internal fun String.limitCodePoints(max: Int): String =
    substring(0, offsetByCodePoints(0, minOf(max, codePointCount(0, length))))
