import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CURATED_CREDITS } from '../credits/curatedCredits';
import type { Locale } from '../i18n/config';
import {
  CURATED_CREDIT_PRIVACY,
  DATA_CATEGORY_IDS,
  DERIVED_FLOWS,
  ON_DEVICE_FLOWS,
  PLANNED_FLOWS,
  THIRD_PARTIES,
  THIRD_PARTY_IDS,
} from './dataFlows';
import { POLICY_DOCUMENTS } from './policyDocuments';
import { PRIVACY_POLICY_LAST_UPDATED, PRIVACY_POLICY_VERSION } from './privacyPolicy';

/*
 * The status wording of a planned flow (docs/design/34-community-insights.md). It must stay in the text
 * while the feature is not built: activating the text without the feature fails here on purpose.
 */
const NOT_ACTIVE: Readonly<Record<Locale, RegExp>> = {
  en: /not active yet/i,
  'pt-BR': /ainda não (está )?ativo/i,
};
const OFF_FOR_EVERYONE: Readonly<Record<Locale, RegExp>> = {
  en: /off for everyone/,
  'pt-BR': /desligado para todos/,
};
const NOT_COLLECTED: Readonly<Record<Locale, RegExp>> = {
  en: /not collected today/i,
  'pt-BR': /não coletado hoje/i,
};

/*
 * The policy's list of companies that receive data against the credits (credits/curated.json): a
 * service added to the credits must be classified, and a recipient must be in the policy, in both
 * languages. A new third party anywhere is therefore a conscious policy update
 * (docs/design/33-privacy-audit.md section 10).
 */

/* The words the policy must use for an on-device sensor flow (the cry monitor), per language. */
const SENSOR_WORDS: Readonly<Record<Locale, Record<string, RegExp>>> = {
  en: {
    name: /Cry monitor/,
    sensor: /microphone/,
    onDevice: /analysed on that device/,
    never: /never recorded, stored or sent/,
    saved: /crying spell/,
    alert: /Crying detected/,
    neverAsks: /does not ask for[^.]*microphone/,
  },
  'pt-BR': {
    name: /Monitor de choro/,
    sensor: /microfone/,
    onDevice: /analisado nesse aparelho/,
    never: /nunca é gravado, guardado ou enviado/,
    saved: /período de choro/,
    alert: /Choro detectado/,
    neverAsks: /não pede[^.]*microfone/,
  },
};

const sectionOf = (locale: Locale, id: string) =>
  POLICY_DOCUMENTS[locale].sections.find((section) => section.id === id);

const tableRows = (locale: Locale, tableId: 'data' | 'recipients') => {
  const blocks = POLICY_DOCUMENTS[locale].sections.flatMap((section) => [
    ...section.blocks,
    ...(section.subsections ?? []).flatMap((sub) => sub.blocks),
  ]);
  const table = blocks.find((block) => block.kind === 'table' && block.id === tableId);
  return table?.kind === 'table' ? table.rows : [];
};
const dataRow = (locale: Locale, id: string) => tableRows(locale, 'data').find((r) => r.id === id);
const recipientRow = (locale: Locale, id: string) =>
  tableRows(locale, 'recipients').find((r) => r.id === id);

const recipientRows = (locale: keyof typeof POLICY_DOCUMENTS) => {
  const sharing = POLICY_DOCUMENTS[locale].sections.find((section) => section.id === 'sharing');
  const blocks = (sharing?.subsections ?? []).flatMap((sub) => sub.blocks);
  const table = blocks.find((block) => block.kind === 'table' && block.id === 'recipients');
  return table?.kind === 'table' ? table.rows.map((row) => row.id) : [];
};

