package com.asaba.capture

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import java.io.File
import java.io.IOException
import kotlin.math.roundToInt

internal object ImageCompressor {
    private const val MAX_EDGE = 1280
    private const val MAX_BYTES = 6L * 1024 * 1024

    fun writeJpeg(resolver: ContentResolver, uri: Uri, output: File) {
        val bitmap = decode(resolver, uri, MAX_EDGE)
        try {
            output.parentFile?.mkdirs()
            output.outputStream().use {
                if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 82, it)) throw IOException("无法压缩图片。")
            }
            if (output.length() !in 1..MAX_BYTES) throw IOException("压缩后的图片超过 6 MiB。")
        } finally {
            bitmap.recycle()
        }
    }

    fun decode(resolver: ContentResolver, uri: Uri, maxEdge: Int): Bitmap {
        require(uri.scheme == ContentResolver.SCHEME_CONTENT) { "请选择相册中的图片。" }
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        val longest = maxOf(bounds.outWidth, bounds.outHeight)
        if (longest <= 0) throw IOException("无法读取图片。")
        var sample = 1
        while (longest / sample >= maxEdge * 2) sample *= 2
        val options = BitmapFactory.Options().apply { inSampleSize = sample }
        val exif = try {
            resolver.openInputStream(uri)?.use { ExifInterface(it) }
        } catch (_: IOException) {
            null
        }
        var bitmap = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
            ?: throw IOException("无法解码图片。")
        try {
            val edge = maxOf(bitmap.width, bitmap.height)
            if (edge > maxEdge) {
                val scale = maxEdge.toDouble() / edge
                val scaled = Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).roundToInt().coerceAtLeast(1),
                    (bitmap.height * scale).roundToInt().coerceAtLeast(1), true)
                if (scaled !== bitmap) bitmap.recycle()
                bitmap = scaled
            }
            if (exif == null || (!exif.isFlipped && exif.rotationDegrees == 0)) return bitmap
            val matrix = Matrix().apply {
                if (exif.isFlipped) setScale(-1f, 1f)
                postRotate(exif.rotationDegrees.toFloat())
            }
            val oriented = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
            if (oriented !== bitmap) bitmap.recycle()
            return oriented
        } catch (error: Exception) {
            bitmap.recycle()
            throw error
        }
    }
}
