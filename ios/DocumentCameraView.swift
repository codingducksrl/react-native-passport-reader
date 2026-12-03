import AVFoundation
import CoreImage
import ExpoModulesCore
import ImageIO
import UIKit
import Vision

final class DocumentCameraView: ExpoView {
  let onFrame = EventDispatcher()
  let onCameraError = EventDispatcher()
  var active = false
  var torch = false
  var text = false
  var aspect = 1.586
  var guide = CGRect(x: 0, y: 0, width: 1, height: 1)
  private let camera = Camera()
  private let preview = AVCaptureVideoPreviewLayer()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    preview.session = camera.session
    preview.videoGravity = .resizeAspectFill
    layer.addSublayer(preview)
    camera.onFrame = { [weak self] in self?.onFrame($0) }
    camera.onError = { [weak self] in self?.onCameraError(["message": $0]) }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    preview.frame = bounds
    update()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    update()
  }

  func update() {
    camera.update(running: active && window != nil, torch: torch, layout: Layout(view: bounds.size, guide: guide, text: text))
  }

  func capture() async throws -> [String: Any] {
    let size = CGSize(width: 1600, height: (1600 / aspect).rounded())
    let photo = try await camera.photo()
    let (uri, lines) = try await scan(photo, view: bounds.size, guide: guide, size: size, text: text)
    return ["uri": uri, "width": Int(size.width), "height": Int(size.height), "lines": lines]
  }
}

/// Writes the image as a JPEG to the caches directory; returns its file:// URL.
func saveJpeg(_ image: UIImage) -> String? {
  let url = URL.cachesDirectory.appending(path: UUID().uuidString + ".jpg")
  guard let data = image.jpegData(compressionQuality: 0.9), (try? data.write(to: url)) != nil else { return nil }
  return url.absoluteString
}

private struct Layout {
  var view = CGSize(width: 1, height: 1)
  var guide = CGRect(x: 0, y: 0, width: 1, height: 1)
  var text = false
}

private final class Camera: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, AVCapturePhotoCaptureDelegate, @unchecked Sendable {
  let session = AVCaptureSession()
  var onFrame: ([String: Any]) -> Void = { _ in }
  var onError: (String) -> Void = { _ in }
  private let photos = AVCapturePhotoOutput()
  private let sessionQueue = DispatchQueue(label: "DocumentCameraView.session")
  private let frameQueue = DispatchQueue(label: "DocumentCameraView.frames")
  // On sessionQueue
  private var device: AVCaptureDevice?
  private var running = false
  private var pending: CheckedContinuation<CGImage, Error>?
  // On frameQueue
  private var layout = Layout()
  private var analysed = 0.0

  func update(running: Bool, torch: Bool, layout: Layout) {
    frameQueue.async { self.layout = layout }
    sessionQueue.async {
      if running, !self.running { self.start() }
      let mode: AVCaptureDevice.TorchMode = running && torch ? .on : .off
      if let device = self.device, device.hasTorch, device.torchMode != mode, (try? device.lockForConfiguration()) != nil {
        device.torchMode = mode
        device.unlockForConfiguration()
      }
      if !running, self.running { self.session.stopRunning() }
      self.running = running
    }
  }

