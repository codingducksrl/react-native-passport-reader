import AVFoundation
import CoreNFC
import ExpoModulesCore
import UIKit

public class PassportReaderModule: Module {
  // Main-actor state. Ids come from JS; sessions up to `closed` are over, even if their connect arrives later.
  private var reader: Reader?
  private var closing: Reader?  // the last one closed, until the next session begins
  private var closed = 0

  public func definition() -> ModuleDefinition {
    Name("PassportReader")

    Events("onStep")

    // `key`: `mrz` (the MRZ key) or `can`. `messages`: NFC sheet texts by step, `prompt` first.
    AsyncFunction("connect") {
      @MainActor (id: Int, key: [String: String], dataGroups: [Int]?, bacFallback: Bool, messages: [String: String]) async throws -> [String: Any] in
      guard NFCTagReaderSession.readingAvailable else { throw failure("NFC_UNAVAILABLE", "NFC tag reading is not available") }
      guard id > self.closed else { throw cancelled }
      let last = self.reader ?? self.closing
      last?.close(nil, nil)
      let reader = Reader(id: id, onStep: self.reporter(id))
      self.reader = reader
      self.closing = nil
      // CoreNFC queues or refuses a session that begins while the last one's sheet is still closing (after an error, or
      // Riprova right after Annulla)
      await last?.ended()
      guard self.reader === reader, id > self.closed else { throw cancelled }
      do {
        let accessKey: PassportAccessKey = key["can"].map { PassportAccessKey.can($0) } ?? .mrz(key["mrz"] ?? "")
        return try await reader.connect(key: accessKey, dataGroups: dataGroups, bacFallback: bacFallback, messages: messages)
      } catch {
        throw coded(reader.invalidation ?? error)
      }
    }

    AsyncFunction("activeAuth") { @MainActor (id: Int, challenge: Data) async throws -> [String: Any] in
      guard let reader = self.reader, reader.id == id else { throw cancelled }
      do {
        return try await reader.activeAuth([UInt8](challenge))
      } catch {
        throw coded(reader.invalidation ?? error)
      }
    }

    AsyncFunction("close") { @MainActor (id: Int, error: String?, done: String?) async in
      self.closed = max(self.closed, id)
      guard let reader = self.reader, reader.id <= id else { return }
      reader.close(error, done)
      self.reader = nil
      self.closing = reader
    }

    // Android keeps reader mode on between sessions; iOS has nothing like it.
    Function("hold") { (_: Bool) in }

    OnDestroy {
      DispatchQueue.main.async { self.reader?.close(nil, nil) }
    }

    AsyncFunction("requestCameraPermission") { () async -> Bool in
      await AVCaptureDevice.requestAccess(for: .video)
    }

    AsyncFunction("toJpeg") { (image: Data) throws -> String in
      guard let image = UIImage(data: image), let uri = saveJpeg(image) else { throw failure("IMAGE_UNREADABLE", "The image can't be decoded") }
      return uri
    }

    AsyncFunction("insets") { @MainActor () async -> [String: Double] in
      let insets = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.safeAreaInsets ?? .zero
      return ["top": insets.top, "bottom": insets.bottom]
    }

    View(DocumentCameraView.self) {
      Events("onFrame", "onCameraError")
      Prop("active", false) { $0.active = $1 }
      Prop("torch", false) { $0.torch = $1 }
      Prop("text", false) { $0.text = $1 }
      Prop("aspect", 1.586) { $0.aspect = $1 }
      Prop("guide") { (view, guide: [Double]) in
        if guide.count == 4 { view.guide = CGRect(x: guide[0], y: guide[1], width: guide[2], height: guide[3]) }
      }
      OnViewDidUpdateProps { $0.update() }
      AsyncFunction("capture") { @MainActor (view: DocumentCameraView) async throws -> [String: Any] in
        try await view.capture()
      }
    }
  }

  /// Sends session `id`'s steps to JS as `onStep` events, without keeping the module alive.
  private func reporter(_ id: Int) -> (String) -> Void {
    { [weak self] step in self?.sendEvent("onStep", ["id": id, "step": step]) }
  }
}

