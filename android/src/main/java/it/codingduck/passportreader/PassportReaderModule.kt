package it.codingduck.passportreader

import android.Manifest
import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.tech.IsoDep
import androidx.core.content.ContextCompat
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
import java.util.concurrent.Executors

private const val READER_FLAGS = NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK

class PassportReaderModule : Module() {
  private class Request(val id: Int, val key: AccessKey, val dataGroups: List<Int>?, val bacFallback: Boolean)

  // Session state, guarded by `lock`. Ids come from JS; sessions up to `closed` are over, even if their connect arrives later.
  private val lock = Any()
  private var session = 0
  private var closed = 0
  private var pending: Promise? = null
  private var request: Request? = null // the session's, until a document is found
  private var found: Tag? = null
  private var tag: IsoDep? = null
  private var passport: Passport? = null
  // Reader mode is on in `reader` during a session, and between sessions while `held`. Android finds a document once
  // until it's moved away, and a reader mode turned on while one is there only takes effect after: so while held, a
  // document found with no session waiting, or left on the phone after a session, is kept in `waiting` for the next.
  private var held = false
  private var reader: Activity? = null
  private var waiting: Tag? = null
  // Closes a session's tag, which can wait for an exchange in progress, and reads a kept document after that.
  private val nfc = Executors.newSingleThreadExecutor()
  private val readerCallback = NfcAdapter.ReaderCallback { discovered(it) }

  private val adapterState = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      when (intent.getIntExtra(NfcAdapter.EXTRA_ADAPTER_STATE, NfcAdapter.STATE_OFF)) {
        // Turning NFC off drops reader mode: a session waiting for a document would wait forever
        NfcAdapter.STATE_TURNING_OFF, NfcAdapter.STATE_OFF -> synchronized(lock) {
          reader = null
          if (session != 0) end(unavailable())
          waiting = null
        }
        NfcAdapter.STATE_ON -> synchronized(lock) {
          if (held) appContext.currentActivity?.let { runCatching { readerOn(it) } }
        }
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("PassportReader")

    Events("onStep")

    OnCreate {
      // A protected broadcast: only the NFC service sends it
      appContext.reactContext?.let { ContextCompat.registerReceiver(it, adapterState, IntentFilter(NfcAdapter.ACTION_ADAPTER_STATE_CHANGED), ContextCompat.RECEIVER_EXPORTED) }
    }

    // The messages are for the iOS NFC sheet: Android has none.
    AsyncFunction("connect") { id: Int, key: Map<String, String>, dataGroups: List<Int>?, bacFallback: Boolean, _: Map<String, String>, promise: Promise ->
      val activity = appContext.currentActivity ?: throw CodedException("NFC_UNAVAILABLE", "No foreground activity", null)
      if (NfcAdapter.getDefaultAdapter(activity)?.isEnabled != true) throw unavailable()
      val next = Request(id, AccessKey(key), dataGroups, bacFallback)
      start(id, promise)
      // `this` here is the module definition's builder: the module's fields are reached unqualified
      val keptTag = synchronized(lock) {
        if (session != id) return@synchronized null
        try {
          readerOn(activity)
        } catch (e: Exception) {
          pending?.reject(coded(e, false))
          pending = null
          return@synchronized null
        }
        val kept = waiting
        waiting = null
        if (kept == null) request = next
        kept
      }
      if (keptTag != null) nfc.execute { read(keptTag, next, kept = true) }
    }

    Function("hold") { on: Boolean ->
      synchronized(lock) {
        held = on
        if (on) {
          appContext.currentActivity?.takeIf { NfcAdapter.getDefaultAdapter(it)?.isEnabled == true }?.let { runCatching { readerOn(it) } }
        } else {
          waiting = null
          if (session == 0) readerOff()
        }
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

    OnDestroy {
      runCatching { appContext.reactContext?.unregisterReceiver(adapterState) }
      synchronized(lock) {
        held = false
        end()
      }
      nfc.shutdown()
    }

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

  // On the NFC thread. Goes to the session waiting for a document, or is kept for the next one while held.
  private fun discovered(detected: Tag) {
    val request = synchronized(lock) {
      request.also {
        if (it != null) request = null
        else if (held && IsoDep.get(detected) != null) waiting = detected
      }
    } ?: return
    read(detected, request, kept = false)
  }

  // On the NFC thread, or on `nfc` for a kept document; the tag stays connected after returning, until the session ends.
  private fun read(detected: Tag, request: Request, kept: Boolean) {
    val id = request.id
    var card: IsoDepCard? = null
    try {
      val isoDep = IsoDep.get(detected) ?: throw CodedException("NOT_AN_EMRTD", "Not an ISO 14443-4 card", null)
      card = IsoDepCard(isoDep)
      try {
        card.open()
      } catch (e: Exception) {
        // A kept document may have been moved away since: the session waits for the next one found
        val waits = kept && synchronized(lock) { (session == id && this.request == null).also { if (it) this.request = request } }
        if (waits) return
        throw e
      }
      synchronized(lock) {
        if (session != id) throw cancelled()
        found = detected
        tag = isoDep
      }
      step(id, "detected")
      step(id, "authenticating")
      val passport = Passport(card, request.key, request.bacFallback)
      val read = passport.read(request.dataGroups) { step(id, "reading") }
      val promise = synchronized(lock) {
        if (session != id) throw cancelled()
        this.passport = passport
        pending.also { pending = null }
      } ?: throw cancelled()
      promise.resolve(read)
    } catch (e: Exception) {
      val promise = take(id)
      // The card may have been reset (reconnected) after the session ended.
      if (promise == null) card?.close()
      promise?.reject(coded(e, card?.lost == true))
    }
  }

  private fun step(id: Int, step: String) = sendEvent("onStep", mapOf("id" to id, "step" to step))

  // Always applied again: reader mode is one for the whole phone, and the system's own (Samsung sets one while the camera
  // is open) replaces it, then clears it with whatever app's was on
  private fun readerOn(activity: Activity) {
    val adapter = NfcAdapter.getDefaultAdapter(activity) ?: throw unavailable()
    adapter.enableReaderMode(activity, readerCallback, READER_FLAGS, null)
    reader = activity
  }

  private fun readerOff() {
    val activity = reader ?: return
    reader = null
    waiting = null
    runCatching { NfcAdapter.getDefaultAdapter(activity)?.disableReaderMode(activity) }
  }

  private fun end(error: CodedException = cancelled()) {
    pending?.reject(error)
    pending = null
    request = null
    passport = null
    // IsoDep.close can wait for an exchange in progress, up to its timeout: not on the JS thread
    tag?.let { nfc.execute { runCatching { it.close() } } }
    tag = null
    // Still on the phone, unless it was moved away: then the next session waits for the next one found
    if (held && waiting == null) waiting = found
    found = null
    session = 0
    if (!held) readerOff()
  }

  private fun cancelled() = CodedException("CANCELLED", "Cancelled", null)

  private fun unavailable() = CodedException("NFC_UNAVAILABLE", "NFC is missing or turned off", null)

  private fun coded(e: Exception, lost: Boolean) = when {
    e is CodedException -> e
    lost -> CodedException("TAG_LOST", "Card connection lost", e)
    else -> CodedException("CARD_ERROR", e.message ?: e.toString(), e)
  }
}
