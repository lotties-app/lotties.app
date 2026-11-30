/** Megabytes of a byte count, as the wake screens show them (one decimal, decimal megabytes). */
export function megabytes(bytes: number): string {
  return (bytes / 1_000_000).toFixed(1);
}
