import LottiesWakeSpikeCore
import SwiftUI
import UIKit

/// The guided test v2 on the prototype screen (docs/IPHONE-WAKE-TEST.md "Teste guiado v2"): the notice and the start
/// button; while it runs, the phrase to say, what the phone is doing and the last result, and End; afterwards the
/// summary, whether the clips were shared, the review, "Share the audio" and "Delete the audio and the test". Plain
/// system controls, like the rest of the screen.
struct GuidedV2Section: View {
    @ObservedObject var controller: WakeSpikeController
    @ObservedObject var runner: GuidedV2Runner

    var body: some View {
        Section(header: Text(SpikeText.t("Guided test v2", "Teste guiado v2"))) {
            if runner.isRunning {
                running
            } else {
                Text(SpikeText.t(
                    "Hands-free, about 7 minutes. The phone says each phrase (it never says the wake word: when it asks for the app's name, you say \"lotties\"), beeps, listens and goes on by itself. Block A with the screen open; then it asks you to lock the screen and keeps talking (block B); then to unlock it for block C (phrases that must not wake). This test ALWAYS keeps what was recognised (the text, the alternatives, each word's confidence and time) and RECORDS a short audio clip of each attempt. All of it stays on this iPhone, in this app, until you delete it (or remove the app); nothing is sent. The clips leave the phone only if you tap Share the audio; the report has no audio. Use only the test phrases; never say a baby's name. Starting deletes the previous guided test v2 and its audio.",
                    "Sem tocar na tela, uns 7 minutos. O celular fala cada frase (ele nunca diz a palavra: quando ele pedir o nome do app, você diz \"lótis\"), apita, ouve e segue sozinho. Bloco A com a tela aberta; depois ele pede para bloquear a tela e continua falando (bloco B); depois para desbloquear para o bloco C (frases que não devem ativar). Este teste SEMPRE guarda o que foi reconhecido (o texto, as alternativas, a confiança e o tempo de cada palavra) e GRAVA um áudio curto de cada tentativa. Tudo fica neste iPhone, neste app, até você apagar (ou remover o app); nada é enviado. Os áudios só saem do celular se você tocar em Compartilhar os áudios; o relatório não tem áudio. Use só as frases do teste; nunca diga o nome de um bebê. Começar apaga o teste guiado v2 anterior e seus áudios."))
                    .font(.footnote)
                Button(Self.startTitle(controller.languageCode), action: runner.start)
                    .disabled(controller.state == .loading || controller.guided != nil)
                if let test = runner.test {
                    Text(verbatim: Self.summary(test, runner.attempts)).font(.footnote.monospaced())
                    Text(verbatim: Self.audioStatus(test, runner.attempts)).font(.footnote)
                }
            }
            if runner.test != nil || !runner.attempts.isEmpty {
                NavigationLink(
                    destination: GuidedV2ReviewView(controller: controller, runner: runner, player: runner.player),
                    isActive: $runner.showReview
                ) {
                    Text(SpikeText.t("Review the attempts", "Revisar as tentativas") + " (\(runner.attempts.count))")
                }
            }
            if !runner.isRunning, runner.test != nil || !runner.attempts.isEmpty {
                Button(runner.preparingShare
                       ? SpikeText.t("Preparing the audio…", "Preparando os áudios…")
                       : SpikeText.t("Share the audio", "Compartilhar os áudios"),
                       action: runner.shareAudio)
                    .disabled(runner.preparingShare || !runner.attempts.contains { $0.clip != nil })
                if runner.shareFailed {
                    Text(SpikeText.t("Could not prepare the audio files.", "Não foi possível preparar os áudios."))
                        .font(.footnote)
                        .foregroundColor(.red)
                }
                Button(SpikeText.t("Delete the audio and the test", "Apagar os áudios e o teste"), role: .destructive,
                       action: runner.deleteAll)
            }
        }
    }

