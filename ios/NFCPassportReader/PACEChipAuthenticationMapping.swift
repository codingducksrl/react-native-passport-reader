//
//  PACEChipAuthenticationMapping.swift
//  NFCPassportReader
//
//  PACE Chip Authentication Mapping (ICAO Doc 9303 Part 11, 4.4.3.5): verifies the chip's static key.
//

import Foundation
import OpenSSL

@available(iOS 15, *)
extension PACEHandler {
    /// Whether the chip proved it holds the private key of [chipPublicKey], the ChipAuthenticationPublicKeyInfo key of a
    /// verified EF.CardSecurity. False when PACE didn't use Chip Authentication Mapping.
    func verifyChipAuthenticationMapping( chipPublicKey: OpaquePointer ) -> Bool {
        guard let encrypted = encryptedChipAuthenticationData else { return false }
        return Self.verifyChipAuthenticationMapping(encrypted: encrypted, ksEnc: ksEnc, mappingPublicKey: piccMappingPublicKey, chipPublicKey: chipPublicKey)
    }

    /// Decrypts CA_IC (AES-CBC with KS_Enc, IV = E(KS_Enc, -1)) and checks PK_MAP,IC = CA_IC * PK_IC.
    static func verifyChipAuthenticationMapping( encrypted: [UInt8], ksEnc: [UInt8], mappingPublicKey: [UInt8], chipPublicKey: OpaquePointer ) -> Bool {
        guard !encrypted.isEmpty, encrypted.count % 16 == 0 else { return false }
        let iv = AESECBEncrypt(key: ksEnc, message: [UInt8](repeating: 0xFF, count: 16))
        let caIC = unpad(AESDecrypt(key: ksEnc, message: encrypted, iv: iv))
        guard let ecKey = EVP_PKEY_get1_EC_KEY(chipPublicKey) else { return false }
        defer { EC_KEY_free(ecKey) }
        guard let group = EC_KEY_get0_group(ecKey), let publicPoint = EC_KEY_get0_public_key(ecKey),
              let ctx = BN_CTX_new(), let product = EC_POINT_new(group) else { return false }
        defer { BN_CTX_free(ctx); EC_POINT_free(product) }
        let scalar = BN_bin2bn(caIC, Int32(caIC.count), nil)
        defer { BN_clear_free(scalar) }
        guard EC_POINT_mul(group, product, nil, publicPoint, scalar, ctx) == 1 else { return false }
        var encoded = [UInt8](repeating: 0, count: 1 + 2 * Int((EC_GROUP_get_degree(group) + 7) / 8))
        let length = EC_POINT_point2oct(group, product, POINT_CONVERSION_UNCOMPRESSED, &encoded, encoded.count, ctx)
        return length == encoded.count && encoded == mappingPublicKey
    }
}
