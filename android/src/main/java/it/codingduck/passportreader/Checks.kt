package it.codingduck.passportreader

import net.sf.scuba.tlv.TLVInputStream
import org.bouncycastle.asn1.ASN1Encoding
import org.bouncycastle.asn1.ASN1Integer
import org.bouncycastle.asn1.ASN1ObjectIdentifier
import org.bouncycastle.asn1.ASN1OctetString
import org.bouncycastle.asn1.ASN1Sequence
import org.bouncycastle.asn1.ASN1Set
import org.bouncycastle.asn1.DERSequence
import org.bouncycastle.asn1.cms.Attribute
import org.bouncycastle.asn1.cms.CMSAttributes
import org.bouncycastle.asn1.cms.SignedData
import org.jmrtd.Util
import org.jmrtd.lds.CardSecurityFile
import org.jmrtd.lds.ChipAuthenticationPublicKeyInfo
import org.jmrtd.lds.SODFile
import org.jmrtd.lds.SecurityInfo
import org.jmrtd.lds.SignedDataUtil
import org.jmrtd.protocol.PACECAMResult
import org.jmrtd.protocol.PACEGMMappingResult
import java.math.BigInteger
import java.security.MessageDigest
import java.security.PublicKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.interfaces.RSAPublicKey
import java.security.spec.ECParameterSpec

internal const val PASSED = "passed"
internal const val FAILED = "failed"
internal const val NOT_SUPPORTED = "not supported"

// Android's providers lack brainpool curves and plain ECDSA.
private val BC = Util.getBouncyCastleProvider()

private inline fun check(passes: () -> Boolean) = try {
  if (passes()) PASSED else FAILED
} catch (e: Exception) {
  FAILED
}

/** Passive Authentication: every data group read has its hash in the SOD, and the SOD's signature verifies. */
internal fun passiveAuthentication(sod: ByteArray, sodFile: SODFile?, dataGroups: Map<Int, ByteArray>) = check {
  val hashes = sodFile!!.dataGroupHashes
  val digest = MessageDigest.getInstance(sodFile.digestAlgorithm, BC)
  dataGroups.all { (n, bytes) -> MessageDigest.isEqual(hashes[n], digest.digest(bytes)) } &&
    verifySignedData(TLVInputStream(sod.inputStream()).run { readTag(); readLength(); readValue() })
}

/**
 * PACE-CAM (ICAO 9303-11): EF.CardSecurity verifies, and the chip's mapping public key is CA_IC · PK_IC, with PK_IC a
 * Chip Authentication public key in EF.CardSecurity and CA_IC the Chip Authentication data PACE decrypted.
 */
internal fun chipAuthenticationMapping(result: PACECAMResult, cardSecurity: ByteArray?) = check {
  val mapping = result.mappingResult as PACEGMMappingResult
  val params = mapping.staticParameters as ECParameterSpec
  val piccMappingKey = (mapping.piccMappingPublicKey as ECPublicKey).w
  val ca = BigInteger(1, result.chipAuthenticationData!!)
  verifySignedData(cardSecurity!!) && CardSecurityFile(cardSecurity.inputStream()).securityInfos.filterIsInstance<ChipAuthenticationPublicKeyInfo>().any {
    Util.multiply(ca, (it.subjectPublicKey as ECPublicKey).w, params) == piccMappingKey
  }
}

/**
 * The CMS signature of a ContentInfo with SignedData, checked with a certificate it carries (no chain to a CSCA). With
 * signed attributes, their messageDigest must be the digest of the content, and the signature is over their DER SET.
 */
internal fun verifySignedData(contentInfo: ByteArray): Boolean {
  val signedData = SignedDataUtil.readSignedData(contentInfo.inputStream())
  val signer = SignedDataUtil.getSignerInfo(signedData)
  val content = (signedData.encapContentInfo.content as ASN1OctetString).octets
  val digest = SignedDataUtil.lookupMnemonicByOID(signer.digestAlgorithm.algorithm.id)
  val attributes = signer.authenticatedAttributes
  val signed = if (attributes == null) {
    listOf(content)
  } else {
    val messageDigest = attributes.map { Attribute.getInstance(it) }.single { it.attrType == CMSAttributes.messageDigest }.attrValues.single()
    if (!MessageDigest.isEqual((messageDigest as ASN1OctetString).octets, MessageDigest.getInstance(digest, BC).digest(content))) return false
    // Some issuers sign the attributes in the order they encode them, which DER would sort.
    listOf(attributes.getEncoded(ASN1Encoding.DER), attributes.getEncoded(ASN1Encoding.DL))
  }
  val signature = signature(signedData, digest)
  return SignedDataUtil.getCertificates(signedData).any { certificate ->
    signed.any {
      signature.initVerify(certificate.publicKey)
      signature.update(it)
      signature.verify(signer.encryptedDigest.octets)
    }
  }
}

