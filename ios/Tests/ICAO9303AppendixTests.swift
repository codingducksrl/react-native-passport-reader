//
//  ICAO9303AppendixTests.swift
//  NFCPassportReaderTests
//
//  DH Integrated Mapping and Chip Authentication Mapping against ICAO Doc 9303 Part 11 Appendices H.2 and I.1.
//

import CryptoTokenKit
import OpenSSL
import XCTest

@testable import NFCPassportReader

final class ICAO9303AppendixTests: XCTestCase {

    func testDHIntegratedMapping() throws {
        let params = try XCTUnwrap(DH_get_1024_160())
        defer { DH_free(params) }
        XCTAssertEqual(binToHexRep(Self.bytes(Self.pqg(params).p, 128)), ICAO9303AppendixH2.p)
        let mapped = try PACEIntegratedMapping.mapDH(
            s: hexRepToBin(ICAO9303AppendixH2.s), t: hexRepToBin(ICAO9303AppendixH2.t), params: params, cipherAlg: "AES", keyLength: 128)
        defer { EVP_PKEY_free(mapped) }
        let dh = try XCTUnwrap(EVP_PKEY_get1_DH(mapped))
        defer { DH_free(dh) }
        let (p, q, g) = Self.pqg(dh)
        XCTAssertEqual(binToHexRep(Self.bytes(g, 128)), ICAO9303AppendixH2.gMapped)
        XCTAssertEqual(binToHexRep(Self.bytes(p, 128)), ICAO9303AppendixH2.p)
        XCTAssertEqual(binToHexRep(Self.bytes(q, 20)), ICAO9303AppendixH2.q)
    }

    func testChipAuthenticationMapping() throws {
        let response = hexRepToBin(ICAO9303AppendixI1.mutualAuthenticationResponse).dropLast(2)
        let records = try XCTUnwrap(TKBERTLVRecord.sequenceOfRecords(from: Data(try unwrapDO(tag: 0x7C, wrappedData: Array(response)))))
        XCTAssertEqual(records.map(\.tag), [0x86, 0x8A])
        let encrypted = [UInt8](records[1].value)
        XCTAssertEqual(binToHexRep(encrypted), ICAO9303AppendixI1.encryptedCAData)

        let info = hexRepToBin(ICAO9303AppendixI1.CAPublicKeyInfo)
        let securityInfos = try CardAccess([0x31] + toAsn1Length(info.count) + info).securityInfos
        let keyInfo = try XCTUnwrap(securityInfos.first as? ChipAuthenticationPublicKeyInfo)
        XCTAssertEqual(keyInfo.keyId, 13)
        let ksEnc = hexRepToBin(ICAO9303AppendixI1.KSEnc)
        let mapping = [0x04] + hexRepToBin(ICAO9303AppendixI1.PKMAP_IC)
        XCTAssertTrue(PACEHandler.verifyChipAuthenticationMapping(encrypted: encrypted, ksEnc: ksEnc, mappingPublicKey: mapping, chipPublicKey: keyInfo.pubKey))
        var wrong = mapping
        wrong[10] ^= 1
        XCTAssertFalse(PACEHandler.verifyChipAuthenticationMapping(encrypted: encrypted, ksEnc: ksEnc, mappingPublicKey: wrong, chipPublicKey: keyInfo.pubKey))
        XCTAssertFalse(PACEHandler.verifyChipAuthenticationMapping(encrypted: encrypted, ksEnc: hexRepToBin(ICAO9303AppendixI1.KSMAC), mappingPublicKey: mapping, chipPublicKey: keyInfo.pubKey))
    }

    private static func pqg(_ dh: OpaquePointer) -> (p: OpaquePointer?, q: OpaquePointer?, g: OpaquePointer?) {
        var p: OpaquePointer?, q: OpaquePointer?, g: OpaquePointer?
        DH_get0_pqg(dh, &p, &q, &g)
        return (p, q, g)
    }

    private static func bytes(_ bn: OpaquePointer?, _ length: Int) -> [UInt8] {
        var out = [UInt8](repeating: 0, count: length)
        _ = BN_bn2binpad(bn, &out, Int32(length))
        return out
    }
}
