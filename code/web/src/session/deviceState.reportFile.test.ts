import { beforeEach, describe, expect, it, vi } from 'vitest';

const deleted = vi.hoisted(() => ({ calls: 0 }));
const native = vi.hoisted(() => ({ on: true }));
vi.mock('../voiceCheck/voiceCheckShare', () => ({
  deleteCheckReportFiles: async () => {
    deleted.calls += 1;
  },
}));
vi.mock('../platform/nativeApp', async (original) => ({
  ...(await original<typeof import('../platform/nativeApp')>()),
  isNativeApp: () => native.on,
}));

import { clearAccountDeviceState } from './deviceState';

/* Sign-out and an account switch also remove a shared voice check report left in the app's cache. */

beforeEach(() => {
  deleted.calls = 0;
  native.on = true;
});

describe('clearAccountDeviceState and the shared report file', () => {
  it('deletes the report files in the phone app', async () => {
    clearAccountDeviceState();
    await vi.waitFor(() => expect(deleted.calls).toBe(1));
  });

  it('loads nothing in a browser', async () => {
    native.on = false;
    clearAccountDeviceState();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deleted.calls).toBe(0);
  });
});
