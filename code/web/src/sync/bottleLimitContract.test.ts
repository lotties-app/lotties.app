import { describe, expect, it } from 'vitest';
import type { Formula } from '../db/models';
import {
  bottleLimitsFromDto,
  fromBabyDto,
  fromFormulaDto,
  toFormulaUpsertRequest,
  type FormulaDto,
} from './contract';

const FORMULA_DTO: FormulaDto = {
  id: 'f1',
  babyId: 'b',
  name: 'Nan 1',
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
};

describe('bottle limits on the wire (docs/design/50-bottle-limit.md)', () => {
  it('reads the baby limits the server sent, null as the default, and nothing from an older server', () => {
    expect(bottleLimitsFromDto({ formulaLimitMinutes: 45, breastMilkLimitMinutes: null })).toEqual({
      formulaLimitMinutes: 45,
      breastMilkLimitMinutes: null,
    });
    expect(bottleLimitsFromDto({})).toEqual({});
    expect(bottleLimitsFromDto({ formulaLimitMinutes: 999 })).toEqual({});
    const baby = fromBabyDto({
      id: 'b',
      name: '',
      birthDate: '2026-01-01',
      role: 'Viewer',
      formulaLimitMinutes: 90,
    });
    expect(baby.formulaLimitMinutes).toBe(90);
  });

  it('keeps a formula label value, and never sends one this device does not know', () => {
    const known = fromFormulaDto({ ...FORMULA_DTO, labelLimitMinutes: 60 });
    const cleared = fromFormulaDto({ ...FORMULA_DTO, labelLimitMinutes: null });
    const older = fromFormulaDto(FORMULA_DTO);

    expect(toFormulaUpsertRequest(known).labelLimitMinutes).toBe(60);
    expect(toFormulaUpsertRequest(cleared)).toHaveProperty('labelLimitMinutes', null);
    expect(older.labelLimitMinutes).toBeUndefined();
    expect(toFormulaUpsertRequest(older as Formula)).not.toHaveProperty('labelLimitMinutes');
  });
});