  private func start() {
    guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else { return fail("Camera permission not granted") }
    if device == nil {
      guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
            let input = try? AVCaptureDeviceInput(device: device) else { return fail("No camera available") }
      let video = AVCaptureVideoDataOutput()
      video.alwaysDiscardsLateVideoFrames = true
      video.setSampleBufferDelegate(self, queue: frameQueue)
      session.beginConfiguration()
      session.sessionPreset = .photo
      session.addInput(input)
      session.addOutput(video)
      session.addOutput(photos)
      session.commitConfiguration()
      // 12 MP: larger stills only slow down straightening a 1600 px image.
      if let dimensions = device.activeFormat.supportedMaxPhotoDimensions.filter({ $0.width <= 4032 }).max(by: { $0.width < $1.width }) {
        photos.maxPhotoDimensions = dimensions
      }
      if (try? device.lockForConfiguration()) != nil {
        if device.isFocusModeSupported(.continuousAutoFocus) { device.focusMode = .continuousAutoFocus }
        if device.isExposureModeSupported(.continuousAutoExposure) { device.exposureMode = .continuousAutoExposure }
        // AVCamBarcode: zoom in when an ID-1 card filling 88% of the view would be closer than the camera can focus.
        let distance = 85.6 / 0.88 / tan(device.activeFormat.videoFieldOfView / 2 * .pi / 180)
        let minimum = Float(device.minimumFocusDistance)
        if minimum > distance { device.videoZoomFactor = min(CGFloat(minimum / distance), device.activeFormat.videoMaxZoomFactor) }
        device.unlockForConfiguration()
      }
      self.device = device
    }
    session.startRunning()
  }

  private func fail(_ message: String) {
    DispatchQueue.main.async { self.onError(message) }
  }

  func photo() async throws -> CGImage {
    try await withCheckedThrowingContinuation { continuation in
      sessionQueue.async {
        guard self.session.isRunning, self.pending == nil else {
          return continuation.resume(throwing: failure("CAPTURE_FAILED", "The camera isn't running, or is already capturing"))
        }
        self.pending = continuation
        let settings = AVCapturePhotoSettings()
        settings.maxPhotoDimensions = self.photos.maxPhotoDimensions
        self.photos.capturePhoto(with: settings, delegate: self)
      }
    }
  }

  func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
    finish(photo.cgImageRepresentation(), error)
  }

  func photoOutput(_ output: AVCapturePhotoOutput, didFinishCaptureFor resolvedSettings: AVCaptureResolvedPhotoSettings, error: Error?) {
    if let error { finish(nil, error) }
  }

  private func finish(_ image: CGImage?, _ error: Error?) {
    sessionQueue.async {
      if let image {
        self.pending?.resume(returning: image)
      } else {
        self.pending?.resume(throwing: failure("CAPTURE_FAILED", error?.localizedDescription ?? "No photo was taken"))
      }
      self.pending = nil
    }
  }

  // Late frames are discarded while this runs, so at most one frame is analysed at a time.
  func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
    let now = CACurrentMediaTime()
    guard now - analysed >= 1.0 / 6, let pixels = sampleBuffer.imageBuffer else { return }
    analysed = now
    let fill = AspectFill(image: CGSize(width: CVPixelBufferGetHeight(pixels), height: CVPixelBufferGetWidth(pixels)), view: layout.view)
    let rectangles = rectanglesRequest()
    let margin = layout.guide.insetBy(dx: -layout.guide.width / 10, dy: -layout.guide.height / 10)
    let text = textRequest(fill.vision(margin).intersection(CGRect(x: 0, y: 0, width: 1, height: 1)))
    try? VNImageRequestHandler(cvPixelBuffer: pixels, orientation: .right).perform(layout.text ? [rectangles, text] : [rectangles])
    let quad = documentRectangle(rectangles.results, fill, layout.guide).map { document in
      [document.topLeft, document.topRight, document.bottomRight, document.bottomLeft].flatMap { corner -> [Double] in
        let point = fill.view(corner)
        return [point.x, point.y]
      }
    }
    let frame: [String: Any] = ["quad": quad ?? NSNull(), "lines": text.lines]
    DispatchQueue.main.async { self.onFrame(frame) }
  }
}