    @ViewBuilder
    private var running: some View {
        if let pause = Self.pauseInfo(runner.phase) {
            Text(verbatim: Self.pauseText(pause.pause)).font(.title3)
            if let until = pause.until {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(verbatim: String(
                        format: SpikeText.t("Goes on in %ld s", "Continua em %ld s"),
                        max(0, Int(until.timeIntervalSince(context.date).rounded(.up)))))
                        .font(.footnote.monospacedDigit())
                }
            }
        } else if let showing = runner.showing {
            Text(verbatim: Self.stepLine(showing))
                .font(.footnote)
                .foregroundColor(.secondary)
            Text(SpikeText.t("After the beep, say:", "Depois do bipe, diga:")).font(.footnote)
            Text(verbatim: "“\(showing.prompt.say)”").font(.title2)
            if let answer = showing.prompt.answer {
                Text(verbatim: Self.answerLine(answer, controller.languageCode)).font(.footnote)
            }
        }
        Text(verbatim: Self.phaseText(runner.phase)).font(.footnote)
        if let last = runner.attempts.last {
            Text(verbatim: SpikeText.t("Last: ", "Última: ") + GuidedV2ReviewView.understood(last))
                .font(.footnote.monospaced())
        }
        Button(SpikeText.t("End the guided test v2", "Encerrar o teste guiado v2"), role: .destructive,
               action: runner.end)
    }

    static func startTitle(_ language: String) -> String {
        SpikeText.t("Guided test v2", "Teste guiado v2") + " (" + GuidedTestSection.languageName(language) + ")"
    }

    static func stepLine(_ showing: GuidedV2Runner.Showing) -> String {
        var text = String(
            format: SpikeText.t("Phrase %ld of %ld", "Frase %ld de %ld"), showing.number, showing.total)
        text += " · " + SpikeText.t("block", "bloco") + " " + showing.prompt.block.rawValue
        if showing.attempt > 1 { text += " · " + SpikeText.t("once more", "mais uma vez") }
        return text
    }

    static func answerLine(_ answer: V2Answer, _ language: String) -> String {
        SpikeText.t("Then, after the question and the beep, answer: ", "Depois da pergunta e do bipe, responda: ")
            + answerWord(answer, language)
    }

    static func pauseInfo(_ phase: GuidedV2Runner.Phase) -> (pause: V2Pause, until: Date?)? {
        if case .pause(let pause, let until) = phase { return (pause: pause, until: until) }
        return nil
    }

    static func pauseText(_ pause: V2Pause) -> String {
        switch pause {
        case .lock: return SpikeText.t("Lock the screen now.", "Bloqueie a tela agora.")
        case .unlock: return SpikeText.t("Unlock the phone and look at the screen.", "Desbloqueie o celular e olhe a tela.")
        }
    }

    static func answerWord(_ answer: V2Answer, _ language: String) -> String {
        switch (answer, language == "en") {
        case (.yes, true): return "yes"
        case (.no, true): return "no"
        case (.yes, false): return "sim"
        case (.no, false): return "não"
        }
    }

    static func phaseText(_ phase: GuidedV2Runner.Phase) -> String {
        switch phase {
        case .idle: return ""
        case .starting: return SpikeText.t("Starting to listen…", "Começando a ouvir…")
        case .speaking, .cue, .question, .ending: return SpikeText.t("The phone is speaking", "O celular está falando")
        case .beep, .answerBeep: return SpikeText.t("Beep", "Bipe")
        case .listening: return SpikeText.t("Listening: say it now", "Ouvindo: diga agora")
        case .command: return SpikeText.t("Wake word heard: listening to the rest", "Palavra ouvida: ouvindo o resto")
        case .answering: return SpikeText.t("Listening for the answer", "Ouvindo a resposta")
        case .saving, .between: return SpikeText.t("Saved", "Salvo")
        case .pause(_, let until):
            return until == nil
                ? SpikeText.t("The phone is speaking", "O celular está falando")
                : SpikeText.t("Waiting", "Esperando")
        case .interrupted:
            return SpikeText.t(
                "Paused by the system: the test goes on when listening comes back.",
                "Pausado pelo sistema: o teste continua quando a escuta voltar.")
        }
    }

    static func summary(_ test: V2Test, _ attempts: [V2Attempt]) -> String {
        let summary = V2Summary(attempts)
        let end = test.end ?? ""
        let state: String
        switch end {
        case "": state = SpikeText.t("not ended", "não terminou")
        case "completed": state = SpikeText.t("completed", "completo")
        case "stopped": state = SpikeText.t("stopped", "interrompido")
        default: state = end
        }
        let counts = String(
            format: SpikeText.t(
                "%ld attempts, woke %ld of %ld, false wakes %ld of %ld, reviewed %ld",
                "%ld tentativas, ativou %ld de %ld, ativações falsas %ld de %ld, revisadas %ld"),
            summary.attempts, summary.woke, summary.shouldWake, summary.falseWakes, summary.negatives,
            summary.reviewed)
        let language = GuidedTestSection.languageName(test.language)
        return "\(language), \(state): \(counts)"
    }

    static func audioStatus(_ test: V2Test, _ attempts: [V2Attempt]) -> String {
        let clips = attempts.filter { $0.clip != nil }.count
        let shared = test.audioShared ? SpikeText.t("yes", "sim") : SpikeText.t("no", "não")
        var text = String(format: SpikeText.t("Audio clips on this iPhone: %ld", "Áudios neste iPhone: %ld"), clips)
        text += " · " + SpikeText.t("shared: ", "compartilhados: ") + shared
        return text
    }
}

