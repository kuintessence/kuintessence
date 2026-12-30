// The list and activity feed display the first eight and last four digits of a UUID.
// Match both ends. A short label can identify multiple rows, so it is only a search term.
export function compactJobIdPattern(value: string): string | null {
  const digits = /^(?:job:)?([0-9a-f]{8})(?:…|[.]{3})([0-9a-f]{4})$/i.exec(value);
  if (!digits) return null;
  return `${digits[1]}-____-____-____-________${digits[2]}`;
}
