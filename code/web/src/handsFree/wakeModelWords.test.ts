import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  modelWords,
  wakeWordsFileName,
  wordsFileText,
  wordsFromFst,
  wordsFromWordsTxt,
} from '../../scripts/wake-model-words.mjs';

/** A minimal zip (no CRC check is made by the reader, so CRC is 0). */
function zip(files: Record<string, Buffer>, deflate = true): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = deflate ? deflateRawSync(content) : content;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function int32(v: number) {
  const b = Buffer.alloc(4);
  b.writeInt32LE(v);
  return b;
}
function int64(v: number) {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(v));
  return b;
}
function str(s: string) {
  const bytes = Buffer.from(s, 'utf8');
  return Buffer.concat([int32(bytes.length), bytes]);
}
function symbols(list: string[]) {
  return Buffer.concat([
    int32(2125658996),
    str('words'),
    int64(list.length),
    int64(list.length),
    ...list.flatMap((s, i) => [str(s), int64(i)]),
  ]);
}
function fst(flags: number, isyms: string[], osyms: string[]) {
  return Buffer.concat([
    int32(2125659606),
    str('const'),
    str('standard'),
    int32(2),
    int32(flags),
    int64(0),
    int64(0),
    int64(1),
    int64(0),
    ...(flags & 1 ? [symbols(isyms)] : []),
    ...(flags & 2 ? [symbols(osyms)] : []),
    Buffer.from('arcs follow'),
  ]);
}

describe('wake-model-words.mjs', () => {
  it('reads words.txt, leaving out Kaldi non-words', () => {
    expect(wordsFromWordsTxt('<eps> 0\nmamadeira 1\r\n[unk] 2\n#0 3\n<s> 4\n</s> 5\n\nfralda 6\n')).toEqual([
      'mamadeira',
      '[unk]',
      'fralda',
    ]);
  });

  it('reads the output symbols of an OpenFst header, after the input symbols', () => {
    expect(wordsFromFst(fst(3, ['a', 'b'], ['<eps>', 'lótis', 'sim', '#0']))).toEqual(['lótis', 'sim']);
    expect(wordsFromFst(fst(1, ['a'], []))).toBeNull();
    expect(() => wordsFromFst(Buffer.from('nope nope nope'))).toThrow(/not an OpenFst/);
    expect(() => wordsFromFst(fst(2, [], ['x']).subarray(0, 70))).toThrow(/truncated/);
  });

  it('prefers graph/words.txt, as Vosk does, and sorts and dedupes', () => {
    const z = zip({
      'm/graph/Gr.fst': fst(2, [], ['ignored']),
      'm/graph/words.txt': Buffer.from('<eps> 0\nsim 1\nnão 2\nsim 3\n'),
    });
    expect(modelWords(z, 'm')).toEqual({ source: 'graph/words.txt', words: ['não', 'sim'] });
  });

  it('falls back to Gr.fst output symbols, stored or deflated', () => {
    for (const deflate of [true, false]) {
      const z = zip({ 'm/graph/Gr.fst': fst(2, [], ['<eps>', 'yes', 'no']) }, deflate);
      expect(modelWords(z, 'm')).toEqual({ source: 'graph/Gr.fst', words: ['no', 'yes'] });
    }
  });

  it('reports a model with no word list or an unreadable zip', () => {
    expect(modelWords(zip({ 'm/am/final.mdl': Buffer.from('x') }), 'm').problem).toMatch(/no word list/);
    expect(modelWords(Buffer.from('not a zip at all, long enough to scan'), 'm').problem).toMatch(/unreadable zip/);
  });

  it('names the file after the zip and writes one word per line', () => {
    expect(wakeWordsFileName({ name: 'vosk-model-small-pt-0.3', sha256: 'abcdef0123456789'.padEnd(64, '0') })).toBe(
      'vosk-model-small-pt-0.3-abcdef012345.words.txt',
    );
    expect(wakeWordsFileName({ name: 'x', sha256: null })).toBeNull();
    expect(wordsFileText(['a', 'b'])).toBe('a\nb\n');
  });
});
