import SwiftUI
import UIKit

/// The prototype's diagnostic screen: plain system list, no Lotties design (it is a test tool, never shipped to users).
/// Shows start/stop, the state, the time listening, the battery, the wakes (time, configured spelling, confidence),
/// what was recognised after each wake (memory only), the guided test v2 (its clips and text stay on the phone until
/// deleted), the first guided test, the times-and-codes events, the report (preview, share, copy) and the build.
struct WakeSpikeScreen: View {
    @ObservedObject var controller: WakeSpikeController
    @ObservedObject var runner: GuidedV2Runner
    let onClose: () -> Void
    @State private var copied = false
    @State private var preview: ReportPreview?

    init(controller: WakeSpikeController, onClose: @escaping () -> Void) {
        self.controller = controller
        _runner = ObservedObject(wrappedValue: controller.guidedV2)
        self.onClose = onClose
    }

    private var running: Bool {
        [.loading, .listening, .command, .paused].contains(controller.state)
    }

    var body: some View {
        NavigationView {
            List {
                Section {
                    Text(SpikeText.t(
                        "Test build only. It writes nothing: no entry, no baby data, nothing sent. The sound is analysed on this iPhone; what is heard after the wake word is shown here only (and in the first guided test's report only if you turn that on) and forgotten when you close this screen. Only the guided test v2 records audio: a short clip of each of its attempts and what was recognised stay in this app on this iPhone until you delete them, and leave it only if you share them. Start it here, then lock the phone. Closing this screen stops listening.",
                        "Só para teste. Não registra nada: nenhuma entrada, nenhum dado do bebê, nada é enviado. O som é analisado neste iPhone; o que é ouvido depois da palavra aparece só aqui (e no relatório do primeiro teste guiado só se você ligar essa opção) e é esquecido ao fechar esta tela. Só o teste guiado v2 grava áudio: um áudio curto de cada tentativa e o que foi reconhecido ficam neste app, neste iPhone, até você apagar, e só saem se você compartilhar. Inicie aqui e depois bloqueie o celular. Fechar esta tela para a escuta."))
                        .font(.footnote)
                }
                Section(header: Text(SpikeText.t("Setup", "Ajustes"))) {
                    Picker(SpikeText.t("Language", "Idioma"), selection: $controller.languageCode) {
                        Text("Português: lótis").tag("pt-BR")
                        Text("English: lotties").tag("en")
                    }
                    .pickerStyle(.segmented)
                    .disabled(running)
                    Toggle(SpikeText.t("Beep when the wake word is heard", "Bipe ao ouvir a palavra"),
                           isOn: $controller.beepOnWake)
                        .disabled(running)
                    Toggle(SpikeText.t("Ask iOS not to interrupt for call alerts", "Pedir ao iOS para não interromper em alertas de chamada"),
                           isOn: $controller.noInterruptionsFromAlerts)
                        .disabled(running)
                    Toggle(SpikeText.t("After each wake, speak and ask", "Depois de cada ativação, falar e perguntar"),
                           isOn: $controller.probeAfterWake)
                        .disabled(running)
                    Toggle(SpikeText.t("Speak with speak() instead of write (control)", "Falar com speak() em vez de write (controle)"),
                           isOn: $controller.probeUseSpeak)
                        .disabled(running || !controller.probeAfterWake)
                    Text(SpikeText.t(
                        "Speak and ask (outside the guided test): after each command the phone says a fixed test sentence and then listens 4 seconds for \"yes\" or \"no\". It writes nothing; the event log gets only codes (spoken to the end or not, yes, no or none) and times. Every 5 minutes it also checks JavaScriptCore.",
                        "Falar e perguntar (fora do teste guiado): depois de cada comando o celular diz uma frase fixa de teste e escuta 4 segundos por \"sim\" ou \"não\". Não registra nada; o registro de eventos recebe só códigos (falou até o fim ou não, sim, não ou nada) e horários. A cada 5 minutos também testa o JavaScriptCore."))
                        .font(.footnote)
                        .foregroundColor(.secondary)
                }
                Section(header: Text(SpikeText.t("Listening", "Escuta"))) {
                    Text(SpikeText.state(controller.state))
                    if running {
                        Button(role: .destructive, action: controller.stop) { Text(SpikeText.t("Stop", "Parar")) }
                    } else {
                        Button(action: controller.start) { Text(SpikeText.t("Start listening", "Começar a ouvir")) }
                    }
                    TimelineView(.periodic(from: .now, by: 1)) { _ in
                        row(SpikeText.t("Time listening", "Tempo ouvindo"),
                            WakeSpikeController.duration(controller.totalListenedSeconds))
                    }
                    if let started = controller.sessionStartedAt {
                        row(SpikeText.t("Started at", "Começou às"), Self.time(started))
                    }
                    row(SpikeText.t("Battery at start", "Bateria no início"), Self.percent(controller.batteryAtStart))
                    TimelineView(.periodic(from: .now, by: 30)) { _ in
                        row(SpikeText.t("Battery now", "Bateria agora"), Self.percent(WakeSpikeController.batteryPercent))
                    }
                    if !controller.missingWords.isEmpty {
                        Text(SpikeText.t("Not in the model: ", "Fora do modelo: ") + controller.missingWords.joined(separator: ", "))
                            .font(.footnote)
                    }
                }
                GuidedV2Section(controller: controller, runner: runner)
                GuidedTestSection(controller: controller)
                Section(header: Text(SpikeText.t("Wake word heard", "Palavra ouvida") + " (\(controller.wakes.count))")) {
                    if controller.wakes.isEmpty {
                        Text(SpikeText.t("None yet", "Nenhuma ainda")).foregroundColor(.secondary)
                    }
                    ForEach(controller.wakes) { wake in
                        HStack {
                            Text(Self.time(wake.at)).font(.caption.monospaced())
                            Text(wake.phrase)
                            Spacer()
                            Text(String(format: "%.2f", wake.confidence) + (wake.partial ? " p" : ""))
                                .font(.caption.monospaced())
                        }
                    }
                }
                Section(header: Text(SpikeText.t(
                    "Heard after the wake word (this screen only, never saved)",
                    "Ouvido depois da palavra (só nesta tela, nunca salvo)"))) {
                    if controller.commands.isEmpty {
                        Text(SpikeText.t("Nothing yet", "Nada ainda")).foregroundColor(.secondary)
                    }
                    ForEach(controller.commands) { command in
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(Self.time(command.at)) \(command.reason) \(command.durationMs) ms")
                                .font(.caption.monospaced())
                            Text(command.text.isEmpty ? SpikeText.t("(nothing recognised)", "(nada reconhecido)") : command.text)
                        }
                    }
                }
                Section(header: Text(SpikeText.t(
                    "Events (times and codes, kept on this iPhone)", "Eventos (horários e códigos, ficam neste iPhone)"))) {
                    ForEach(Array(controller.events.reversed())) { entry in
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(Self.time(entry.at)) \(entry.code)\(entry.ok.map { $0 ? " ok" : " no" } ?? "")")
                                .font(.caption.monospaced())
                            if let detail = entry.detail, !detail.isEmpty {
                                Text(detail).font(.caption2).foregroundColor(.secondary)
                            }
                        }
                    }
                }
                Section {
                    Button(SpikeText.t("Preview and share the report", "Ver e compartilhar o relatório")) {
                        preview = ReportPreview(text: controller.report())
                    }
                    Button(copied ? SpikeText.t("Report copied", "Relatório copiado") : SpikeText.t("Copy report", "Copiar relatório")) {
                        UIPasteboard.general.string = controller.report()
                        copied = true
                    }
                    Button(SpikeText.t("Clear the event log", "Apagar o registro de eventos"), role: .destructive) {
                        controller.clearLog()
                    }
                    .disabled(running)
                }
                Section(header: Text(SpikeText.t("Build", "Versão"))) {
                    ForEach(WakeBundle.buildLines, id: \.self) { line in
                        Text(line).font(.caption2.monospaced())
                    }
                    NavigationLink(destination: NoticesView()) {
                        Text(SpikeText.t("Licences (Vosk, Kaldi, OpenFST, models)", "Licenças (Vosk, Kaldi, OpenFST, modelos)"))
                    }
                }
            }
            // The guided test v2's clips, only on the tester's tap (a zip in the temporary folder, deleted when the sheet
            // closes).
            .sheet(item: $runner.audioShare, onDismiss: { runner.audioShareDismissed() }) { share in
                AudioShareSheet(items: share.urls) { completed in runner.audioShareCompleted(completed) }
            }
            .navigationTitle(SpikeText.t("Wake word test", "Teste da palavra de ativação"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(SpikeText.t("Close", "Fechar"), action: onClose)
                }
            }
        }
        .navigationViewStyle(.stack)
        .sheet(item: $preview, onDismiss: { WakeShareFile.delete() }) { item in
            ReportPreviewView(preview: item) { preview = nil }
        }
    }

    private func row(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label)
            Spacer()
            Text(value).font(.body.monospacedDigit())
        }
    }

    static func time(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "dd/MM HH:mm:ss"
        return formatter.string(from: date)
    }

    static func percent(_ value: Int?) -> String {
        value.map { "\($0)%" } ?? "?"
    }
}

private struct NoticesView: View {
    var body: some View {
        ScrollView {
            Text(WakeBundle.notices)
                .font(.caption2.monospaced())
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
        }
        .navigationTitle(SpikeText.t("Licences", "Licenças"))
    }
}
