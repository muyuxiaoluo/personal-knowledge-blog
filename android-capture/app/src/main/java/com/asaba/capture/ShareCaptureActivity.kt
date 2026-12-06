package com.asaba.capture

import android.content.Intent
import android.content.ContentResolver
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.View
import android.widget.ImageView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import com.google.android.material.button.MaterialButton
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

class ShareCaptureActivity : CaptureComposerActivity()

class QuickCaptureActivity : CaptureComposerActivity()

abstract class CaptureComposerActivity : AppCompatActivity() {
    private lateinit var clientId: String

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (this is ShareCaptureActivity && intent.action !in listOf(Intent.ACTION_SEND, Intent.ACTION_VIEW)) {
            finish()
            return
        }
        clientId = savedInstanceState?.getString("clientId") ?: UUID.randomUUID().toString()
        setContentView(R.layout.activity_capture)
        applyCaptureInsets(findViewById(R.id.capture_scroll))
        val title = findViewById<TextView>(R.id.capture_title)
        val preview = findViewById<ImageView>(R.id.capture_preview)
        val fileLabel = findViewById<TextView>(R.id.capture_filename)
        val text = findViewById<TextInputEditText>(R.id.capture_text)
        val field = findViewById<TextInputLayout>(R.id.capture_field)
        val submit = findViewById<MaterialButton>(R.id.submit_capture)
        val isBill = intent.action == Intent.ACTION_VIEW || intent.type in BillFile.pickerTypes || intent.type == "application/octet-stream"
        val isMeal = !isBill && intent.type?.startsWith("image/") == true
        val attachment = if (intent.action == Intent.ACTION_VIEW) {
            intent.data
        } else if (isMeal || isBill) {
            IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
                ?: intent.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.uri
        } else {
            null
        }
        title.text = when {
            isBill -> "传账单"
            isMeal -> "记一餐"
            else -> "随手记一笔"
        }
        field.hint = getString(if (isMeal || isBill) R.string.optional_note else R.string.note_content)
        if (savedInstanceState == null && !isBill) text.setText(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty())

        var billName: String? = null
        if (isBill) {
            submit.isEnabled = false
            lifecycleScope.launch {
                val result = withContext(Dispatchers.IO) { runCatching { readBillName(attachment) } }
                result.onSuccess { name ->
                    billName = name
                    fileLabel.text = name
                    fileLabel.visibility = View.VISIBLE
                    submit.isEnabled = true
                }.onFailure { error ->
                    field.error = if (error is IllegalArgumentException) error.message else "无法读取账单，请重新选择文件。"
                }
            }
        }
        if (isMeal) {
            submit.isEnabled = false
            lifecycleScope.launch {
                val thumbnail = withContext(Dispatchers.IO) {
                    runCatching { attachment?.let { ImageCompressor.decode(contentResolver, it, 480) } }.getOrNull()
                }
                if (thumbnail == null) {
                    field.error = "无法读取这张图片，请返回相册重新选择。"
                } else {
                    preview.setImageBitmap(thumbnail)
                    preview.visibility = View.VISIBLE
                    submit.isEnabled = true
                }
            }
        }

        submit.setOnClickListener {
            val body = listOfNotNull(billName, text.text.toString().trim().takeIf { it.isNotEmpty() }).joinToString("\n")
            val kind = if (isBill) "bill" else if (isMeal) "meal" else "note"
            submit.isEnabled = false
            field.error = null
            lifecycleScope.launch {
                val result = withContext(Dispatchers.IO) {
                    runCatching { InboxQueue(applicationContext).enqueue(kind, body, attachment, clientId, billName) }
                }
                result.fold(onSuccess = {
                    Toast.makeText(this@CaptureComposerActivity, "已加入投递队列", Toast.LENGTH_SHORT).show()
                    finish()
                }, onFailure = { error ->
                    field.error = if (error is IllegalArgumentException) error.message else "无法加入投递队列，请重试。"
                    submit.isEnabled = true
                })
            }
        }
    }

    private fun readBillName(uri: Uri?): String {
        require(uri?.scheme == ContentResolver.SCHEME_CONTENT) { "请通过文件管理器选择账单文件。" }
        val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        val name = contentResolver.query(uri, columns, null, null, null)?.use { cursor ->
            if (!cursor.moveToFirst()) return@use null
            val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
            require(sizeIndex < 0 || cursor.isNull(sizeIndex) || cursor.getLong(sizeIndex) <= BillFile.MAX_BYTES) {
                "账单文件不能超过 8 MiB。"
            }
            cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let(cursor::getString)
        } ?: uri.lastPathSegment.orEmpty()
        val file = name.substringAfterLast('/').substringAfterLast('\\').replace(Regex("[\\p{Cntrl}]"), "_").trim()
        require(file.isNotEmpty() && file.length <= 255) { "账单文件名无效。" }
        val input = contentResolver.openInputStream(uri) ?: error("Missing document stream")
        input.use { BillFile.detect(file, it.buffered()) }
        return file
    }

    override fun onSaveInstanceState(outState: Bundle) {
        if (::clientId.isInitialized) outState.putString("clientId", clientId)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        if (isFinishing && this is QuickCaptureActivity) {
            intent.getStringExtra(CAMERA_FILE)?.let { File(cacheDir, "camera/$it").delete() }
        }
        super.onDestroy()
    }

    companion object {
        internal const val CAMERA_FILE = "cameraFile"
    }
}

internal fun applyCaptureInsets(view: View) {
    ViewCompat.setOnApplyWindowInsetsListener(view) { target, insets ->
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
        target.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
        insets
    }
}
