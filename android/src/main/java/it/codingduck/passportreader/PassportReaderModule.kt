package it.codingduck.passportreader

import android.Manifest
import android.net.Uri
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.tech.IsoDep
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.opencv.core.MatOfByte
import org.opencv.core.MatOfInt
import org.opencv.imgcodecs.Imgcodecs
import java.io.File
import java.util.UUID

class PassportReaderModule : Module() {
  // Session state, guarded by `lock`. Ids come from JS; sessions up to `closed` are over, even if their connect arrives later.
  private val lock = Any()
  private var session = 0
  private var closed = 0
  private var pending: Promise? = null
  private var tag: IsoDep? = null
  private var passport: Passport? = null

  override fun definition() = ModuleDefinition {
    Name("PassportReader")

    Events("onStep")

    // The messages are for the iOS NFC sheet: Android has none.
    AsyncFunction("connect") { id: Int, key: Map<String, String>, dataGroups: List<Int>?, bacFallback: Boolean, _: Map<String, String>, promise: Promise ->
      val activity = appContext.currentActivity ?: throw CodedException("NFC_UNAVAILABLE", "No foreground activity", null)
      val adapter = NfcAdapter.getDefaultAdapter(activity)
      if (adapter?.isEnabled != true) throw CodedException("NFC_UNAVAILABLE", "NFC is missing or turned off", null)
      val accessKey = AccessKey(key)
      start(id, promise)
      try {
        val flags = NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK
        synchronized(lock) {
          if (session == id) adapter.enableReaderMode(activity, { onTag(it, id, accessKey, dataGroups, bacFallback) }, flags, null)
        }
      } catch (e: Exception) {
        take(id)?.reject(coded(e, false))
      }
    }

    AsyncFunction("activeAuth") { id: Int, challenge: ByteArray ->
      val passport = synchronized(lock) { passport.takeIf { session == id } } ?: throw cancelled()
      val (status, signature) = try {
        passport.activeAuth(challenge)
      } catch (e: Exception) {
        throw if (synchronized(lock) { session != id }) cancelled() else coded(e, passport.card.lost)
      }
      mapOf("status" to status, "signature" to signature)
    }

    Function("close") { id: Int, _: String?, _: String? ->
      synchronized(lock) {
        closed = maxOf(closed, id)
        if (session in 1..id) end()
      }
    }

    OnDestroy { synchronized(lock) { end() } }

    View(DocumentCameraView::class) {
      Events("onFrame", "onCameraError")
      Prop("active", false) { view: DocumentCameraView, active: Boolean -> view.active = active }
      Prop("torch", false) { view: DocumentCameraView, torch: Boolean -> view.torch = torch }
      Prop("text", false) { view: DocumentCameraView, text: Boolean -> view.text = text }
      Prop("aspect", 1.586) { view: DocumentCameraView, aspect: Double -> view.aspect = aspect }
      Prop("guide", listOf(0f, 0f, 1f, 1f)) { view: DocumentCameraView, guide: List<Float> -> view.guide = guide }
      AsyncFunction("capture") { view: DocumentCameraView, promise: Promise -> view.capture(promise) }.runOnQueue(Queues.MAIN)
      OnViewDestroys { it.release() }
    }

    AsyncFunction("requestCameraPermission") { promise: Promise ->
      val permissions = appContext.permissions ?: throw CodedException("E_NO_PERMISSIONS", "No permissions manager", null)
      permissions.askForPermissions({ promise.resolve(it[Manifest.permission.CAMERA]?.status == PermissionsStatus.GRANTED) }, Manifest.permission.CAMERA)
    }

    // Decodes JPEG or JPEG 2000 (e.g. a DG2 face) into a JPEG file.
    AsyncFunction("toJpeg") { image: ByteArray ->
      check(openCvLoaded) { "OpenCV failed to load" }
      val decoded = runCatching { Imgcodecs.imdecode(MatOfByte(*image), Imgcodecs.IMREAD_COLOR) }.getOrNull()
      if (decoded == null || decoded.empty()) throw CodedException("IMAGE_UNREADABLE", "Not a JPEG or JPEG 2000 image", null)
      val file = File(appContext.cacheDirectory, "${UUID.randomUUID()}.jpg")
      check(Imgcodecs.imwrite(file.path, decoded, MatOfInt(Imgcodecs.IMWRITE_JPEG_QUALITY, 90))) { "Could not write ${file.path}" }
      decoded.release()
      Uri.fromFile(file).toString()
    }

    AsyncFunction("insets") {
      val activity = appContext.throwingActivity
      val insets = ViewCompat.getRootWindowInsets(activity.window.decorView)
        ?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()) ?: Insets.NONE
      val density = activity.resources.displayMetrics.density
      mapOf("top" to insets.top / density, "bottom" to insets.bottom / density)
    }.runOnQueue(Queues.MAIN)
  }

  /** Ends any other session and makes `id` the current one, settled by `promise`. */
  private fun start(id: Int, promise: Promise) = synchronized(lock) {
    if (id <= closed) throw cancelled()
    end()
    session = id
    pending = promise
  }

  private fun take(id: Int): Promise? = synchronized(lock) { pending.takeIf { session == id }.also { if (it != null) pending = null } }

  // Runs on the NFC thread; the tag stays connected after returning, until the session ends.
  private fun onTag(discovered: Tag, id: Int, key: AccessKey, dataGroups: List<Int>?, bacFallback: Boolean) {
    val promise = take(id) ?: return
    var card: IsoDepCard? = null
    try {
      val isoDep = IsoDep.get(discovered) ?: throw CodedException("NOT_AN_EMRTD", "Not an ISO 14443-4 card", null)
      card = IsoDepCard(isoDep)
      card.open()
      synchronized(lock) {
        if (session != id) throw cancelled()
        tag = isoDep
      }
      step(id, "detected")
      step(id, "authenticating")
      val passport = Passport(card, key, bacFallback)
      val read = passport.read(dataGroups) { step(id, "reading") }
      synchronized(lock) {
        if (session != id) throw cancelled()
        this.passport = passport
      }
      promise.resolve(read)
    } catch (e: Exception) {
      val cancelled = synchronized(lock) { session != id }
      // The card may have been reset (reconnected) after the session ended.
      if (cancelled) card?.close()
      promise.reject(if (cancelled) cancelled() else coded(e, card?.lost == true))
    }
  }

  private fun step(id: Int, step: String) = sendEvent("onStep", mapOf("id" to id, "step" to step))

  private fun end() {
    pending?.reject(cancelled())
    pending = null
    passport = null
    runCatching { tag?.close() }
    tag = null
    session = 0
    appContext.currentActivity?.let { NfcAdapter.getDefaultAdapter(it)?.disableReaderMode(it) }
  }

  private fun cancelled() = CodedException("CANCELLED", "Cancelled", null)

  private fun coded(e: Exception, lost: Boolean) = when {
    e is CodedException -> e
    lost -> CodedException("TAG_LOST", "Card connection lost", e)
    else -> CodedException("CARD_ERROR", e.message ?: e.toString(), e)
  }
}
