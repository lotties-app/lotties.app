import type { ApiClient } from '../api/apiClient';
import type { BabyRoutineDb } from '../db/database';
import type { Baby } from '../db/models';
import {
  apiPaths,
  bottleLimitsFromDto,
  type BabyDto,
  type BottleLimitsRequest,
} from '../sync/contract';

/**
 * `PUT /babies/{id}/bottle-limits` (Owner and Parent, online; docs/design/50-bottle-limit.md):
 * replaces the baby's two bottle limits and stores what the server answered on the cached baby,
 * so every running bottle on this device follows at once (and offline afterwards).
 */
export async function saveBottleLimits(
  api: ApiClient,
  db: BabyRoutineDb,
  babyId: string,
  request: BottleLimitsRequest,
): Promise<Pick<Baby, 'formulaLimitMinutes' | 'breastMilkLimitMinutes'>> {
  const answer = await api.request<BabyDto | undefined>(apiPaths.bottleLimits(babyId), {
    method: 'PUT',
    body: request,
  });
  // The server's copy wins; an empty answer falls back to what was sent.
  const stored = {
    formulaLimitMinutes: request.formulaLimitMinutes,
    breastMilkLimitMinutes: request.breastMilkLimitMinutes,
    ...(answer && typeof answer === 'object' ? bottleLimitsFromDto(answer) : {}),
  };
  await db.babies.update(babyId, stored);
  return stored;
}
