import { isNativeApp } from '../platform/nativeApp';
import { capacitorShell, type NativeShell } from '../platform/nativeShell';
import { blobToBase64 } from '../platform/saveFile';

/*
 * Handing the wake word report to the tester (docs/design/51-wake-word.md section 6.6, task T5): the app's own export
 * path (platform/nativeShell.ts `shareFile`: a file in the app's cache, then the system share sheet, the same as every
 * export of the app), or the clipboard. No new dependency, no network call of ours: the person picks where it goes.
 * The cache file is deleted when the preview closes and, in case the app ended in between, the next time the wake
 * host starts (`deleteWakeReportFiles`), not right after the sheet returns: on Android the sheet returns as soon as the
 * other app opened, which may read the file later.
 */

export const REPORT_FILE_PREFIX = 'lotties-wake-report-';

/** `lotties-wake-report-20261129-101500.txt` (the device's local time, as the iPhone prototype's file). */
export function reportFileName(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(
    at.getMinutes(),
  )}${two(at.getSeconds())}`;
  return `${REPORT_FILE_PREFIX}${stamp}.txt`;
}

export type ShareOutcome = 'shared' | 'copied' | 'failed';

/** The cache folder's report files (the Filesystem plugin; tests pass their own). */
export interface ReportFiles {
  list(): Promise<string[]>;
  remove(name: string): Promise<void>;
}

const capacitorFiles: ReportFiles = {
  async list() {
    const { Directory, Filesystem } = await import('../platform/capacitorPlugins');
    const { files } = await Filesystem.readdir({ path: '', directory: Directory.Cache });
    return files.map((file) => file.name);
  },
  async remove(name) {
    const { Directory, Filesystem } = await import('../platform/capacitorPlugins');
    await Filesystem.deleteFile({ path: name, directory: Directory.Cache });
  },
};

/** Deletes every report file left in the app's cache (never another file). Best effort, never throws. */
export async function deleteWakeReportFiles(
  files: ReportFiles = capacitorFiles,
  native: boolean = isNativeApp(),
): Promise<void> {
  if (!native) return;
  try {
    const names = await files.list();
    for (const name of names) {
      if (name.startsWith(REPORT_FILE_PREFIX) && name.endsWith('.txt')) {
        await files.remove(name).catch(() => undefined);
      }
    }
  } catch {
    // The cache folder could not be read: nothing to delete, or the next start tries again.
  }
}

/** Opens the share sheet with the report as a text file. */
export async function shareWakeReport(
  text: string,
  at: Date = new Date(),
  shell: NativeShell = capacitorShell,
): Promise<ShareOutcome> {
  try {
    const file = new Blob([text], { type: 'text/plain' });
    await shell.shareFile({
      name: reportFileName(at),
      mimeType: 'text/plain',
      base64: await blobToBase64(file),
    });
    return 'shared';
  } catch {
    return 'failed';
  }
}

/** Copies the report to the clipboard. */
export async function copyWakeReport(text: string): Promise<ShareOutcome> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return 'failed';
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    return 'failed';
  }
}
