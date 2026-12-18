import AVFoundation
import Foundation
import Speech

/// Streams microphone audio through Apple's on-device recogniser. Nothing is uploaded.
actor Listener {
    static let shared = Listener()

    /// One recogniser per instruction. Reusing one across a finalize loses words on macOS 27.
    private final class Pass: @unchecked Sendable {
        let analyzer: SpeechAnalyzer
        let input: AsyncStream<AnalyzerInput>.Continuation
        var results: Task<Void, Never>?
        var finalText = "", liveText = ""
        init(_ a: SpeechAnalyzer, _ i: AsyncStream<AnalyzerInput>.Continuation) { analyzer = a; input = i }
    }
    /// Sends microphone audio to whichever pass is current. The audio thread uses it.
    private final class Outlet: @unchecked Sendable {
        private let lock = NSLock()
        private var target: AsyncStream<AnalyzerInput>.Continuation?
        func point(to t: AsyncStream<AnalyzerInput>.Continuation?) { lock.lock(); target = t; lock.unlock() }
        func yield(_ i: AnalyzerInput) { lock.lock(); let t = target; lock.unlock(); t?.yield(i) }
    }

    /// Used only on the audio thread. Follows the device if its format changes.
    private final class ConverterBox: @unchecked Sendable {
        private var conv: AVAudioConverter?
        func converter(from: AVAudioFormat, to: AVAudioFormat) -> AVAudioConverter? {
            if conv?.inputFormat != from { conv = AVAudioConverter(from: from, to: to); conv?.primeMethod = .none }
            return conv
        }
    }

    private let outlet = Outlet()
    private var engine: AVAudioEngine?
    private var pass: Pass?
    private var locale = Locale(identifier: "en-US")
    private var format: AVAudioFormat?
    private var deviceChange: NSObjectProtocol?
    private var generation = 0
    private var ready: Set<String> = []

    func locales() async -> JSON {
        let all = await SpeechTranscriber.supportedLocales.map { $0.identifier(.bcp47) }.sorted()
        return ["locales": all, "current": Locale.current.identifier(.bcp47)]
    }

    private func resolve(_ id: String) async -> Locale {
        let wanted = id == "system" ? Locale.current : Locale(identifier: id)
        if let l = await SpeechTranscriber.supportedLocale(equivalentTo: wanted) { return l }
        return Locale(identifier: "en-US")
    }

    private func makeTranscriber(_ l: Locale) -> SpeechTranscriber {
        SpeechTranscriber(locale: l, transcriptionOptions: [],
                          reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
    }

    /// Downloads the language model once, so that the first real use is fast.
    func prepare(locale: String) async throws -> JSON {
        guard SpeechTranscriber.isAvailable else { throw HelperError("On-device speech recognition is not available on this Mac.") }
        let l = await resolve(locale)
        let id = l.identifier(.bcp47)
        if !ready.contains(id) {
            if let req = try await AssetInventory.assetInstallationRequest(supporting: [makeTranscriber(l)]) {
                Out.event("speech.downloading", ["locale": id])
                try await req.downloadAndInstall()
            }
            ready.insert(id)
            Out.event("speech.ready", ["locale": id])
        }
        return ["locale": id]
    }

    func start(locale: String, file: String?) async throws {
        await cancel()
        generation += 1
        let gen = generation
        _ = try await prepare(locale: locale)
        if file == nil {
            guard await AVCaptureDevice.requestAccess(for: .audio) else {
                throw HelperError("Microphone access is off. Turn it on in System Settings, Privacy & Security, Microphone.")
            }
        }
        guard gen == generation else { return }
        self.locale = await resolve(locale)
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [makeTranscriber(self.locale)]) else {
            throw HelperError("No audio format is available for speech recognition.")
        }
        guard gen == generation else { return }
        self.format = format
        do {
            let first = try await makePass()
            guard gen == generation else { await first.analyzer.cancelAndFinishNow(); return }
            pass = first
            outlet.point(to: first.input)
            if let file { feed(file: file, to: format, gen: gen) } else {
                do { try startMic(to: format) } catch {
                    // The audio device can need a moment after another app has used it.
                    try? await Task.sleep(for: .milliseconds(500))
                    guard gen == generation else { return }
                    try startMic(to: format)
                }
            }
        } catch {
            await cancel()
            throw error
        }
        Out.event("speech.listening")
    }

    private func makePass() async throws -> Pass {
        let transcriber = makeTranscriber(locale)
        let analyzer = SpeechAnalyzer(modules: [transcriber],
                                      options: .init(priority: .userInitiated, modelRetention: .processLifetime))
        let (stream, cont) = AsyncStream<AnalyzerInput>.makeStream()
        let p = Pass(analyzer, cont)
        p.results = Task { [weak self] in
            do {
                for try await r in transcriber.results { await self?.received(String(r.text.characters), isFinal: r.isFinal, p) }
            } catch is CancellationError {
            } catch { await self?.failed(error, p) }
        }
        try await analyzer.start(inputSequence: stream)
        return p
    }

    private func received(_ text: String, isFinal: Bool, _ p: Pass) {
        if isFinal { p.finalText += text; p.liveText = "" } else { p.liveText = text }
        if p === pass { Out.event("transcript", ["final": p.finalText, "live": p.liveText]) }
    }
    private func failed(_ error: Error, _ p: Pass) {
        if p === pass { Out.event("speech.error", ["message": error.localizedDescription]) }
    }

    private func startMic(to format: AVAudioFormat) throws {
        let engine = AVAudioEngine()
        let node = engine.inputNode
        guard node.inputFormat(forBus: 0).sampleRate > 0 else { throw HelperError("No microphone was found.") }
        // Take whatever format the device delivers. Naming one raises an exception
        // if another app has just changed the sample rate.
        let box = ConverterBox()
        var startError: Error?
        let raised = HarkCatch {
            node.installTap(onBus: 0, bufferSize: 1024, format: nil) { [outlet] buf, _ in
                Out.event("level", ["value": Listener.level(buf)])
                if let conv = box.converter(from: buf.format, to: format), let out = Listener.convert(buf, conv, format) {
                    outlet.yield(AnalyzerInput(buffer: out))
                }
            }
            engine.prepare()
            do { try engine.start() } catch { startError = error }
        }
        if let reason = raised ?? startError?.localizedDescription {
            _ = HarkCatch { node.removeTap(onBus: 0); engine.stop() }
            throw HelperError("The microphone could not start: \(reason)")
        }
        self.engine = engine
        if let deviceChange { NotificationCenter.default.removeObserver(deviceChange) }
        let gen = generation
        deviceChange = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
            Task { await self?.restartMic(gen: gen) }
        }
    }

    /// Test path: plays an audio file through the recogniser at real-time speed.
    private func feed(file: String, to format: AVAudioFormat, gen: Int) {
        Task.detached { [outlet] in
            do {
                let f = try AVAudioFile(forReading: URL(fileURLWithPath: file))
                guard let conv = AVAudioConverter(from: f.processingFormat, to: format) else { return }
                conv.primeMethod = .none
                let n = AVAudioFrameCount(f.processingFormat.sampleRate / 20)
                while f.framePosition < f.length {
                    guard let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: n) else { return }
                    try f.read(into: b, frameCount: n)
                    if b.frameLength == 0 { break }
                    Out.event("level", ["value": Listener.level(b)])
                    if let o = Listener.convert(b, conv, format) { outlet.yield(AnalyzerInput(buffer: o)) }
                    try await Task.sleep(for: .milliseconds(50))
                }
                Out.event("file.end")
            } catch { Out.event("speech.error", ["message": error.localizedDescription]) }
        }
    }

    private static func convert(_ b: AVAudioPCMBuffer, _ c: AVAudioConverter, _ f: AVAudioFormat) -> AVAudioPCMBuffer? {
        let cap = AVAudioFrameCount((Double(b.frameLength) * f.sampleRate / b.format.sampleRate).rounded(.up)) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: f, frameCapacity: cap) else { return nil }
        var used = false
        var err: NSError?
        c.convert(to: out, error: &err) { _, status in
            if used { status.pointee = .noDataNow; return nil }
            used = true; status.pointee = .haveData; return b
        }
        return err == nil && out.frameLength > 0 ? out : nil
    }

    private static func level(_ b: AVAudioPCMBuffer) -> Double {
        guard let d = b.floatChannelData?[0], b.frameLength > 0 else { return 0 }
        var s: Float = 0
        for i in 0..<Int(b.frameLength) { s += d[i] * d[i] }
        let db = 20 * log10(max(sqrt(s / Float(b.frameLength)), 1e-6))
        return Double(min(max((db + 55) / 45, 0), 1))
    }

    /// Ends the current instruction but keeps the microphone running.
    /// Audio after the cut goes straight to a new pass, so no words are lost.
    func cut() async throws -> JSON {
        let gen = generation
        guard let old = pass else { return ["text": ""] }
        let next = try await makePass()
        guard gen == generation, old === pass else { await next.analyzer.cancelAndFinishNow(); return ["text": ""] }
        pass = next
        outlet.point(to: next.input)
        old.input.finish()
        try? await old.analyzer.finalizeAndFinishThroughEndOfInput()
        await old.results?.value
        return ["text": gen == generation ? (old.finalText + old.liveText).trimmingCharacters(in: .whitespacesAndNewlines) : ""]
    }

    /// Plugging in headphones stops the audio engine, so start it again on the new device.
    private func restartMic(gen: Int) async {
        guard gen == generation, let format, pass != nil else { return }
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
        try? await Task.sleep(for: .milliseconds(300))
        guard gen == generation, engine == nil else { return }
        do { try startMic(to: format) }
        catch { Out.event("speech.error", ["message": error.localizedDescription]) }
    }

    func cancel() async {
        generation += 1
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
        if let deviceChange { NotificationCenter.default.removeObserver(deviceChange) }
        deviceChange = nil
        outlet.point(to: nil)
        let old = pass
        pass = nil
        old?.input.finish()
        old?.results?.cancel()
        await old?.analyzer.cancelAndFinishNow()
    }
}