/// The review: every attempt with what was asked, what the phone understood (and the yes/no answer), its clip, and the
/// tester's mark of what she really said, saved at once.
struct GuidedV2ReviewView: View {
    @ObservedObject var controller: WakeSpikeController
    @ObservedObject var runner: GuidedV2Runner
    @ObservedObject var player: ClipPlayer

    var body: some View {
        List {
            Section {
                Text(SpikeText.t(
                    "For each attempt, play the clip and mark what you really said. The marks are saved at once and go into the report; an attempt you do not mark is reported as not reviewed. Do not write names.",
                    "Para cada tentativa, toque o áudio e marque o que você falou de verdade. As marcas são salvas na hora e vão para o relatório; uma tentativa sem marca aparece como não revisada. Não escreva nomes."))
                    .font(.footnote)
                if controller.isListening {
                    Text(SpikeText.t("Stop listening to play the clips.", "Pare a escuta para ouvir os áudios."))
                        .font(.footnote)
                        .foregroundColor(.secondary)
                }
                if runner.attempts.isEmpty {
                    Text(SpikeText.t("No attempt saved yet.", "Nenhuma tentativa salva ainda.")).foregroundColor(.secondary)
                }
            }
            ForEach(runner.attempts, id: \.seq) { attempt in
                Section(header: Text(verbatim: Self.header(attempt))) {
                    Text(verbatim: "“\(attempt.asked)”")
                    Text(verbatim: Self.understood(attempt)).font(.footnote)
                    if let alternatives = Self.alternatives(attempt) {
                        Text(verbatim: alternatives).font(.caption).foregroundColor(.secondary)
                    }
                    if let answer = Self.answer(attempt) {
                        Text(verbatim: answer).font(.footnote)
                    }
                    if let clip = attempt.clip {
                        Button(Self.playTitle(clip, playing: player.playing == clip.file)) {
                            runner.play(attempt)
                        }
                        .buttonStyle(.bordered)
                        .disabled(controller.isListening)
                    } else {
                        Text(verbatim: Self.noClip(attempt))
                            .font(.footnote)
                            .foregroundColor(.secondary)
                    }
                    Picker(SpikeText.t("What I said", "O que eu falei"), selection: markBinding(attempt.seq)) {
                        Text(SpikeText.t("I said that", "Falei isso")).tag(V2Mark.asked)
                        Text(SpikeText.t("Something else", "Falei outra coisa")).tag(V2Mark.other)
                        Text(SpikeText.t("I said nothing", "Não falei")).tag(V2Mark.notSaid)
                    }
                    .pickerStyle(.segmented)
                    if attempt.review.mark == .other {
                        TextField(
                            SpikeText.t("What you really said (no names)", "O que você falou de verdade (sem nomes)"),
                            text: textBinding(attempt.seq))
                    }
                }
            }
        }
        .navigationTitle(SpikeText.t("Review", "Revisão"))
        .onDisappear { player.stop() }
    }

