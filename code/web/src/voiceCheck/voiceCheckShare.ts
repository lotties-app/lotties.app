import { isNativeApp } from '../platform/nativeApp';
import { capacitorShell, type NativeShell } from '../platform/nativeShell';
import { blobToBase64 } from '../platform/saveFile';

/*
 * Handing the voice check report to the person's chosen place (docs/design/51-wake-word.md section 17.10): the same
 * path as the wake word report (wakeWord/wakeReportShare.ts): the app's own export route (a text file in the cache, then
 * the system share sheet, `NativeShell.shareFile`), or the clipboard. In a browser, the web share sheet when there is
 * one, else the clipboard. No network call of ours: the person picks where it goes, and only by tapping "Share results".
 * The cache file is not deleted when the sheet returns (on Android it returns as soon as the other app opened, which may
 * read the file later). It is deleted before the next share, on "Clear results", at sign-out and at an account switch
 * (session/deviceState.ts, by a dynamic import), all best effort.
 */

export const CHECK_FILE_PREFIX = 'lotties-voice-check-';

/** `cancelled`: the person closed the share sheet without choosing (nothing was shared, nothing failed). */
export type CheckShareOutcome = 'shared' | 'copied' | 'failed' | 'cancelled';

/** `lotties-voice-check-20261201-101500.txt` (the device's local time). */
export function checkFileName(given: Date): string {
  // An invalid date never writes NaN into a file name: the clock's own moment stands in.
  const at = Number.isFinite(given.getTime()) ? given : new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(
    at.getMinutes(),
  )}${two(at.getSeconds())}`;
  return `${CHECK_FILE_PREFIX}${stamp}.txt`;
}

/** The cache folder's files (the Filesystem plugin; tests pass their own). */
export interface CheckFiles {
  list(): Promise<string[]>;
  remove(name: string): Promise<void>;
}

const capacitorFiles: CheckFiles = {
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

/** Deletes the report files this feature left in the app's cache (never another file). Never throws. */
export async function deleteCheckReportFiles(
  files: CheckFiles = capacitorFiles,
  native: boolean = isNativeApp(),
): Promise<void> {
  if (!native) return;
  try {
    for (const name of await files.list()) {
      if (name.startsWith(CHECK_FILE_PREFIX) && name.endsWith('.txt')) {
        await files.remove(name).catch(() => undefined);
      }
    }
  } catch {
    // The cache folder could not be read: nothing to delete.
  }
}

/** Copies the report to the clipboard. */
export async function copyCheckReport(text: string): Promise<CheckShareOutcome> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return 'failed';
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    return 'failed';
  }
}

/**
 * Opens the system share sheet with the report as a text file (the app), or as text (a browser with the web share
 * sheet); without either, copies it.
 */
export async function shareCheckReport(
  text: string,
  at: Date = new Date(),
  shell: NativeShell = capacitorShell,
  native: boolean = isNativeApp(),
): Promise<CheckShareOutcome> {
  if (!native) {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: checkFileName(at), text });
        return 'shared';
      } catch (error) {
        // Closing the sheet without choosing is not a failure, and nothing was shared.
        if (error instanceof Error && error.name === 'AbortError') return 'cancelled';
        return 'failed';
      }
    }
    return copyCheckReport(text);
  }
  try {
    await deleteCheckReportFiles(undefined, native);
    const file = new Blob([text], { type: 'text/plain' });
    await shell.shareFile({
      name: checkFileName(at),
      mimeType: 'text/plain',
      base64: await blobToBase64(file),
    });
    return 'shared';
  } catch {
    return 'failed';
  }
}
