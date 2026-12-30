import type { ClusterEntry } from "@kuintessence/shared/browser";
import { ArrowUp, Check, Download, EllipsisVertical, File, Folder, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { relativeFromNow } from "../../lib/format";
import type { AgentRow } from "../agents/AgentCard";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { ResourceSelectField } from "../ui/resource-select-field";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { type FileContextAction, FileContextMenu, type FileContextTarget } from "./FileContextMenu";
import { fmtBytes, joinClusterPath, parentClusterPath } from "./path-picker-utils";

type SortKey = "name" | "size" | "modified";

export interface ClusterPaneProps {
  title: string;
  emptyMessage: string;
  noAgentMessage: string;
  disabledMessage?: string;
  agent: AgentRow | null;
  path: string;
  roots: string[];
  activeRoot: string;
  canNavigateUp: boolean;
  entries: ClusterEntry[];
  selected: string | null;
  onSelect: (name: string | null) => void;
  onAgentChange: (agentId: string) => void;
  onRootChange: (root: string) => void;
  onPathChange: (path: string) => void;
  onRefresh: () => void;
  onDownload?: (entry: ClusterEntry) => void;
  agents: AgentRow[];
}

function matchesFileSearch(name: string, normalizedQuery: string) {
  return name.toLowerCase().includes(normalizedQuery);
}

export function ClusterPane({
  title,
  emptyMessage,
  noAgentMessage,
  disabledMessage,
  agent,
  path,
  roots,
  activeRoot,
  canNavigateUp,
  entries,
  selected,
  onSelect,
  onAgentChange,
  onRootChange,
  onPathChange,
  onRefresh,
  onDownload,
  agents,
}: ClusterPaneProps) {
  const { t, i18n } = useTranslation();
  const language = i18n?.resolvedLanguage ?? i18n?.language;
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [contextTarget, setContextTarget] = useState<FileContextTarget | null>(null);
  const [contextTrigger, setContextTrigger] = useState<HTMLElement | null>(null);
  const visibleEntries = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const filtered = normalizedQuery
      ? entries.filter((entry) => matchesFileSearch(entry.name, normalizedQuery))
      : entries;
    return [...filtered].sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === "dir" ? -1 : 1;
      if (sortKey === "size") return (right.size ?? 0) - (left.size ?? 0);
      if (sortKey === "modified") {
        return new Date(right.modifiedAt).getTime() - new Date(left.modifiedAt).getTime();
      }
      return left.name.localeCompare(right.name);
    });
  }, [entries, query, sortKey]);
  const total = entries.reduce((acc, e) => acc + (e.size ?? 0), 0);
  const openContextMenu = (entry: ClusterEntry, anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    setContextTrigger(anchor);
    setContextTarget({
      x: rect.right,
      y: rect.bottom,
      label: `${entry.name}${entry.kind === "dir" ? "/" : ""}`,
      path: joinClusterPath(path, entry.name),
      kind: entry.kind,
    });
  };
  const onContextAction = (action: FileContextAction) => {
    if (!contextTarget) return;
    if (action !== "copy") return;
    if (!navigator.clipboard) {
      toast.error(t("files.context.copyPathFailed"));
      return;
    }
    void navigator.clipboard
      .writeText(contextTarget.path)
      .then(() => toast.success(t("files.context.copyPathSucceeded")))
      .catch(() => toast.error(t("files.context.copyPathFailed")));
    setContextTarget(null);
  };

  return (
    <div
      className="kq-file-pane"
      data-testid="files-cluster-pane"
      data-flow-target="g03.n2"
      tabIndex={-1}
    >
      <div className="border-b border-border px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
              aria-label={t("files.upOneLevel")}
              title={t("files.upOneLevel")}
              data-testid="files-cluster-up"
              disabled={!canNavigateUp}
              onClick={() => onPathChange(parentClusterPath(path))}
            >
              <ArrowUp />
            </Button>
            <span className="text-sm font-medium">{title}</span>
          </div>
          <div className="ml-auto flex min-w-0 max-w-full items-center justify-end gap-1">
            {agents.length > 0 && (
              <ResourceSelectField
                wrapLabel
                resourceType="agents"
                recent
                expandable
                data-testid="files-cluster-agent-select"
                className="min-w-0 flex-1 py-0.5 font-mono text-xs sm:max-w-80"
                aria-label={t("files.clusterAgent")}
                value={agent?.agentId ?? ""}
                onChange={(e) => onAgentChange(e.target.value)}
              >
                {!agent ? (
                  <option value="" disabled>
                    {t("files.clusterAgentUnavailable")}
                  </option>
                ) : null}
                {agents.map((a) => (
                  <option key={a.agentId} value={a.agentId}>
                    {a.siteName} ({a.schedulerType} {a.schedulerVersion})
                  </option>
                ))}
              </ResourceSelectField>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="min-h-11 min-w-11 shrink-0 sm:min-h-9 sm:min-w-9"
              aria-label={t("files.refreshCluster")}
              title={t("files.refreshCluster")}
              data-testid="files-cluster-refresh"
              onClick={onRefresh}
            >
              <RefreshCw />
            </Button>
          </div>
        </div>
        <div className="mt-1 flex min-w-0 items-center gap-2 pl-9">
          {roots.length > 1 ? (
            <ResourceSelectField
              resourceType="cluster-file-roots"
              recent
              expandable
              value={activeRoot}
              onChange={(event) => onRootChange(event.target.value)}
              aria-label={t("files.clusterRoot")}
              className="min-w-0 max-w-48 py-0.5 font-mono text-xs"
              data-testid="files-cluster-root-select"
            >
              {roots.map((root) => (
                <option key={root} value={root}>
                  {root}
                </option>
              ))}
            </ResourceSelectField>
          ) : null}
          <div
            className="min-w-0 flex-1 break-all font-mono text-xs text-brand"
            title={path}
            data-testid="files-cluster-path"
          >
            {path}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Input
          type="search"
          value={query}
          onChange={(event) => {
            const nextQuery = event.target.value;
            setQuery(nextQuery);
            if (selected && !matchesFileSearch(selected, nextQuery.trim().toLowerCase())) {
              onSelect(null);
            }
          }}
          placeholder={t("files.searchPlaceholder")}
          aria-label={t("files.searchPlaceholder")}
          className="h-8 text-xs"
          data-testid="files-cluster-search"
        />
        <NativeSelect
          value={sortKey}
          onChange={(event) => setSortKey(event.target.value as SortKey)}
          aria-label={t("files.sortBy")}
          className="h-8 text-xs"
          data-testid="files-cluster-sort"
        >
          <option value="name">{t("files.sort.name")}</option>
          <option value="modified">{t("files.sort.modified")}</option>
          <option value="size">{t("files.sort.size")}</option>
        </NativeSelect>
      </div>
      <div className="min-h-0 max-h-[28rem] flex-1 overflow-auto">
        {visibleEntries.length === 0 ? (
          <div className="flex h-32 items-center justify-center text-xs text-muted-foreground">
            {disabledMessage ??
              (agent ? (query ? t("files.emptySearch") : emptyMessage) : noAgentMessage)}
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
                  className="w-[92px] px-1 py-2 font-medium sm:w-[72px]"
                  aria-label={t("files.table.actions")}
                />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleEntries.map((e) => {
                const isFile = e.kind === "file";
                const entryPath = joinClusterPath(path, e.name);
                const isSelected = isFile && selected === e.name;
                return (
                  <TableRow
                    key={e.name}
                    data-testid={
                      isFile ? `files-cluster-row-${e.name}` : `files-cluster-dir-${e.name}`
                    }
                    onClick={() => {
                      if (isFile) {
                        onSelect(isSelected ? null : e.name);
                        return;
                      }
                      onSelect(null);
                      onPathChange(entryPath);
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setContextTrigger(event.currentTarget);
                      setContextTarget({
                        x: event.clientX,
                        y: event.clientY,
                        label: `${e.name}${e.kind === "dir" ? "/" : ""}`,
                        path: entryPath,
                        kind: e.kind,
                      });
                    }}
                    className="kq-file-row cursor-pointer"
                    data-selected={isSelected || undefined}
                    data-context-active={contextTarget?.path === entryPath || undefined}
                  >
                    <TableCell className="min-w-0 px-3 py-2 font-medium">
                      <div className="flex min-w-0 items-center gap-2">
                        {isSelected ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-brand" />
                        ) : !isFile ? (
                          <Folder className="h-3.5 w-3.5 shrink-0 text-brand" />
                        ) : (
                          <File className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <button
                          type="button"
                          className="kq-name-fade flex-1 text-left text-sm aria-pressed:font-semibold aria-pressed:underline aria-pressed:underline-offset-4 focus-visible:outline-2 focus-visible:outline-brand"
                          title={e.name}
                          aria-pressed={isFile ? isSelected : undefined}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (isFile) onSelect(isSelected ? null : e.name);
                            else {
                              onSelect(null);
                              onPathChange(entryPath);
                            }
                          }}
                        >
                          {e.name}
                        </button>
                      </div>
                    </TableCell>
                    <TableCell className="hidden px-3 py-2 text-right font-mono text-xs tabular-nums text-muted-foreground sm:table-cell">
                      {fmtBytes(e.size)}
                    </TableCell>
                    <TableCell
                      className="hidden px-3 py-2 font-mono text-xs text-muted-foreground tabular-nums md:table-cell"
                      title={e.modifiedAt}
                    >
                      {relativeFromNow(e.modifiedAt, undefined, language)}
                    </TableCell>
                    <TableCell className="px-1 py-0 text-right">
                      <div className="flex items-center justify-end">
                        {isFile && onDownload ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
                            aria-label={t("files.downloadFile", { name: e.name })}
                            data-testid={`files-cluster-download-${e.name}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              onDownload(e);
                            }}
                          >
                            <Download />
                          </Button>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="icon"
                          className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
                          aria-label={t("files.moreActions", { name: e.name })}
                          data-testid={`files-cluster-more-${e.name}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            openContextMenu(e, event.currentTarget);
                          }}
                        >
                          <EllipsisVertical />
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
          {t("files.itemCount", { count: entries.length, size: fmtBytes(total) })}
        </span>
        <span className="min-w-0 truncate tabular-nums" title={selected ?? undefined}>
          {selected ? t("files.selectedValue", { value: selected }) : t("files.selectedNone")}
        </span>
      </div>
      <FileContextMenu
        target={contextTarget}
        actions={["copy"]}
        onAction={onContextAction}
        onClose={() => setContextTarget(null)}
        restoreFocusTo={contextTrigger}
      />
    </div>
  );
}