    private func markBinding(_ seq: Int) -> Binding<V2Mark> {
        Binding(
            get: { runner.attempts.first { $0.seq == seq }?.review.mark ?? .unreviewed },
            set: { runner.mark(seq, $0) })
    }

    private func textBinding(_ seq: Int) -> Binding<String> {
        Binding(
            get: { runner.attempts.first { $0.seq == seq }?.review.text ?? "" },
            set: { runner.setReviewText(seq, $0) })
    }

    static func playTitle(_ clip: V2Clip, playing: Bool) -> String {
        let action = playing ? SpikeText.t("Stop", "Parar") : SpikeText.t("Play", "Ouvir")
        let length = String(format: "%.1f s", Double(clip.ms) / 1000)
        return "\(action) (\(length))"
    }

    static func noClip(_ attempt: V2Attempt) -> String {
        var text = SpikeText.t("No audio", "Sem áudio")
        if let note = attempt.clipNote { text += " (\(note))" }
        return text
    }

    static func header(_ attempt: V2Attempt) -> String {
        let phrase = SpikeText.t("phrase", "frase")
        let block = SpikeText.t("block", "bloco")
        var text = "#\(attempt.seq) · \(phrase) \(attempt.number) · \(block) \(attempt.block.rawValue)"
        if attempt.attempt > 1 { text += " · " + SpikeText.t("once more", "mais uma vez") }
        if let locked = attempt.wake?.locked ?? attempt.lockedAtCue {
            text += " · " + (locked ? SpikeText.t("locked", "bloqueado") : SpikeText.t("unlocked", "desbloqueado"))
        }
        return text
    }

    /// The wake (spelling, confidence, final or partial, ms from the beep) and what stage 2 understood.
    static func understood(_ attempt: V2Attempt) -> String {
        guard let wake = attempt.wake else {
            let end = attempt.listenEnd ?? "-"
            return SpikeText.t("Did not wake", "Não ativou") + " (\(end))"
        }
        var text = SpikeText.t("Wake: ", "Palavra: ")
        text += "\(wake.spelling) " + String(format: "%.2f", wake.conf)
        if wake.partial { text += " p" }
        if let ms = wake.msFromBeep { text += " \(ms) ms" }
        if let command = attempt.command {
            if command.text.isEmpty {
                text += " · " + SpikeText.t("nothing understood", "nada entendido")
                text += " (\(command.reason))"
            } else {
                text += " · " + SpikeText.t("understood: ", "entendido: ")
                text += "“\(command.text)”"
                if let conf = command.conf { text += " " + String(format: "%.2f", conf) }
            }
        }
        return text
    }

    static func alternatives(_ attempt: V2Attempt) -> String? {
        guard let list = attempt.command?.alternatives, list.count > 1 else { return nil }
        let texts = list.map { alternative -> String in "“\(alternative.text)”" }
        return SpikeText.t("Alternatives: ", "Alternativas: ") + texts.joined(separator: ", ")
    }

    static func answer(_ attempt: V2Attempt) -> String? {
        guard let expected = attempt.answerExpected else { return nil }
        guard let confirm = attempt.confirm else {
            return SpikeText.t("Question not asked", "Pergunta não feita")
        }
        let words = confirm.words.map { word -> String in word.word + " " + String(format: "%.2f", word.conf) }
        let heard = words.isEmpty ? "-" : "“" + words.joined(separator: ", ") + "”"
        let taken = confirm.accepted ? SpikeText.t("taken", "aceita") : SpikeText.t("not taken", "recusada")
        var text = SpikeText.t("Answer heard: ", "Resposta ouvida: ") + heard
        text += " → \(taken): \(confirm.answer) (\(confirm.why)) · "
        text += SpikeText.t("asked for: ", "pedida: ") + expected.rawValue
        return text
    }
}

/// The iOS share sheet for the clips; `onDone` gets whether the sheet reported the share done.
struct AudioShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    let onDone: (Bool) -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: items, applicationActivities: nil)
        controller.completionWithItemsHandler = { _, completed, _, _ in onDone(completed) }
        return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
