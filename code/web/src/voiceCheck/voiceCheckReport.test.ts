import { describe, expect, it } from 'vitest';
import { buildVoiceCheckReport, rateText } from './voiceCheckReport';
import {
  EMPTY_LEDGER,
  type MissedRow,
  type VoiceCheckLedger,
  type VoiceCheckRow,
} from './voiceCheckModel';

const meta = { version: '1.2.3', platform: 'android', language: 'pt-BR' } as const;
const NOW = '2026-12-01T12:00:00Z';

const row = (over: Partial<VoiceCheckRow>): VoiceCheckRow => ({
  eventId: 'evt-secret-1',
  account: 'acct-secret',
  source: 'wake',
  platform: 'android',
  language: 'pt-BR',
  entry: 'bottle',
  asked: 'yes',
  verdict: 'unchecked',
  spokenAt: '2026-11-30T10:00:00Z',
  loggedAt: '2026-11-30T10:00:00Z',
  ...over,
});

const missed: MissedRow = {
  kind: 'missed',
  platform: 'android',
  language: 'pt-BR',
  at: '2026-11-30T11:00:00Z',
};

const small: VoiceCheckLedger = {
  rows: [
    row({}),
    row({
      eventId: 'e2',
      entry: 'diaper',
      verdict: 'right',
      checkedAt: '2026-11-30T12:00:00Z',
      spokenAt: '2026-11-30T09:00:00Z',
    }),
    row({
      eventId: 'e3',
      source: 'tap',
      asked: 'none',
      entry: 'sleep',
      verdict: 'wrong_kind',
      meant: 'nursing',
      checkedAt: '2026-11-30T13:00:00Z',
      spokenAt: '2026-11-30T08:00:00Z',
    }),
  ],
  missed: [missed],
};

describe('buildVoiceCheckReport', () => {
  it('matches the snapshot for a small ledger', () => {
    expect(buildVoiceCheckReport(small, NOW, meta)).toMatchSnapshot();
  });

  it('says n/a for the rates of an empty ledger', () => {
    const text = buildVoiceCheckReport(EMPTY_LEDGER, NOW, meta);
    expect(text).toContain('Check rate (checked / total): n/a');
    expect(text).toContain('Right rate among checked (right / checked): n/a');
    expect(text).toContain('Entries (0, newest first)\nnone');
  });

  it('computes the rates and carries the caveat', () => {
    const text = buildVoiceCheckReport(small, NOW, meta);
    expect(text).toContain('Check rate (checked / total): 67%');
    expect(text).toContain('Right rate among checked (right / checked): 50%');
    expect(text).toContain('check errors more than successes');
    expect(text).toContain('do not measure the accuracy of the mode');
    expect(text).toContain('App version: 1.2.3');
    expect(text).toContain('Generated: ' + NOW);
  });

  it('never holds an entry id, an account or any other member', () => {
    const text = buildVoiceCheckReport(small, NOW, meta).toLowerCase();
    for (const forbidden of [
      'evt-secret',
      'acct-secret',
      'eventid',
      'account',
      'note',
      'baby',
      'confidence',
      'transcript',
      'amount',
    ]) {
      expect(text).not.toContain(forbidden);
    }
    expect(text).toContain('meant nursing');
  });

  it('formats rates', () => {
    expect(rateText(null)).toBe('n/a');
    expect(rateText(1 / 3)).toBe('33%');
  });
});

describe('rateText', () => {
  it('prints n/a for no rate, exact 0% and 100% only for none and all, and <1% and >99% between', () => {
    expect(rateText(null)).toBe('n/a');
    expect(rateText(Number.NaN)).toBe('n/a');
    expect(rateText(0)).toBe('0%');
    expect(rateText(1)).toBe('100%');
    expect(rateText(0.0001)).toBe('<1%');
    expect(rateText(0.00999)).toBe('<1%');
    expect(rateText(0.01)).toBe('1%');
    expect(rateText(0.5)).toBe('50%');
    expect(rateText(0.99)).toBe('99%');
    expect(rateText(0.9901)).toBe('>99%');
    expect(rateText(199 / 200)).toBe('>99%');
    expect(rateText(1 / 250)).toBe('<1%');
  });
});