/** The SignerInfo's signature algorithm; rsaEncryption and id-ecPublicKey take the hash from its digest algorithm. */
private fun signature(signedData: SignedData, digest: String): Signature {
  val oid = SignedDataUtil.getSignerInfo(signedData).digestEncryptionAlgorithm.algorithm.id
  val hash = digest.replace("-", "")
  val name = when (oid) {
    SignedDataUtil.PKCS1_RSA_OID -> "${hash}withRSA"
    SecurityInfo.ID_EC_PUBLIC_KEY -> "${hash}withECDSA"
    else -> oid
  }
  return Signature.getInstance(name, BC).apply {
    // Bouncy Castle defaults to RFC 4055's parameters when they are absent.
    if (oid == SignedDataUtil.PKCS1_RSASSA_PSS_OID) SignedDataUtil.getDigestEncryptionAlgorithmParams(signedData)?.let { setParameter(it) }
  }
}

// ISO/IEC 10118 hash identifiers, in the ISO/IEC 9796-2 trailer before 0xCC.
private val TRAILER_HASHES = mapOf(0x31 to "RIPEMD160", 0x33 to "SHA-1", 0x34 to "SHA-256", 0x35 to "SHA-512", 0x36 to "SHA-384", 0x38 to "SHA-224")

/**
 * The signature algorithm of DG14's ActiveAuthenticationInfo. JMRTD drops the infos that name an X9.62 algorithm, which
 * many documents do, so this reads it from the DER.
 */
internal fun activeAuthenticationAlgorithm(dg14: ByteArray): String? = runCatching {
  val securityInfos = ASN1Set.getInstance(TLVInputStream(dg14.inputStream()).run { readTag(); readLength(); readValue() })
  securityInfos.map { ASN1Sequence.getInstance(it) }.firstOrNull { it.getObjectAt(0) == ASN1ObjectIdentifier(SecurityInfo.ID_AA) && it.size() > 2 }
    ?.let { ASN1ObjectIdentifier.getInstance(it.getObjectAt(2)).id }
}.getOrNull()

/**
 * Active Authentication: for RSA, ISO/IEC 9796-2 scheme 1 with message recovery, the recovered digest being that of
 * M1 ‖ challenge; for ECDSA, a signature of the challenge with DG14's ActiveAuthenticationInfo algorithm, else SHA-256.
 */
internal fun activeAuthentication(key: PublicKey?, ecdsaAlgorithm: String?, challenge: ByteArray, response: ByteArray) = check {
  if (key is RSAPublicKey) {
    val n = key.modulus
    var j = BigInteger(1, response).modPow(key.publicExponent, n)
    // The representative ends with nibble C; a signer may have returned n - J instead of J.
    if (j.toInt() and 0xF != 0xC) j = n - j
    val f = Util.i2os(j, (n.bitLength() + 7) / 8)
    val trailer = if (f.last() == 0xBC.toByte()) 1 else 2
    val digest = MessageDigest.getInstance(if (trailer == 1) "SHA-1" else TRAILER_HASHES.getValue(f[f.size - 2].toInt() and 0xFF), BC)
    val recovered = f.copyOfRange(f.size - trailer - digest.digestLength, f.size - trailer)
    digest.update(Util.recoverMessage(digest.digestLength, f))
    MessageDigest.isEqual(digest.digest(challenge), recovered)
  } else {
    val algorithm = ecdsaAlgorithm ?: "SHA256withPLAIN-ECDSA"
    fun verifies(signature: () -> ByteArray) = runCatching {
      Signature.getInstance(algorithm, BC).run {
        initVerify(key)
        update(challenge)
        verify(signature())
      }
    }.getOrDefault(false)
    // ICAO prescribes a plain r ‖ s, but many ActiveAuthenticationInfos name an X9.62 algorithm, which takes DER.
    verifies { response } || verifies {
      val half = response.size / 2
      DERSequence(arrayOf(ASN1Integer(BigInteger(1, response.copyOf(half))), ASN1Integer(BigInteger(1, response.copyOfRange(half, response.size))))).encoded
    }
  }
}
