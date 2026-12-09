package it.codingduck.passportreader

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.hardware.display.DisplayManager
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import android.util.Size
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import androidx.annotation.OptIn
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.UseCase
import androidx.camera.core.UseCaseGroup
import androidx.camera.core.ViewPort
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.opencv.android.OpenCVLoader
import org.opencv.android.Utils
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.core.Size as CvSize
import org.opencv.imgproc.Imgproc
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.max
import kotlin.math.roundToInt

internal val openCvLoaded by lazy { OpenCVLoader.initLocal() }

// Past this, the corner taken as the top left is no longer certain: an open passport at 45° came out turned and stretched
private const val MAX_TILT = 30.0

class DocumentCameraView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  // React Native doesn't lay out native children, such as the TextureView the preview adds once the camera starts.
  override val shouldUseAndroidLayout = true

  private class Bound(val camera: Camera, val useCases: Array<UseCase>, val capture: ImageCapture, val rotation: Int, val width: Int, val height: Int)

  private val onFrame by EventDispatcher<Map<String, Any?>>()
  private val onCameraError by EventDispatcher()
  private val preview = PreviewView(context).apply { implementationMode = PreviewView.ImplementationMode.COMPATIBLE }
  private val executor = Executors.newSingleThreadExecutor()
  private val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
  private val displays = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
  private var provider: ProcessCameraProvider? = null
  private var loading = false
  private var bound: Bound? = null
  private var analysed = 0L

  var active = false
    set(value) {
      field = value
      update()
    }
  var torch = false
    set(value) {
      field = value
      bound?.camera?.cameraControl?.enableTorch(value)
    }
  @Volatile var text = false
  @Volatile var aspect = 1.586
  @Volatile var guide = listOf(0f, 0f, 1f, 1f)

  private val displayListener = object : DisplayManager.DisplayListener {
    override fun onDisplayAdded(displayId: Int) {}
    override fun onDisplayRemoved(displayId: Int) {}
    override fun onDisplayChanged(displayId: Int) {
      if (displayId == display?.displayId) update()
    }
  }

  private val pinch = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
    override fun onScale(detector: ScaleGestureDetector): Boolean {
      val camera = bound?.camera ?: return false
      val zoom = camera.cameraInfo.zoomState.value ?: return false
      camera.cameraControl.setZoomRatio((zoom.zoomRatio * detector.scaleFactor).coerceIn(zoom.minZoomRatio, zoom.maxZoomRatio))
      return true
    }
  })

  init {
    addView(preview, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    // The use cases are bound once the preview has its size, and again when its size or the display's rotation changes
    preview.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> update() }
    preview.setOnTouchListener { _, event -> touch(event) }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    displays.registerDisplayListener(displayListener, null)
    update()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    displays.unregisterDisplayListener(displayListener)
    stop()
  }

  fun release() {
    stop()
    executor.shutdown()
    recognizer.close()
  }

  fun capture(promise: Promise) {
    val capture = bound?.capture ?: throw CodedException("CAPTURE_FAILED", "The camera isn't running", null)
    val reject = { e: Exception -> promise.reject(CodedException("CAPTURE_FAILED", e.message ?: e.toString(), e)) }
    try {
      capture.takePicture(executor, object : ImageCapture.OnImageCapturedCallback() {
        override fun onCaptureSuccess(image: ImageProxy) = try {
          promise.resolve(image.use(::straighten))
        } catch (e: Exception) {
          reject(e)
        }

        override fun onError(exception: ImageCaptureException) = reject(exception)
      })
    } catch (e: Exception) {
      reject(e)
    }
  }

  private fun update() {
    if (!active || !isAttachedToWindow) return stop()
    val provider = provider ?: return load()
    val rotation = preview.display?.rotation ?: return
    val viewPort = preview.getViewPort(rotation) ?: return // not laid out yet
    bound?.let { if (it.rotation == rotation && it.width == preview.width && it.height == preview.height) return }
    bind(provider, viewPort, rotation)
  }

  private fun load() {
    if (loading) return
    if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA)) return fail("No back camera")
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return fail("Camera permission not granted")
    if (!openCvLoaded) return fail("OpenCV failed to load")
    loading = true
    val future = ProcessCameraProvider.getInstance(context)
    future.addListener({
      loading = false
      try {
        provider = future.get()
      } catch (e: Exception) {
        return@addListener fail(e.cause?.message ?: e.toString())
      }
      update()
    }, ContextCompat.getMainExecutor(context))
  }

  // Every use case takes the display's rotation, not the sensor's: the interface may be locked upright while the phone
  // lies flat or turns, and the frames and the photo must stay as the preview shows them. The view port gives all three
  // the crop the preview shows.
  private fun bind(provider: ProcessCameraProvider, viewPort: ViewPort, rotation: Int) {
    val owner = appContext.currentActivity as? LifecycleOwner ?: return fail("No activity to run the camera in")
    stop()
    val shown = Preview.Builder().setTargetRotation(rotation).build().also { it.setSurfaceProvider(preview.surfaceProvider) }
    val analysis = ImageAnalysis.Builder()
      // Large enough to read an MRZ; the default 640×480 isn't.
      .setResolutionSelector(
        ResolutionSelector.Builder()
          .setResolutionStrategy(ResolutionStrategy(Size(1920, 1080), ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER))
          .build()
      )
      .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
      .setTargetRotation(rotation)
      .build()
      .also { it.setAnalyzer(executor, ::analyze) }
    val capture = ImageCapture.Builder().setTargetRotation(rotation).build()
    val group = UseCaseGroup.Builder().setViewPort(viewPort).addUseCase(shown).addUseCase(analysis).addUseCase(capture).build()
    try {
      val camera = provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, group)
      camera.cameraControl.enableTorch(torch)
      bound = Bound(camera, arrayOf(shown, analysis, capture), capture, rotation, preview.width, preview.height)
    } catch (e: Exception) {
      fail(e.message ?: e.toString())
    }
  }

  private fun stop() {
    val bound = bound ?: return
    this.bound = null
    provider?.unbind(*bound.useCases)
  }

  private fun fail(message: String) = onCameraError(mapOf("message" to message))

  // A pinch zooms, a tap focuses there.
  @SuppressLint("ClickableViewAccessibility")
  private fun touch(event: MotionEvent): Boolean {
    pinch.onTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_UP && !pinch.isInProgress) {
      val point = preview.meteringPointFactory.createPoint(event.x, event.y)
      bound?.camera?.cameraControl?.startFocusAndMetering(FocusMeteringAction.Builder(point).build())
    }
    return true
  }

  @OptIn(ExperimentalGetImage::class)
  private fun analyze(image: ImageProxy) = image.use {
    val now = SystemClock.elapsedRealtime()
    if (now - analysed < 160) return@use
    analysed = now
    try {
      val (fromUpright, fromBuffer) = viewMatrices(image)
      val guide = guideRect()
      val y = image.planes[0]
      val gray = Mat(image.height, image.width, CvType.CV_8UC1, y.buffer, y.rowStride.toLong())
      val quad = findDocument(gray, fromBuffer, guide)
      gray.release()
      val area = RectF(guide).apply { inset(-0.1f * width(), -0.1f * height()) }
      val lines = if (!text) emptyList() else recognize(InputImage.fromMediaImage(image.image!!, image.imageInfo.rotationDegrees)).filter { line ->
        val box = line.boundingBox ?: return@filter false
        val centre = floatArrayOf(box.exactCenterX(), box.exactCenterY()).also { fromUpright.mapPoints(it) }
        area.contains(centre[0], centre[1])
      }
      onFrame(mapOf(
        "quad" to quad?.mapIndexed { i, v -> v / (if (i % 2 == 0) width else height).toDouble() },
        "lines" to lines.map { it.text }
      ))
    } catch (e: Exception) {
      Log.w("PassportReader", "Frame analysis failed", e)
    }
  }

  // Straightens the document in a still, or crops the guide when there's none, turns it round when it's upside down, and
  // saves it as a JPEG.
  private fun straighten(image: ImageProxy): Map<String, Any> {
    val jpeg = image.planes[0].buffer.let { buffer -> ByteArray(buffer.remaining()).also { buffer.get(it) } }
    val options = BitmapFactory.Options().apply {
      inSampleSize = generateSequence(1) { it * 2 }.first { max(image.width, image.height) / it <= 3000 }
    }
    val bitmap = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, options)
    val fromBitmap = viewMatrices(image).second.apply { preScale(image.width.toFloat() / bitmap.width, image.height.toFloat() / bitmap.height) }
    val guide = guideRect()
    val gray = Mat().also {
      Utils.bitmapToMat(bitmap, it)
      Imgproc.cvtColor(it, it, Imgproc.COLOR_RGBA2GRAY)
    }
    val corners = findDocument(gray, fromBitmap, guide)
    gray.release()
    val document = Bitmap.createBitmap(1600, (1600 / aspect).roundToInt(), Bitmap.Config.ARGB_8888)
    val w = document.width.toFloat()
    val h = document.height.toFloat()
    val toDocument = if (corners == null) fill(guide, w, h) else Matrix().apply { setPolyToPoly(corners, 0, floatArrayOf(0f, 0f, w, 0f, w, h, 0f, h), 0, 4) }
    Canvas(document).drawBitmap(bitmap, fromBitmap.apply { postConcat(toDocument) }, Paint(Paint.FILTER_BITMAP_FLAG))
    bitmap.recycle()
    // Text reads far better the right way up: when it does turned round, the document was upside down
    val upright = recognize(InputImage.fromBitmap(document, 0))
    val turned = recognize(InputImage.fromBitmap(document, 180))
    val upsideDown = characters(turned) >= 20 && score(turned) > 2 * score(upright)
    val photo = if (!upsideDown) document else Bitmap.createBitmap(document, 0, 0, document.width, document.height, Matrix().apply { setRotate(180f) }, true).also { document.recycle() }
    val file = File(appContext.cacheDirectory, "${UUID.randomUUID()}.jpg")
    file.outputStream().use { photo.compress(Bitmap.CompressFormat.JPEG, 90, it) }
    val lines = if (text) (if (upsideDown) turned else upright).map { it.text } else emptyList()
    return mapOf("uri" to Uri.fromFile(file).toString(), "width" to photo.width, "height" to photo.height, "lines" to lines)
  }

  private fun recognize(image: InputImage) = Tasks.await(recognizer.process(image)).textBlocks.flatMap { it.lines }.sortedBy { it.boundingBox?.top }

  private fun guideRect() = guide.let { (x, y, w, h) -> RectF(x * width, y * height, (x + w) * width, (y + h) * height) }

  // Maps the upright image, and its unrotated buffer, to view pixels: the preview shows the crop rect upright, filling the view.
  private fun viewMatrices(image: ImageProxy): Pair<Matrix, Matrix> {
    val upright = Matrix().apply {
      setRotate(image.imageInfo.rotationDegrees.toFloat())
      val bounds = RectF(0f, 0f, image.width.toFloat(), image.height.toFloat()).also { mapRect(it) }
      postTranslate(-bounds.left, -bounds.top)
    }
    val fromUpright = fill(RectF(image.cropRect).also { upright.mapRect(it) }, width.toFloat(), height.toFloat())
    return fromUpright to upright.apply { postConcat(fromUpright) }
  }
}

