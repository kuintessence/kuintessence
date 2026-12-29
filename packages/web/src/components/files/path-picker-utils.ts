import type { NetDriveListItem } from "@kuintessence/shared/browser";

export interface CloudFolderRow {
  kind: "dir";
  name: string;
  fullPath: string;
  childCount: number;
  totalSize: number;
  latestModifiedAt: string;
}

export interface CloudFileRow {
  kind: "file";
  obj: NetDriveListItem;
  displayName: string;
}

export type CloudBrowserRow = CloudFolderRow | CloudFileRow;

export function buildCloudBrowserRows(
  entries: NetDriveListItem[],
  prefix: string,
  query = "",
): CloudBrowserRow[] {
  const typed = query.trim().replace(/^\/+/, "").toLowerCase();
  const search = typed.startsWith(prefix.toLowerCase()) ? typed.slice(prefix.length) : typed;
  const folders = new Map<string, CloudFolderRow>();
  const files: CloudFileRow[] = [];
  for (const entry of entries) {
    if (!entry.path.startsWith(prefix)) continue;
    const rest = entry.path.slice(prefix.length);
    if (!rest) continue;
    // Stop at the first matching folder, or show the matching file with its
    // relative path. Each object contributes once to the result count and size.
    const match = search ? rest.toLowerCase().indexOf(search) : 0;
    if (match < 0) continue;
    const slash = rest.indexOf("/", match + search.length);
    if (slash < 0) {
      files.push({ kind: "file", obj: entry, displayName: rest });
      continue;
    }
    const name = rest.slice(0, slash);
    const fullPath = `${prefix}${name}/`;
    const existing = folders.get(fullPath);
    if (existing) {
      existing.childCount += 1;
      existing.totalSize += entry.size;
      if (entry.mtime > existing.latestModifiedAt) {
        existing.latestModifiedAt = entry.mtime;
      }
    } else {
      folders.set(fullPath, {
        kind: "dir",
        name,
        fullPath,
        childCount: 1,
        totalSize: entry.size,
        latestModifiedAt: entry.mtime,
      });
    }
  }
  const sortedFolders = [...folders.values()].sort((a, b) => a.name.localeCompare(b.name));
  const sortedFiles = files.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return [...sortedFolders, ...sortedFiles];
}

export function parentCloudPrefix(prefix: string): string {
  const trimmed = prefix.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  return slash < 0 ? "" : `${trimmed.slice(0, slash)}/`;
}

export function parentClusterPath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  if (slash <= 0) return "/";
  return trimmed.slice(0, slash);
}

export function joinClusterPath(parent: string, child: string): string {
  return `${parent.replace(/\/$/, "")}/${child}`;
}

export function isClusterPathWithinRoots(path: string, roots: string[]): boolean {
  return roots.some(
    (root) => root && (path === root || path.startsWith(`${root.replace(/\/$/, "")}/`)),
  );
}

export function canNavigateClusterUp(path: string, roots: string[]): boolean {
  if (!path) return false;
  const parent = parentClusterPath(path);
  return parent !== path && isClusterPathWithinRoots(parent, roots);
}

export function findClusterRoot(path: string, roots: string[]): string {
  return (
    roots
      .filter((root) => isClusterPathWithinRoots(path, [root]))
      .sort((left, right) => right.length - left.length || left.localeCompare(right))[0] ?? ""
  );
}

export function basenameFromPath(value: string): string {
  return value.split("/").filter(Boolean).pop() ?? "";
}

// Quota requests are entered in GiB. Rounding to TiB can hide a 1 GiB change.
export function formatQuota(bytes: number): string {
  const gigabytes = bytes / 1024 ** 3;
  return Number.isInteger(gigabytes) ? `${gigabytes} GiB` : fmtBytes(bytes);
}

export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes == null) return "-";
  if (bytes === 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let index = 0;
  let value = bytes;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value < 10 && index > 0 ? 1 : 0)} ${units[index]}`;
}
