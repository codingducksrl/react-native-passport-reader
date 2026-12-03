//
//  DataGroupParsingTests.swift
//  
//
//  Created by Andy Qua on 15/06/2019.
//

import Foundation
import XCTest
import OpenSSL

@testable import NFCPassportReader


final class DataGroupParsingTests: XCTestCase {
    func testDatagroup15Parsing() {
        
        // This is a cut down version of the DG7 record. It contains everything up to the end of the image header - no actuall image data as its way too big to include here
        // I've also adjusted the record lengths accordingly
        
        let dg15Val = hexRepToBin("6F820137308201333081EC06072A8648CE3D02013081E0020101302C06072A8648CE3D0101022100A9FB57DBA1EEA9BC3E660A909D838D726E3BF623D52620282013481D1F6E5377304404207D5A0975FC2C3057EEF67530417AFFE7FB8055C126DC5C6CE94A4B44F330B5D9042026DC5C6CE94A4B44F330B5D9BBD77CBF958416295CF7E1CE6BCCDC18FF8C07B60441048BD2AEB9CB7E57CB2C4B482FFC81B7AFB9DE27E1E3BD23C23A4453BD9ACE3262547EF835C3DAC4FD97F8461A14611DC9C27745132DED8E545C1D54C72F046997022100A9FB57DBA1EEA9BC3E660A909D838D718C397AA3B561A6F7901E0E82974856A7020101034200049BD24313046EB43CC4652B6FC1AA00E76B5405F4E7016521E95BE53B9C5BAE5A1410F12CF3AE23F886EFCEDE89F7C63AD9CA9E5C6C05DE902DB70F2EB2341F9D")
        let dgp = DataGroupParser()
        
        XCTAssertNoThrow(try dgp.parseDG(data: dg15Val)) { dg in
            XCTAssertNotNil(dg)
            XCTAssertTrue( dg is DataGroup15 )

            let dg15 = dg as? DataGroup15
            XCTAssertTrue( dg15?.ecdsaPublicKey != nil || dg15?.rsaPublicKey != nil )
        }
    }


    func testCOMDatagroupParsing() {
        let com = hexRepToBin("601A5F0104303130375F36063034303030305C08617563676B6C6E6F")
        let dgp = DataGroupParser()
        XCTAssertNoThrow(try dgp.parseDG(data: com)) { dg in
            XCTAssertNotNil(dg)
            XCTAssertTrue( dg is COM )
            guard let com = dg as? COM else { XCTFail(); return }
            
            // Version should be 0x30313037 or [0x30, 0x31, 0x30, 0x37]
            XCTAssertEqual( com.version, "1.7")
            
            // Unicode version should be 0x303430303030 or [0x30, 0x34, 0x30, 0x30, 0x30, 0x30]
            XCTAssertEqual( com.unicodeVersion, "4.0.0")
            
            // Datagroups present are COM, DG1, DG2, DG3, DG7, DG11, DG12, DG14, DG15
            XCTAssertEqual( com.dataGroupsPresent,["DG1", "DG2", "DG3", "DG7", "DG11", "DG12", "DG14", "DG15"])

        }
    }

    func testItShouldThrowAnErrorWhenActualTagDoesNotMatchExpectedTag() throws {
        let sut = try DataGroup([1, 2])
        let expected = 1
        let actual = 2

        XCTAssertThrowsError(try sut.verifyTag(actual, equals: expected)) { error in
            XCTAssertEqual("InvalidResponse in Unknown. Expected: 01 Actual: 02", error.localizedDescription)
        }
    }

    func testItShouldNotThrowAnErrorWhenActualTagMatchesExpectedTag() throws {
        let sut = try DataGroup([1, 2])
        let expected = 1
        let actual = 1

        XCTAssertNoThrow(try sut.verifyTag(actual, equals: expected))
    }

    func testItShouldThrowAnErrorWhenActualTagIsNotAnExpectedTag() throws {
        let sut = try DataGroup([1, 2])
        let expected = [1, 3]
        let actual = 2

        XCTAssertThrowsError(try sut.verifyTag(actual, oneOf: expected)) { error in
            XCTAssertEqual("InvalidResponse in Unknown. Expected: 01 Actual: 02", error.localizedDescription)
        }
    }

    func testItShouldNotThrowAnErrorWhenActualTagIsAnExpectedTag() throws {
        let sut = try DataGroup([1, 2])
        let expected = [1, 3]
        let actual = 3

        XCTAssertNoThrow(try sut.verifyTag(actual, oneOf: expected))
    }

    static var allTests = [
        ("testCOMDatagroupParsing", testCOMDatagroupParsing),
    ]
    
}