/// One NFCTagReaderSession and the document read in it; used on the main thread only.
private final class Reader: NSObject, NFCTagReaderSessionDelegate {
  let id: Int
  private let onStep: (String) -> Void
  private var messages: [String: String] = [:]
  private var session: NFCTagReaderSession?
  private var pending: CheckedContinuation<[String: Any], Error>?
  private var key: PassportAccessKey = .mrz("")
  private var dataGroups: [Int]?
  private var bacFallback = true
  private var tagReader: TagReader?
  private var pace: PACEHandler?  // set once PACE succeeded: secure messaging is renewed with it, else with BAC
  private var dg14: DataGroup14?
  private var dg15: DataGroup15?
  private(set) var invalidation: Error?
  private var retried = false
  private var began = false
  private var over = false  // the last session began was invalidated
  private var endWaiters: [CheckedContinuation<Void, Never>] = []

  init(id: Int, onStep: @escaping (String) -> Void) {
    self.id = id
    self.onStep = onStep
  }

  private func show(_ step: String) {
    if let message = messages[step] { session?.alertMessage = message }
  }

  private func reach(_ step: String) {
    show(step)
    onStep(step)
  }

  func connect(key: PassportAccessKey, dataGroups: [Int]?, bacFallback: Bool, messages: [String: String]) async throws -> [String: Any] {
    (self.key, self.dataGroups, self.bacFallback, self.messages) = (key, dataGroups, bacFallback, messages)
    return try await withCheckedThrowingContinuation { continuation in
      pending = continuation
      begin()
    }
  }

  private func begin() {
    guard pending != nil else { return markOver() }
    // Before iOS 26.4, PACE polling can't be combined with the others.
    let polling: NFCTagReaderSession.PollingOption
    if #available(iOS 26.4, *) { polling = [.iso14443, .pace] } else { polling = .iso14443 }
    guard let session = NFCTagReaderSession(pollingOption: polling, delegate: self, queue: .main) else {
      return finish(.failure(failure("NFC_UNAVAILABLE", "NFC tag reading is not available")))
    }
    self.session = session
    began = true
    over = false
    show("prompt")
    session.begin()
  }

