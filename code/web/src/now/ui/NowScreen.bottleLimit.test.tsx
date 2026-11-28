import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../../db/database';
import { formatTime } from '../../i18n/format';
import { fakeApi, testDatabase } from '../../test/fakeApi';
import { BABY_ID } from '../../test/fakeApi';
import { renderWithDb, settleSync } from '../../test/renderApp';
import { BABY, nowApi, putEvent, seedMorning, seedNow } from './nowKit';
import { NowScreen } from './NowScreen';

let db: BabyRoutineDb;

beforeEach(() => {
  db = testDatabase();
});

afterEach(async () => {
  await settleSync();
  vi.restoreAllMocks();
  await db.delete();
});

function renderNow() {
  const { api } = fakeApi(nowApi());
  return renderWithDb(db, <NowScreen baby={BABY} />, { api });
}

const runningCard = async () => {
  const running = await screen.findByRole('region', { name: 'Running timers' });
  return within(running).getAllByRole('article')[0];
};

describe('the bottle limit on Running now', () => {
  it('shows the formula limit with the minutes left, and the source note in the timer sheet', async () => {
    await seedNow(db);
    await seedMorning(db, 112);
    const bottle = await putEvent(db, 'feeding', 35, null, {
      method: 'bottle',
      amount_ml: 120,
      bottle_feeding_type: 'formula',
    });
    renderNow();

    const card = await runningCard();
    const time = formatTime(Date.parse(bottle.startedAt) + 60 * 60_000);
    const line = await within(card).findByTestId('bottle-limit-text');
    expect(line.textContent).toMatch(new RegExp(`^Limit: ${time} · 2[56]m left$`));
    expect(within(card).queryByTestId('bottle-limit-source')).toBeNull();

    fireEvent.click(within(card).getByRole('button', { name: /^Open / }));
    const sheet = await screen.findByRole('dialog');
    expect((await within(sheet).findByTestId('bottle-limit-source')).textContent).toBe(
      'Reference: CDC. Follow your pediatrician and the formula label. It counts from the start of the feeding. Time since the bottle was prepared is not tracked.',
    );
  });

  it('says the limit passed, using the label value of the bottle formula', async () => {
    await seedNow(db);
    await seedMorning(db, 112);
    await db.babies.update(BABY_ID, { formulaLimitMinutes: 120 });
    await db.formulas.put({
      id: 'f1',
      babyId: BABY_ID,
      name: 'Aptamil 2',
      brand: null,
      stage: null,
      notes: null,
      startedOn: null,
      isCurrent: true,
      archived: false,
      labelLimitMinutes: 30,
      createdBy: null,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    });
    const bottle = await putEvent(db, 'feeding', 45, null, {
      method: 'bottle',
      amount_ml: 120,
      bottle_feeding_type: 'formula',
      formula_id: 'f1',
    });
    renderNow();

    const card = await runningCard();
    const time = formatTime(Date.parse(bottle.startedAt) + 30 * 60_000);
    expect(await within(card).findByText(`Limit passed at ${time}`)).toBeTruthy();
    expect(within(card).getByTestId('bottle-limit').getAttribute('data-passed')).toBe('true');
    // The usual drinking time stays its own line.
    expect(within(card).queryByText(/usually takes/)).toBeNull();
  });

  it('a running breast milk bottle says the limit is after the baby finishes', async () => {
    await seedNow(db);
    await seedMorning(db, 112);
    await putEvent(db, 'feeding', 10, null, {
      method: 'bottle',
      amount_ml: 90,
      bottle_feeding_type: 'breast_milk',
    });
    renderNow();

    const card = await runningCard();
    expect((await within(card).findByTestId('bottle-limit-text')).textContent).toBe(
      'Limit: 2h after the baby finishes',
    );
  });
});
