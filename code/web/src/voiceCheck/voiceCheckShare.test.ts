import { afterEach, describe, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => ({ files: [] as string[], removed: [] as string[] }));
vi.mock('../platform/capacitorPlugins', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: {
    readdir: async () => ({ files: cache.files.map((name) => ({ name })) }),
    deleteFile: async ({ path }: { path: string }) => void cache.removed.push(path),
  },
}));

import type { NativeShell } from '../platform/nativeShell';
import {
  checkFileName,
  copyCheckReport,
  deleteCheckReportFiles,
  shareCheckReport,
} from './voiceCheckShare';

const shell = (shareFile: NativeShell['shareFile']) => ({ shareFile }) as unknown as NativeShell;

afterEach(() => vi.unstubAllGlobals());

describe('voice check report sharing', () => {
  it('names the file with the local time', () => {
    expect(checkFileName(new Date(2026, 11, 1, 9, 5, 7))).toBe(
      'lotties-voice-check-20261201-090507.txt',
    );
  });

  it('hands the text file to the system share sheet inside the app', async () => {
    const shareFile = vi.fn(async () => undefined);
    const outcome = await shareCheckReport('hello', new Date(2026, 11, 1), shell(shareFile), true);
    expect(outcome).toBe('shared');
    const file = (
      shareFile.mock.calls[0] as unknown as [{ name: string; mimeType: string; base64: string }]
    )[0];
    expect(file.mimeType).toBe('text/plain');
    expect(file.name).toMatch(/^lotties-voice-check-.*\.txt$/);
    expect(atob(file.base64)).toBe('hello');
  });

  it('reports a failed share inside the app', async () => {
    const outcome = await shareCheckReport(
      'x',
      new Date(),
      shell(async () => {
        throw new Error('no');
      }),
      true,
    );
    expect(outcome).toBe('failed');
  });

  it('uses the web share sheet in a browser, then the clipboard', async () => {
    const webShare = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { share: webShare });
    expect(await shareCheckReport('hi', new Date(), undefined, false)).toBe('shared');
    expect(webShare).toHaveBeenCalledWith(expect.objectContaining({ text: 'hi' }));

    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await shareCheckReport('hi', new Date(), undefined, false)).toBe('copied');
    expect(writeText).toHaveBeenCalledWith('hi');
  });

  it('fails when nothing can share or copy', async () => {
    vi.stubGlobal('navigator', {});
    expect(await shareCheckReport('hi', new Date(), undefined, false)).toBe('failed');
    expect(await copyCheckReport('hi')).toBe('failed');
  });

  it('deletes only its own files from the cache', async () => {
    const removed: string[] = [];
    await deleteCheckReportFiles(
      {
        list: async () => ['lotties-voice-check-1.txt', 'lotties-wake-report-1.txt', 'other.txt'],
        remove: async (name) => void removed.push(name),
      },
      true,
    );
    expect(removed).toEqual(['lotties-voice-check-1.txt']);
  });

  it('removes the older report file before a share and leaves the new one for the receiving app', async () => {
    for (const fail of [false, true]) {
      cache.files = ['lotties-voice-check-9.txt', 'keep.txt'];
      cache.removed = [];
      await shareCheckReport(
        'x',
        new Date(),
        shell(async () => {
          if (fail) throw new Error('no');
        }),
        true,
      );
      // Only the earlier file, before the share: nothing is deleted when the sheet returns.
      expect(cache.removed).toEqual(['lotties-voice-check-9.txt']);
    }
  });
});
