import Foundation

/// The prototype's own strings (English and Brazilian Portuguese, by the phone's first preferred language). The
/// prototype is a diagnostic tool outside the web app, so it does not use the web i18n catalogs.
enum SpikeText {
    static let portuguese: Bool = (Locale.preferredLanguages.first ?? "en").lowercased().hasPrefix("pt")

    static func t(_ english: String, _ portuguese: String) -> String {
        Self.portuguese ? portuguese : english
    }

    static func state(_ state: WakeSpikeController.State) -> String {
        switch state {
        case .idle: return t("Stopped", "Parado")
        case .loading: return t("Loading the speech model", "Carregando o modelo de fala")
        case .listening: return t("Listening for the wake word", "Ouvindo a palavra de ativação")
        case .command: return t("Wake word heard: listening for the command", "Palavra ouvida: ouvindo o comando")
        case .paused: return t("Paused by the system (interrupted)", "Pausado pelo sistema (interrompido)")
        case .modelProblem: return t("Model problem: a wake word is not in the model", "Problema no modelo: uma palavra não está no modelo")
        case .micDenied: return t("Microphone not allowed (Settings > Lotties)", "Microfone não permitido (Ajustes > Lotties)")
        case .failed: return t("Could not start the audio", "Não foi possível iniciar o áudio")
        }
    }
}
