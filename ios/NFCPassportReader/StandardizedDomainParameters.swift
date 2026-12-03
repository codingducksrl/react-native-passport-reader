//
//  StandardizedDomainParameters.swift
//  NFCPassportReader
//
//  Public keys whose SubjectPublicKeyInfo names standardized domain parameters (ICAO Doc 9303 Part 11, 9.5.1:
//  id-StandardizedDomainParameters and the parameter id), which OpenSSL can't parse.
//

import Foundation
import OpenSSL

@available(iOS 13, macOS 10.15, *)
enum StandardizedDomainParameters {
    private static let oid: [UInt8] = [0x04, 0x00, 0x7F, 0x00, 0x07, 0x01, 0x02]

    /// The EC public key in `spki`, an EVP_PKEY the caller frees, or nil if `spki` isn't such a key.
    static func ecPublicKey(_ spki: [UInt8]) -> OpaquePointer? {
        guard let outer = element(spki, 0, tag: 0x30),
              let algorithm = element(spki, outer.lowerBound, tag: 0x30),
              let algorithmId = element(spki, algorithm.lowerBound, tag: 0x06), Array(spki[algorithmId]) == oid,
              let parameterId = element(spki, algorithmId.upperBound, tag: 0x02), parameterId.count == 1,
              let bits = element(spki, algorithm.upperBound, tag: 0x03), bits.count > 1,
              let nid = try? PACEInfo.getParameterSpec(stdDomainParam: Int(spki[parameterId.lowerBound])), nid > 2,
              let ecKey = EC_KEY_new_by_curve_name(nid) else { return nil }
        defer { EC_KEY_free(ecKey) }
        let point = [UInt8](spki[(bits.lowerBound + 1)...].prefix(bits.count - 1))
        guard let group = EC_KEY_get0_group(ecKey), let ecPoint = EC_POINT_new(group) else { return nil }
        defer { EC_POINT_free(ecPoint) }
        guard EC_POINT_oct2point(group, ecPoint, point, point.count, nil) == 1, EC_KEY_set_public_key(ecKey, ecPoint) == 1,
              let key = EVP_PKEY_new() else { return nil }
        guard EVP_PKEY_set1_EC_KEY(key, ecKey) == 1 else {
            EVP_PKEY_free(key)
            return nil
        }
        return key
    }

    /// The value range of the DER element at `index` if it has `tag`.
    private static func element(_ bytes: [UInt8], _ index: Int, tag: UInt8) -> Range<Int>? {
        guard index + 3 < bytes.count, bytes[index] == tag,
              let (length, size) = try? asn1Length(bytes[(index + 1)...]), index + 1 + size + length <= bytes.count else { return nil }
        return (index + 1 + size) ..< (index + 1 + size + length)
    }
}