private fun characters(lines: List<Text.Line>) = lines.sumOf { line -> line.text.count(Char::isLetterOrDigit) }

private fun score(lines: List<Text.Line>) = lines.sumOf { line -> line.text.count(Char::isLetterOrDigit) * line.confidence.toDouble() }

// Scales and centres `source` to cover a `width` × `height` box, as the preview's FILL_CENTER does.
private fun fill(source: RectF, width: Float, height: Float) = Matrix().apply {
  val scale = max(width / source.width(), height / source.height())
  setTranslate(-source.centerX(), -source.centerY())
  postScale(scale, scale)
  postTranslate(width / 2, height / 2)
}

/**
 * The largest convex quadrilateral in `gray` shaped like `guide` (not both pages of an open passport), covering a fifth of
 * it, centred in it and tilted at most `MAX_TILT`, as view corners clockwise from the top left.
 */
private fun findDocument(gray: Mat, toView: Matrix, guide: RectF): FloatArray? {
  val scale = 500f / max(gray.cols(), gray.rows())
  val edges = Mat()
  Imgproc.resize(gray, edges, CvSize(), scale.toDouble(), scale.toDouble(), Imgproc.INTER_AREA)
  Imgproc.GaussianBlur(edges, edges, CvSize(5.0, 5.0), 0.0)
  Imgproc.Canny(edges, edges, 50.0, 150.0)
  Imgproc.dilate(edges, edges, Mat())
  val contours = ArrayList<MatOfPoint>()
  Imgproc.findContours(edges, contours, Mat(), Imgproc.RETR_LIST, Imgproc.CHAIN_APPROX_SIMPLE)
  edges.release()
  val fromEdges = Matrix(toView).apply { preScale(1 / scale, 1 / scale) }
  val bounds = RectF(guide).also { Matrix().apply { fromEdges.invert(this) }.mapRect(it) }
  return contours.mapNotNull { contour ->
    val curve = MatOfPoint2f(*contour.toArray())
    val polygon = MatOfPoint2f().also { Imgproc.approxPolyDP(curve, it, 0.02 * Imgproc.arcLength(curve, true), true) }
    val points = polygon.toArray()
    if (points.size != 4 || !Imgproc.isContourConvex(MatOfPoint(*points))) return@mapNotNull null
    val box = Imgproc.boundingRect(polygon)
    val area = Imgproc.contourArea(polygon)
    if (box.width.toFloat() / box.height / (bounds.width() / bounds.height()) !in 0.7f..1.4f) return@mapNotNull null
    if (area < 0.2 * bounds.width() * bounds.height()) return@mapNotNull null
    if (!bounds.contains(points.sumOf { it.x }.toFloat() / 4, points.sumOf { it.y }.toFloat() / 4)) return@mapNotNull null
    val corners = clockwise(points, fromEdges)
    if (tilt(corners) > MAX_TILT) null else corners to area
  }.maxByOrNull { it.second }?.first
}

/** `points` in view pixels, clockwise from the one with the smallest x + y. */
private fun clockwise(points: Array<Point>, toView: Matrix): FloatArray {
  val mapped = FloatArray(8) { (if (it % 2 == 0) points[it / 2].x else points[it / 2].y).toFloat() }
    .also { toView.mapPoints(it) }
    .toList().chunked(2)
  val cx = mapped.map { it[0] }.average()
  val cy = mapped.map { it[1] }.average()
  val sorted = mapped.sortedBy { atan2(it[1] - cy, it[0] - cx) }
  val first = sorted.indexOf(sorted.minBy { it[0] + it[1] })
  return (sorted.drop(first) + sorted.take(first)).flatten().toFloatArray()
}

/** The angle of the top edge to the horizontal, in degrees. */
private fun tilt(corners: FloatArray) = Math.toDegrees(abs(atan2((corners[3] - corners[1]).toDouble(), (corners[2] - corners[0]).toDouble())))
