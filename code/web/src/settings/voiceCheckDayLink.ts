const pad = (n: number) => String(n).padStart(2, '0');

/** The Day tab's address for the local date of `spokenAt`. */
export function dayLinkFor(spokenAt: string): string {
  const at = new Date(spokenAt);
  return `/day?date=${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}
