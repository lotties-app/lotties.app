/*
 * The voice phrases document, schema 1 (docs/design/53-voice-synonym-catalog.md sections 3.2 and 5.5): one immutable
 * JSON document per published version, read by every phone before it uses an entry (phraseGate.ts `applyPhrases`).
 * This module checks only the shape: a document with a wrong `format`, an unknown `schema`, a bad `version` or a
 * language that is not a list is ignored as a whole (the caller keeps its last good copy or none); each entry is checked
 * on its own later, and only that entry is dropped. Pure, no I/O; it also runs in the iPhone's JavaScriptCore core.
 */

export const PHRASE_FORMAT = 'lotties-voice-phrases';

/** The schema this build reads (`?schema=1`); a document with another one is ignored (design 53 section 2.6). */
export const PHRASE_SCHEMA = 1;

/** The limits of design 53 section 3.2, checked by the server and again by each phone. */
export const PHRASE_LIMITS = {
  /** Entries per language. */
  entriesPerLanguage: 200,
  /** Entries with an `{amount}` slot per language. */
  amountPerLanguage: 4,
  /** What the server publishes at most (UTF-8 bytes). */
  documentBytes: 64 * 1024,
  /** What a phone reads at most: anything larger is refused unread. */
  phoneDocumentBytes: 256 * 1024,
  /** Words of a phrase, the slot included. */
  phraseWords: 8,
  /** Characters of a phrase (NFC). */
  phraseChars: 60,
  /** Length of an entry id. */
  idChars: 64,
} as const;

/** A document as the shape check accepts it: the entries are still unchecked (phraseGate.ts checks each one). */
export interface RawPhraseDocument {
  format: typeof PHRASE_FORMAT;
  schema: typeof PHRASE_SCHEMA;
  /** 0 is the built-in empty document (the feature off, or nothing published). */
  version: number;
  publishedAt: string | null;
  /** Per language tag, the entries as they came (own keys only). */
  languages: Readonly<Record<string, readonly unknown[]>>;
}

/** One entry once its shape is known (S1 and the rest are checked in phraseGate.ts). */
export interface PhraseEntry {
  id: string;
  phrase: string;
  intent: string;
  slots: Readonly<Record<string, unknown>>;
  trusted: boolean;
}

/** Version 0: no phrase at all, so every phone has one code path. */
export const EMPTY_PHRASE_DOCUMENT: RawPhraseDocument = {
  format: PHRASE_FORMAT,
  schema: PHRASE_SCHEMA,
  version: 0,
  publishedAt: null,
  languages: {},
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const own = (record: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** The document's shape, or null when it must be ignored as a whole. Unknown top-level members are ignored. */
export function readPhraseDocument(value: unknown): RawPhraseDocument | null {
  if (!isRecord(value)) return null;
  if (own(value, 'format') !== PHRASE_FORMAT) return null;
  if (own(value, 'schema') !== PHRASE_SCHEMA) return null;
  const version = own(value, 'version');
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) return null;
  const publishedAt = own(value, 'publishedAt') ?? null;
  if (publishedAt !== null && typeof publishedAt !== 'string') return null;
  const languages = own(value, 'languages');
  if (!isRecord(languages)) return null;
  const lists: Record<string, readonly unknown[]> = {};
  for (const [tag, entries] of Object.entries(languages)) {
    if (!Array.isArray(entries)) return null;
    Object.defineProperty(lists, tag, { value: entries, enumerable: true });
  }
  return { format: PHRASE_FORMAT, schema: PHRASE_SCHEMA, version, publishedAt, languages: lists };
}

/** UTF-8 length of `text` without TextEncoder (the JavaScriptCore core has no DOM). */
export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** The document from its JSON text: null when it is too large (unread), not JSON, or of the wrong shape. */
export function readPhraseDocumentText(text: string): RawPhraseDocument | null {
  // A UTF-8 character is at most 4 bytes and at least one UTF-16 unit: a cheap bound before counting.
  if (text.length > PHRASE_LIMITS.phoneDocumentBytes) return null;
  if (utf8Bytes(text) > PHRASE_LIMITS.phoneDocumentBytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return readPhraseDocument(parsed);
}

/** The entries of one language tag ("pt-BR", "en"), empty when the document has none. */
export function entriesOf(document: RawPhraseDocument, language: string): readonly unknown[] {
  return Object.hasOwn(document.languages, language) ? document.languages[language] : [];
}

/** One entry's shape (id, phrase, intent, slots, trusted), or null. */
export function readPhraseEntry(value: unknown): PhraseEntry | null {
  if (!isRecord(value)) return null;
  const id = own(value, 'id');
  const phrase = own(value, 'phrase');
  const intent = own(value, 'intent');
  const slots = own(value, 'slots');
  const trusted = own(value, 'trusted');
  if (typeof id !== 'string' || id.length === 0 || id.length > PHRASE_LIMITS.idChars) return null;
  if (typeof phrase !== 'string' || typeof intent !== 'string') return null;
  if (!isRecord(slots) || typeof trusted !== 'boolean') return null;
  return { id, phrase, intent, slots, trusted };
}
