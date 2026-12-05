package com.asaba.capture

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ExpenseFilterTest {
    private val allowed = ExpenseFilter.appNames.keys

    @Test fun acceptsWechatAndAlipayPayments() {
        assertEquals("[微信] 微信支付 付款成功：32.50元", match("com.tencent.mm", "微信支付", "付款成功：32.50元"))
        assertEquals("[支付宝] 账单 支付成功 ￥8.00", match("com.eg.android.AlipayGphone", "账单", "支付成功 ￥8.00"))
        val bank = "com.example.bank"
        assertEquals("[$bank] 银行 消费 18 元", ExpenseFilter.matchNotification(bank, "银行", "消费 18 元", allowed + bank))
    }

    @Test fun filtersChatAndPackagesOutsideTheAllowlist() {
        assertNull(match("com.tencent.mm", "好友", "今晚一起吃饭吗？"))
        assertNull(match("com.example.chat", "支付成功", "消费 15 元"))
        assertEquals(500, match("com.tencent.mm", "付款", "字".repeat(510))?.length)
    }

    @Test fun blocksVerificationWordsInEitherNotificationField() {
        for (word in listOf("验证码", "动态码", "校验码", "确认码", "登录码", "oTp")) {
            assertNull(word, match("com.tencent.mm", "付款 $word", "35 元"))
            assertNull(word, match("com.tencent.mm", "账单", "消费 35 元 $word"))
        }
    }

    @Test fun requiresBankSpendingAndAnAmountInSms() {
        for (amount in listOf("18 元", "3,200.00 RMB", "88 CNY", "￥1.50", "37.12")) {
            val sms = "【某银行】尾号1234借记卡消费 $amount"
            assertEquals("[银行短信] $sms", ExpenseFilter.matchBankSms("95500", sms))
        }
        assertNull(ExpenseFilter.matchBankSms("95500", "银行账户余额 18 元"))
        assertNull(ExpenseFilter.matchBankSms("95500", "尾号 1234 信用卡有一笔消费"))
        assertNull(ExpenseFilter.matchBankSms("12345", "订单消费 18 元"))
    }

    @Test fun blocksEveryVerificationAndOptOutWordEvenWhenSmsLooksLikeSpending() {
        for (word in listOf("验证码", "动态码", "校验码", "确认码", "登录码", "密码", "安全码", "退订", "OTP")) {
            assertNull(word, ExpenseFilter.matchBankSms("95500", "某银行尾号1234消费 35 元，$word 561892"))
        }
    }

    private fun match(packageName: String, title: String, text: String) =
        ExpenseFilter.matchNotification(packageName, title, text, allowed)
}
