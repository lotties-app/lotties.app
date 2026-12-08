/// <reference types="node" />
export function isWord(symbol: string): boolean;
export function wakeWordsFileName(pin: { name: string; sha256: string | null }): string | null;
export function wordsFromWordsTxt(text: string): string[];
export function wordsFromFst(buffer: Buffer): string[] | null;
export interface ZipEntry {
  method: number;
  compressedSize: number;
  offset: number;
}
export function zipEntries(zip: Buffer): Map<string, ZipEntry>;
export function zipRead(zip: Buffer, entry: ZipEntry): Buffer;
export const VOCABULARY_SOURCES: string[];
export function modelWords(
  zip: Buffer,
  modelName: string,
):
  | { source: string; words: string[]; problem?: undefined }
  | { problem: string; source?: undefined; words?: undefined };
export function wordsFileText(words: readonly string[]): string;
