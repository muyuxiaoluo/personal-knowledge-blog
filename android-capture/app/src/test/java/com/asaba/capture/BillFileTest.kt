package com.asaba.capture

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.OutputStream

class BillFileTest {
    @Test fun copiesRecognizedBillsAndRejectsInvalidOrOversizedFiles() {
        val xlsx = byteArrayOf(0x50, 0x4b, 0x03, 0x04, 0x55)
        val xls = byteArrayOf(0xd0.toByte(), 0xcf.toByte(), 0x11, 0xe0.toByte(), 0x55)
        val csv = "时间,金额\n2026-12-06,1.00".toByteArray()
        for ((ext, bytes, format) in listOf(Triple("xlsx", xlsx, BillFile.XLSX), Triple("XLS", xls, BillFile.XLS), Triple("csv", csv, BillFile.CSV))) {
            val output = ByteArrayOutputStream()
            assertEquals(format, BillFile.copy("账单.$ext", bytes.inputStream(), output))
            assertArrayEquals(bytes, output.toByteArray())
        }

        val discard = object : OutputStream() {
            override fun write(b: Int) = Unit
            override fun write(b: ByteArray, off: Int, len: Int) = Unit
        }
        for ((name, invalid) in listOf("账单.xls" to xlsx, "账单.zip" to xlsx, "空.csv" to byteArrayOf(), "坏.csv" to (csv + 0.toByte()),
            "超大.xlsx" to (xlsx + ByteArray(BillFile.MAX_BYTES)))) {
            assertThrows(IllegalArgumentException::class.java) { BillFile.copy(name, invalid.inputStream(), discard) }
        }
    }
}
