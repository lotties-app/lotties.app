import { describe, expect, it, vi } from 'vitest';
import { fetchModelWords, modelWordsPath, parseModelWords } from './modelWords';

describe('the speech model word list', () => {
  it('lives next to the model zip, by the pin of each language', () => {
    expect(modelWordsPath('pt-BR', '/')).toMatch(
      /^\/models\/wake\/vosk-model-small-pt-0\.3-6e1ce909032e\.words\.txt$/,
    );
    expect(modelWordsPath('en', '/app')).toMatch(/^\/app\/models\/wake\/.+\.words\.txt$/);
  });

  it('reads one word per line, NFC', () => {
    const words = parseModelWords('mama\u0301\nfralda\n\n');
    expect([...words]).toEqual(['mamá', 'fralda']);
  });

  it('is missing on a 404 or an HTML page, failed on another error', async () => {
    const answer = (body: string, status: number, type = 'text/plain') =>
      vi.fn(async () => new Response(body, { status, headers: { 'Content-Type': type } }));
    expect(await fetchModelWords('/x', answer('', 404))).toBe('missing');
    expect(await fetchModelWords('/x', answer('<!doctype html>', 200, 'text/html'))).toBe(
      'missing',
    );
    expect(await fetchModelWords('/x', answer('<html>', 200))).toBe('missing');
    expect(await fetchModelWords('/x', answer('', 500))).toBe('failed');
    expect(await fetchModelWords(null, answer('a', 200))).toBe('missing');
    const words = await fetchModelWords('/x', answer('a\nb\n', 200));
    expect(words instanceof Set && [...words]).toEqual(['a', 'b']);
  });
});
