package it.codingduck.passportreader

import android.nfc.tech.IsoDep
import expo.modules.kotlin.exception.CodedException
import net.sf.scuba.smartcards.CardService
import net.sf.scuba.smartcards.CardServiceException
import net.sf.scuba.smartcards.CommandAPDU
import net.sf.scuba.smartcards.ResponseAPDU
import org.jmrtd.BACKey
import org.jmrtd.PACEKeySpec
import org.jmrtd.PassportService
import org.jmrtd.lds.CardAccessFile
import org.jmrtd.lds.ChipAuthenticationInfo
import org.jmrtd.lds.ChipAuthenticationPublicKeyInfo
import org.jmrtd.lds.LDSFileUtil
import org.jmrtd.lds.PACEDomainParameterInfo
import org.jmrtd.lds.PACEInfo
import org.jmrtd.lds.PACEInfo.MappingType
import org.jmrtd.lds.SODFile
import org.jmrtd.lds.SecurityInfo
import org.jmrtd.lds.icao.COMFile
import org.jmrtd.lds.icao.DG14File
import org.jmrtd.lds.icao.DG15File
import org.jmrtd.protocol.PACECAMResult
import java.security.spec.AlgorithmParameterSpec

/** `{ mrz }`: document number (padded to 9) and check digit, then YYMMDD dates of birth and expiry with check digits. Or `{ can }`. */
internal class AccessKey(key: Map<String, String>) {
  val bac = key["mrz"]?.let { BACKey(it.dropLast(15), it.substring(it.length - 14, it.length - 8), it.substring(it.length - 7, it.length - 1)) }
  val pace: PACEKeySpec = bac?.let { PACEKeySpec.createMRZKey(it) } ?: PACEKeySpec.createCANKey(key.getValue("can"))
}

/** SCUBA card service over IsoDep. [lost] once the connection fails: JMRTD does not always keep the cause. */
internal class IsoDepCard(private val isoDep: IsoDep) : CardService() {
  @Volatile
  var lost = false
    private set

  override fun open() = io { if (!isoDep.isConnected) connect() }

  override fun isOpen() = isoDep.isConnected

  override fun transmit(command: CommandAPDU) = ResponseAPDU(io { isoDep.transceive(command.bytes) })

  override fun getATR(): ByteArray? = null

  override fun isExtendedAPDULengthSupported() = isoDep.isExtendedLengthApduSupported

  override fun close() {
    runCatching { isoDep.close() }
  }

  override fun isConnectionLost(e: Exception) = lost

  /** Reactivates the card (IsoDep.close keeps the field on and reselects it), which ends its secure messaging session. */
  fun reset() = io {
    isoDep.close()
    connect()
  }

  // close() resets the timeout
  private fun connect() {
    isoDep.connect()
    isoDep.timeout = 10_000
  }

  private fun <T> io(block: () -> T): T = try {
    block()
  } catch (e: Exception) {
    lost = true
    throw CardServiceException("Card connection lost", e)
  }
}

/** An eMRTD, read on the NFC thread; the session stays open for [activeAuth]. */
internal class Passport(val card: IsoDepCard, private val key: AccessKey, private val bacFallback: Boolean) {
  private lateinit var service: PassportService
  private var pace: Pair<PACEInfo, AlgorithmParameterSpec>? = null
  private var dg14: Collection<SecurityInfo>? = null
  private var dg15: ByteArray? = null
  private var aaAlgorithm: String? = null

  /** `wanted`: data groups to return, null for all present but DG3 and DG4. */
  fun read(wanted: List<Int>?, reading: () -> Unit): Map<String, Any?> {
    open()
    val cardAccess = try {
      service.readMasterFileBytes(PassportService.EF_CARD_ACCESS)
    } catch (e: CardServiceException) {
      // Some documents without PACE reject the selection instead of reporting the file missing.
      if (card.lost) throw e
      null
    }
    pace = cardAccess?.let(::paceInfo)
    val cam = accessControl()
    val com = COMFile(file(PassportService.EF_COM).inputStream())
    val sod = file(PassportService.EF_SOD)
    val sodFile = runCatching { SODFile(sod.inputStream()) }.getOrNull()
    // EF.COM is not signed: also read what the SOD hashes, so that DG14 and DG15 cannot be hidden.
    val present = (LDSFileUtil.getDataGroupNumbers(com) + sodFile?.dataGroupHashes?.keys.orEmpty()).toSortedSet() - setOf(3, 4)
    val dataGroups = sortedMapOf<Int, ByteArray>()
    if (14 in present) dataGroups[14] = dataGroup(14)
    dg14 = dataGroups[14]?.let { runCatching { DG14File(it.inputStream()).securityInfos }.getOrNull() }
    val chip = when {
      cam != null -> chipAuthenticationMapping(cam.first, cam.second)
      14 in dataGroups -> chipAuthentication()
      else -> NOT_SUPPORTED
    }
    reading()
    for (n in present) if (wanted == null || n in wanted || n == 15) dataGroups.getOrPut(n) { dataGroup(n) }
    dg15 = dataGroups[15]
    aaAlgorithm = dataGroups[14]?.let(::activeAuthenticationAlgorithm)
    return mapOf(
      "dataGroups" to dataGroups.filterKeys { wanted == null || it in wanted }.mapKeys { it.key.toString() },
      "sod" to sod,
      "cardAccess" to cardAccess,
      "checks" to mapOf("passive" to passiveAuthentication(sod, sodFile, dataGroups), "chip" to chip),
    )
  }

