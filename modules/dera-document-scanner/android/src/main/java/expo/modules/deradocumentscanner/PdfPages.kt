package expo.modules.deradocumentscanner

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File
import java.util.UUID

/** Each reader owns its renderer and unique cache directory. A stale request cannot reopen a closed session. */
internal class PdfPages(private val context: Context) {
  private val lock = Mutex()
  private data class Session(val renderer: PdfRenderer, val directory: File)
  private val sessions = mutableMapOf<String, Session>()
  private val dir: File by lazy { File(context.cacheDir, "dera-pages").apply { mkdirs() } }

  suspend fun open(uri: String): Map<String, Any?> = lock.withLock {
    val parsed = Uri.parse(uri)
    val pfd = if (parsed.scheme == ContentResolver.SCHEME_FILE) {
      ParcelFileDescriptor.open(File(requireNotNull(parsed.path)), ParcelFileDescriptor.MODE_READ_ONLY)
    } else {
      context.contentResolver.openFileDescriptor(parsed, "r") ?: throw IllegalStateException("Can't open the document")
    }
    val renderer = try {
      PdfRenderer(pfd)
    } catch (e: Throwable) {
      pfd.close()
      throw e
    }
    val id = UUID.randomUUID().toString()
    val directory = File(dir, id)
    try {
      check(directory.mkdirs()) { "Can't create page cache" }
      val sizes = (0 until renderer.pageCount).map { i ->
        renderer.openPage(i).use { page -> listOf(page.width.toDouble(), page.height.toDouble()) }
      }
      sessions[id] = Session(renderer, directory)
      mapOf("sessionId" to id, "pageCount" to renderer.pageCount, "sizes" to sizes)
    } catch (e: Throwable) {
      renderer.close()
      directory.deleteRecursively()
      throw e
    }
  }

  suspend fun render(sessionId: String, index: Int, width: Int): String? = lock.withLock {
    val session = sessions[sessionId] ?: return@withLock null
    val renderer = session.renderer
    if (index !in 0 until renderer.pageCount) return@withLock null
    val out = File(session.directory, "p$index-w$width.jpg")
    if (out.isFile && out.length() > 0) return@withLock Uri.fromFile(out).toString()
    val page = renderer.openPage(index)
    val bitmap = try {
      val height = (width.toFloat() * page.height / page.width).toInt().coerceIn(1, width * 4)
      Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also {
        it.eraseColor(Color.WHITE)
        try {
          page.render(it, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
        } catch (e: Throwable) {
          it.recycle()
          throw e
        }
      }
    } finally {
      page.close()
    }
    val tmp = File(session.directory, out.name + ".tmp")
    try {
      tmp.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.JPEG, 88, it)) }
      check(tmp.renameTo(out)) { "Can't commit page cache" }
    } finally {
      bitmap.recycle()
      tmp.delete()
    }
    Uri.fromFile(out).toString()
  }

  suspend fun close(sessionId: String) = lock.withLock {
    sessions.remove(sessionId)?.let { session ->
      try {
        session.renderer.close()
      } finally {
        session.directory.deleteRecursively()
      }
    }
    Unit
  }
}