  /// Returns once the session is invalidated and its sheet gone, or after 3 s.
  @MainActor func ended() async {
    guard began, !over else { return }
    await withCheckedContinuation { continuation in
      endWaiters.append(continuation)
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.markOver() }
    }
  }

  private func markOver() {
    over = true
    let waiters = endWaiters
    endWaiters = []
    waiters.forEach { $0.resume() }
  }

  func activeAuth(_ challenge: [UInt8]) async throws -> [String: Any] {
    guard let tagReader else { throw cancelled }
    guard let dg15 else { return ["status": "not supported", "signature": NSNull()] }
    let response: ResponseAPDU
    do {
      response = try await tagReader.doInternalAuthentication(challenge: challenge, useExtendedMode: false)
    } catch NFCPassportReaderError.ResponseError {
      return ["status": "failed", "signature": NSNull()]
    }
    let passed = OpenSSLUtils.verifyActiveAuthentication(challenge: challenge, signature: response.data, dg15: dg15, dg14: dg14)
    return ["status": passed ? "passed" : "failed", "signature": Data(response.data)]
  }

  /// Ends the session; the NFC sheet shows `error` if there is one, otherwise `done` next to its checkmark.
  func close(_ error: String?, _ done: String?) {
    finish(.failure(cancelled))
    if let session {
      if let error {
        session.invalidate(errorMessage: error)
      } else {
        if let done { session.alertMessage = done }
        session.invalidate()
      }
    } else {
      markOver()  // between two tries, or never begun
    }
    session = nil
    tagReader = nil
  }

  func tagReaderSessionDidBecomeActive(_ session: NFCTagReaderSession) {}

  func tagReaderSession(_ session: NFCTagReaderSession, didInvalidateWithError error: Error) {
    let code = (error as? NFCReaderError)?.code
    // CoreNFC refused the session, another one still closing: once more, after a second
    if !retried, pending != nil, tagReader == nil, code == .readerSessionInvalidationErrorSystemIsBusy || code == .readerSessionInvalidationErrorSessionTerminatedUnexpectedly {
      retried = true
      self.session = nil
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.begin() }
      return
    }
    invalidation = error
    self.session = nil
    tagReader = nil
    finish(.failure(error))
    markOver()
  }

  func tagReaderSession(_ session: NFCTagReaderSession, didDetect tags: [NFCTag]) {
    guard tags.count == 1 else { return session.restartPolling() }
    guard case let .iso7816(tag) = tags[0] else { return finish(.failure(failure("NOT_AN_EMRTD", "Not an ISO 7816 card"))) }
    Task { @MainActor in
      do {
        try await session.connect(to: tags[0])
        reach("detected")
        let tagReader = TagReader(tag: tag)
        self.tagReader = tagReader
        let result = try await read(tagReader)
        show("ready")  // JS reports `ready` once connect resolves
        finish(.success(result))
      } catch let error as NFCReaderError where error.code == .readerTransceiveErrorSessionInvalidated {
        // didInvalidateWithError follows with the reason (cancel, timeout).
      } catch {
        finish(.failure(error))
      }
    }
  }

  private func read(_ reader: TagReader) async throws -> [String: Any] {
    reach("authenticating")
    var chip = "not supported"
    let cardAccess = try? await reader.readCardAccess()
    if let cardAccess, let info = try? CardAccess(cardAccess), info.paceInfo != nil {
      do {
        let pace = try PACEHandler(cardAccess: info, tagReader: reader)
        try await pace.doPACE(accessKey: key)
        self.pace = pace
        if pace.encryptedChipAuthenticationData != nil { chip = try await chipAuthenticationMapping(pace, reader) }
      } catch {
        guard bacFallback, key.mrzKey != nil, self.pace == nil, !(error is NFCReaderError) else { throw error }
      }
    }
    do {
      _ = try await reader.selectPassportApplication()
    } catch NFCPassportReaderError.ResponseError {
      throw failure("NOT_AN_EMRTD", "The document has no eMRTD application")
    }
    if pace == nil {
      guard let mrz = key.mrzKey else { throw failure("ACCESS_DENIED", "The document has no PACE: open it with the MRZ") }
      guard bacFallback else { throw failure("CARD_ERROR", "The document has no PACE, and bacFallback is off") }
      try await BACHandler(tagReader: reader).performBACAndGetSessionKeys(mrzKey: mrz)
    }

    reach("reading")
    guard let com = try await readDataGroup(.COM) as? COM else { throw failure("CARD_ERROR", "EF.COM can't be read") }
    let sodBytes = try await reader.readDataGroup(dataGroup: .SOD)
    let sod = try? SOD(sodBytes)
    var present = Set(com.dataGroupsPresent.map { DataGroupId.getIDFromName(name: $0) })
    // EF.COM is not signed: also read what the SOD hashes, so that DG14 and DG15 cannot be hidden.
    if let content = try? sod?.getEncapsulatedContent(), let hashes = try? OpenSSLUtils.parseSODSignatureContent(OpenSSLUtils.ASN1Parse(data: content)) {
      present.formUnion(hashes.1.keys)
    }
    let requested = (dataGroups ?? Array(1...16)).map(dataGroupId).filter { present.contains($0) && $0 != .DG3 && $0 != .DG4 }
    var read: [DataGroupId: DataGroup] = [.COM: com]
    if present.contains(.DG14), let dg14 = try await readDataGroup(.DG14) as? DataGroup14 {
      read[.DG14] = dg14
      self.dg14 = dg14
      let ca = ChipAuthenticationHandler(dg14: dg14, tagReader: reader)
      if chip == "not supported", ca.isChipAuthenticationSupported {
        do {
          try await ca.doChipAuthentication()
          _ = try await reader.selectFile(tag: [0x01, 0x1E])  // CA is implicit: the new keys must work
          chip = "passed"
        } catch let error as NFCReaderError {
          throw error
        } catch {
          chip = "failed"
          try await renewSecureMessaging()
        }
      }
    }
    for id in [.DG15] + requested where read[id] == nil && present.contains(id) {
      read[id] = try await readDataGroup(id)
    }
    dg15 = read[.DG15] as? DataGroup15

    var hashes: [DataGroupId: DataGroupHash] = [:]
    let passive = sod.map { (try? OpenSSLUtils.ensureReadDataNotBeenTamperedWith(sod: $0, dataGroupsRead: read, useCMSVerification: true, dataGroupHashes: &hashes)) != nil } ?? false
    return [
      "dataGroups": Dictionary(uniqueKeysWithValues: requested.compactMap { id in read[id].map { (String(number(id)), Data($0.data)) } }),
      "sod": Data(sodBytes),
      "cardAccess": cardAccess.map { Data($0) } ?? NSNull(),
      "checks": ["passive": passive ? "passed" : "failed", "chip": chip],
    ]
  }

  /// PACE-CAM: EF.CardSecurity must verify, and the chip's key in it must match the one PACE proved.
  private func chipAuthenticationMapping(_ pace: PACEHandler, _ reader: TagReader) async throws -> String {
    let cardSecurity: [UInt8]
    do {
      cardSecurity = try await reader.selectFileAndRead(tag: [0x01, 0x1D])
    } catch NFCPassportReaderError.ResponseError {
      try await renewSecureMessaging()
      return "failed"
    }
    guard let content = try? OpenSSLUtils.verifyAndReturnCMSContent(der: cardSecurity),
          let infos = try? CardAccess([UInt8](content)).securityInfos else { return "failed" }
    let keys = infos.compactMap { ($0 as? ChipAuthenticationPublicKeyInfo)?.pubKey }
    return keys.contains { pace.verifyChipAuthenticationMapping(chipPublicKey: $0) } ? "passed" : "failed"
  }

  /// A data group the document lists but doesn't let us read is left out; secure messaging then needs new keys.
  private func readDataGroup(_ id: DataGroupId) async throws -> DataGroup? {
    guard let tagReader else { throw cancelled }
    do {
      return try DataGroupParser().parseDG(data: try await tagReader.readDataGroup(dataGroup: id))
    } catch NFCPassportReaderError.ResponseError(_, let sw1, let sw2) where (sw1 == 0x69 || sw1 == 0x6A) && sw2 == 0x82 {
      try await renewSecureMessaging()
      return nil
    }
  }

  /// After a failed Chip Authentication or a refused command: PACE again if it opened the document, else BAC.
  private func renewSecureMessaging() async throws {
    guard let tagReader else { throw cancelled }
    tagReader.secureMessaging = nil
    if let pace {
      _ = try await tagReader.selectMasterFile()
      try await pace.doPACE(accessKey: key)
      _ = try await tagReader.selectPassportApplication()
    } else if let mrz = key.mrzKey {
      _ = try await tagReader.selectPassportApplication()
      try await BACHandler(tagReader: tagReader).performBACAndGetSessionKeys(mrzKey: mrz)
    }
  }

  private func finish(_ result: Result<[String: Any], Error>) {
    pending?.resume(with: result)
    pending = nil
  }
}

