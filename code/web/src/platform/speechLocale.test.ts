import { describe, expect, it } from 'vitest';
import { recognizerTag } from './speechLocale';

/* The recogniser's tag for the parser's language (bare "en" is refused by Android 13+ and iOS). */

describe('recognizerTag', () => {
  it('gives English the first English region of the device languages', () => {
    expect(recognizerTag('en', ['pt-BR', 'en-GB', 'en-US'])).toBe('en-GB');
    expect(recognizerTag('en', ['en_au'])).toBe('en-AU');
    expect(recognizerTag('en', ['es-419', 'en-150'])).toBe('en-150');
  });

  it('falls back to en-US when the device lists no English with a region', () => {
    expect(recognizerTag('en', ['en', 'pt-BR'])).toBe('en-US');
    expect(recognizerTag('en', [])).toBe('en-US');
    expect(recognizerTag('en', ['eng-US-x'])).toBe('en-US');
  });

  it('leaves pt-BR as it is, whatever the device languages', () => {
    expect(recognizerTag('pt-BR', ['pt-PT', 'en-GB'])).toBe('pt-BR');
  });
});
