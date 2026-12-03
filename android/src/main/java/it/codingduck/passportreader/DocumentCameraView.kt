package it.codingduck.passportreader

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import android.util.Size
import androidx.annotation.OptIn
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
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
import org.opencv.core.Size as CvSize
import org.opencv.imgproc.Imgproc
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.atan2
import kotlin.math.max
import kotlin.math.roundToInt

internal val openCvLoaded by lazy { OpenCVLoader.initLocal() }

class DocumentCameraView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  // React Native doesn't lay out native children, such as the TextureView the preview adds once the camera starts.
  override val shouldUseAndroidLayout = true

  private val onFrame by EventDispatcher<Map<String, Any?>>()
  private val onCameraError by EventDispatcher()
  private val preview = PreviewView(context).apply { implementationMode = PreviewView.ImplementationMode.COMPATIBLE }
  private val executor = Executors.newSingleThreadExecutor()
  private val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
  private var controller: LifecycleCameraController? = null
  private var analysed = 0L

  var active = false
    set(value) {
      field = value
      update()
    }
  var torch = false
    set(value) {
      field = value
      controller?.enableTorch(value)
    }
  @Volatile var text = false
  @Volatile var aspect = 1.586
  @Volatile var guide = listOf(0f, 0f, 1f, 1f)

  init {
    addView(preview, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    update()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    stop()
  }

  fun release() {
    stop()
    executor.shutdown()
    recognizer.close()
  }

  fun capture(promise: Promise) {
    val controller = controller ?: throw CodedException("CAPTURE_FAILED", "The camera isn't running", null)
    val reject = { e: Exception -> promise.reject(CodedException("CAPTURE_FAILED", e.message ?: e.toString(), e)) }
    try {
      controller.takePicture(executor, object : ImageCapture.OnImageCapturedCallback() {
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

  private fun update() = if (active && isAttachedToWindow) start() else stop()

  private fun start() {
    if (controller != null) return
    val owner = appContext.currentActivity as? LifecycleOwner ?: return fail("No activity to run the camera in")
    if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA)) return fail("No back camera")
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return fail("Camera permission not granted")
    if (!openCvLoaded) return fail("OpenCV failed to load")
    val controller = LifecycleCameraController(context).apply {
      // Large enough to read an MRZ; the default 640×480 isn't.
      imageAnalysisResolutionSelector = ResolutionSelector.Builder()
        .setResolutionStrategy(ResolutionStrategy(Size(1920, 1080), ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER))
        .build()
      setImageAnalysisAnalyzer(executor, ::analyze)
      enableTorch(torch)
      bindToLifecycle(owner)
    }
    controller.initializationFuture.addListener({
      try {
        controller.initializationFuture.get()
      } catch (e: Exception) {
        fail(e.cause?.message ?: e.toString())
      }
    }, ContextCompat.getMainExecutor(context))
    preview.controller = controller
    this.controller = controller
  }

  private fun stop() {
    preview.controller = null
    controller?.unbind()
    controller = null
  }

  private fun fail(message: String) = onCameraError(mapOf("message" to message))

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

  // Straightens the document in a still, or crops the guide when there's none, and saves it as a JPEG.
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
    val file = File(appContext.cacheDirectory, "${UUID.randomUUID()}.jpg")
    file.outputStream().use { document.compress(Bitmap.CompressFormat.JPEG, 90, it) }
    val lines = if (text) recognize(InputImage.fromBitmap(document, 0)).map { it.text } else emptyList()
    return mapOf("uri" to Uri.fromFile(file).toString(), "width" to document.width, "height" to document.height, "lines" to lines)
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

// Scales and centres `source` to cover a `width` × `height` box, as the preview's FILL_CENTER does.
private fun fill(source: RectF, width: Float, height: Float) = Matrix().apply {
  val scale = max(width / source.width(), height / source.height())
  setTranslate(-source.centerX(), -source.centerY())
  postScale(scale, scale)
  postTranslate(width / 2, height / 2)
}

/**
 * The largest convex quadrilateral in `gray` shaped like `guide` (not both pages of an open passport), covering a fifth of
 * it and centred in it, as view corners clockwise from the top left.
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
  val corners = contours.map { contour ->
    val curve = MatOfPoint2f(*contour.toArray())
    MatOfPoint2f().also { Imgproc.approxPolyDP(curve, it, 0.02 * Imgproc.arcLength(curve, true), true) }
  }.filter { polygon ->
    val points = polygon.toArray()
    val box = Imgproc.boundingRect(polygon)
    points.size == 4 && Imgproc.isContourConvex(MatOfPoint(*points)) &&
      box.width.toFloat() / box.height / (bounds.width() / bounds.height()) in 0.7f..1.4f &&
      Imgproc.contourArea(polygon) >= 0.2 * bounds.width() * bounds.height() &&
      bounds.contains(points.sumOf { it.x }.toFloat() / 4, points.sumOf { it.y }.toFloat() / 4)
  }.maxByOrNull { Imgproc.contourArea(it) }?.toArray() ?: return null
  val points = FloatArray(8) { (if (it % 2 == 0) corners[it / 2].x else corners[it / 2].y).toFloat() }
    .also { fromEdges.mapPoints(it) }
    .toList().chunked(2)
  val cx = points.map { it[0] }.average()
  val cy = points.map { it[1] }.average()
  val clockwise = points.sortedBy { atan2(it[1] - cy, it[0] - cx) }
  val first = clockwise.indexOf(clockwise.minBy { it[0] + it[1] })
  return (clockwise.drop(first) + clockwise.take(first)).flatten().toFloatArray()
}
