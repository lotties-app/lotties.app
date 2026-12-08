// The word list of a pinned Vosk model (docs/design/53-voice-synonym-catalog.md section 5.4, task V8), written next to
// the model zip by scripts/fetch-wake-model.mjs in the web Dockerfile's wake-model stage, at image build time only:
// never committed. The admin screen of the voice phrases (V9) reads it to warn about words the model lacks.
//
// Where the vocabulary lives: the CI check (scripts/wake-model-check.py) asks Vosk itself (vosk_model_find_word), which
// looks words up in the model's word symbol table. Vosk reads that table from graph/words.txt when the model has one,
// otherwise from the output symbols of its graph FST (HCLG.fst, or Gr.fst in a lookahead model). This module reads the
// same sources in the same order, from the zip, without Vosk: words.txt (text, "word id" per line), else the output
// symbol table embedded in the OpenFst binary header of HCLG.fst or Gr.fst. Which one each pinned model actually has
// is UNVERIFIED from the repository (no model is downloaded here); the stage fails if none yields a word.
//
// Output format: UTF-8, one word per line, sorted by code point, unique, ending with a newline; Kaldi's non-words
// (<eps>, <s>, </s>, #0 and other # disambiguation symbols) left out; [unk] kept when the model has it.

import { inflateRawSync } from 'node:zlib';

/** Kaldi symbols that are never words a person says. */
export function isWord(symbol) {
  return symbol !== '' && symbol !== '<eps>' && symbol !== '<s>' && symbol !== '</s>' && !symbol.startsWith('#');
}

/** The served file name of a model's word list (next to wakeModelFileName's zip). */
export function wakeWordsFileName(pin) {
  if (!pin.sha256) return null;
  return `${pin.name}-${pin.sha256.slice(0, 12)}.words.txt`;
}

/** The words of a Kaldi words.txt ("word id" per line). */
export function wordsFromWordsTxt(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/)[0] ?? '')
    .filter(isWord);
}

const FST_MAGIC = 2125659606;
const SYMBOL_TABLE_MAGIC = 2125658996;
const HAS_ISYMBOLS = 1;
const HAS_OSYMBOLS = 2;

/**
 * The words of the output symbol table embedded in an OpenFst binary file (FstHeader, then the input and output
 * SymbolTable when the header's flags say so), or null when it has none. Throws on a malformed file.
 */
export function wordsFromFst(buffer) {
  let at = 0;
  const need = (n) => {
    if (at + n > buffer.length) throw new Error('truncated FST header');
  };
  const int32 = () => {
    need(4);
    const v = buffer.readInt32LE(at);
    at += 4;
    return v;
  };
  const int64 = () => {
    need(8);
    const v = buffer.readBigInt64LE(at);
    at += 8;
    return v;
  };
  const string = () => {
    const length = int32();
    if (length < 0) throw new Error('negative string length');
    need(length);
    const s = buffer.toString('utf8', at, at + length);
    at += length;
    return s;
  };
  const symbolTable = () => {
    if (int32() !== SYMBOL_TABLE_MAGIC) throw new Error('not an OpenFst symbol table');
    string(); // name
    int64(); // available key
    const size = int64();
    if (size < 0n) throw new Error('negative symbol table size');
    const words = [];
    for (let i = 0n; i < size; i++) {
      const symbol = string();
      int64(); // key
      words.push(symbol);
    }
    return words;
  };

  if (int32() !== FST_MAGIC) throw new Error('not an OpenFst binary file');
  string(); // fst type
  string(); // arc type
  int32(); // version
  const flags = int32();
  int64(); // properties (uint64)
  int64(); // start
  int64(); // states
  int64(); // arcs
  if (flags & HAS_ISYMBOLS) symbolTable();
  if (!(flags & HAS_OSYMBOLS)) return null;
  return symbolTable().filter(isWord);
}

/** The entries of a zip (central directory), `Map<name, { method, compressedSize, offset }>`. No zip64. */
export function zipEntries(zip) {
  const min = Math.max(0, zip.length - 22 - 0xffff);
  let end = -1;
  for (let i = zip.length - 22; i >= min; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('no zip end of central directory');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('bad zip central directory');
    const method = zip.readUInt16LE(at + 10);
    const compressedSize = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const offset = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    entries.set(name, { method, compressedSize, offset });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** The bytes of one zip entry (stored or deflated). */
export function zipRead(zip, entry) {
  const { method, compressedSize, offset } = entry;
  if (zip.readUInt32LE(offset) !== 0x04034b50) throw new Error('bad zip local header');
  const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
  const data = zip.subarray(start, start + compressedSize);
  if (method === 0) return Buffer.from(data);
  if (method === 8) return inflateRawSync(data);
  throw new Error(`unsupported zip method ${method}`);
}

/** Where Vosk takes the word symbols from, in its order, relative to the model folder. */
export const VOCABULARY_SOURCES = ['graph/words.txt', 'words.txt', 'graph/HCLG.fst', 'HCLG.fst', 'graph/Gr.fst', 'Gr.fst'];

/**
 * The model's words from its zip (top-level folder `modelName`): `{ source, words }` with the words sorted and unique,
 * or `{ problem }`.
 */
export function modelWords(zip, modelName) {
  let entries;
  try {
    entries = zipEntries(zip);
  } catch (error) {
    return { problem: `unreadable zip: ${error.message}` };
  }
  for (const source of VOCABULARY_SOURCES) {
    const entry = entries.get(`${modelName}/${source}`);
    if (!entry) continue;
    let words;
    try {
      const bytes = zipRead(zip, entry);
      words = source.endsWith('.txt') ? wordsFromWordsTxt(bytes.toString('utf8')) : wordsFromFst(bytes);
    } catch (error) {
      return { problem: `${source}: ${error.message}` };
    }
    if (words && words.length > 0) {
      const sorted = [...new Set(words)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      return { source, words: sorted };
    }
  }
  return { problem: `no word list in the model (looked for ${VOCABULARY_SOURCES.join(', ')})` };
}

/** The served text: one word per line, ending with a newline. */
export function wordsFileText(words) {
  return `${words.join('\n')}\n`;
}
