import { describe, expect, it } from 'vitest';
import { WAKE_LANGUAGES } from '../handsFree/wakeConfig';
import { parseWakeAlternatives } from '../handsFree/wakeParser';
import { wakePhrases } from './wakePhrases';

/* The words the wake screens quote are the parser's own: what the explainer tells her to say does what it says. */

describe.each(WAKE_LANGUAGES)('the quoted wake phrases in %s', (language) => {
  const phrases = wakePhrases(language);

  it('stop listening when said after the wake word', () => {
    const { result } = parseWakeAlternatives([`${phrases.word}, ${phrases.stop}`], {
      locale: language,
      units: 'metric',
      running: { nursing: false, sleep: false },
    });
    expect(result).toEqual({ outcome: 'session', control: 'stop' });
  });

  it('quote a yes word of the confirmation grammar', () => {
    expect(['sim', 'yes']).toContain(phrases.yes);
  });
});

it('writes the English wake word as the app name', () => {
  expect(wakePhrases('en').word).toBe('Lotties');
  expect(wakePhrases('pt-BR').word).toBe('lótis');
});
