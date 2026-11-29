export interface WakeModelPin {
  name: string;
  bytes: number;
  md5: string;
  sha256: string | null;
}
export const MODEL_PIN_FILE: string;
export function wakeModelFileName(pin: Pick<WakeModelPin, 'name' | 'sha256'>): string | null;
export function pinProblem(pin: unknown): string | null;
export function contentProblem(pin: WakeModelPin, bytes: Uint8Array): string | null;
