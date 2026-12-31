import { Check, Star } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { formatVersion, formatVersionedName } from "../../lib/format";
import type { UsecasePackage, WorkflowTemplate } from "../../lib/software-client";
import { favoriteKey, useSoftwareFavorites } from "../../lib/software-favorites";
import { toUserFacingError } from "../../lib/user-facing-error";
import { parsePublishedWorkflowTemplate } from "../../lib/workflow-parser";
import { datasetInputs, usecaseInputCount, visibleInputSlots } from "../jobs/job-usecase-inputs";
import { softwareSummary, usecaseSearchTerms } from "../software/spack-spec";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { NativeSelect } from "../ui/native-select";
import { PaginationControls } from "../ui/pagination-controls";
import { ResourceSelectField } from "../ui/resource-select-field";
import { SearchInput } from "../ui/search-input";

type UsecaseRuntime = "all" | "Spack" | "Singularity" | "Bare";
type UsecaseInput = "all" | "Text" | "File" | "Dataset";
export function WorkflowTemplatePickerDialog({
  error,
  hasNext,
  loading,
  onApply,
  onFiltersChange,
  onOpenChange,
  onRetry,
  onPageChange,
  open,
  page,
  selectedId,
  tags,
  templates,
  total,
}: {
  error: unknown;
  hasNext: boolean;
  loading: boolean;
  onApply: (template: WorkflowTemplate) => void;
  onFiltersChange: (filters: { query: string; tag: string }) => void;
  onOpenChange: (open: boolean) => void;
  onRetry: () => void;
  onPageChange: (page: number) => void;
  open: boolean;
  page: number;
  selectedId: string | null;
  tags: string[];
  templates: WorkflowTemplate[];
  total: number;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const { favorites, toggleFavorite } = useSoftwareFavorites(useActiveOrganizationId());
  const [draftId, setDraftId] = useState<string | null>(selectedId);
  const templateValidity = useMemo(
    () =>
      new Map(
        templates.map((template) => [
          template.id,
          parsePublishedWorkflowTemplate(template.yamlContent).ok,
        ]),
      ),
    [templates],
  );
  const draft =
    error || loading
      ? null
      : (templates.find(
          (template) => template.id === draftId && templateValidity.get(template.id) === true,
        ) ?? null);

  useEffect(() => {
    if (open) {
      setDraftId(selectedId);
      setQuery("");
      setTag("");
      onFiltersChange({ query: "", tag: "" });
    }
  }, [onFiltersChange, open, selectedId]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="h-[min(86vh,820px)] fluent:h-auto fluent:max-h-[86vh] w-[min(calc(100vw-1rem),1040px)]"
        data-testid="workflow-template-picker-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t("workflows.templates.pickerTitle")}</DialogTitle>
          <DialogDescription>{t("workflows.templates.pickerDescription")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_220px]">
            <SearchInput
              aria-label={t("workflows.templates.searchPlaceholder")}
              value={query}
              onChange={(event) => {
                const nextQuery = event.target.value;
                setQuery(nextQuery);
                onFiltersChange({ query: nextQuery, tag });
              }}
              placeholder={t("workflows.templates.searchPlaceholder")}
              data-testid="workflow-template-search"
            />
            <ResourceSelectField
              resourceType="template-tags"
              value={tag}
              onChange={(event) => {
                const nextTag = event.target.value;
                setTag(nextTag);
                onFiltersChange({ query, tag: nextTag });
              }}
              aria-label={t("workflows.templates.tagFilter")}
              data-testid="workflow-template-tag-filter"
            >
              <option value="">{t("workflows.templates.allTags")}</option>
              {tags.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </ResourceSelectField>
          </div>
          <div
            className="grid min-w-0 auto-rows-max content-start gap-3 border-border p-2 sm:grid-cols-2 lg:grid-cols-3"
            data-testid="workflow-template-grid"
          >
            {loading ? (
              <PickerState text={t("common.loading")} />
            ) : error ? (
              <PickerState
                onRetry={onRetry}
                text={toUserFacingError(error, t("workflows.templates.loadFailed"))}
              />
            ) : templates.length === 0 ? (
              <PickerState seamless text={t("workflows.templates.noMatches")} />
            ) : (
              templates.map((template) => {
                const valid = templateValidity.get(template.id) === true;
                const label = formatVersionedName(template);
                const selected = valid && template.id === draftId;
                return (
                  <article
                    key={template.id}
                    className={`kq-usecase-option relative min-h-40 min-w-0 p-3 text-left transition-colors ${
                      selected ? "text-brand" : ""
                    }`}
                  >
                    <button
                      type="button"
                      className="absolute inset-0 z-0 rounded-md"
                      aria-label={label}
                      aria-pressed={selected}
                      disabled={!valid}
                      title={valid ? undefined : t("software.card.invalidUseUnavailable")}
                      data-testid={`workflow-template-option-${template.id}`}
                      onClick={() => valid && setDraftId(template.id)}
                    />
                    <div className="pointer-events-none relative z-[1] flex min-w-0 items-start justify-between gap-2 pr-7 fluent:pr-10">
                      <span className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
                        {template.name}
                      </span>
                      {selected ? (
                        <Check className="h-4 w-4 shrink-0 text-brand" />
                      ) : !valid ? (
                        <Badge variant="failed">{t("software.card.invalidWorkflow")}</Badge>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="absolute right-2 top-2 z-10 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-brand"
                      aria-label={t("workflows.templates.toggleFavorite", { name: label })}
                      aria-pressed={favorites.has(favoriteKey("template", template.id))}
                      onClick={() => toggleFavorite(favoriteKey("template", template.id))}
                    >
                      <Star
                        className={
                          favorites.has(favoriteKey("template", template.id)) ? "fill-current" : ""
                        }
                      />
                    </button>
                    <p className="pointer-events-none relative z-[1] mt-1 [overflow-wrap:anywhere] font-mono text-[11px] fluent:text-xs text-muted-foreground">
                      {formatVersion(template.version)}
                    </p>
                    <p className="pointer-events-none relative z-[1] kq-prose mt-3 line-clamp-3 text-xs leading-5 text-muted-foreground">
                      {template.description ?? t("software.card.noDescription")}
                    </p>
                    <div className="pointer-events-none relative z-[1] mt-3 flex flex-wrap gap-1 [&>span]:max-w-full [overflow-wrap:anywhere]">
                      {template.tags.slice(0, 4).map((value) => (
                        <Badge key={value} variant="outline">
                          {value}
                        </Badge>
                      ))}
                    </div>
                  </article>
                );
              })
            )}
          </div>
          {!loading && !error && total > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{t("workflows.templates.resultCount", { count: total })}</span>
              {page > 1 || hasNext ? (
                <PaginationControls
                  previous={{
                    disabled: page === 1,
                    onClick: () => onPageChange(page - 1),
                    "data-testid": "workflow-template-previous-page",
                    children: t("common.previous"),
                  }}
                  next={{
                    disabled: !hasNext,
                    onClick: () => onPageChange(page + 1),
                    "data-testid": "workflow-template-next-page",
                    children: t("common.next"),
                  }}
                />
              ) : null}
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <span
            aria-live="polite"
            className="max-h-20 min-w-0 overflow-auto text-xs text-muted-foreground [overflow-wrap:anywhere]"
          >
            {draft
              ? t("workflows.templates.pendingSelection", { name: formatVersionedName(draft) })
              : t("workflows.templates.noSelection")}
          </span>
          <div className="kq-fill-row">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              disabled={!draft}
              onClick={() => {
                if (draft) {
                  onApply(draft);
                }
              }}
              data-testid="workflow-template-apply"
            >
              {t("workflows.templates.apply")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface WorkflowSource {
  id?: string;
  version?: string;
  name: string;
  yamlContent: string;
}

export function WorkflowTemplateDecision({
  template,
  currentName,
  currentNodes,
  budgetCap,
  dirty,
  saved,
  saving,
  onCancel,
  onApply,
  onSaveAndCopy,
}: {
  template: WorkflowSource;
  currentName: string;
  currentNodes: number;
  budgetCap: string;
  dirty: boolean;
  saved: boolean;
  saving: boolean;
  onCancel: () => void;
  onApply: (asCopy: boolean) => void;
  onSaveAndCopy: () => void;
}) {
  const { t } = useTranslation();
  const [decision, setDecision] = useState<"choose" | "replace" | "unsaved">("choose");
  const parsed = useMemo(() => parsePublishedWorkflowTemplate(template.yamlContent), [template]);
  const replacing = decision === "replace";
  const title = t(`workflows.creation.templateDecision.${decision}`);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (decision !== "choose") cancel.current?.focus();
  }, [decision]);
  const description = replacing
    ? t("workflows.creation.templateDecision.replaceWarning", { name: currentName })
    : decision === "unsaved"
      ? t("workflows.creation.templateDecision.unsavedWarning")
      : t("workflows.creation.templateDecision.copyHint");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onCancel();
      }}
    >
      <DialogContent
        data-testid="workflow-template-decision"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel.current?.focus();
        }}
        outsideDismissPolicy="never"
        dismissible={!saving}
      >
        <DialogHeader>
          <DialogTitle aria-live="polite">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 border-l-2 border-border py-2 pl-3">
              <p className="text-xs text-muted-foreground">
                {t("workflows.creation.templateDecision.current")}
              </p>
              <p className="my-1 text-base font-semibold [overflow-wrap:anywhere]">{currentName}</p>
              <p className="text-sm tabular-nums">
                {t("workflows.creation.templateDecision.contents", {
                  count: currentNodes,
                  budget: budgetCap.trim() || t("workflows.creation.resources.noBudgetCap"),
                })}
              </p>
            </div>
            <div className="min-w-0 border-l-2 border-brand py-2 pl-3">
              <p className="text-xs text-muted-foreground">
                {t(
                  template.id
                    ? "workflows.creation.templateDecision.template"
                    : "workflows.creation.templateDecision.file",
                )}
              </p>
              <p className="my-1 text-base font-semibold [overflow-wrap:anywhere]">
                {formatVersionedName(template)}
              </p>
              <p className="text-sm tabular-nums">
                {t("workflows.creation.templateDecision.contents", {
                  count: parsed.ok ? parsed.workflow.spec.nodeDrafts.length : 0,
                  budget: t("workflows.creation.resources.noBudgetCap"),
                })}
              </p>
            </div>
          </div>
          {dirty && decision === "choose" ? (
            <p className="text-sm text-muted-foreground">
              {t("workflows.creation.templateDecision.modified")}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="flex flex-wrap justify-end gap-2">
          {decision === "choose" && saved ? (
            <Button
              type="button"
              variant="ghost"
              className="text-status-failed sm:mr-auto"
              data-testid="workflow-template-replace"
              onClick={() => setDecision("replace")}
            >
              {t("workflows.creation.templateDecision.replaceAction")}
            </Button>
          ) : null}
          <Button ref={cancel} type="button" variant="outline" disabled={saving} onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          {decision === "choose" ? (
            <Button
              type="button"
              data-testid="workflow-template-copy"
              onClick={() => (dirty ? setDecision("unsaved") : onApply(true))}
            >
              {t("workflows.creation.templateDecision.copy")}
            </Button>
          ) : replacing ? (
            <Button
              type="button"
              variant="destructive"
              data-testid="workflow-template-confirm-replace"
              onClick={() => onApply(false)}
            >
              {t("workflows.creation.templateDecision.confirmReplace")}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                data-testid="workflow-template-discard"
                onClick={() => onApply(true)}
              >
                {t("workflows.creation.templateDecision.discard")}
              </Button>
              <Button
                type="button"
                disabled={saving}
                data-testid="workflow-template-save-copy"
                onClick={onSaveAndCopy}
              >
                {t("workflows.creation.templateDecision.saveAndCopy")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function usecaseMatches(
  pkg: UsecasePackage,
  query: string,
  runtime: UsecaseRuntime,
  input: UsecaseInput,
): boolean {
  const needle = query.trim().toLowerCase();
  const matchesQuery =
    needle.length === 0 ||
    [
      ...usecaseSearchTerms(pkg),
      ...visibleInputSlots(pkg).map((slot) => slot.descriptor),
      ...datasetInputs(pkg).map((slot) => slot.descriptor),
      ...(pkg.spec.filesomeOutputs ?? []).map((slot) => slot.descriptor),
    ].some((value) => value.toLowerCase().includes(needle));
  const matchesRuntime = runtime === "all" || pkg.spec.software.kind === runtime;
  const matchesInput =
    input === "all" ||
    (input === "Dataset" && datasetInputs(pkg).length > 0) ||
    visibleInputSlots(pkg).some((slot) => slot.kind === input);
  return matchesQuery && matchesRuntime && matchesInput;
}

export function WorkflowUsecasePickerDialog({
  error,
  loading,
  onApply,
  onOpenChange,
  onRetry,
  open,
  packages,
}: {
  error: unknown;
  loading: boolean;
  onApply: (pkg: UsecasePackage) => void;
  onOpenChange: (open: boolean) => void;
  onRetry: () => void;
  open: boolean;
  packages: UsecasePackage[];
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [runtime, setRuntime] = useState<UsecaseRuntime>("all");
  const [input, setInput] = useState<UsecaseInput>("all");
  const [draftId, setDraftId] = useState<string | null>(null);
  const filtered = useMemo(
    () => packages.filter((pkg) => usecaseMatches(pkg, query, runtime, input)),
    [input, packages, query, runtime],
  );
  const draft =
    error || loading
      ? null
      : (filtered.find((pkg) => pkg.id === draftId && pkg.publishedSoftwareRevisionId) ?? null);

  useEffect(() => {
    if (!open) setDraftId(null);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="h-[min(86vh,820px)] fluent:h-auto fluent:max-h-[86vh] w-[min(calc(100vw-1rem),1040px)]"
        data-testid="workflow-usecase-picker-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t("workflow.editor.usecasePicker.title")}</DialogTitle>
          <DialogDescription>{t("workflow.editor.usecasePicker.description")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_180px_180px]">
            <SearchInput
              aria-label={t("software.usecaseSearchPlaceholder")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("software.usecaseSearchPlaceholder")}
              data-testid="workflow-usecase-search"
            />
            <NativeSelect
              value={runtime}
              onChange={(event) => setRuntime(event.target.value as UsecaseRuntime)}
              aria-label={t("jobs.usecase.runtimeFilter")}
              data-testid="workflow-usecase-runtime-filter"
            >
              <option value="all">{t("jobs.usecase.allRuntimes")}</option>
              <option value="Spack">Spack</option>
              <option value="Singularity">Apptainer</option>
              <option value="Bare">Bare</option>
            </NativeSelect>
            <NativeSelect
              value={input}
              onChange={(event) => setInput(event.target.value as UsecaseInput)}
              aria-label={t("jobs.usecase.inputFilter")}
              data-testid="workflow-usecase-input-filter"
            >
              <option value="all">{t("jobs.usecase.allInputs")}</option>
              <option value="Text">{t("jobs.usecase.textInputs")}</option>
              <option value="File">{t("jobs.usecase.fileInputs")}</option>
              <option value="Dataset">{t("jobs.usecase.datasetInputs")}</option>
            </NativeSelect>
          </div>
          <div className="grid min-w-0 auto-rows-max content-start gap-3 border-border p-2 sm:grid-cols-2 lg:grid-cols-3">
            {loading ? (
              <PickerState text={t("common.loading")} />
            ) : error ? (
              <PickerState
                onRetry={onRetry}
                text={toUserFacingError(error, t("workflow.editor.usecasePicker.loadFailed"))}
              />
            ) : filtered.length === 0 ? (
              <PickerState
                text={t(packages.length ? "software.noMatches" : "software.usecaseEmptyTitle")}
              />
            ) : (
              filtered.map((pkg) => {
                const selectable = Boolean(pkg.publishedSoftwareRevisionId);
                const selected = selectable && pkg.id === draftId;
                return (
                  <button
                    key={pkg.id}
                    type="button"
                    onClick={() => selectable && setDraftId(pkg.id)}
                    onDoubleClick={() => selectable && onApply(pkg)}
                    disabled={!selectable}
                    className={`kq-usecase-option min-h-40 min-w-0 p-3 text-left transition-colors ${
                      selected ? "text-brand" : ""
                    }`}
                    data-testid={`workflow-usecase-option-${pkg.id}`}
                    aria-pressed={selected}
                    title={
                      selectable
                        ? t("workflow.editor.usecasePicker.doubleClickHint")
                        : t("workflow.editor.usecasePicker.invalidRevision")
                    }
                  >
                    <div className="flex min-w-0 items-start justify-between gap-2">
                      <span className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
                        {pkg.name}
                      </span>
                      <Badge variant={pkg.spec.software.kind === "Spack" ? "brand" : "outline"}>
                        {pkg.spec.software.kind}
                      </Badge>
                    </div>
                    <p className="mt-1 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {softwareSummary(pkg)}
                    </p>
                    {!selectable ? (
                      <p className="mt-2 text-xs text-status-failed">
                        {t("workflow.editor.usecasePicker.invalidRevision")}
                      </p>
                    ) : null}
                    <p className="kq-prose mt-3 line-clamp-3 text-xs leading-5 text-muted-foreground">
                      {pkg.description ?? t("software.card.noDescription")}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-1 [&>span]:max-w-full [overflow-wrap:anywhere]">
                      <Badge variant="outline">{formatVersion(pkg.version)}</Badge>
                      <Badge variant="outline">
                        {t("jobs.usecase.inputCount", {
                          count: usecaseInputCount(pkg),
                        })}
                      </Badge>
                      <Badge variant="outline">
                        {t("jobs.usecase.outputCount", {
                          count: pkg.spec.filesomeOutputs?.length ?? 0,
                        })}
                      </Badge>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </DialogBody>
        <DialogFooter className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <span
            aria-live="polite"
            className="max-h-20 min-w-0 overflow-auto text-xs text-muted-foreground [overflow-wrap:anywhere]"
          >
            {draft
              ? t("workflow.editor.usecasePicker.pendingSelection", {
                  name: formatVersionedName(draft),
                })
              : t("workflow.editor.usecasePicker.noSelection")}
          </span>
          <div className="kq-fill-row">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              disabled={!draft}
              onClick={() => {
                if (draft) onApply(draft);
              }}
              data-testid="workflow-usecase-apply"
            >
              {t("workflow.editor.usecasePicker.add")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PickerState({
  onRetry,
  seamless = false,
  text,
}: {
  onRetry?: () => void;
  seamless?: boolean;
  text: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={`col-span-full flex min-h-24 flex-col gap-2 items-center justify-center p-4 text-center text-sm ${
        onRetry
          ? " text-status-failed"
          : seamless
            ? "text-muted-foreground"
            : " border-border text-muted-foreground"
      }`}
    >
      <p role={onRetry ? "alert" : undefined}>{text}</p>
      {onRetry ? (
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      ) : null}
    </div>
  );
}
