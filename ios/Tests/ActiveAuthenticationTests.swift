//
//  ActiveAuthenticationTests.swift
//  NFCPassportReaderTests
//
//  ECDSA Active Authentication: a plain r || s signature, with the hash named by DG14's ActiveAuthenticationInfo.
//

import OpenSSL
import XCTest

@testable import NFCPassportReader

final class ActiveAuthenticationTests: XCTestCase {

    func testECDSAWithX962AlgorithmAndPlainSignature() throws {
        let ecKey = try XCTUnwrap(EC_KEY_new_by_curve_name(NID_X9_62_prime256v1))
        defer { EC_KEY_free(ecKey) }
        XCTAssertEqual(EC_KEY_generate_key(ecKey), 1)
        let key = try XCTUnwrap(EVP_PKEY_new())
        defer { EVP_PKEY_free(key) }
        XCTAssertEqual(EVP_PKEY_set1_EC_KEY(key, ecKey), 1)

        var spki = [UInt8](repeating: 0, count: Int(i2d_PUBKEY(key, nil)))
        spki.withUnsafeMutableBufferPointer { buffer in
            var pointer = buffer.baseAddress
            _ = i2d_PUBKEY(key, &pointer)
        }
        let dg15 = try DataGroup15([0x6F] + toAsn1Length(spki.count) + spki)
        // ActiveAuthenticationInfo: id-AA, version 1, ecdsa-with-SHA384 (1.2.840.10045.4.3.3)
        let aaInfo = hexRepToBin("3015060667810801010502010106082A8648CE3D040303")
        let dg14 = try DataGroup14([0x6E] + toAsn1Length(aaInfo.count + 2) + [0x31] + toAsn1Length(aaInfo.count) + aaInfo)

        let challenge = hexRepToBin("0102030405060708")
        let signature = try Self.plainSignature(key: key, data: challenge, digest: EVP_sha384())
        XCTAssertTrue(OpenSSLUtils.verifyActiveAuthentication(challenge: challenge, signature: signature, dg15: dg15, dg14: dg14))
        XCTAssertFalse(OpenSSLUtils.verifyActiveAuthentication(challenge: hexRepToBin("0102030405060709"), signature: signature, dg15: dg15, dg14: dg14))
        // Without the ActiveAuthenticationInfo the hash is SHA-256, so a SHA-384 signature doesn't verify.
        XCTAssertFalse(OpenSSLUtils.verifyActiveAuthentication(challenge: challenge, signature: signature, dg15: dg15, dg14: nil))
    }

    private static func plainSignature(key: OpaquePointer, data: [UInt8], digest: OpaquePointer?) throws -> [UInt8] {
        let ctx = try XCTUnwrap(EVP_MD_CTX_new())
        defer { EVP_MD_CTX_free(ctx) }
        XCTAssertEqual(EVP_DigestSignInit(ctx, nil, digest, nil, key), 1)
        var length = 0
        XCTAssertEqual(EVP_DigestSign(ctx, nil, &length, data, data.count), 1)
        var der = [UInt8](repeating: 0, count: length)
        XCTAssertEqual(EVP_DigestSign(ctx, &der, &length, data, data.count), 1)
        let ecdsa = try XCTUnwrap(der.withUnsafeBufferPointer { buffer in
            var pointer = buffer.baseAddress
            return d2i_ECDSA_SIG(nil, &pointer, length)
        })
        defer { ECDSA_SIG_free(ecdsa) }
        var r = [UInt8](repeating: 0, count: 32), s = [UInt8](repeating: 0, count: 32)
        _ = BN_bn2binpad(ECDSA_SIG_get0_r(ecdsa), &r, 32)
        _ = BN_bn2binpad(ECDSA_SIG_get0_s(ecdsa), &s, 32)
        return r + s
    }
}