private func dataGroupId(_ number: Int) -> DataGroupId {
  DataGroupId(rawValue: Int(DataGroupParser.tags[number])) ?? .Unknown
}

private func number(_ id: DataGroupId) -> Int {
  DataGroupParser.tags.firstIndex(of: UInt8(id.rawValue)) ?? 0
}

func failure(_ code: String, _ description: String) -> Exception {
  Exception(name: code, description: description, code: code)
}

private var cancelled: Exception { failure("CANCELLED", "Cancelled") }

private func coded(_ error: Error) -> Error {
  switch error {
  case let error as Exception: return error
  case NFCPassportReaderError.InvalidMRZKey, NFCPassportReaderError.InvalidCAN: return failure("ACCESS_DENIED", "Wrong MRZ or CAN")
  case let error as NFCReaderError:
    switch error.code {
    case .readerSessionInvalidationErrorUserCanceled, .readerTransceiveErrorSessionInvalidated: return cancelled
    case .readerSessionInvalidationErrorSessionTimeout: return failure("TIMEOUT", "NFC session timed out")
    case .readerSessionInvalidationErrorSystemIsBusy, .readerSessionInvalidationErrorSessionTerminatedUnexpectedly: return failure("BUSY", "NFC is busy, retry")
    case .readerTransceiveErrorTagConnectionLost, .readerTransceiveErrorTagResponseError, .readerTransceiveErrorTagNotConnected:
      return failure("TAG_LOST", "Document connection lost")
    default: return failure("CARD_ERROR", error.localizedDescription)
    }
  default: return failure("CARD_ERROR", "\(error)")
  }
}
