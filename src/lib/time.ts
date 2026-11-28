/**
 * Read the wall-clock time straight off an ISO string.
 *
 * Deliberately not `toLocaleTimeString`: that resolves against the runtime's
 * timezone, which differs between the server render and the browser and would
 * trip a hydration mismatch. The stored string already carries the offset that
 * applies at the property.
 */
export function timeOf(iso: string): string {
  return iso.slice(11, 16);
}

/**
 * An ISO timestamp in the viewer's local time, with no timezone suffix.
 *
 * Used for events created in the browser (an operator approving an action) so
 * they read back through `timeOf` the same way the seeded messages do.
 */
export function localTimestamp(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}
