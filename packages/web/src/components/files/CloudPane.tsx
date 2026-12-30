import {
  type NetDriveListItem,
  NetDrivePathSchema,
  PERSONAL_CLOUD_ROOT,
} from "@kuintessence/shared/browser";
import {
  ArrowUp,
  Check,
  Download,
  EllipsisVertical,
  File,
  Folder,
  Loader2,
  RefreshCw,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { saveCloudLocation } from "../../lib/cloud-browser-history";
import { relativeFromNow } from "../../lib/format";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { type FileContextAction, FileContextMenu, type FileContextTarget } from "./FileContextMenu";
import { buildCloudBrowserRows, fmtBytes, parentCloudPrefix } from "./path-picker-utils";

type SortKey = "name" | "size" | "modified";

export type CloudPaneEntry = NetDriveListItem;

export interface CloudPaneProps {
  title: string;
  emptyMessage: string;
  disabledMessage?: string;
  missingSelection?: boolean;
  prefix: string;
  initialQuery?: string;
  entries: CloudPaneEntry[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onLookupDataset?: (query: string) => void;
  onRefresh: () => void;
  onUpload?: (files: FileList, destination: string) => void;
  uploading?: boolean;
  uploadStatus?: string;
  onPrefixChange?: (next: string) => void;
  onDownload?: (obj: NetDriveListItem) => void;
  onMove?: (obj: CloudPaneEntry) => void;
  onDelete?: (obj: CloudPaneEntry) => void;
  deletingId?: string | null;
}

export function CloudPane({
  title,
  emptyMessage,
  disabledMessage,
  missingSelection,
  prefix,
  initialQuery = "",
  entries,
  selected,
  onSelect,
  onLookupDataset,
  onRefresh,
  onUpload,
  uploading = false,
  uploadStatus,
  onPrefixChange,
  onDownload,
  onMove,
  onDelete,
  deletingId,
}: CloudPaneProps) {
  const { t, i18n } = useTranslation();
  const language = i18n?.resolvedLanguage ?? i18n?.language;
  const [query, setQuery] = useState(initialQuery);
  function editQuery(value: string) {
    // The router may render a new folder before it pushes the next history
    // entry. Only an explicit edit should replace the current entry.
    setQuery(value);
    saveCloudLocation(prefix, value);
  }
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [isDragging, setIsDragging] = useState(false);
  const [contextTarget, setContextTarget] = useState<FileContextTarget | null>(null);
  const [contextTrigger, setContextTrigger] = useState<HTMLElement | null>(null);
  const [newEntryIds, setNewEntryIds] = useState<ReadonlySet<string>>(new Set());
  const knownEntryIdsRef = useRef<ReadonlySet<string> | null>(null);
  const rows = useMemo(
    () => buildCloudBrowserRows(entries, prefix, query),
    [entries, prefix, query],
  );
  const visibleRows = useMemo(() => {
    return [...rows].sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === "dir" ? -1 : 1;
      if (sortKey === "size") {
        const leftSize = left.kind === "dir" ? left.totalSize : left.obj.size;
        const rightSize = right.kind === "dir" ? right.totalSize : right.obj.size;
        return rightSize - leftSize;
      }
      if (sortKey === "modified") {
        const leftModified = left.kind === "dir" ? left.latestModifiedAt : left.obj.mtime;
        const rightModified = right.kind === "dir" ? right.latestModifiedAt : right.obj.mtime;
        return new Date(rightModified).getTime() - new Date(leftModified).getTime();
      }
      const leftName = left.kind === "dir" ? left.name : left.displayName;
      const rightName = right.kind === "dir" ? right.name : right.displayName;
      return leftName.localeCompare(rightName);
    });
  }, [rows, sortKey]);
  const total = rows.reduce((acc, r) => acc + (r.kind === "file" ? r.obj.size : r.totalSize), 0);
  const fileCount = rows.filter((r) => r.kind === "file").length;
  const folderCount = rows.length - fileCount;
  const selectedEntry = entries.find((entry) => entry.id === selected);
  const directoryInput = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected && selectedButton.current) {
      selectedButton.current.scrollIntoView?.({ block: "nearest" });
    }
  }, [selected]);
  const canGoUp = !!onPrefixChange && prefix.length > 0;
  // Browsing also exposes virtual parents and task outputs. Only personal
  // folders can be used as the base for uploads the user can later move.
  const inPersonalFolder = prefix.startsWith(PERSONAL_CLOUD_ROOT);
  const uploadPrefix = (inPersonalFolder ? prefix : PERSONAL_CLOUD_ROOT).replace(/\/$/, "");
  const [subfolder, setSubfolder] = useState<string | null>(null);
  const folderButton = useRef<HTMLButtonElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const editingFolder = subfolder !== null && !!onUpload;
  const destination = editingFolder
    ? subfolder.startsWith(PERSONAL_CLOUD_ROOT)
      ? subfolder
      : `${uploadPrefix}/${subfolder}`
    : uploadPrefix;
  const folderError =
    editingFolder && !NetDrivePathSchema.safeParse(`${destination}/a`).success
      ? t("files.invalidFolder")
      : editingFolder &&
          entries.some(
            (file) => destination === file.path || destination.startsWith(`${file.path}/`),
          )
        ? t("files.fileInPath")
        : null;
  useEffect(() => {
    if (editingFolder) folderInput.current?.focus();
  }, [editingFolder]);

  function cancelFolder() {
    setSubfolder(null);
    folderButton.current?.focus();
  }

  useEffect(() => {
    const currentIds = new Set(entries.map((entry) => entry.id));
    const previousIds = knownEntryIdsRef.current;
    knownEntryIdsRef.current = currentIds;
    if (previousIds === null) return;
    setNewEntryIds(new Set([...currentIds].filter((id) => !previousIds.has(id))));
  }, [entries]);
  const openContextMenu = (target: Omit<FileContextTarget, "x" | "y">, anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    setContextTrigger(anchor);
    setContextTarget({ ...target, x: rect.right, y: rect.bottom });
  };
  function uploadFiles(files: FileList) {
    if (!onUpload || uploading || files.length === 0) return;
    if (folderError) {
      folderInput.current?.focus();
      return;
    }
    if (query) editQuery("");
    if (editingFolder || files[0]?.webkitRelativePath) onSelect(null);
    onUpload(files, destination);
  }

  const onContextAction = (action: FileContextAction) => {
    if (!contextTarget) return;
    if (action === "delete" || action === "move") {
      const entry = entries.find((item) => item.id === contextTarget.resourceId);
      setContextTarget(null);
      if (entry?.canDelete) {
        if (action === "move" && entry.path.startsWith(PERSONAL_CLOUD_ROOT)) onMove?.(entry);
        if (action === "delete") onDelete?.(entry);
      }
      return;
    }
    const value = contextTarget.path || contextTarget.label;
    if (!navigator.clipboard) {
      toast.error(t("files.context.copyPathFailed"));
      return;
    }
    void navigator.clipboard
      .writeText(value)
      .then(() => toast.success(t("files.context.copyPathSucceeded")))
      .catch(() => toast.error(t("files.context.copyPathFailed")));
    setContextTarget(null);
  };

  return (
    <section
      className={cn("kq-file-pane", isDragging && "text-brand")}
      data-testid="files-cloud-pane"
      data-flow-target="g03.n1"
      tabIndex={-1}
      aria-label={title}
      onDragOver={(event) => {
        if (!onUpload) return;
        event.preventDefault();
        setIsDragging(!uploading);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(event) => {
        if (!onUpload) return;
        event.preventDefault();
        setIsDragging(false);
        uploadFiles(event.dataTransfer.files);
      }}
    >
      <div className="border-b border-border px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            {canGoUp ? (
              <Button
                variant="ghost"
                size="icon"
                className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
                aria-label={t("files.upOneLevel")}
                data-testid="files-cloud-up"
                onClick={() => onPrefixChange?.(parentCloudPrefix(prefix))}
              >
                <ArrowUp />
              </Button>
            ) : null}
            <span className="text-sm font-medium">
              {onUpload && inPersonalFolder ? t("files.myDrive") : title}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {onUpload ? (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  disabled={uploading || !!folderError}
                  data-testid="files-cloud-upload-input"
                  onChange={(e) => {
                    if (e.target.files) uploadFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-h-11 text-brand sm:min-h-9"
                  aria-label={t("files.uploadLocal")}
                  title={t("files.uploadLocal")}
                  data-testid="files-cloud-upload"
                  disabled={uploading || !!folderError}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {uploading ? <Loader2 className="animate-spin" /> : <Upload />}
                  {t("files.uploadAction")}
                </Button>
              </>
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
              aria-label={t("files.refreshCloud")}
              title={t("files.refreshCloud")}
              data-testid="files-cloud-refresh"
              onClick={onRefresh}
            >
              <RefreshCw />
            </Button>
          </div>
        </div>
        <div className="mt-1 flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="min-w-0 break-all font-mono text-xs text-brand" title={prefix}>
            {prefix || "/"}
          </span>
          {onUpload &&
            onPrefixChange &&
            !inPersonalFolder &&
            !editingFolder &&
            entries.some((entry) => entry.path.startsWith(PERSONAL_CLOUD_ROOT)) && (
              <Button
                type="button"
                variant="link"
                size="sm"
                disabled={uploading}
                onClick={() => onPrefixChange(PERSONAL_CLOUD_ROOT)}
              >
                {t("files.myDrive")}
              </Button>
            )}
          {onUpload && (
            <Button
              ref={folderButton}
              type="button"
              size="sm"
              variant="link"
              disabled={uploading}
              aria-expanded={editingFolder}
              onClick={() => (editingFolder ? cancelFolder() : setSubfolder(""))}
            >
              {editingFolder ? t("common.cancel") : t("files.uploadIntoFolder")}
            </Button>
          )}
          {onUpload &&
            typeof HTMLInputElement !== "undefined" &&
            "webkitdirectory" in HTMLInputElement.prototype && (
              <>
                <input
                  type="file"
                  hidden
                  multiple
                  disabled={uploading || !!folderError}
                  ref={(input) => {
                    directoryInput.current = input;
                    input?.setAttribute("webkitdirectory", "");
                  }}
                  onChange={(event) => {
                    if (event.target.files) uploadFiles(event.target.files);
                    event.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="link"
                  disabled={uploading || !!folderError}
                  onClick={() => directoryInput.current?.click()}
                >
                  {t("files.uploadFolder")}
                </Button>
              </>
            )}
          {onUpload && !inPersonalFolder && !editingFolder ? (
            <span
              className="min-w-0 break-all font-mono text-xs text-muted-foreground"
              data-testid="files-cloud-upload-target"
            >
              {t("files.uploadTarget", { prefix: uploadPrefix })}
            </span>
          ) : null}
        </div>
        {editingFolder && (
          <div className="mt-2 space-y-1 text-xs">
            <label className="grid gap-1">
              {t("files.subfolder")}
              <Input
                ref={folderInput}
                value={subfolder}
                placeholder={t("files.subfolderExample")}
                disabled={uploading}
                aria-invalid={!!subfolder && !!folderError}
                aria-describedby="upload-folder-help"
                onChange={(event) => setSubfolder(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Escape") cancelFolder();
                  if (event.key === "Enter" && !folderError) fileInputRef.current?.click();
                }}
              />
            </label>
            <p id="upload-folder-help" className="break-all text-muted-foreground">
              {subfolder && folderError ? (
                <span role="alert" className="text-status-failed">
                  {folderError}
                </span>
              ) : (
                <>
                  {t("files.uploadTarget", { prefix: destination })} {t("files.folderHint")}
                </>
              )}
            </p>
          </div>
        )}
        {missingSelection ? (
          <div
            role="status"
            className="mt-2 text-sm text-status-failed"
            data-testid="files-cloud-missing"
          >
            {t("files.cloudSelectionMissing")}
          </div>
        ) : null}
        {uploadStatus ? (
          <div
            role="status"
            className="mt-1 break-all text-xs text-muted-foreground"
            data-testid="files-upload-status"
          >
            {uploadStatus}
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Input
          type="search"
          value={query}
          onChange={(event) => {
            const nextQuery = event.target.value;
            editQuery(nextQuery);
            if (!selected) return;
            // Matching a parent folder can hide a file even if its full path matches.
            const [nextRow] = selectedEntry
              ? buildCloudBrowserRows([selectedEntry], prefix, nextQuery)
              : [];
            if (nextRow?.kind !== "file") onSelect(null);
          }}
          placeholder={t("files.searchCloud")}
          aria-label={t("files.searchCloud")}
          className="h-8 text-xs"
          data-testid="files-cloud-search"
        />
        <NativeSelect
          value={sortKey}
          onChange={(event) => setSortKey(event.target.value as SortKey)}
          aria-label={t("files.sortBy")}
          className="h-8 text-xs"
          data-testid="files-cloud-sort"
        >
          <option value="name">{t("files.sort.name")}</option>
          <option value="modified">{t("files.sort.modified")}</option>
          <option value="size">{t("files.sort.size")}</option>
        </NativeSelect>
      </div>
      <div className="min-h-0 max-h-[28rem] flex-1 overflow-auto">
        {visibleRows.length === 0 ? (
          <div className="flex min-h-32 flex-col items-center justify-center gap-2 px-3 text-center text-xs text-muted-foreground">
            {disabledMessage ?? (query ? t("files.emptySearch") : emptyMessage)}
            {!disabledMessage &&
              query.trim() &&
              (onLookupDataset ? (
                <button
                  type="button"
                  className="text-brand underline underline-offset-4"
                  onClick={() => onLookupDataset(query.trim().split("/").pop() || query.trim())}
                >
                  {t("files.lookupDataset")}
                </button>
              ) : (
                <a href="/data-market#private" className="text-brand underline underline-offset-4">
                  {t("files.lookupDataset")}
                </a>
              ))}
          </div>
        ) : (
          <Table className="w-full table-fixed text-sm">
            <TableHeader className="sticky top-0 z-10 bg-card text-left text-xs uppercase tracking-wide text-muted-foreground">
              <TableRow>
                <TableHead className="min-w-0 px-3 py-2 font-medium">
                  {t("files.table.name")}
                </TableHead>
                <TableHead className="hidden w-20 px-2 py-2 font-medium text-right sm:table-cell">
                  {t("files.table.size")}
                </TableHead>
                <TableHead className="hidden w-24 px-2 py-2 font-medium md:table-cell">
                  {t("files.table.modified")}
                </TableHead>
                <TableHead
                  className="w-28 px-1 py-2 font-medium sm:w-24"
                  aria-label={t("files.table.actions")}
                />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleRows.map((r) => {
                if (r.kind === "dir") {
                  return (
                    <TableRow
                      key={`dir:${r.fullPath}`}
                      data-testid={`files-cloud-dir-${r.name}`}
                      onClick={() => onPrefixChange?.(r.fullPath)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        setContextTrigger(event.currentTarget);
                        setContextTarget({
                          x: event.clientX,
                          y: event.clientY,
                          label: `${r.name}/`,
                          path: r.fullPath,
                          kind: "dir",
                        });
                      }}
                      className="kq-file-row cursor-pointer"
                      data-context-active={contextTarget?.path === r.fullPath || undefined}
                    >
                      <TableCell className="min-w-0 px-3 py-2 font-medium">
                        <div className="flex min-w-0 items-center gap-2">
                          <Folder className="h-3.5 w-3.5 shrink-0 text-brand" />
                          <button
                            type="button"
                            className="kq-name-fade flex-1 text-left text-sm focus-visible:outline-2 focus-visible:outline-brand"
                            title={`${r.name}/`}
                            onClick={(event) => {
                              event.stopPropagation();
                              onPrefixChange?.(r.fullPath);
                            }}
                          >
                            {r.name}/
                          </button>
                          <span className="ml-1 shrink-0 text-[10px] text-muted-foreground">
                            {t("files.childCount", { count: r.childCount })}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="hidden px-3 py-2 text-right font-mono text-xs tabular-nums text-muted-foreground sm:table-cell">
                        {fmtBytes(r.totalSize)}
                      </TableCell>
                      <TableCell
                        className="hidden px-3 py-2 font-mono text-xs text-muted-foreground tabular-nums md:table-cell"
                        title={r.latestModifiedAt}
                      >
                        {relativeFromNow(r.latestModifiedAt, undefined, language)}
                      </TableCell>
                      <TableCell className="px-1 py-0 text-right">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
                          aria-label={t("files.moreActions", { name: `${r.name}/` })}
                          data-testid={`files-cloud-more-dir-${r.name}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            openContextMenu(
                              {
                                label: `${r.name}/`,
                                path: r.fullPath,
                                kind: "dir",
                              },
                              event.currentTarget,
                            );
                          }}
                        >
                          <EllipsisVertical />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                }
                const isSelected = selected === r.obj.id;
                const canUse = r.obj.canUse === true;
                return (
                  <TableRow
                    key={r.obj.id}
                    data-testid={`files-cloud-row-${r.obj.id}`}
                    onClick={() => onSelect(isSelected ? null : r.obj.id)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setContextTrigger(event.currentTarget);
                      setContextTarget({
                        x: event.clientX,
                        y: event.clientY,
                        label: r.displayName,
                        path: r.obj.path,
                        kind: "file",
                        resourceId: r.obj.id,
                      });
                    }}
                    className={cn(
                      "kq-file-row cursor-pointer",
                      newEntryIds.has(r.obj.id) && "kq-motion kq-motion--item",
                    )}
                    data-selected={isSelected || undefined}
                    data-context-active={contextTarget?.resourceId === r.obj.id || undefined}
                    data-state={newEntryIds.has(r.obj.id) ? "open" : undefined}
                  >
                    <TableCell className="min-w-0 px-3 py-2 font-medium">
                      <div className="flex min-w-0 items-center gap-2">
                        {isSelected ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-brand" />
                        ) : (
                          <File className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <button
                          type="button"
                          className="min-w-0 flex-1 whitespace-normal break-all text-left text-sm aria-pressed:font-semibold aria-pressed:underline aria-pressed:underline-offset-4 focus-visible:outline-2 focus-visible:outline-brand"
                          ref={isSelected ? selectedButton : undefined}
                          data-page-focus={isSelected || undefined}
                          title={r.displayName}
                          aria-pressed={isSelected}
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelect(isSelected ? null : r.obj.id);
                          }}
                        >
                          {r.displayName.includes("/") ? (
                            <span className="block whitespace-normal break-all leading-5">
                              {r.displayName.slice(r.displayName.lastIndexOf("/") + 1)}
                              <span className="block text-xs text-muted-foreground">
                                {parentCloudPrefix(r.displayName)}
                              </span>
                            </span>
                          ) : (
                            r.displayName
                          )}
                        </button>
                      </div>
                    </TableCell>
                    <TableCell className="hidden px-3 py-2 text-right font-mono text-xs tabular-nums text-muted-foreground sm:table-cell">
                      {fmtBytes(r.obj.size)}
                    </TableCell>
                    <TableCell
                      className="hidden px-3 py-2 font-mono text-xs text-muted-foreground tabular-nums md:table-cell"
                      title={r.obj.mtime}
                    >
                      {relativeFromNow(r.obj.mtime, undefined, language)}
                    </TableCell>
                    <TableCell className="px-1 py-0 text-right">
                      <div className="flex items-center justify-end">
                        {onDownload && canUse ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
                            aria-label={t("files.downloadFile", { name: r.displayName })}
                            data-testid={`files-cloud-download-${r.obj.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onDownload(r.obj);
                            }}
                          >
                            <Download />
                          </Button>
                        ) : null}
                        {!canUse ? (
                          <span
                            className="shrink-0 whitespace-nowrap px-2 text-[10px] text-muted-foreground"
                            title={t("files.useUnavailable")}
                            data-testid={`files-cloud-view-only-${r.obj.id}`}
                          >
                            {t("files.viewOnly")}
                          </span>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="icon"
                          className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
                          disabled={deletingId === r.obj.id}
                          aria-label={t("files.moreActions", { name: r.displayName })}
                          data-testid={`files-cloud-more-${r.obj.id}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            openContextMenu(
                              {
                                label: r.displayName,
                                path: r.obj.path,
                                kind: "file",
                                resourceId: r.obj.id,
                              },
                              event.currentTarget,
                            );
                          }}
                        >
                          {deletingId === r.obj.id ? (
                            <Loader2 className="animate-spin" />
                          ) : (
                            <EllipsisVertical />
                          )}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>
      <div className="flex min-w-0 items-center justify-between gap-3 border-t border-border px-3 py-2 text-xs text-muted-foreground">
        <span className="shrink-0 tabular-nums">
          {t("files.itemCount", { count: folderCount + fileCount, size: fmtBytes(total) })}
        </span>
        {selected ? (
          <span className="min-w-0 truncate tabular-nums" data-testid="files-cloud-selected">
            {t("files.selectedValue", {
              value: selectedEntry?.path.slice(prefix.length) ?? selected,
            })}
          </span>
        ) : (
          <span className="shrink-0 tabular-nums">{t("files.selectedNone")}</span>
        )}
      </div>
      <FileContextMenu
        target={contextTarget}
        actions={
          contextTarget?.kind === "file" &&
          entries.some((entry) => entry.id === contextTarget.resourceId && entry.canDelete) &&
          onDelete
            ? onMove && contextTarget.path.startsWith(PERSONAL_CLOUD_ROOT)
              ? ["copy", "move", "delete"]
              : ["copy", "delete"]
            : ["copy"]
        }
        disabledActions={{ move: uploading, delete: deletingId === contextTarget?.resourceId }}
        onAction={onContextAction}
        onClose={() => setContextTarget(null)}
        restoreFocusTo={contextTrigger}
      />
    </section>
  );
}