describe('the data flows behind the privacy policy', () => {
  it('classify every curated credit, and only curated credits', () => {
    const curated = CURATED_CREDITS.map((item) => item.id).sort();
    expect(Object.keys(CURATED_CREDIT_PRIVACY).sort()).toEqual(curated);
  });

  it('treat every service the app calls as a recipient of data', () => {
    for (const item of CURATED_CREDITS.filter((credit) => credit.kind === 'service')) {
      expect(CURATED_CREDIT_PRIVACY[item.id].kind, item.id).toBe('recipient');
    }
  });

  it('tie every recipient credit to a third party of the policy, both ways', () => {
    for (const [id, privacy] of Object.entries(CURATED_CREDIT_PRIVACY)) {
      if (privacy.kind !== 'recipient') continue;
      const party = THIRD_PARTIES.find((candidate) => candidate.id === privacy.thirdParty);
      expect(party, id).toBeDefined();
      expect(party?.creditIds, id).toContain(id);
    }
    for (const party of THIRD_PARTIES) {
      for (const creditId of party.creditIds) {
        expect(CURATED_CREDIT_PRIVACY[creditId], creditId).toEqual({
          kind: 'recipient',
          thirdParty: party.id,
        });
      }
    }
  });

  it('list the third parties once, in the order of the policy table', () => {
    expect(THIRD_PARTIES.map((party) => party.id)).toEqual([...THIRD_PARTY_IDS]);
  });

  it.each(Object.keys(POLICY_DOCUMENTS) as (keyof typeof POLICY_DOCUMENTS)[])(
    'give every third party a row in the %s policy',
    (locale) => {
      expect(recipientRows(locale)).toEqual([...THIRD_PARTY_IDS]);
    },
  );

  describe.each(PLANNED_FLOWS.map((flow) => [flow.id, flow] as const))(
    'the planned flow %s',
    (_, flow) => {
      it('is planned, opt-in, off by default and has no recipient or data category', () => {
        expect(flow.status).toBe('planned');
        expect(flow.trigger).toBe('optIn');
        expect(flow.defaultOn).toBe(false);
        expect(flow.consentBy).toEqual(['Owner', 'Parent']);
        expect(flow.recipients).toEqual([]);
        // Nothing is collected for it: it must not be a row of "What we collect".
        expect(DATA_CATEGORY_IDS as readonly string[]).not.toContain(flow.id);
        expect(flow.minGroupSize).toBeGreaterThanOrEqual(20);
      });

      it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
        'has its own %s section that says it is not active and lists what it would use',
        (locale) => {
          const section = POLICY_DOCUMENTS[locale].sections.find(
            (candidate) => candidate.id === flow.sectionId,
          );
          expect(section).toBeDefined();
          // The status is in the title (the contents list shows it) and in the first block, a note.
          expect(section?.title).toMatch(NOT_ACTIVE[locale]);
          const first = section?.blocks[0];
          expect(first?.kind).toBe('note');
          const note = first?.kind === 'note' ? first.text : '';
          expect(note).toMatch(NOT_ACTIVE[locale]);
          expect(note).toMatch(OFF_FOR_EVERYONE[locale]);
          const blocks = [
            ...(section?.blocks ?? []),
            ...(section?.subsections ?? []).flatMap((sub) => sub.blocks),
          ];
          const tables = blocks.filter((block) => block.kind === 'table');
          expect(tables.map((table) => (table.kind === 'table' ? table.id : ''))).toEqual([
            'planned',
          ]);
          const table = tables[0];
          expect(table?.kind === 'table' ? table.rows.map((row) => row.id) : []).toEqual([
            ...flow.rows,
          ]);
          expect(table?.kind === 'table' ? table.caption : '').toMatch(NOT_COLLECTED[locale]);
          const text = JSON.stringify(section);
          expect(text).toContain(`${flow.minGroupSize} `);
          expect(text).toMatch(/art\. 11/);
          expect(text).toMatch(/art\. 14/);
        },
      );
    },
  );

  it('keep the planned table out of every other section', () => {
    const plannedSections = new Set(PLANNED_FLOWS.map((flow) => flow.sectionId));
    for (const document of Object.values(POLICY_DOCUMENTS)) {
      for (const section of document.sections) {
        if (plannedSections.has(section.id)) continue;
        const blocks = [...section.blocks, ...(section.subsections ?? []).flatMap((s) => s.blocks)];
        expect(
          blocks.some((block) => block.kind === 'table' && block.id === 'planned'),
          section.id,
        ).toBe(false);
      }
    }
  });

  it('check every on-device flow below (a new sensor flow needs its own checks)', () => {
    expect(ON_DEVICE_FLOWS.map((flow) => flow.id)).toEqual([
      'cryMonitor',
      'handsFree',
      'wakeWord',
      'wakeWordIphone',
    ]);
  });

  /* The words the policy must use for listening for the wake word (docs/design/33-privacy-audit.md section 24). */
  const WAKE_WORDS: Readonly<Record<Locale, Record<string, RegExp>>> = {
    en: {
      name: /Listening for “Lotties” \(in Portuguese, “lótis”\)/,
      notPublic:
        /being prepared for the Android app and the iPhone app; it is not available to the public yet/,
      optIn: /off until you turn it on yourself under Settings > Experimental > Hands-free/,
      boxes: /two boxes you tick/,
      consent: /the app records that optional consent/,
      permissions: /microphone and notification permissions/,
      model: /downloads a speech model once from our own server/,
      nothingSent: /nothing about you or the baby is sent with that download/,
      locked: /screen locked included/,
      notification: /a notification shows the whole time/,
      onPhone: /analysed inside the Lotties app on the phone/,
      onDevice: /in its on-device mode only/,
      never: /The sound is never recorded, stored or sent, and the recognised text is dropped/,
      anyone: /Anyone near the phone, and the TV, is heard and can give a command/,
      yes: /logged only after you say “yes”/,
      kept: /turning it off deletes the models and that record, and signing out deletes all of it/,
      tests:
        /a guided test, where you read fixed prompts aloud, and a listen-only mode; in both, nothing is logged and nothing is said/,
      counters:
        /keep counters on the phone: .* never any sound or words\. They stay until you reset them, turn it off or sign out/,
      report:
        /leave the phone only in a report you look at first and then share or copy yourself, to wherever you choose/,
      reportHolds: /never your account or any baby data/,
      textSwitch:
        /only if you turn on a switch for that, and anyone speaking nearby may be in that text/,
    },
    'pt-BR': {
      name: /Ouvir “lótis” \(em inglês, “Lotties”\)/,
      notPublic:
        /preparada para o app de Android e para o app de iPhone; ainda não está disponível ao público/,
      optIn: /desligada até você ligá-la em Ajustes > Experimental > Mãos livres/,
      boxes: /duas caixas que você marca/,
      consent: /o app registra esse consentimento opcional/,
      permissions: /permissões de microfone e de notificações/,
      model: /baixa um modelo de fala uma vez do nosso próprio servidor/,
      nothingSent: /nada sobre você ou o bebê é enviado com esse download/,
      locked: /com a tela bloqueada também/,
      notification: /uma notificação aparece o tempo todo/,
      onPhone: /analisado dentro do app Lotties no celular/,
      onDevice: /só no modo do aparelho/,
      never: /O som nunca é gravado, guardado nem enviado, e o texto reconhecido é descartado/,
      anyone: /Qualquer pessoa perto do celular, e a TV, é ouvida e pode dar um comando/,
      yes: /só são registrados depois que você diz “sim”/,
      kept: /desligar apaga os modelos e esse registro, e sair da conta apaga tudo/,
      tests:
        /um teste guiado, em que você lê em voz alta frases fixas, e um modo só ouvir; nos dois, nada é registrado e nada é dito/,
      counters:
        /guardar contadores no celular: .* nunca nenhum som nem palavra\. Eles ficam até você zerá-los, desligar ou sair da conta/,
      report:
        /só saem do celular em um relatório que você vê antes e depois compartilha ou copia você mesmo, para onde escolher/,
      reportHolds: /nunca sua conta nem dados de bebê/,
      textSwitch:
        /só entra nele se você ligar uma opção para isso, e qualquer pessoa falando por perto pode estar nesse texto/,
    },
  };

  describe.each(
    ON_DEVICE_FLOWS.filter((flow) => flow.id === 'wakeWord').map(
      (flow) => [flow.id, flow] as const,
    ),
  )('the wake word flow %s (docs/design/33 section 24)', (_, flow) => {
    it('is Android only, in no published build, listens in the background and sends nothing', () => {
      expect(flow.status).toBe('notPublic');
      expect(flow.platforms).toEqual(['android']);
      expect(flow.permissions).toEqual(['microphone', 'notifications']);
      expect(flow.modelFrom).toEqual(['ownServer', 'phoneSystem']);
      expect(flow.listening).toBe('background');
      // Parsed and dropped, except the guided test's steps with its switch on, until exported (design 51 section 6.6).
      expect(flow.derivedText).toBe('memoryUntilExported');
      expect(flow.testCounters).toBe('deviceNoSpeech');
      expect(flow.recipients).toEqual([]);
      // "Not available to the public" stays true only while no published build turns the mode on.
      const native = readFileSync(resolve(__dirname, '..', '..', '.env.native'), 'utf8');
      expect(native).not.toMatch(/^\s*VITE_WAKE_WORD\s*=\s*\S/m);
    });

    it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
      'is described in the %s policy, in the hands-free row, as not available to the public yet',
      (locale) => {
        const row = JSON.stringify(dataRow(locale, flow.dataCategory));
        for (const [key, pattern] of Object.entries(WAKE_WORDS[locale]))
          expect(row, key).toMatch(pattern);
        const text = JSON.stringify(POLICY_DOCUMENTS[locale]);
        expect(text).toMatch(locale === 'en' ? /listening for “Lotties”\)/ : /ouvir “lótis”\)/);
        expect(JSON.stringify(sectionOf(locale, 'retention'))).toMatch(
          locale === 'en'
            ? /Listening for “Lotties”: nothing heard is kept/
            : /Ouvir “lótis”: nada do que é ouvido é guardado/,
        );
        expect(JSON.stringify(sectionOf(locale, 'retention'))).toMatch(
          locale === 'en'
            ? /Its listen-only counters \(no sound, no words\) stay on the phone until you reset them/
            : /Os contadores do modo só ouvir \(sem som, sem palavras\) ficam no celular até você zerá-los/,
        );
        expect(JSON.stringify(sectionOf(locale, 'device-storage'))).toMatch(
          locale === 'en'
            ? /the counters of its listen-only test \(times, counts, codes, battery and processor readings\)/
            : /os contadores do seu teste só ouvir \(horários, contagens, códigos, leituras de bateria e de processador\)/,
        );
        expect(JSON.stringify(sectionOf(locale, 'device-storage'))).toMatch(
          locale === 'en'
            ? /If you turn on listening for “Lotties”/
            : /Se você ligar a escuta de “lótis”/,
        );
      },
    );

    it('raised the policy version with it (version 21 or later)', () => {
      expect(Number(PRIVACY_POLICY_VERSION)).toBeGreaterThanOrEqual(21);
    });
  });

  /* The words the policy must use for the iPhone's wake word mode (design 33 section 24.1, design 51 section 17). */
  const WAKE_IPHONE_WORDS: Readonly<Record<Locale, Record<string, RegExp>>> = {
    en: {
      micOnly: /On the iPhone, it asks only for the microphone, with no notification/,
      indicator: /iOS shows its microphone indicator while it listens/,
      bundled: /The speech models come inside the app, so nothing is downloaded/,
      noSystem: /the phone's own speech recognition is not used/,
      beep: /your “yes” is heard only after the beep/,
      noAirPods: /not AirPods or other Bluetooth headphones/,
      askDefault:
        /with “Ask before logging”, which is on unless you turn it off, every command is logged only after/,
      tonesOnly: /with “Ask before logging” on nothing is logged/,
      twoFiles:
        /the app keeps two files on the iPhone, in its own storage and out of the phone's backups/,
      snapshot: /a copy of what the commands need from the selected baby's recent entries/,
      noNote: /never a note/,
      queue:
        /its kind and values, such as a 120 ml bottle\) and when it was said, never the words or the sound/,
      sync: /logged like any other entry, sent to our server with the next sync; nothing else is sent to any server/,
      list: /the list “Voice commands not logged” on that iPhone/,
      deleted: /Turning it off or signing out deletes the two files and the list/,
      expired:
        /if your session expires, they stay on the iPhone until you sign in again with the same account/,
      noTests: /The guided test and the listen-only mode are not on the iPhone/,
      nightNotice:
        /what the phone did not say \(its answer, or that nothing was logged\) is shown instead as one quiet notification made on the iPhone itself, which replaces the previous one and is sent nowhere/,
      nightNoticeAllowed: /it shows only if Lotties may post notifications/,
      nightNoticeRemoved: /it is removed when you sign out, switch account or turn the mode off/,
    },
    'pt-BR': {
      micOnly: /No iPhone, ela pede só o microfone, sem notificação/,
      indicator: /o iOS mostra o indicador de microfone enquanto ela ouve/,
      bundled: /Os modelos de fala vêm dentro do app, então nada é baixado/,
      noSystem: /o reconhecimento de fala do próprio celular não é usado/,
      beep: /o seu “sim” só é ouvido depois do bipe/,
      noAirPods: /não AirPods nem outros fones Bluetooth/,
      askDefault:
        /com “Perguntar antes de anotar”, que fica ligado a não ser que você o desligue, todo comando só é registrado depois/,
      tonesOnly: /com “Perguntar antes de anotar” ligado nada é registrado/,
      twoFiles:
        /o app guarda dois arquivos no iPhone, no seu próprio espaço e fora dos backups do celular/,
      snapshot: /uma cópia do que os comandos precisam dos registros recentes do bebê selecionado/,
      noNote: /nunca uma observação/,
      queue:
        /o tipo e os valores, como uma mamadeira de 120 ml\) e quando foi dito, nunca as palavras nem o som/,
      sync: /anotado como qualquer outro registro, enviado ao nosso servidor na próxima sincronização; nada mais é enviado a nenhum servidor/,
      list: /a lista “Comandos de voz não anotados” daquele iPhone/,
      deleted: /Desligar ou sair da conta apaga os dois arquivos e a lista/,
      expired:
        /se a sua sessão expirar, eles ficam no iPhone até você entrar de novo com a mesma conta/,
      noTests: /O teste guiado e o modo só ouvir não existem no iPhone/,
      nightNotice:
        /o que o celular não falou \(a resposta, ou que nada foi anotado\) aparece no lugar como uma notificação silenciosa feita no próprio iPhone, que substitui a anterior e não é enviada a lugar nenhum/,
      nightNoticeAllowed: /ela só aparece se o Lotties puder mostrar notificações/,
      nightNoticeRemoved:
        /ela é removida quando você sai da conta, troca de conta ou desliga o modo/,
    },
  };

  describe.each(
    ON_DEVICE_FLOWS.filter((flow) => flow.id === 'wakeWordIphone').map(
      (flow) => [flow.id, flow] as const,
    ),
  )('the iPhone wake word flow %s (docs/design/33 section 24.1)', (_, flow) => {
    it('is iPhone only, in no published build, keeps parsed commands on the phone and sends nothing new', () => {
      expect(flow.status).toBe('notPublic');
      expect(flow.platforms).toEqual(['ios']);
      expect(flow.permissions).toEqual(['microphone', 'notifications']);
      expect(flow.modelFrom).toBe('insideApp');
      expect(flow.listening).toBe('background');
      // Recognised text is parsed in memory and dropped; no guided test on the iPhone (design 51 D10).
      expect(flow.derivedText).toBe('memoryOnly');
      expect(flow.testCounters).toBeUndefined();
      expect(flow.queuedCommands).toBe('deviceUntilApplied');
      // Night mode's answer as a local notification (policy 22, extended before release): local and quiet, no new recipient.
      expect(flow.nightNotice).toBe('localQuiet');
      // The lock-screen Live Activity (design 51 18.10): made on the phone, no push token, no recipient.
      expect(flow.lockScreenActivity).toBe('localQuiet');
      expect(flow.savedEntries).toBe('spokenCommands');
      expect(flow.recipients).toEqual([]);
      // "Not available to the public" stays true only while no published build turns the mode on.
      const native = readFileSync(resolve(__dirname, '..', '..', '.env.native'), 'utf8');
      expect(native).not.toMatch(/^\s*VITE_WAKE_WORD\s*=\s*\S/m);
    });

    it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
      'is described in the %s policy: the hands-free row, retention and device storage',
      (locale) => {
        const row = JSON.stringify(dataRow(locale, flow.dataCategory));
        for (const [key, pattern] of Object.entries(WAKE_IPHONE_WORDS[locale]))
          expect(row, key).toMatch(pattern);
        expect(row).toMatch(WAKE_WORDS[locale].notPublic);
        expect(JSON.stringify(sectionOf(locale, 'retention'))).toMatch(
          locale === 'en'
            ? /On the iPhone, the copy of the recent entries and the understood commands that wait to be logged stay on the phone/
            : /No iPhone, a cópia dos registros recentes e os comandos entendidos que esperam para ser anotados ficam no celular/,
        );
        expect(JSON.stringify(sectionOf(locale, 'device-storage'))).toMatch(
          locale === 'en'
            ? /If you turn on listening for “Lotties” in an iPhone app that has it/
            : /Se você ligar a escuta de “lótis” em um app de iPhone que a tenha/,
        );
      },
    );

    it('raised the policy version with it (version 22 or later)', () => {
      expect(Number(PRIVACY_POLICY_VERSION)).toBeGreaterThanOrEqual(22);
    });
  });

  /* The ledger of answers about voice entries (design 33 section 24.2, design 51 section 17.10). */
  const VOICE_CHECK_WORDS: Readonly<Record<Locale, Record<string, RegExp>>> = {
    en: {
      row: /Checking entries: in a phone app[^]*at most 500 rows[^]*never holds what was said or heard, the amount or time the entry recorded[^]*a note, a baby or a person, or any sound/,
      local: /not synced, not in the Lotties backup file or export, and not sent anywhere/,
      file: /report file the app writes in its own cache for sharing is removed when you tap “Clear results”, share again, sign out, switch account or delete your account/,
      share:
        /only if you tap “Share results” and choose, in the phone's share sheet, where to send the text report/,
    },
    'pt-BR': {
      row: /Conferir os registros: em um app de celular[^]*no máximo 500 linhas[^]*nunca guarda o que foi dito ou ouvido, a quantidade ou o horário que o registro anotou[^]*uma observação, um bebê ou uma pessoa, nem qualquer som/,
      local:
        /não é sincronizada, não vai para o arquivo de backup nem para a exportação do Lotties e não é enviada a lugar nenhum/,
      file: /arquivo do relatório que o app grava no próprio cache para compartilhar é removido quando você toca em “Limpar resultados”, compartilha de novo, sai da conta, troca de conta ou apaga a sua conta/,
      share:
        /só sai do celular se você tocar em “Compartilhar resultados” e escolher, na folha de compartilhamento do celular, para onde enviar o relatório em texto/,
    },
  };

  describe('the voice check ledger (docs/design/33 section 24.2)', () => {
    it('is kept only by the phone flows, never by the web cry monitor', () => {
      const ids = ON_DEVICE_FLOWS.filter((f) => f.voiceCheckResults).map((f) => f.id);
      expect(ids.sort()).toEqual(['handsFree', 'wakeWord', 'wakeWordIphone']);
      for (const f of ON_DEVICE_FLOWS.filter((f) => f.voiceCheckResults)) {
        expect(f.voiceCheckResults).toBe('deviceUntilCleared');
        expect(f.platforms).not.toContain('web');
        expect(f.recipients).toEqual([]);
      }
    });

    it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
      'is described in the %s policy: the hands-free row, retention and device storage',
      (locale) => {
        const row = JSON.stringify(dataRow(locale, 'handsFree'));
        expect(row).toMatch(VOICE_CHECK_WORDS[locale].row);
        expect(row).toMatch(VOICE_CHECK_WORDS[locale].local);
        expect(row).toMatch(VOICE_CHECK_WORDS[locale].share);
        expect(JSON.stringify(sectionOf(locale, 'retention'))).toMatch(
          locale === 'en'
            ? /until you sign out, switch to another account or tap “Clear results”, not when you turn hands-free off/
            : /até você sair da conta, trocar de conta ou tocar em “Limpar resultados”, e não quando você desliga o mãos livres/,
        );
        expect(JSON.stringify(sectionOf(locale, 'device-storage'))).toMatch(
          locale === 'en'
            ? /a list of at most 500 rows[^]*Never any sound, recognised text, the amount or time an entry recorded, note or baby/
            : /uma lista de no máximo 500 linhas[^]*Nunca som, texto reconhecido, a quantidade ou o horário que um registro anotou, observação ou bebê/,
        );
      },
    );
  });

  describe.each(ON_DEVICE_FLOWS.map((flow) => [flow.id, flow] as const))(
    'the on-device flow %s (docs/design/33 sections 12 and 21)',
    (_, flow) => {
      it('is opt-in, off by default, keeps the raw signal on the device and names only policy recipients', () => {
        expect(flow.trigger).toBe('optIn');
        expect(flow.defaultOn).toBe(false);
        expect(flow.rawSignal).toEqual({ stored: false, sent: false });
        expect(flow.permissions).toContain('microphone');
        expect(DATA_CATEGORY_IDS as readonly string[]).toContain(flow.dataCategory);
        for (const recipient of flow.recipients) expect(THIRD_PARTY_IDS).toContain(recipient);
      });

      it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
        'leaves no sentence in the %s policy that says the app does not ask for the microphone',
        (locale) => {
          expect(JSON.stringify(POLICY_DOCUMENTS[locale])).not.toMatch(
            SENSOR_WORDS[locale].neverAsks,
          );
        },
      );
    },
  );

  describe.each(
    ON_DEVICE_FLOWS.filter((flow) => flow.id === 'cryMonitor').map(
      (flow) => [flow.id, flow] as const,
    ),
  )('the cry monitor flow %s (docs/design/33 section 12)', (_, flow) => {
    it('uses our own server and is started by the roles that log for the baby', () => {
      expect(flow.modelFrom).toBe('ownServer');
      expect(flow.consentBy).toEqual(['Owner', 'Parent', 'Caregiver']);
      expect(flow.derivedText).toBe('none');
      expect(flow.savedEntries).toBe('cryingSpells');
      expect(flow.platforms).toEqual(['web']);
    });

    it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
      'is described in the %s policy: the sensor, on the device, never recorded, and what is saved',
      (locale) => {
        const document = POLICY_DOCUMENTS[locale];
        const text = JSON.stringify(document);
        const words = SENSOR_WORDS[locale];
        // Its own row of "What we collect".
        const row = JSON.stringify(dataRow(locale, flow.dataCategory));
        expect(row).toMatch(words.sensor);
        expect(row).toMatch(words.onDevice);
        expect(row).toMatch(words.never);
        expect(row).toMatch(words.saved);
        // No sentence may still say the app never asks for the microphone.
        expect(text).not.toMatch(words.neverAsks);
        // The alert to the family goes through the push services, as the other notifications.
        const push = JSON.stringify(recipientRow(locale, 'pushServices'));
        expect(push).toMatch(words.alert);
        // Its legal basis, its retention, its device storage and its limits are stated.
        for (const id of [
          'legal-bases',
          'retention',
          'device-storage',
          'not-medical',
          'security',
        ] as const) {
          expect(JSON.stringify(sectionOf(locale, id)), id).toMatch(words.name);
        }
        expect(JSON.stringify(sectionOf(locale, 'legal-bases'))).toMatch(/art\. 14, § ?1/);
      },
    );
  });

  /* The words the policy must use for the optional phone microphone of the hands-free mode (docs/design/33 section 21). */
  const HANDS_FREE_WORDS: Readonly<Record<Locale, Record<string, RegExp>>> = {
    en: {
      name: /Hands-free mode|hands-free mode/,
      sensor: /microphone/,
      speech: /speech recognition/,
      phones: /iOS and Android apps/,
      noWeb: /hands-free is not in the web app/,
      experimental:
        /experimental feature, off until you turn it on yourself in Settings > Experimental > Hands-free \(experimental\)/,
      askedAgain:
        /if you had turned on the earlier voice test, which logged nothing, or an earlier hands-free that could not pause or resume, you are asked again/,
      purpose:
        /used to log entries by speaking, to stop, pause or resume a running timer, to answer four questions/,
      noAskOnSwitch: /Turning it on asks for no permission/,
      askOnTap: /only when you tap to speak and the permission was not given yet/,
      onDevice: /on the phone itself \(on-device mode\)/,
      noServer: /does not use a server instead/,
      download: /Lotties sends it no audio and no text/,
      never: /never recorded, stored or sent by Lotties/,
      memory: /stays in the app's memory, on that screen, until you leave it/,
      speak: /what you say in Speak is never saved, sent or exported/,
      logs: /it logs it at once for the baby on the screen as an ordinary entry, the same as a tap/,
      synced: /saved on the phone and sent to our server with the next sync/,
      marked: /marked as made by hands-free; the mark holds only the word “handsfree”/,
      stopPauseResume:
        /It can stop a running breastfeed or sleep \(with its night wakings\), and pause or resume a running breastfeed, bottle, sleep or night waking, including one another person started, without changing anything else someone logged/,
      changed: /such an entry is marked as changed by hands-free/,
      others: /It never deletes what someone else logged/,
      undo: /removes only the last entry it made itself on that phone, within 60 minutes and only if nobody changed it/,
      medicine: /It never logs a medicine/,
      guided: /In the guided test, where you read fixed test phrases, nothing is logged/,
      export: /only if you export the results file yourself/,
      exportHolds:
        /the app version, and what the phone reports about its speech recognition \(platform, system version, languages, permission states\); never your account, any baby data or what you said in Speak/,
      optional: /not using it changes nothing else in the app/,
      off: /turn it off at any time/,
      settings: /in the phone's settings/,
      signOut: /Signing out turns it off too/,
    },
    'pt-BR': {
      name: /Modo mãos livres|modo mãos livres/,
      sensor: /microfone/,
      speech: /reconhecimento de fala/,
      phones: /apps de iOS e Android/,
      noWeb: /o Mãos livres não está no app web/,
      experimental:
        /recurso experimental, desligado até você ligá-lo em Ajustes > Experimental > Mãos livres \(experimental\)/,
      askedAgain:
        /se você tinha ligado o teste de voz anterior, que não registrava nada, ou uma versão anterior do Mãos livres, que não pausava nem retomava, ele pergunta de novo/,
      purpose:
        /Serve para registrar falando, para parar, pausar ou retomar um cronômetro em andamento, para responder quatro perguntas/,
      noAskOnSwitch: /Ao ligar, nenhuma permissão é pedida/,
      askOnTap: /quando você toca para falar e a permissão ainda não foi dada/,
      onDevice: /no próprio aparelho \(modo no aparelho\)/,
      noServer: /não usa um servidor no lugar/,
      download: /o Lotties não envia a ele nenhum áudio nem texto/,
      never: /nunca é gravado, guardado ou enviado pelo Lotties/,
      memory: /fica na memória do app, nessa tela, até você sair dela/,
      speak: /o que você fala em Falar nunca é guardado, enviado nem exportado/,
      logs: /ele registra na hora, para o bebê da tela, um registro comum, igual a um toque/,
      synced: /guardado no celular e enviado ao nosso servidor na próxima sincronização/,
      marked: /marcados como feitos pelo Mãos livres; a marca tem só a palavra “handsfree”/,
      stopPauseResume:
        /Ele pode parar uma mamada no peito ou um sono em andamento \(com os despertares noturnos\), e pausar ou retomar uma mamada no peito, uma mamadeira, um sono ou um despertar noturno em andamento, inclusive um que outra pessoa começou, sem mudar mais nada do que alguém registrou/,
      changed: /esse registro fica marcado como alterado pelo Mãos livres/,
      others: /Ele nunca apaga o que outra pessoa registrou/,
      undo: /remove só o último registro que ele mesmo fez naquele celular, em até 60 minutos e só se ninguém o mudou/,
      medicine: /Ele nunca registra remédio/,
      guided: /No teste guiado, em que você lê frases de teste fixas, nada é registrado/,
      export: /só saem do celular se você exportar o arquivo de resultados/,
      exportHolds:
        /a versão do app e o que o celular informa sobre o reconhecimento de fala \(plataforma, versão do sistema, idiomas, situação das permissões\); nunca a sua conta, nenhum dado do bebê nem o que você falou em Falar/,
      optional: /não usar não muda nada no resto do app/,
      off: /desligar quando quiser/,
      settings: /nos ajustes do celular/,
      signOut: /Sair da conta também o desliga/,
    },
  };

  /* The words the policy must use for the wake word's medicine commands (design 33 section 24.4, design 51 section 18.7). */
  const WAKE_MEDICINE_WORDS: Readonly<Record<Locale, Record<string, RegExp>>> = {
    en: {
      tapNever: /It never logs a medicine/,
      dose: /Unlike tap to speak, it can log that the medicine was given \(“gave the medicine”\)/,
      oneOnly: /only when exactly one medicine your family registered is active with a fixed dose/,
      yes: /always only after you say “yes”/,
      copied:
        /copying the registered medicine, prescription and dose as the app's “Give now” button does/,
      reminders: /it can read your own medicine reminders \(how many are due and the next time\)/,
      unsaid: /It never says a medicine's name, an amount or a unit/,
      snapshot:
        /which registered medicines are active, as internal codes without a name or a dose, and the number of medicine reminders due with the next reminder time/,
    },
    'pt-BR': {
      tapNever: /Ele nunca registra remédio/,
      dose: /Diferente do tocar para falar, ela pode registrar que o remédio foi dado \(“dei o remédio”\)/,
      oneOnly: /só quando há exatamente um remédio cadastrado pela sua família ativo com dose fixa/,
      yes: /sempre só depois que você diz “sim”/,
      copied:
        /copiando o remédio, a receita e a dose cadastrados como faz o botão “Dar agora” do app/,
      reminders:
        /pode ler os seus próprios lembretes de remédio \(quantos estão pendentes e o próximo horário\)/,
      unsaid: /Ela nunca diz o nome de um remédio, uma quantidade ou uma unidade/,
      snapshot:
        /quais remédios cadastrados estão ativos, como códigos internos sem nome nem dose, e o número de lembretes de remédio pendentes com o horário do próximo/,
    },
  };

  describe('the wake word medicine commands (docs/design/33 section 24.4)', () => {
    it('only the wake word flows have them, with no new recipient', () => {
      for (const flow of ON_DEVICE_FLOWS) {
        const wake = flow.id === 'wakeWord' || flow.id === 'wakeWordIphone';
        expect(flow.medicines, flow.id).toBe(wake ? 'doseAfterYes' : undefined);
        if (wake) expect(flow.recipients).toEqual([]);
      }
    });

    it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
      'are described in the %s policy',
      (locale) => {
        const row = JSON.stringify(dataRow(locale, 'handsFree'));
        for (const [name, words] of Object.entries(WAKE_MEDICINE_WORDS[locale])) {
          expect(row, name).toMatch(words);
        }
      },
    );
  });

  const ADDED_PHRASE_WORDS: Readonly<Record<Locale, Record<string, RegExp>>> = {
    en: {
      global: /one list that is the same for everyone/,
      ownServer: /download it from our own server with your usual sign-in/,
      nothingSent: /nothing about you, the baby or what you said is sent with that request/,
      kept: /It is kept on the phone until a newer list replaces it or you sign out/,
      iphone: /on the iPhone, a copy also goes into the file the locked phone reads/,
      locked: /never a medicine, an undo or a delete/,
      tap: /tap to speak uses only the ones Lotties has confirmed and the questions/,
      audit: /who on the Lotties team added or published each phrase is recorded on our server/,
      erased: /that link to the person is removed if their account is deleted/,
      asks: /a phrase Lotties added recently\)/,
      snapshot: /together with the extra phrases list described above/,
    },
    'pt-BR': {
      global: /uma lista igual para todos/,
      ownServer: /a baixam do nosso próprio servidor com o seu login de sempre/,
      nothingSent: /nada sobre você, o bebê ou o que você falou é enviado nesse pedido/,
      kept: /Ela fica no celular até uma lista mais nova a substituir ou você sair da conta/,
      iphone: /no iPhone, uma cópia também vai para o arquivo que o celular bloqueado lê/,
      locked: /nunca um remédio, desfazer ou apagar/,
      tap: /o tocar para falar usa só as que o Lotties já confirmou e as perguntas/,
      audit:
        /quem da equipe do Lotties adicionou ou publicou cada frase fica registrado no nosso servidor/,
      erased: /esse vínculo com a pessoa é removido se a conta dela for apagada/,
      asks: /uma frase que o Lotties adicionou há pouco\)/,
      snapshot: /junto com a lista de frases extras descrita acima/,
    },
  };

  describe('the admin-published voice phrases (docs/design/33 section 24.5)', () => {
    it('every voice flow downloads the one global list from our own server, with no new recipient', () => {
      for (const flow of ON_DEVICE_FLOWS) {
        const voice = flow.dataCategory === 'handsFree';
        expect(flow.addedPhrases, flow.id).toBe(voice ? 'globalListOwnServer' : undefined);
        if (voice) expect(flow.recipients).toEqual([]);
      }
    });

    it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
      'are described in the %s policy: the hands-free row and device storage',
      (locale) => {
        const row = JSON.stringify(dataRow(locale, 'handsFree'));
        for (const [name, words] of Object.entries(ADDED_PHRASE_WORDS[locale])) {
          expect(row, name).toMatch(words);
        }
        expect(JSON.stringify(sectionOf(locale, 'device-storage'))).toMatch(
          locale === 'en'
            ? /the list of extra voice phrases Lotties publishes for everyone \(no personal data\)/
            : /a lista de frases de voz extras que o Lotties publica para todos \(sem dados pessoais\)/,
        );
      },
    );
  });

  /* The app's own words that the policy row quotes (Settings path and the first mode), per language. */
  const VOICE_TEST_UI: Readonly<Record<Locale, string>> = {
    en: 'locales/en/voiceLab.json',
    'pt-BR': 'locales/pt-BR/voiceLab.json',
  };
  const SETTINGS_WORD: Readonly<Record<Locale, string>> = { en: 'Settings', 'pt-BR': 'Ajustes' };
  /* Wording of the test builds of the spike that must not come back (the feature ships in the published apps). */
  const TEST_BUILD_WORDS: Readonly<Record<Locale, RegExp>> = {
    en: /test versions?|test builds?/i,
    'pt-BR': /versões de teste|versão de teste/i,
  };

  describe.each(
    ON_DEVICE_FLOWS.filter((flow) => flow.id === 'handsFree').map(
      (flow) => [flow.id, flow] as const,
    ),
  )('the hands-free flow %s (docs/design/33 section 21)', (_, flow) => {
    it('is an experimental feature of the phone apps, uses the phone recogniser on the device and sends nothing', () => {
      expect(flow.status).toBe('experimental');
      expect(flow.platforms).toEqual(['android', 'ios']);
      expect(flow.permissions).toEqual(['microphone', 'speechRecognition']);
      expect(flow.modelFrom).toBe('phoneSystem');
      expect(flow.consentBy).toBe('self');
      expect(flow.derivedText).toBe('memoryUntilExported');
      expect(flow.savedEntries).toBe('spokenCommands');
      expect(flow.recipients).toEqual([]);
    });

    it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
      'is described in the %s policy: optional, experimental, on the device, never sent, how to turn it off',
      (locale) => {
        const words = HANDS_FREE_WORDS[locale];
        const row = JSON.stringify(dataRow(locale, flow.dataCategory));
        for (const [key, pattern] of Object.entries(words)) expect(row, key).toMatch(pattern);
        // It names the switch and the first mode exactly as the app shows them.
        const ui = JSON.parse(
          readFileSync(resolve(__dirname, '..', 'i18n', VOICE_TEST_UI[locale]), 'utf8'),
        ) as {
          voiceLab: { settings: { section: string; switch: string }; modes: { try: string } };
        };
        expect(row).toContain(
          `${SETTINGS_WORD[locale]} > ${ui.voiceLab.settings.section} > ${ui.voiceLab.settings.switch}`,
        );
        expect(row).toContain(ui.voiceLab.modes.try);
        // Nothing in the policy still says it exists only in test versions.
        expect(JSON.stringify(POLICY_DOCUMENTS[locale])).not.toMatch(TEST_BUILD_WORDS[locale]);
        // The note under "What we collect" says where the microphone is asked, per platform.
        const data = JSON.stringify(sectionOf(locale, 'data'));
        for (const key of ['name', 'phones', 'settings'] as const)
          expect(data, key).toMatch(words[key]);
        // The summary, the retention and the security sections name it too.
        const summary = JSON.stringify(POLICY_DOCUMENTS[locale].summary);
        expect(summary).toMatch(words.name);
        expect(summary).toMatch(words.sensor);
        expect(JSON.stringify(sectionOf(locale, 'retention'))).toMatch(words.name);
        expect(JSON.stringify(sectionOf(locale, 'security'))).toMatch(words.phones);
      },
    );
  });

  it('raised the policy version with the optional phone microphone (version 18 of 2026-11-28 or later)', () => {
    expect(Number(PRIVACY_POLICY_VERSION)).toBeGreaterThanOrEqual(18);
    expect(PRIVACY_POLICY_LAST_UPDATED >= '2026-11-28').toBe(true);
  });

  it('raised it again when hands-free started to log (version 19 or later)', () => {
    expect(Number(PRIVACY_POLICY_VERSION)).toBeGreaterThanOrEqual(19);
  });

  it('raised it again when hands-free started to pause and resume others timers (version 20 or later)', () => {
    expect(Number(PRIVACY_POLICY_VERSION)).toBeGreaterThanOrEqual(20);
  });

  it('no longer claims that hands-free only stops what someone else logged', () => {
    for (const locale of ['en', 'pt-BR'] as const) {
      const text = JSON.stringify(POLICY_DOCUMENTS[locale]);
      expect(text).not.toMatch(
        /Apart from that stop|Fora essa parada|finished by hands-free|finalizado pelo Mãos livres/,
      );
    }
  });

  /* The words the policy must use for the accuracy of the estimates (docs/design/33-privacy-audit.md section 20). */
  const DERIVED_WORDS: Readonly<Record<Locale, Record<string, RegExp>>> = {
    en: {
      title: /Accuracy of the estimates/,
      ageBand: /age band/,
      realTime: /real time and the difference in minutes/,
      answer:
        /answer to whether the estimate was right, although the app does not ask for one today/,
      notShown: /not shown in the app and are not part of the export file or the backup/,
      notCombined: /not combined with other families' records/,
      retention:
        /Accuracy of the estimates: each record is deleted once the time its estimate counted from is more than 180 days in the past, but only the next time our server saves a new accuracy record for that baby/,
      noJob:
        /no automatic clean-up in between: if no new record is saved for the baby, they stay until the baby is erased/,
      legal: /accuracy of the estimates[^']*art\. 7, V[^']*art\. 11, I/,
    },
    'pt-BR': {
      title: /Precisão das estimativas/,
      ageBand: /faixa de idade/,
      realTime: /horário real e a diferença em minutos/,
      answer: /resposta sobre se a estimativa acertou, embora o app não peça essa resposta hoje/,
      notShown: /não aparecem no app e não fazem parte do arquivo exportado nem do backup/,
      notCombined: /não são combinados com registros de outras famílias/,
      retention:
        /Precisão das estimativas: cada um desses dados é apagado quando o horário a partir do qual a estimativa contou fica mais de 180 dias no passado, mas só na próxima vez que nosso servidor guardar um novo dado de precisão para esse bebê/,
      noJob:
        /Não há limpeza automática nesse intervalo: se nenhum dado novo for guardado para o bebê, eles ficam até o bebê ser excluído/,
      legal: /precisão das estimativas[^']*art\. 7º, V[^']*art\. 11, I/,
    },
  };

  describe.each(DERIVED_FLOWS.map((flow) => [flow.id, flow] as const))(
    'the derived flow %s (docs/design/33 section 20)',
    (_, flow) => {
      it('is kept on our servers only, with no recipient, never combined across families or exported', () => {
        expect(flow.status).toBe('active');
        expect(flow.trigger).toBe('automatic');
        expect(DATA_CATEGORY_IDS as readonly string[]).toContain(flow.dataCategory);
        expect(flow.recipients).toEqual([]);
        expect(flow.combinedAcrossFamilies).toBe(false);
        expect(flow.shownInApp).toBe(false);
        expect(flow.inExport).toBe(false);
        expect(flow.retention).toBe('deletedOnNextRecord');
        expect(flow.retentionDays).toBe(180);
      });

      it('has the retention lotties.app runs with (deploy/homelab/values/api.yaml)', () => {
        const values = readFileSync(
          resolve(import.meta.dirname, '..', '..', '..', '..', 'deploy/homelab/values/api.yaml'),
          'utf8',
        );
        expect(values).toMatch(/^\s*PredictionOptions__AccuracyTrackingEnabled: "true"\r?$/m);
        expect(values).toMatch(
          new RegExp(
            `^\\s*PredictionOptions__OutcomeRetentionDays: "${flow.retentionDays}"\\r?$`,
            'm',
          ),
        );
      });

      it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
        'is described in the %s policy: what is saved, that it stays out of the app and the export, its basis and retention',
        (locale) => {
          const words = DERIVED_WORDS[locale];
          const row = JSON.stringify(dataRow(locale, flow.dataCategory));
          for (const key of [
            'title',
            'ageBand',
            'realTime',
            'answer',
            'notShown',
            'notCombined',
          ] as const) {
            expect(row, key).toMatch(words[key]);
          }
          expect(JSON.stringify(sectionOf(locale, 'retention'))).toMatch(words.retention);
          expect(JSON.stringify(sectionOf(locale, 'retention'))).toMatch(words.noJob);
          expect(JSON.stringify(sectionOf(locale, 'legal-bases'))).toMatch(words.legal);
        },
      );
    },
  );

  it('raised the policy version with the retention of the accuracy records (version 17 of 2026-11-26 or later)', () => {
    expect(Number(PRIVACY_POLICY_VERSION)).toBeGreaterThanOrEqual(17);
    expect(PRIVACY_POLICY_LAST_UPDATED >= '2026-11-26').toBe(true);
  });

  it('raised the policy version with the accuracy of the estimates (version 16 of 2026-11-25 or later)', () => {
    expect(Number(PRIVACY_POLICY_VERSION)).toBeGreaterThanOrEqual(16);
    expect(PRIVACY_POLICY_LAST_UPDATED >= '2026-11-25').toBe(true);
  });

  it('raised the policy version with the cry monitor (version 3 of 2026-10-24 or later)', () => {
    expect(Number(PRIVACY_POLICY_VERSION)).toBeGreaterThanOrEqual(3);
    expect(PRIVACY_POLICY_LAST_UPDATED >= '2026-10-24').toBe(true);
  });

  it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
    'say in the %s policy that the widget pushes carry no content and stop with the widgets',
    (locale) => {
      const noContent = locale === 'en' ? /message with no content/ : /mensagem sem conteúdo/;
      const stops =
        locale === 'en' ? /last Lotties widget removed/ : /último widget do Lotties foi tirado/;
      expect(JSON.stringify(recipientRow(locale, 'appPushServices'))).toMatch(noContent);
      expect(JSON.stringify(dataRow(locale, 'widgetUpdates'))).toMatch(/Apple/);
      expect(JSON.stringify(dataRow(locale, 'widgetUpdates'))).toMatch(/Google/);
      expect(JSON.stringify(sectionOf(locale, 'retention'))).toMatch(stops);
      expect(JSON.stringify(sectionOf(locale, 'transfers'))).toMatch(
        /Apple Push Notification service/,
      );
      expect(JSON.stringify(sectionOf(locale, 'transfers'))).toMatch(/Firebase Cloud Messaging/);
    },
  );

  it.each(Object.keys(POLICY_DOCUMENTS) as Locale[])(
    'name both apps and both push services for the widget pushes in the %s policy',
    (locale) => {
      // Policy 13 shipped the Android app (Google FCM), policy 14 added the iOS app (Apple APNs): the server sends to
      // both once the flag is on and a channel is configured (docs/design/37b-widget-silent-push.md section 11).
      const noContent = locale === 'en' ? /message with no content/ : /mensagem sem conteúdo/;
      const firebaseDocs =
        locale === 'en' ? /per Firebase's documentation/ : /segundo a documentação do Firebase/;
      const recipient = JSON.stringify(recipientRow(locale, 'appPushServices'));
      for (const row of [recipient, JSON.stringify(dataRow(locale, 'widgetUpdates'))]) {
        expect(row).toMatch(/iOS/);
        expect(row).toMatch(/Android/);
      }
      expect(recipient).toMatch(/Apple Push Notification service/);
      expect(recipient).toMatch(/Google Firebase Cloud Messaging/);
      expect(recipient).toMatch(noContent);
      expect(recipient).toMatch(firebaseDocs);
    },
  );

  it('name the countries question for every recipient abroad in the transfers section', () => {
    // Every recipient here may process data outside Brazil; the transfers section must exist and
    // cite LGPD art. 33 in each language.
    expect(THIRD_PARTIES.some((party) => party.abroad)).toBe(true);
    for (const document of Object.values(POLICY_DOCUMENTS)) {
      const transfers = document.sections.find((section) => section.id === 'transfers');
      expect(JSON.stringify(transfers)).toMatch(/art\. 33/);
    }
  });
});
