package com.asaba.capture

import android.Manifest
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.isVisible
import androidx.lifecycle.lifecycleScope
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.materialswitch.MaterialSwitch
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID

class MainActivity : AppCompatActivity() {
    private val config by lazy { ConfigStore(applicationContext) }
    private val queue by lazy { InboxQueue(applicationContext) }
    private lateinit var notifications: MaterialSwitch
    private lateinit var sms: MaterialSwitch
    private lateinit var address: TextInputEditText
    private lateinit var token: TextInputEditText
    private lateinit var serverFields: LinearLayout
    private lateinit var serverSummary: TextView
    private lateinit var feedback: TextView
    private lateinit var saveButton: MaterialButton
    private lateinit var testButton: MaterialButton
    private var historyLoad: Job? = null
    private var cameraFileName: String? = null
    private var updatingSwitches = false

    private val smsPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        config.bankSmsEnabled = granted
        updateSwitches()
        if (!granted) toast("系统未授予短信接收权限。")
    }

    private val pickImage = registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) openComposer(uri)
    }

    private val pickBill = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) startActivity(Intent(this, QuickCaptureActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            data = uri
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        })
    }

    private val takePicture = registerForActivityResult(object : ActivityResultContracts.TakePicture() {
        override fun createIntent(context: Context, input: Uri): Intent = super.createIntent(context, input).apply {
            clipData = ClipData.newRawUri("camera", input)
            addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }) { taken ->
        cameraFileName?.let { name ->
            val file = File(cacheDir, "camera/$name")
            if (taken && file.length() > 0) openComposer(cameraUri(file), name) else file.delete()
        }
        cameraFileName = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        applyCaptureInsets(findViewById(R.id.main_scroll))
        cameraFileName = savedInstanceState?.getString("cameraFileName")
        notifications = findViewById(R.id.notification_switch)
        sms = findViewById(R.id.sms_switch)
        address = findViewById(R.id.server_address)
        token = findViewById(R.id.write_token)
        serverFields = findViewById(R.id.server_fields)
        serverSummary = findViewById(R.id.server_summary)
        feedback = findViewById(R.id.config_feedback)
        saveButton = findViewById(R.id.save_config)
        testButton = findViewById(R.id.test_connection)
        address.setText(config.baseUrl)
        serverFields.isVisible = savedInstanceState?.getBoolean("serverExpanded") == true
        renderConfig()

        bindButton(R.id.send_bill) {
            runCatching { pickBill.launch(BillFile.pickerTypes.toTypedArray()) }
                .onFailure { toast("此设备没有可用的文件选择器。") }
        }
        bindButton(R.id.take_meal_photo, ::launchCamera)
        bindButton(R.id.pick_meal_photo) {
            runCatching { pickImage.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
                .onFailure { toast("此设备没有可用的图片选择器。") }
        }
        bindButton(R.id.quick_note) { openComposer() }
        bindButton(R.id.notification_settings) { openSettings(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
        bindButton(R.id.manage_packages, ::managePackages)
        bindButton(R.id.server_toggle) { serverFields.isVisible = !serverFields.isVisible }
        bindButton(R.id.save_config) { configureServer(testOnly = false) }
        bindButton(R.id.test_connection) { configureServer(testOnly = true) }
        bindButton(R.id.clear_history) {
            MaterialAlertDialogBuilder(this).setTitle("清空本地投递记录？")
                .setMessage("已排队的投递仍会继续，服务器收件箱中的内容仍会保留。")
                .setNegativeButton("取消", null)
                .setPositiveButton("清空") { _, _ -> changeQueue { queue.clearHistory() } }
                .show()
        }
        bindButton(R.id.open_app_settings) {
            openSettings(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        }

        notifications.setOnCheckedChangeListener { _, checked ->
            if (!updatingSwitches) {
                config.notificationsEnabled = checked
                if (checked && !notificationAccess()) toast("请在系统设置中授权读取通知。")
                updateSwitches()
            }
        }
        sms.setOnCheckedChangeListener { _, checked ->
            if (!updatingSwitches) {
                if (checked && !smsAccess()) {
                    updateSwitches()
                    smsPermission.launch(Manifest.permission.RECEIVE_SMS)
                } else {
                    config.bankSmsEnabled = checked
                    updateSwitches()
                }
            }
        }
        InboxQueue.changes.observe(this) { loadHistory() }
        loadHistory()
    }

    override fun onResume() {
        super.onResume()
        updateSwitches()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("cameraFileName", cameraFileName)
        outState.putBoolean("serverExpanded", serverFields.isVisible)
        super.onSaveInstanceState(outState)
    }

    private fun updateSwitches() {
        updatingSwitches = true
        notifications.isChecked = config.notificationsEnabled
        notifications.text = if (config.notificationsEnabled && !notificationAccess()) "支付通知（待系统授权）"
            else getString(R.string.capture_notifications)
        sms.isChecked = config.bankSmsEnabled && smsAccess()
        updatingSwitches = false
    }

    private fun notificationAccess() = packageName in NotificationManagerCompat.getEnabledListenerPackages(this)

    private fun smsAccess() = ContextCompat.checkSelfPermission(this, Manifest.permission.RECEIVE_SMS) ==
        PackageManager.PERMISSION_GRANTED

    private fun managePackages() {
        val field = TextInputEditText(this).apply {
            hint = "每行一个应用包名"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setText(config.allowedPackages.sorted().joinToString("\n"))
            setPadding(24.dp, 12.dp, 24.dp, 12.dp)
        }
        val dialog = MaterialAlertDialogBuilder(this).setTitle("支付通知白名单").setView(field)
            .setNegativeButton("取消", null).setPositiveButton("保存", null).show()
        dialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val packages = field.text.toString().lineSequence().map(String::trim).filter(String::isNotEmpty).toSet()
            val packageNamePattern = Regex("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+")
            if (packages.any { !packageNamePattern.matches(it) }) {
                field.error = "请输入有效的应用包名，例如 com.tencent.mm。"
            } else {
                config.allowedPackages = packages
                dialog.dismiss()
            }
        }
    }

    private fun configureServer(testOnly: Boolean) {
        val url = address.text.toString()
        val enteredToken = token.text.toString()
        saveButton.isEnabled = false
        testButton.isEnabled = false
        feedback.text = if (testOnly) "正在发送连通性测试…" else "正在保存…"
        lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val resolved = config.resolve(url, enteredToken)
                    if (testOnly) {
                        InboxClient.upload(resolved, UUID.randomUUID().toString(), "note", "[连通性测试] 浅羽随手寄")
                            .error ?: "连接成功，已发送连通性测试。"
                    } else {
                        config.save(resolved)
                        "配置已保存。"
                    }
                }
            }
            feedback.text = result.getOrElse { error ->
                when (error) {
                    is IllegalArgumentException, is IllegalStateException -> error.message ?: "配置无效。"
                    else -> if (testOnly) "网络错误，连接测试失败。" else "保存配置失败。"
                }
            }
            if (result.isSuccess && !testOnly) {
                address.setText(config.baseUrl)
                token.text?.clear()
                renderConfig()
            }
            saveButton.isEnabled = true
            testButton.isEnabled = true
        }
    }

    private fun renderConfig() {
        serverSummary.text = if (config.baseUrl.isEmpty()) "尚未配置" else "${config.baseUrl}\n只写口令 ••••••••"
        findViewById<TextInputLayout>(R.id.token_field).placeholderText = if (config.hasToken) "••••••••" else null
    }

    private fun loadHistory() {
        historyLoad?.cancel()
        historyLoad = lifecycleScope.launch {
            val records = withContext(Dispatchers.IO) { runCatching { queue.history() } }
            renderHistory(records)
        }
    }

    private fun renderHistory(records: Result<List<InboxRecord>>) {
        val rows = findViewById<LinearLayout>(R.id.history_rows)
        rows.removeAllViews()
        records.fold(onSuccess = { history ->
            findViewById<MaterialButton>(R.id.clear_history).isEnabled = history.isNotEmpty()
            if (history.isEmpty()) rows.addView(historyText("暂无投递记录"))
            history.forEach { record ->
                val label = when (record.kind) {
                    "expense" -> "消费"
                    "meal" -> "餐食"
                    "bill" -> "账单"
                    else -> "随手记"
                }
                val status = when (record.status) {
                    "sent" -> "已送达"
                    "failed" -> "失败"
                    else -> "待投递"
                }
                val time = historyTime.format(Instant.parse(record.createdAt))
                rows.addView(historyText("$label · $status · $time", muted = true))
                rows.addView(historyText(record.summary))
                record.error?.let { rows.addView(historyText(it, muted = true)) }
                if (record.status == "failed") {
                    rows.addView(layoutInflater.inflate(R.layout.history_retry_button, rows, false).apply {
                        setOnClickListener { changeQueue { queue.retry(record.clientId) } }
                    })
                }
            }
        }, onFailure = { rows.addView(historyText("无法读取本地投递记录。")) })
    }

    private fun historyText(value: String, muted: Boolean = false) = TextView(this).apply {
        text = value
        setTextColor(getColor(if (muted) R.color.muted_ink else R.color.ink))
        setPadding(0, if (muted) 8.dp else 2.dp, 0, 3.dp)
    }

    private fun changeQueue(action: () -> Unit) = lifecycleScope.launch {
        val result = withContext(Dispatchers.IO) { runCatching(action) }
        if (result.isFailure) toast("无法更新投递记录，请重试。")
    }

    private fun launchCamera() {
        val result = runCatching {
            val directory = File(cacheDir, "camera").apply { mkdirs() }
            val file = File.createTempFile("meal-", ".jpg", directory)
            cameraFileName = file.name
            takePicture.launch(cameraUri(file))
        }
        if (result.isFailure) {
            cameraFileName?.let { File(cacheDir, "camera/$it").delete() }
            cameraFileName = null
            toast("无法打开系统相机。")
        }
    }

    private fun cameraUri(file: File) = FileProvider.getUriForFile(this, "$packageName.files", file)

    private fun openComposer(image: Uri? = null, cameraFile: String? = null) {
        startActivity(Intent(this, QuickCaptureActivity::class.java).apply {
            type = if (image == null) "text/plain" else "image/*"
            if (image != null) {
                putExtra(Intent.EXTRA_STREAM, image)
                clipData = ClipData.newRawUri("meal", image)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            if (cameraFile != null) putExtra(CaptureComposerActivity.CAMERA_FILE, cameraFile)
        })
    }

    private fun openSettings(intent: Intent) {
        runCatching { startActivity(intent) }.onFailure { toast("无法打开对应的系统设置。") }
    }

    private fun bindButton(id: Int, action: () -> Unit) {
        findViewById<MaterialButton>(id).setOnClickListener { action() }
    }

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()

    private val Int.dp: Int get() = (this * resources.displayMetrics.density + 0.5f).toInt()

    private companion object {
        val historyTime: DateTimeFormatter = DateTimeFormatter.ofPattern("MM-dd HH:mm").withZone(ZoneId.systemDefault())
    }
}
