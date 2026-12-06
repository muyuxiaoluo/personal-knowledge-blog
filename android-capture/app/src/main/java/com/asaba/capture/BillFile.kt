package com.asaba.capture

import java.io.BufferedInputStream
import java.io.InputStream
import java.io.OutputStream

internal enum class BillFile(val extension: String, val mime: String) {
    XLSX("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    XLS("xls", "application/vnd.ms-excel"),
    CSV("csv", "text/csv");

    companion object {
        const val MAX_BYTES = 8 * 1024 * 1024
        val pickerTypes = entries.map { it.mime } + "text/comma-separated-values"

        fun detect(fileName: String, input: BufferedInputStream): BillFile {
            val extension = fileName.substringAfterLast('.', "")
            val format = entries.find { it.extension.equals(extension, ignoreCase = true) }
            require(format != null) { "请选择解压后的 XLSX、XLS 或 CSV 账单。" }
            input.mark(4)
            val header = IntArray(4) { input.read() }
            input.reset()
            val valid = when (format) {
                XLSX -> header.contentEquals(intArrayOf(0x50, 0x4b, 0x03, 0x04))
                XLS -> header.contentEquals(intArrayOf(0xd0, 0xcf, 0x11, 0xe0))
                CSV -> header[0] != -1 && 0 !in header
            }
            require(valid) { "账单文件内容与后缀不符。" }
            return format
        }

        fun copy(fileName: String, input: InputStream, output: OutputStream): BillFile {
            val buffered = input.buffered()
            val format = detect(fileName, buffered)
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            var total = 0
            while (true) {
                val count = buffered.read(buffer)
                if (count == -1) break
                total += count
                require(total <= MAX_BYTES) { "账单文件不能超过 8 MiB。" }
                require(format != CSV || (0 until count).none { buffer[it] == 0.toByte() }) { "CSV 账单包含无效数据。" }
                output.write(buffer, 0, count)
            }
            return format
        }
    }
}
