import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { enCatalog } from '../i18n/catalogEn';
import { ptBRCatalog } from '../i18n/catalogPtBR';
import { parseWakeAlternatives } from '../handsFree/wakeParser';
import { parseTapAlternatives } from '../voice/tapParser';
import {
  VOICE_ASSISTANTS,
  VOICE_COMMANDS,
  VOICE_TOPICS,
  commandsOf,
  defaultAssistant,
  shownAssistants,
  type HandsFreeKind,
  type VoiceCommandShape,
  type WakeKind,
} from './voiceCommands';

/*
 * Drift guard of the Voice commands page (docs/VOICE-COMMANDS.md): every intent, tool, Siri phrase
 * and Android shortcut it names exists in the repository files the assistants are built from, every
 * one of those is listed, and every text has its English and Portuguese version.
 */

const REPO = resolve(__dirname, '..', '..', '..', '..');
const read = (path: string) => readFileSync(resolve(REPO, path), 'utf8');

const all = (assistant: keyof typeof VOICE_COMMANDS): readonly VoiceCommandShape[] =>
  VOICE_COMMANDS[assistant];

function matches(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((match) => match[1]);
}

interface AlexaModel {
  interactionModel: { languageModel: { intents: { name: string }[] } };
}

function alexaIntents(file: string): Set<string> {
  const model = JSON.parse(read(file)) as AlexaModel;
  return new Set(
    model.interactionModel.languageModel.intents
      .map((intent) => intent.name)
      .filter((name) => !name.startsWith('AMAZON.')),
  );
}

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();

/** The string at `path` (`a.b.c`) of a catalog, or undefined. */
function at(catalog: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        typeof node === 'object' && node !== null && Object.hasOwn(node, key)
          ? (node as Record<string, unknown>)[key]
          : undefined,
      catalog,
    );
}

