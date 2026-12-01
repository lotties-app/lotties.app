import LottiesWakeSpikeCore
import SwiftUI
import UIKit

/// The guided test on the prototype screen (docs/design/51-wake-word.md section 15.3): one prompt at a time with Next,
/// Repeat and Skip, the "include recognised text" switch with its notice (shown before the test starts), a note per
/// step and for the whole test, and the false wakes. Plain system controls, like the rest of the screen.
struct GuidedTestSection: View {
    @ObservedObject var controller: WakeSpikeController

    var body: some View {
        Section(header: Text(SpikeText.t("Guided test", "Teste guiado"))) {
            if let run = controller.guided {
                steps(run)
            } else {
                Text(SpikeText.t(
                    "Shows phrases one at a time: the wake word alone, the wake word with a command, phrases that must not wake, and a minute of silence or TV. Say the phrase, wait for the beep (or a few seconds), then tap Next. Repeat tries the same phrase again; Skip moves on without a score. Then preview the report and share it.",
                    "Mostra frases uma por vez: a palavra sozinha, a palavra com um comando, frases que não devem ativar e um minuto de silêncio ou TV. Diga a frase, espere o bipe (ou alguns segundos) e toque em Próxima. Repetir tenta a mesma frase de novo; Pular passa sem contar. Depois veja o relatório e compartilhe."))
                    .font(.footnote)
            }
            Toggle(
                SpikeText.t("Include recognised text in the report", "Incluir no relatório o texto reconhecido"),
                isOn: Binding(
                    get: { controller.includeRecognisedText },
                    set: { controller.setIncludeRecognisedText($0) }))
            Text(SpikeText.t(
                "Off: the report has only times, codes, the recogniser's spellings and confidences, and numbers about what happened after the wake word (how many pieces, how many unknown and known words, when). On: during guided test steps only, it also keeps what the recogniser heard after the wake word: the final text, each piece with the unknown words marked [unk], each word's times and confidence, and the text as it changed while you spoke. Anyone speaking near the phone during a step may be transcribed. The text stays in this iPhone's memory, never goes into the event log and is sent nowhere: it leaves the phone only if you share the report. Read the report before you share it. Turning this off, or closing this screen, forgets all of it.",
                "Desligado: o relatório tem só horários, códigos, as grafias do reconhecedor e as confianças, e números sobre o que aconteceu depois da palavra (quantos pedaços, quantas palavras desconhecidas e conhecidas, quando). Ligado: só durante as etapas do teste guiado, ele guarda também o que o reconhecedor ouviu depois da palavra: o texto final, cada pedaço com as palavras desconhecidas marcadas [unk], os tempos e a confiança de cada palavra, e o texto conforme ele mudava enquanto você falava. Qualquer pessoa falando perto do celular durante uma etapa pode ser transcrita. O texto fica só na memória deste iPhone, nunca vai para o registro de eventos e não é enviado a lugar nenhum: ele só sai do celular se você compartilhar o relatório. Leia o relatório antes de compartilhar. Desligar esta opção, ou fechar esta tela, apaga tudo isso."))
                .font(.footnote)
                .foregroundColor(.secondary)
            if controller.guided == nil {
                Picker(
                    SpikeText.t("End of the command", "Fim do comando"),
                    selection: Binding(
                        get: { controller.guidedEndpointMode },
                        set: { controller.setGuidedEndpointMode($0) })
                ) {
                    Text(SpikeText.t("Current", "Atual")).tag(CommandEndpointMode.current)
                    Text(SpikeText.t("Patient", "Paciente")).tag(CommandEndpointMode.patient)
                }
                .pickerStyle(.segmented)
                Text(SpikeText.t(
                    "Guided test only. Current: the command ends as it does today. Patient: after the wake word the recogniser waits for a longer pause (4 times longer) before it closes what it heard; the test still stops at the first thing recognised or at the time limit. Chosen before the test starts; it cannot change during a test. Listening outside the guided test uses Patient.",
                    "Só no teste guiado. Atual: o comando termina como hoje. Paciente: depois da palavra, o reconhecedor espera uma pausa mais longa (4 vezes) antes de fechar o que ouviu; o teste continua parando na primeira coisa reconhecida ou no tempo máximo. Escolha antes de começar o teste; não muda durante o teste. A escuta fora do teste guiado usa Paciente."))
                    .font(.footnote)
                    .foregroundColor(.secondary)
                Button(SpikeText.t("Start guided test", "Começar o teste guiado") + " (\(Self.languageName(controller.languageCode)))",
                       action: controller.startGuided)
                    .disabled(controller.state == .loading || controller.guidedV2.isRunning)
            } else {
                Button(SpikeText.t("End guided test", "Encerrar o teste guiado"), role: .destructive,
                       action: controller.endGuided)
            }
            ForEach(Array(controller.allGuidedRuns.enumerated()), id: \.offset) { _, run in
                Text(verbatim: Self.summary(run)).font(.footnote.monospaced())
            }
            if !controller.allGuidedRuns.isEmpty {
                TextField(
                    SpikeText.t("Note for the whole test (optional, no names)", "Observação do teste todo (opcional, sem nomes)"),
                    text: Binding(get: { controller.guidedEndNote }, set: { controller.setGuidedEndNote($0) }))
            }
        }
        if let run = controller.guided ?? controller.guidedRuns.last, !run.falseWakes.isEmpty {
            Section(header: Text(SpikeText.t("False wakes in the guided test", "Ativações falsas no teste guiado")
                                    + " (\(run.falseWakes.count))")) {
                ForEach(Array(run.falseWakes.enumerated()), id: \.offset) { _, wake in
                    HStack {
                        Text(verbatim: WakeSpikeScreen.time(wake.at)).font(.caption.monospaced())
                        Text(verbatim: wake.promptId ?? SpikeText.t("between steps", "entre etapas"))
                        Text(verbatim: wake.phrase)
                        Spacer()
                        Text(verbatim: String(format: "%.2f", wake.confidence) + (wake.partial ? " p" : ""))
                            .font(.caption.monospaced())
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func steps(_ run: GuidedSession) -> some View {
        if let step = run.current, let prompt = run.currentPrompt {
            Text(verbatim: String(format: SpikeText.t("Step %ld of %ld", "Etapa %ld de %ld"), run.index + 1, run.prompts.count)
                    + " · " + Self.kind(prompt.kind))
                .font(.footnote)
                .foregroundColor(.secondary)
            if let seconds = prompt.seconds {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let left = max(0, seconds - Int(context.date.timeIntervalSince(step.startedAt)))
                    Text(verbatim: String(format: SpikeText.t(
                        "Stay quiet, or leave the TV or a conversation on, without saying the wake word. It moves on by itself in %ld s.",
                        "Fique em silêncio, ou deixe a TV ou uma conversa ligada, sem dizer a palavra. Passa sozinho em %ld s."), left))
                }
            } else {
                Text(SpikeText.t("Say:", "Diga:")).font(.footnote)
                Text(verbatim: "“\(prompt.say)”").font(.title2)
            }
            Text(verbatim: Self.live(step)).font(.footnote.monospaced())
            TextField(
                SpikeText.t("Note for this step (optional, no names)", "Observação desta etapa (opcional, sem nomes)"),
                text: Binding(get: { controller.guided?.current?.note ?? "" }, set: { controller.setGuidedNote($0) }))
            HStack {
                Button(SpikeText.t("Next", "Próxima"), action: controller.guidedNext)
                Spacer()
                Button(SpikeText.t("Repeat", "Repetir"), action: controller.guidedRepeat)
                Spacer()
                Button(SpikeText.t("Skip", "Pular"), action: controller.guidedSkip)
            }
            .buttonStyle(.bordered)
        } else {
            Text(SpikeText.t(
                "Paused: listening stopped. Continue starts the next phrase.",
                "Pausado: a escuta parou. Continuar começa a próxima frase."))
                .font(.footnote)
            Button(SpikeText.t("Continue", "Continuar"), action: controller.continueGuided)
                .disabled(controller.state == .loading)
        }
    }

    static func languageName(_ code: String) -> String {
        code == "en" ? "English" : "Português"
    }

    static func kind(_ kind: GuidedKind) -> String {
        switch kind {
        case .wake: return SpikeText.t("wake word alone", "só a palavra")
        case .command: return SpikeText.t("wake word and a command", "palavra e um comando")
        case .negative: return SpikeText.t("must NOT wake", "NÃO deve ativar")
        case .silence: return SpikeText.t("silence or TV: must not wake", "silêncio ou TV: não deve ativar")
        }
    }

    /// The running step as it stands: the wake (spelling, confidence, latency) and what stage 2 did.
    static func live(_ step: GuidedStep) -> String {
        guard let wake = step.wake else { return SpikeText.t("Not woken", "Não ativou") }
        var text = SpikeText.t("Woke: ", "Ativou: ")
            + "\(wake.phrase) \(String(format: "%.2f", wake.confidence))\(wake.partial ? " p" : "") \(wake.latencyMs) ms"
        if step.extraWakes > 0 { text += " +\(step.extraWakes)" }
        if let command = step.command {
            text += "\n" + SpikeText.t("After the wake: ", "Depois da palavra: ") + "\(command.reason) \(command.durationMs) ms"
            if let heard = command.text { text += " “\(heard)”" }
        }
        return text
    }

    static func summary(_ run: GuidedSession) -> String {
        let summary = run.summary
        let mode = run.endpointMode == .patient ? SpikeText.t("patient", "paciente") : SpikeText.t("current", "atual")
        return "\(languageName(run.language)), \(mode): " + String(
            format: SpikeText.t(
                "woke %ld of %ld, false wakes %ld, skipped %ld", "ativou %ld de %ld, ativações falsas %ld, puladas %ld"),
            summary.hits, summary.wakeSteps, summary.falseWakes, summary.skipped)
    }
}

/// A snapshot of the report: what the preview shows is exactly what Share and Copy hand over.
struct ReportPreview: Identifiable {
    let id = UUID()
    let text: String
    let lines: [String]

    init(text: String) {
        self.text = text
        lines = text.components(separatedBy: "\n")
    }
}

/// The whole report before it leaves the phone, with Share (a temporary file, deleted when the share sheet closes)
/// and Copy.
struct ReportPreviewView: View {
    let preview: ReportPreview
    let onClose: () -> Void
    @State private var share: ShareItem?
    @State private var copied = false
    @State private var failed = false

    init(preview: ReportPreview, onClose: @escaping () -> Void) {
        self.preview = preview
        self.onClose = onClose
    }

    var body: some View {
        NavigationView {
            List {
                Section {
                    Text(SpikeText.t(
                        "This is the whole report. Check it before you share it: it has no audio (the guided test v2 clips stay on this iPhone; Share the audio sends them), no account and no baby data; recognised text of the first guided test only if you turned that on, and always the guided test v2's.",
                        "Este é o relatório inteiro. Confira antes de compartilhar: ele não tem áudio (os áudios do teste guiado v2 ficam neste iPhone; Compartilhar os áudios envia), conta nem dados do bebê; texto reconhecido do primeiro teste guiado só se você ligou essa opção, e sempre o do teste guiado v2."))
                        .font(.footnote)
                    if failed {
                        Text(SpikeText.t("Could not create the file; use Copy.", "Não foi possível criar o arquivo; use Copiar."))
                            .font(.footnote)
                            .foregroundColor(.red)
                    }
                    Button(copied ? SpikeText.t("Report copied", "Relatório copiado") : SpikeText.t("Copy report", "Copiar relatório")) {
                        UIPasteboard.general.string = preview.text
                        copied = true
                    }
                }
                Section {
                    ForEach(Array(preview.lines.enumerated()), id: \.offset) { _, line in
                        Text(verbatim: line).font(.caption2.monospaced())
                    }
                }
            }
            .navigationTitle(SpikeText.t("Report", "Relatório"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(SpikeText.t("Close", "Fechar"), action: onClose)
                }
                ToolbarItem(placement: .primaryAction) {
                    Button(SpikeText.t("Share", "Compartilhar")) {
                        do {
                            let url = try WakeShareFile.write(preview.text)
                            share = ShareItem(url: url)
                            failed = false
                        } catch {
                            failed = true
                        }
                    }
                }
            }
            .sheet(item: $share, onDismiss: { WakeShareFile.delete() }) { item in
                ShareSheet(items: [item.url]) {
                    WakeShareFile.delete()
                    share = nil
                }
            }
        }
        .navigationViewStyle(.stack)
    }
}

struct ShareItem: Identifiable {
    let id = UUID()
    let url: URL
}

/// The iOS share sheet; `onDone` runs when it closes, whatever the tester chose.
struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    let onDone: () -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: items, applicationActivities: nil)
        controller.completionWithItemsHandler = { _, _, _, _ in onDone() }
        return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