  /** Active Authentication with an 8-byte challenge: the status and the chip's signature. */
  fun activeAuth(challenge: ByteArray): Pair<String, ByteArray?> {
    val dg15 = dg15 ?: return NOT_SUPPORTED to null
    val key = runCatching { DG15File(dg15.inputStream()).publicKey }.getOrNull()
    val response = try {
      service.doAA(key, null, null, challenge).response
    } catch (e: CardServiceException) {
      if (card.lost) throw e
      return FAILED to null
    }
    return activeAuthentication(key, aaAlgorithm, challenge, response) to response
  }

  private fun open() {
    service = PassportService(card, PassportService.NORMAL_MAX_TRANSCEIVE_LENGTH, PassportService.DEFAULT_MAX_BLOCKSIZE, false, true).apply { open() }
  }

  /**
   * PACE when the document supports it, else BAC, also when PACE fails if allowed; then selects the eMRTD application.
   * After PACE-CAM, returns its result and EF.CardSecurity, which is in the master file.
   */
  private fun accessControl(): Pair<PACECAMResult, ByteArray?>? {
    val (info, params) = pace ?: run {
      select(false)
      if (key.bac == null) throw CodedException("ACCESS_DENIED", "The document has no PACE: open it with the MRZ", null)
      if (!bacFallback) throw CodedException("CARD_ERROR", "The document has no PACE, and bacFallback is off", null)
      try {
        service.doBAC(key.bac)
      } catch (e: Exception) {
        throw accessError(e)
      }
      return null
    }
    val result = try {
      service.doPACE(key.pace, info.objectIdentifier, params, info.parameterId)
    } catch (e: Exception) {
      if (card.lost || key.bac == null || !bacFallback) throw accessError(e)
      // A failed PACE leaves JMRTD in plain messaging with the master file selected.
      pace = null
      try {
        select(false)
        service.doBAC(key.bac)
      } catch (b: Exception) {
        throw accessError(if (card.lost || wrongKey(b)) b else e)
      }
      return null
    }
    val cardSecurity = if (result is PACECAMResult) service.readMasterFileBytes(PassportService.EF_CARD_SECURITY) else null
    select(true)
    return (result as? PACECAMResult)?.let { it to cardSecurity }
  }

  private fun select(afterPace: Boolean) = try {
    service.sendSelectApplet(afterPace)
  } catch (e: CardServiceException) {
    throw if ((e.sw and 0xFFFF) == 0x6A82) CodedException("NOT_AN_EMRTD", "No eMRTD application", e) else e
  }

  /**
   * Chip Authentication with DG14's key: passed once a command under the new session keys succeeds. When it fails, the
   * card is reset and access control runs again, to keep reading.
   */
  private fun chipAuthentication(): String {
    val dg14 = dg14 ?: return FAILED
    val keys = dg14.filterIsInstance<ChipAuthenticationPublicKeyInfo>()
    if (keys.isEmpty()) return NOT_SUPPORTED
    // Without a ChipAuthenticationInfo, JMRTD takes the 3DES protocol of the key's type, as ICAO 9303-11 prescribes.
    val (info, publicKey) = dg14.filterIsInstance<ChipAuthenticationInfo>().firstNotNullOfOrNull { info ->
      (keys.find { it.keyId == info.keyId } ?: keys.singleOrNull())?.let { info to it }
    } ?: (null to keys.first())
    val passed = try {
      service.doEACCA(publicKey.keyId, info?.objectIdentifier, publicKey.objectIdentifier, publicKey.subjectPublicKey)
      val selectCom = CommandAPDU(0x00, 0xA4, 0x02, 0x0C, byteArrayOf(0x01, 0x1E), 0)
      service.secureMessagingAPDUSender.transmit(service.wrapper, selectCom).sw == 0x9000
    } catch (e: Exception) {
      if (card.lost) throw e
      false
    }
    if (passed) return PASSED
    card.reset()
    open()
    accessControl()
    return FAILED
  }

  private fun file(fid: Short) = service.getInputStream(fid, PassportService.DEFAULT_MAX_BLOCKSIZE).readBytes()

  private fun dataGroup(n: Int) = file(LDSFileUtil.lookupFIDByDataGroupNumber(n))

  private companion object {
    /** A supported PACEInfo and its domain parameters; CAM first, as it also authenticates the chip. */
    fun paceInfo(cardAccess: ByteArray): Pair<PACEInfo, AlgorithmParameterSpec>? {
      val infos = runCatching { CardAccessFile(cardAccess.inputStream()).securityInfos }.getOrNull() ?: return null
      val domains = infos.filterIsInstance<PACEDomainParameterInfo>()
      for (mapping in listOf(MappingType.CAM, MappingType.GM, MappingType.IM)) {
        for (info in infos.filterIsInstance<PACEInfo>()) {
          if (runCatching { PACEInfo.toMappingType(info.objectIdentifier) }.getOrNull() != mapping) continue
          val params = runCatching { domains.first { it.parameterId == info.parameterId }.parameters }.getOrNull()
            ?: runCatching { PACEInfo.toParameterSpec(info.parameterId) }.getOrNull()
            ?: continue
          return info to params
        }
      }
      return null
    }

    // The card refuses the MRZ or CAN with 6300, or 63Cx with a retry counter.
    fun wrongKey(e: Throwable) = generateSequence(e) { it.cause }.any {
      val sw = (it as? CardServiceException)?.sw?.and(0xFFFF) ?: 0
      sw == 0x6300 || (sw and 0xFFF0) == 0x63C0
    }

    fun accessError(e: Exception) = if (wrongKey(e)) CodedException("ACCESS_DENIED", "Wrong MRZ or CAN", e) else e
  }
}
