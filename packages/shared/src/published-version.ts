/** Stay on the selected release line. The catalog may have filtered out newer releases. */
export function suggestNextTemplateVersion(
  version: string,
  knownVersions: Iterable<string> = [],
): string {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version.trim());
  if (!match) return "";
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every(Number.isSafeInteger) || patch >= Number.MAX_SAFE_INTEGER) {
    return "";
  }
  let newest = patch;
  const prefix = `${major}.${minor}.`;
  for (const value of knownVersions) {
    if (!value.startsWith(prefix)) continue;
    const component = value.slice(prefix.length);
    if (!/^(0|[1-9]\d*)$/.test(component)) continue;
    newest = Math.max(newest, Number(component));
  }
  return Number.isSafeInteger(newest + 1) ? `${prefix}${newest + 1}` : "";
}