/// Straightens the document in the photo, or crops the guide's region when there's none, to a JPEG of the given size.
private func scan(_ photo: CGImage, view: CGSize, guide: CGRect, size: CGSize, text: Bool) async throws -> (String, [String]) {
  let image = CIImage(cgImage: photo).oriented(.right)
  let extent = image.extent.size
  let fill = AspectFill(image: extent, view: view)
  let rectangles = rectanglesRequest()
  try? VNImageRequestHandler(ciImage: image).perform([rectangles])
  var document: CIImage
  if let quad = documentRectangle(rectangles.results, fill, guide) {
    let pixel = { (point: CGPoint) in CIVector(x: point.x * extent.width, y: point.y * extent.height) }
    document = image.applyingFilter("CIPerspectiveCorrection", parameters: [
      "inputTopLeft": pixel(quad.topLeft),
      "inputTopRight": pixel(quad.topRight),
      "inputBottomRight": pixel(quad.bottomRight),
      "inputBottomLeft": pixel(quad.bottomLeft),
    ])
  } else {
    let region = fill.vision(guide).applying(CGAffineTransform(scaleX: extent.width, y: extent.height))
    let width = min(region.width, region.height * size.width / size.height)
    let height = width * size.height / size.width
    document = image.cropped(to: CGRect(x: region.midX - width / 2, y: region.midY - height / 2, width: width, height: height))
  }
  let bounds = document.extent
  document = document.transformed(
    by: CGAffineTransform(scaleX: size.width / bounds.width, y: size.height / bounds.height).translatedBy(x: -bounds.minX, y: -bounds.minY),
    highQualityDownsample: true)
  guard let output = ciContext.createCGImage(document, from: CGRect(origin: .zero, size: size)) else {
    throw failure("CAPTURE_FAILED", "The photo can't be processed")
  }
  let recognition = textRequest()
  if text { try? VNImageRequestHandler(cgImage: output).perform([recognition]) }
  guard let uri = saveJpeg(UIImage(cgImage: output)) else { throw failure("CAPTURE_FAILED", "The photo can't be saved") }
  return (uri, recognition.lines)
}

private let ciContext = CIContext()

/// Maps between an upright image in Vision's space (normalized, origin bottom-left) and the view it fills (normalized, origin top-left).
private struct AspectFill {
  let scale: CGSize

  init(image: CGSize, view: CGSize) {
    let ratio = image.width / image.height * view.height / view.width
    scale = CGSize(width: max(1, ratio), height: max(1, 1 / ratio))
  }

  func view(_ point: CGPoint) -> CGPoint {
    CGPoint(x: (point.x - 0.5) * scale.width + 0.5, y: (0.5 - point.y) * scale.height + 0.5)
  }

  func vision(_ rect: CGRect) -> CGRect {
    CGRect(
      x: (rect.minX - 0.5) / scale.width + 0.5, y: 0.5 - (rect.maxY - 0.5) / scale.height,
      width: rect.width / scale.width, height: rect.height / scale.height)
  }
}

private func rectanglesRequest() -> VNDetectRectanglesRequest {
  let request = VNDetectRectanglesRequest()
  request.minimumAspectRatio = 0.5
  request.maximumAspectRatio = 0.9
  request.quadratureTolerance = 25
  request.minimumSize = 0.2
  request.minimumConfidence = 0.6
  request.maximumObservations = 4
  return request
}

private func textRequest(_ region: CGRect = CGRect(x: 0, y: 0, width: 1, height: 1)) -> VNRecognizeTextRequest {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  request.regionOfInterest = region
  return request
}

/// The largest rectangle shaped like the guide (not both pages of an open passport) whose centre lies inside it.
private func documentRectangle(_ rectangles: [VNRectangleObservation]?, _ fill: AspectFill, _ guide: CGRect) -> VNRectangleObservation? {
  rectangles?
    .filter {
      let box = $0.boundingBox
      let shape = box.width * fill.scale.width / (box.height * fill.scale.height) / (guide.width / guide.height)
      return (0.7...1.4).contains(shape) && guide.contains(fill.view(CGPoint(x: box.midX, y: box.midY)))
    }
    .max { $0.boundingBox.width * $0.boundingBox.height < $1.boundingBox.width * $1.boundingBox.height }
}

private extension VNRecognizeTextRequest {
  // With a region of interest, boxes are relative to it: the order is unchanged.
  var lines: [String] {
    (results ?? []).sorted { $0.boundingBox.midY > $1.boundingBox.midY }.compactMap { $0.topCandidates(1).first?.string }
  }
}
