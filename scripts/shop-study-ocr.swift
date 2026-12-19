import Foundation
import Vision

struct Line: Encodable {
    let text: String
    let x: Double, y: Double, w: Double, h: Double, p: Float
}

let encoder = JSONEncoder()
for file in CommandLine.arguments.dropFirst() {
    autoreleasepool {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        request.usesLanguageCorrection = false
        request.preferBackgroundProcessing = true
        let handler = VNImageRequestHandler(url: URL(fileURLWithPath: file), options: [:])
        do {
            try handler.perform([request])
            let lines = (request.results ?? []).compactMap { observation -> Line? in
                guard let first = observation.topCandidates(1).first else { return nil }
                let b = observation.boundingBox
                return Line(text:first.string, x:b.minX, y:1-b.maxY, w:b.width, h:b.height, p:first.confidence)
            }
            FileHandle.standardOutput.write(try encoder.encode(lines))
            FileHandle.standardOutput.write(Data([10]))
        } catch {
            FileHandle.standardOutput.write(Data("null\n".utf8))
        }
    }
}
