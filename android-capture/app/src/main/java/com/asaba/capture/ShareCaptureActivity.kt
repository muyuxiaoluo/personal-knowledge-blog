package com.asaba.capture

import android.content.Intent
import android.net.Uri
import android.os.Bundle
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
        if (this is ShareCaptureActivity && intent.action != Intent.ACTION_SEND) {
            finish()
            return
        }
        clientId = savedInstanceState?.getString("clientId") ?: UUID.randomUUID().toString()
        setContentView(R.layout.activity_capture)
        applyCaptureInsets(findViewById(R.id.capture_scroll))
        val title = findViewById<TextView>(R.id.capture_title)
        val preview = findViewById<ImageView>(R.id.capture_preview)
        val text = findViewById<TextInputEditText>(R.id.capture_text)
        val field = findViewById<TextInputLayout>(R.id.capture_field)
        val submit = findViewById<MaterialButton>(R.id.submit_capture)
        val isMeal = intent.type?.startsWith("image/") == true
        val image = if (isMeal) {
            IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
                ?: intent.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.uri
        } else {
            null
        }
        title.text = if (isMeal) "记一餐" else "随手记一笔"
        field.hint = getString(if (isMeal) R.string.optional_note else R.string.note_content)
        if (savedInstanceState == null) text.setText(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty())

        if (isMeal) {
            submit.isEnabled = false
            lifecycleScope.launch {
                val thumbnail = withContext(Dispatchers.IO) {
                    runCatching { image?.let { ImageCompressor.decode(contentResolver, it, 480) } }.getOrNull()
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
            val body = text.text.toString().trim()
            submit.isEnabled = false
            field.error = null
            lifecycleScope.launch {
                val result = withContext(Dispatchers.IO) {
                    runCatching { InboxQueue(applicationContext).enqueue(if (isMeal) "meal" else "note", body, image, clientId) }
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