function leaves(node: unknown, prefix = ''): string[] {
  if (typeof node !== 'object' || node === null) return [prefix];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

describe('voice commands catalog', () => {
  it('lists exactly the custom intents of both Alexa models', () => {
    const en = alexaIntents('alexa/interaction-model.en-US.json');
    const pt = alexaIntents('alexa/interaction-model.pt-BR.json');
    expect(sorted(pt)).toEqual(sorted(en));
    const listed = all('alexa').map((command) => command.alexaIntent);
    expect(listed.every((intent) => typeof intent === 'string')).toBe(true);
    expect(sorted(listed as string[])).toEqual(sorted(en));
  });

  it('names only MCP tools that exist, and never a medication tool', () => {
    const source = read('code/api/src/Lotties.Api/Assistants/Mcp/McpToolCatalog.cs');
    const tools = matches(source, /\b(?:Read|Write)\(\s*"([a-z_]+)"/g);
    expect(tools.length).toBeGreaterThan(20);
    for (const tool of tools) expect(tool).not.toMatch(/medic/);
    for (const assistant of VOICE_ASSISTANTS) {
      for (const command of all(assistant)) {
        for (const tool of command.tools ?? [])
          expect(tools, `${assistant}: ${tool}`).toContain(tool);
      }
    }
  });

  it('lists exactly the spoken Siri phrases, with tools the Siri intents call', () => {
    const phrases = (lang: string) =>
      matches(read(`code/mobile/ios/App/App/${lang}.lproj/AppShortcuts.strings`), /^"(.+?)"\s*=/gm);
    expect(sorted(phrases('pt-BR'))).toEqual(sorted(phrases('en')));
    const listed = all('siri').flatMap((command) => command.siriPhrases ?? []);
    expect(sorted(listed)).toEqual(sorted(phrases('en')));
    const intents = read('code/mobile/ios/App/App/LottiesSiriIntents.swift');
    for (const command of all('siri')) {
      for (const tool of command.tools ?? []) expect(intents).toContain(`"${tool}"`);
    }
  });

  it('lists exactly the Android shortcuts, with the tools the voice catalog calls', () => {
    const xml = read('code/mobile/android/app/src/main/res/xml/shortcuts.xml');
    const ids = matches(xml, /android:shortcutId="([a-z_]+)"/g);
    const listed = all('android').flatMap((command) =>
      command.androidShortcut ? [command.androidShortcut] : [],
    );
    expect(sorted(listed)).toEqual(sorted(ids));
    const catalog = read(
      'code/mobile/android/app/src/main/java/app/lotties/app/voice/VoiceCatalog.kt',
    );
    for (const command of all('android')) {
      for (const tool of command.tools ?? []) expect(catalog).toContain(`"${tool}"`);
    }
  });

  it('has every text in English and Portuguese, and no text it does not use', () => {
    const used = new Set<string>();
    for (const assistant of VOICE_ASSISTANTS) {
      used.add(`voiceCommands.tabs.${assistant}`);
      used.add(`voiceCommands.status.${assistant}`);
      used.add(`voiceCommands.start.${assistant}`);
      for (const command of all(assistant)) {
        used.add(`voiceCommands.say.${command.say}`);
        used.add(`voiceCommands.actions.${command.action}.does`);
        used.add(`voiceCommands.actions.${command.action}.answer`);
      }
    }
    for (const topic of VOICE_TOPICS) used.add(`voiceCommands.topics.${topic}`);
    for (const key of used) {
      for (const catalog of [enCatalog, ptBRCatalog]) {
        const text = at(catalog, key);
        expect(typeof text === 'string' && text.trim().length > 0, key).toBe(true);
      }
    }
    const en = leaves(at(enCatalog, 'voiceCommands'), 'voiceCommands');
    const pt = leaves(at(ptBRCatalog, 'voiceCommands'), 'voiceCommands');
    expect(sorted(pt)).toEqual(sorted(en));
    const perCommand = en.filter((key) => /^voiceCommands\.(say|actions)\./.test(key));
    expect(perCommand.filter((key) => !used.has(key))).toEqual([]);
  });

  it('groups by topic and opens on the assistant of this device', () => {
    expect(commandsOf('alexa', 'medication').map((command) => command.say)).toEqual([
      'alexaMedicationLog',
      'alexaMedicationReminder',
    ]);
    // Siri and Android have no medicine command by design (docs/design/32-assistants.md).
    for (const assistant of ['siri', 'android'] as const) {
      expect(commandsOf(assistant, 'medication').map((command) => command.action)).toEqual([
        'medicationNotAvailable',
      ]);
    }
    expect(defaultAssistant('ios')).toBe('siri');
    expect(defaultAssistant('android')).toBe('android');
    expect(defaultAssistant(null)).toBe('alexa');
  });

  it('lists hands-free phrases tap and speak understands as the listed command, in both languages', () => {
    const quoted = (text: string) => [...text.matchAll(/“([^”]+)”/g)].map((m) => m[1]);
    const kinds = new Set<HandsFreeKind>();
    for (const command of all('handsfree')) {
      const kind = command.handsFree;
      if (!kind) continue;
      kinds.add(kind);
      for (const [catalog, locale] of [
        [enCatalog, 'en'],
        [ptBRCatalog, 'pt-BR'],
      ] as const) {
        const phrases = quoted(String(at(catalog, `voiceCommands.say.${command.say}`)));
        expect(phrases.length, `${locale} ${command.say}`).toBeGreaterThan(0);
        for (const phrase of phrases) {
          // Read as tap and speak reads it (the strict rules, docs/design/49b section 3a); that each one also logs
          // or answers through the whole pipeline is handsFree/tapPipeline.test.ts.
          const { result } = parseTapAlternatives([phrase], {
            locale,
            units: 'metric',
            running: kind === 'nursing_stop' ? { nursing: true } : undefined,
          });
          expect(
            result.outcome === 'command' ? result.command.kind : result,
            `${locale}: ${phrase}`,
          ).toBe(kind);
        }
      }
    }
    // Every command of the parser is listed, and nothing else.
    expect(sorted(kinds)).toEqual(
      sorted([
        'bottle',
        'nursing_start',
        'nursing_stop',
        'sleep_start',
        'sleep_end',
        'diaper',
        'ask_milk_today',
        'ask_last_feed',
        'ask_last_diaper',
        'ask_last_sleep',
        'undo',
        'pause',
        'resume',
      ]),
    );
    const medication: readonly VoiceCommandShape[] = commandsOf('handsfree', 'medication');
    expect(medication.map((command) => command.handsFree)).toEqual([undefined]);
  });

  it('shows the hands-free tab only where hands-free exists, and the wake word tab only with it', () => {
    expect(shownAssistants(false)).toEqual(['siri', 'alexa', 'android']);
    expect(shownAssistants(true)).toEqual(['siri', 'alexa', 'android', 'handsfree']);
    expect(shownAssistants(false, true)).toEqual(['siri', 'alexa', 'android']);
    expect(shownAssistants(true, true)).toEqual(['siri', 'alexa', 'android', 'handsfree', 'wake']);
  });

  it('lists wake word phrases the wake parser reads as the listed command, in the catalog language', () => {
    // docs/design/51-wake-word.md: the wake word itself is part of every quoted phrase; not yet run on a phone.
    const quoted = (text: string) => [...text.matchAll(/“([^”]+)”/g)].map((m) => m[1]);
    const kinds = new Set<WakeKind>();
    for (const command of all('wake')) {
      const kind = command.wake;
      if (!kind) continue;
      kinds.add(kind);
      for (const [catalog, locale] of [
        [enCatalog, 'en'],
        [ptBRCatalog, 'pt-BR'],
      ] as const) {
        const text = String(at(catalog, `voiceCommands.say.${command.say}`));
        const phrases = quoted(text);
        expect(phrases.length, `${locale} ${command.say}`).toBeGreaterThan(0);
        for (const phrase of phrases) {
          expect(phrase.toLowerCase(), phrase).toMatch(locale === 'en' ? /^lotties, / : /^lótis, /);
          const { result } = parseWakeAlternatives([phrase], {
            locale,
            units: 'metric',
            running: { nursing: kind === 'nursing_stop', sleep: kind === 'sleep_end' },
          });
          const got =
            result.outcome === 'command'
              ? result.command.kind
              : result.outcome === 'session'
                ? `${result.control}_listening`
                : result;
          expect(got, `${locale}: ${phrase}`).toBe(kind);
          // A phrase worded as a statement (it could be a question) asks for a yes: the page says so.
          const { statement } = parseWakeAlternatives([phrase], {
            locale,
            units: 'metric',
            running: { nursing: kind === 'nursing_stop', sleep: kind === 'sleep_end' },
          });
          const writes = ![
            'ask_last_feed',
            'ask_milk_today',
            'ask_last_diaper',
            'ask_last_sleep',
            'ask_medication_reminder',
            'stop_listening',
            'pause_listening',
          ].includes(kind);
          if (statement && writes) {
            expect(text, `${locale}: ${phrase}`).toMatch(
              locale === 'en' ? /asks for a yes first/ : /pede um sim antes/,
            );
          }
        }
      }
    }
    expect(sorted(kinds)).toEqual(
      sorted([
        'bottle',
        'nursing_start',
        'nursing_stop',
        'sleep_start',
        'sleep_end',
        'diaper',
        'ask_milk_today',
        'ask_last_feed',
        'ask_last_diaper',
        'ask_last_sleep',
        'undo',
        'pause',
        'resume',
        'stop_listening',
        'pause_listening',
        'log_medication',
        'ask_medication_reminder',
      ]),
    );
    // Design 51 section 18.7: the two exact sentences, and the note that nothing else about a medicine logs.
    const wakeMedication: readonly VoiceCommandShape[] = commandsOf('wake', 'medication');
    expect(wakeMedication.map((command) => command.wake)).toEqual([
      'log_medication',
      'ask_medication_reminder',
      undefined,
    ]);
    for (const catalog of [enCatalog, ptBRCatalog]) {
      expect(String(at(catalog, 'voiceCommands.actions.wakeMedicationLog.does'))).toMatch(
        /not yet tried on a phone|ainda não testado num celular/,
      );
    }
  });

  it("names the lock screen widget's buttons as the iPhone widget shows them (design 51 T13)", () => {
    const swift = read(
      'code/mobile/ios/Wake/LottiesWakeCore/Sources/LottiesWakeCore/LockScreenCommands.swift',
    );
    const enumBody =
      /public enum Command: String, Equatable, CaseIterable \{([\s\S]*?)\n {4}\}/.exec(swift);
    const cases = matches(enumBody?.[1] ?? '', /^\s+case (\w+)$/gm);
    const listed = all('wake').filter((command) => command.lockWidget);
    expect(listed.map((command) => command.say)).toEqual(['wakeLockWidget']);
    const buttons = listed.flatMap((command) => command.lockWidget ?? []);
    expect(sorted(buttons)).toEqual(sorted(cases));
    expect(cases.length).toBe(4);
    for (const button of buttons) {
      const text = new RegExp(
        String.raw`case \.${button}: return CommandText\(pt: "([^"]+)", en: "([^"]+)"\)`,
      ).exec(swift);
      expect(text, button).not.toBeNull();
      const [, pt, en] = text ?? [];
      expect(String(at(ptBRCatalog, 'voiceCommands.say.wakeLockWidget'))).toContain(pt);
      expect(String(at(enCatalog, 'voiceCommands.say.wakeLockWidget'))).toContain(en);
    }
    for (const catalog of [enCatalog, ptBRCatalog]) {
      expect(String(at(catalog, 'voiceCommands.actions.wakeLockWidget.does'))).toMatch(
        /not yet tried on a phone|ainda não testado num celular/,
      );
    }
    // Only in the wake variant: the prepare script adds it, the normal widget bundle never names it.
    expect(read('code/mobile/ios/Wake/scripts/prepare_wake_variant.py')).toContain(
      'LottiesCommandsWidget',
    );
    expect(read('code/mobile/ios/App/LottiesWidgets/LottiesWidgets.swift')).not.toContain(
      'LottiesCommandsWidget',
    );
  });
});
