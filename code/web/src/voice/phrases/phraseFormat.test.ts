import { describe, expect, it } from 'vitest';
import {
  EMPTY_PHRASE_DOCUMENT,
  entriesOf,
  PHRASE_LIMITS,
  readPhraseDocument,
  readPhraseDocumentText,
  readPhraseEntry,
  utf8Bytes,
} from './phraseFormat';

/* The document shape of schema 1 (docs/design/53-voice-synonym-catalog.md sections 3.2 and 5.5). */

const document = {
  format: 'lotties-voice-phrases',
  schema: 1,
  version: 7,
  publishedAt: '2026-12-20T14:03:00Z',
  languages: {
    'pt-BR': [
      {
        id: '0b9c',
        phrase: 'fralda de caca',
        intent: 'diaper',
        slots: { diaper: 'dirty' },
        trusted: false,
      },
    ],
    en: [],
  },
};

describe('readPhraseDocument', () => {
  it('reads the example of design 53 section 3.2', () => {
    const read = readPhraseDocument(document);
    expect(read?.version).toBe(7);
    expect(entriesOf(read!, 'pt-BR')).toHaveLength(1);
    expect(entriesOf(read!, 'en')).toEqual([]);
    expect(entriesOf(read!, 'es')).toEqual([]);
  });

  it('reads version 0 and ignores unknown top-level members', () => {
    expect(readPhraseDocument(EMPTY_PHRASE_DOCUMENT)?.version).toBe(0);
    expect(
      readPhraseDocument({ ...document, publishedAt: undefined, extra: 1 })?.publishedAt,
    ).toBeNull();
  });

  it.each([
    ['not an object', null],
    ['an array', []],
    ['another format', { ...document, format: 'lotties-backup' }],
    ['a newer schema', { ...document, schema: 2 }],
    ['the schema as text', { ...document, schema: '1' }],
    ['a negative version', { ...document, version: -1 }],
    ['a fractional version', { ...document, version: 1.5 }],
    ['a date that is not text', { ...document, publishedAt: 5 }],
    ['languages not an object', { ...document, languages: [] }],
    ['a language that is not a list', { ...document, languages: { 'pt-BR': {} } }],
  ])('ignores the whole document: %s', (_, value) => {
    expect(readPhraseDocument(value)).toBeNull();
  });

  it('never reads an inherited language', () => {
    const read = readPhraseDocument(
      JSON.parse(
        '{"format":"lotties-voice-phrases","schema":1,"version":1,"languages":{"__proto__":[1]}}',
      ),
    );
    expect(read).not.toBeNull();
    expect(entriesOf(read!, '__proto__')).toEqual([1]);
    expect(entriesOf(read!, 'constructor')).toEqual([]);
  });
});

describe('readPhraseDocumentText', () => {
  it('reads JSON text', () => {
    expect(readPhraseDocumentText(JSON.stringify(document))?.version).toBe(7);
  });

  it('ignores text that is not JSON', () => {
    expect(readPhraseDocumentText('{"format":')).toBeNull();
  });

  it('refuses a document over 256 KiB unread', () => {
    const big = JSON.stringify({
      ...document,
      padding: 'x'.repeat(PHRASE_LIMITS.phoneDocumentBytes),
    });
    expect(readPhraseDocumentText(big)).toBeNull();
    // Multi-byte characters count as their UTF-8 bytes.
    const accents = JSON.stringify({
      ...document,
      padding: 'ç'.repeat(PHRASE_LIMITS.phoneDocumentBytes / 2),
    });
    expect(accents.length).toBeLessThan(PHRASE_LIMITS.phoneDocumentBytes);
    expect(readPhraseDocumentText(accents)).toBeNull();
  });

  it('counts UTF-8 bytes', () => {
    expect(utf8Bytes('a')).toBe(1);
    expect(utf8Bytes('ç')).toBe(2);
    expect(utf8Bytes('€')).toBe(3);
    expect(utf8Bytes('😀')).toBe(4);
  });
});

describe('readPhraseEntry', () => {
  const entry = document.languages['pt-BR'][0];

  it('reads an entry', () => {
    expect(readPhraseEntry(entry)).toEqual(entry);
  });

  it.each([
    ['no id', { ...entry, id: '' }],
    ['a long id', { ...entry, id: 'x'.repeat(65) }],
    ['a phrase that is not text', { ...entry, phrase: 3 }],
    ['an intent that is not text', { ...entry, intent: null }],
    ['slots that are a list', { ...entry, slots: [] }],
    ['trusted as text', { ...entry, trusted: 'true' }],
    ['not an object', 'fralda de caca'],
  ])('refuses %s', (_, value) => {
    expect(readPhraseEntry(value)).toBeNull();
  });
});
