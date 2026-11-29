export interface WakeModelPin {
  name: string;
  bytes: number;
  md5: string;
  sha256: string | null;
}
export const LANGUAGES_FILE: string;
export const MODEL_PIN_FILE: string;
export function modelPinFiles(): [string, string][];
export function wakeModelFileName(pin: Pick<WakeModelPin, 'name' | 'sha256'>): string | null;
export function pinProblem(pin: unknown): string | null;
export function contentProblem(pin: WakeModelPin, bytes: Uint8Array): string | null;
export function selection(
  argv: readonly string[],
  known: readonly string[],
): { languages: string[]; url: string; problem?: undefined } | { problem: string };
