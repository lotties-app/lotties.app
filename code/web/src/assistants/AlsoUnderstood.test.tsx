import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { DatabaseContext } from '../db/DatabaseContext';
import { fakeApi, FakeResponse, testDatabase } from '../test/fakeApi';
import { useTestLocale } from '../test/locale';
import { settleSync } from '../test/renderApp';
import { renderUi } from '../test/renderUi';
import { refreshVoicePhrases } from '../voice/phrases/phraseCache';
import { AlsoUnderstood } from './AlsoUnderstood';
import { phraseLocaleOf, phraseShown } from './alsoUnderstoodList';

/*
 * "Also understood" on the Voice commands page (docs/design/53-voice-synonym-catalog.md section 6): the phrases of the
 * phone's cached copy, for the UI language, only when there are any; tap and speak lists questions and trusted
 * phrases only; the wake mode marks an untrusted phrase that writes as asking first.
 */

let db: BabyRoutineDb;

const CACA = {
  id: 'e1',
  phrase: 'fralda de caca',
  intent: 'diaper',
  slots: { diaper: 'dirty' },
  trusted: true,
};
const BERCO = {
  id: 'e2',
  phrase: 'dormiu no berço',
  intent: 'sleep_start',
  slots: {},
  trusted: false,
};

async function seed(ptBr: unknown[], en: unknown[] = []) {
  const body = {
    format: 'lotties-voice-phrases',
    schema: 1,
    version: 3,
    publishedAt: '2026-12-07T10:00:00Z',
    languages: { 'pt-BR': ptBr, en },
  };
  const { api } = fakeApi(
    () =>
      new FakeResponse(new Blob([JSON.stringify(body)], { type: 'application/json' }), {
        ETag: '"voicephrases-3-abcdef12"',
      }),
  );
  expect(await refreshVoicePhrases(db, api, { now: Date.now() })).toBe('updated');
}

const show = (mode: 'wake' | 'handsfree', withDb = true) =>
  renderUi(
    <DatabaseContext.Provider value={withDb ? db : null}>
      <AlsoUnderstood mode={mode} />
    </DatabaseContext.Provider>,
  );

beforeEach(() => {
  db = testDatabase();
});

afterEach(async () => {
  await settleSync();
  await db.delete();
  await useTestLocale('en');
});

describe('AlsoUnderstood', () => {
  it('maps the UI language to the phrase list language', () => {
    expect(phraseLocaleOf('pt-BR')).toBe('pt-BR');
    expect(phraseLocaleOf('en')).toBe('en');
    expect(phraseLocaleOf('en-US')).toBe('en');
    expect(phraseShown('mamá de {amount}', '(quantidade)')).toBe('mamá de (quantidade)');
  });

  it('lists the cached phrases of the UI language in the wake tab, untrusted writes asking first', async () => {
    await useTestLocale('pt-BR');
    await seed([CACA, BERCO]);
    show('wake');
    expect(await screen.findByRole('heading', { name: 'Também entende' })).toBeTruthy();
    expect(screen.getByText('fralda de caca')).toBeTruthy();
    expect(screen.getByText('Fralda · Cocô')).toBeTruthy();
    expect(screen.getByText('dormiu no berço')).toBeTruthy();
    expect(screen.getAllByText('Pergunta “sim” antes')).toHaveLength(1);
  });

  it('lists only trusted phrases and questions in the tap and speak tab', async () => {
    await useTestLocale('pt-BR');
    await seed([CACA, BERCO]);
    show('handsfree');
    expect(await screen.findByText('fralda de caca')).toBeTruthy();
    expect(screen.queryByText('dormiu no berço')).toBeNull();
    expect(screen.queryByText('Pergunta “sim” antes')).toBeNull();
  });

  it('shows nothing when the UI language has no phrase', async () => {
    await seed([CACA, BERCO]);
    const { container } = show('wake');
    await settleSync();
    expect(container.textContent).toBe('');
    expect(screen.queryByRole('heading', { name: 'Also understood' })).toBeNull();
  });

  it('shows nothing without a local store (the public page)', async () => {
    await seed([CACA]);
    const { container } = show('wake', false);
    await settleSync();
    expect(container.textContent).toBe('');
  });
});
