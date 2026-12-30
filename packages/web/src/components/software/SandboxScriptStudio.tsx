import type {
  PlannerMode,
  SandboxLanguage,
  ScriptInputSpec,
  ScriptOutputSpec,
} from "@kuintessence/shared/browser";
import { workflowDsl } from "@kuintessence/shared/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  CheckCircle2,
  Clipboard,
  CloudOff,
  FileCode2,
  FlaskConical,
  Gauge,
  Play,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  type ComponentProps,
  cloneElement,
  type ReactElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ApiError, submitSoftwareAsset } from "../../lib/api-client";
import { listAllNetDriveFiles, unavailableFileFields } from "../../lib/netdrive-client";
import {
  createSandboxScript,
  createSandboxScriptRevision,
  deleteSandboxScript,
  getSandboxScript,
  listSandboxRuntimeProfiles,
  renderSandboxPrompt,
  runSandboxScriptTest,
  type SandboxScriptPayload,
  type SandboxScriptWrite,
} from "../../lib/sandbox-client";
import { softwareCatalogDestination } from "../../lib/software-navigation";
import { useSoftwarePublishingAccess } from "../../lib/software-publishing-access";
import { carryListReturn } from "../../lib/use-list-history";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { failedWorkflowRunId, toUserFacingError } from "../../lib/user-facing-error";
import { type PathPickerSelection, PathPickerSheet } from "../files/PathPickerSheet";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader } from "../ui/card";
import { ErrorState, LoadingState } from "../ui/content-state";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input, Textarea } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { PageHeader, PageShell } from "../ui/page";
import { ResourceSelectField } from "../ui/resource-select-field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";
import { loadSandboxCodeEditor } from "./loadSandboxCodeEditor";
import type { SandboxCodeEditor } from "./SandboxCodeEditor";

const CODE_TEMPLATES: Record<SandboxLanguage, string> = {
  python: `import json
from pathlib import Path

context = json.loads(Path("/kq/context.json").read_text())
source = Path("/kq/inputs/input").read_text()
Path("/kq/outputs/output").write_text(source)
`,
  nodejs: `import { readFileSync, writeFileSync } from "node:fs";

const context = JSON.parse(readFileSync("/kq/context.json", "utf8"));
const source = readFileSync("/kq/inputs/input", "utf8");
writeFileSync("/kq/outputs/output", source);
`,
  bash: `#!/usr/bin/env bash
set -euo pipefail

jq . /kq/context.json >/dev/null
cp /kq/inputs/input /kq/outputs/output
`,
};

const DEFAULT_INPUTS: Record<string, ScriptInputSpec> = {
  input: { type: "File", required: true },
};

const DEFAULT_OUTPUTS: Record<string, ScriptOutputSpec> = {
  output: {
    type: "File",
    required: true,
    validator: null,
    locality: { type: "Auto" },
    durability: "Ephemeral",
    sizeHint: { type: "SizeClass", value: "Unknown" },
  },
};

interface StudioDraft {
  name: string;
  version: string;
  language: SandboxLanguage;
  runtimeProfileId: string;
  entrypoint: string;
  content: string;
  inputsText: string;
  outputsText: string;
  fixturesText: string;
  changelog: string;
}

function defaultDraft(): StudioDraft {
  return {
    name: "",
    version: "0.1.0",
    language: "python",
    runtimeProfileId: "",
    entrypoint: "main.py",
    content: CODE_TEMPLATES.python ?? "",
    inputsText: JSON.stringify(DEFAULT_INPUTS, null, 2),
    outputsText: JSON.stringify(DEFAULT_OUTPUTS, null, 2),
    fixturesText: "{}",
    changelog: "",
  };
}

function draftFromPayload(
  name: string,
  version: string,
  payload: SandboxScriptPayload,
): StudioDraft {
  return {
    name,
    version,
    language: payload.language,
    runtimeProfileId: payload.runtimeProfileId ?? "",
    entrypoint: payload.entrypoint,
    content: payload.content,
    inputsText: JSON.stringify(payload.inputs, null, 2),
    outputsText: JSON.stringify(payload.outputs, null, 2),
    fixturesText: "{}",
    changelog: "",
  };
}

function parseRecord<T>(value: string, label: string): Record<string, T> {
  const parsed: unknown = JSON.parse(value);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return parsed as Record<string, T>;
}

function entrypointFor(language: SandboxLanguage): string {
  if (language === "nodejs") return "main.mjs";
  if (language === "bash") return "main.sh";
  return "main.py";
}

function SandboxEditorPane({
  entrypoint,
  ...props
}: ComponentProps<typeof SandboxCodeEditor> & { entrypoint: string }) {
  const { t } = useTranslation();
  const editorQuery = useQuery({
    queryKey: ["web-module", "sandbox-code-editor"],
    queryFn: loadSandboxCodeEditor,
    staleTime: Infinity,
    retry: false,
    networkMode: "always",
  });
  const Editor = editorQuery.data;

  if (Editor) return <Editor {...props} />;

  return (
    <div className="flex h-[56vh] min-h-[420px] flex-col gap-2">
      {editorQuery.errorUpdatedAt > 0 ? (
        <>
          <ErrorState
            actions={
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={editorQuery.isFetching}
                onClick={() => void editorQuery.refetch()}
              >
                {t(editorQuery.isFetching ? "common.loading" : "common.retry")}
              </Button>
            }
          >
            {t("common.error")}
          </ErrorState>
          <Textarea
            aria-label={entrypoint || t("sandbox.studio.entrypoint")}
            className="flex-1 resize-none font-mono"
            spellCheck={false}
            value={props.value}
            onChange={(event) => props.onChange(event.target.value)}
          />
        </>
      ) : (
        <LoadingState>{t("common.loading")}</LoadingState>
      )}
    </div>
  );
}

export function SandboxScriptStudio({ scriptId }: { scriptId?: string }) {
  const { t, i18n } = useTranslation();
  const { canPublish } = useSoftwarePublishingAccess();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [draft, replaceDraft] = useState<StudioDraft>(defaultDraft);
  const dirty = useRef(false);
  const setDraft: typeof replaceDraft = (next) => {
    dirty.current = true;
    replaceDraft(next);
  };
  const languageDrafts = useRef<
    Partial<
      Record<SandboxLanguage, Pick<StudioDraft, "entrypoint" | "content" | "runtimeProfileId">>
    >
  >({});
  const [plannerMode, setPlannerMode] = useState<PlannerMode>("Lookahead");
  const [mappingId, setMappingId] = useState("");
  const [promptSource, setPromptSource] = useState("");
  const [promptTarget, setPromptTarget] = useState("");
  const [promptUsecase, setPromptUsecase] = useState("");
  const [renderedPrompt, setRenderedPrompt] = useState("");
  const [selectedRevision, setSelectedRevision] = useState<number | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const detailQuery = useQuery({
    queryKey: ["sandbox-script", scriptId],
    queryFn: () => getSandboxScript(scriptId ?? ""),
    enabled: scriptId !== undefined,
    retry: (failureCount, error) =>
      error instanceof ApiError &&
      error.status === 403 &&
      error.code === "FORBIDDEN" &&
      failureCount < 3,
    retryDelay: (attempt) => Math.min(250 * 2 ** attempt, 1_000),
  });
  const runtimesQuery = useQuery({
    queryKey: ["sandbox-runtime-profiles"],
    queryFn: listSandboxRuntimeProfiles,
    retry: false,
  });

  useEffect(() => {
    const detail = detailQuery.data;
    const latest = detail?.revisions[0];
    if (!detail || !latest || dirty.current) return;
    languageDrafts.current = {};
    replaceDraft(draftFromPayload(detail.asset.name, detail.asset.version, latest.payload));
    setSelectedRevision(latest.revision);
  }, [detailQuery.data]);

  useEffect(() => {
    if (scriptId || draft.runtimeProfileId !== "") return;
    const runtime = runtimesQuery.data?.find(
      (candidate) => candidate.lifecycle === "active" && candidate.language === draft.language,
    );
    if (runtime) replaceDraft((current) => ({ ...current, runtimeProfileId: runtime.id }));
  }, [draft.language, draft.runtimeProfileId, runtimesQuery.data, scriptId]);

  const activeRuntimes = useMemo(
    () =>
      (runtimesQuery.data ?? []).filter(
        (runtime) => runtime.lifecycle === "active" && runtime.language === draft.language,
      ),
    [draft.language, runtimesQuery.data],
  );
  const selectedRuntime = activeRuntimes.find((runtime) => runtime.id === draft.runtimeProfileId);
  const runtimeStatus = runtimesQuery.isPending
    ? t("sandbox.studio.loadingRuntimes")
    : runtimesQuery.isError
      ? t("sandbox.studio.runtimeLoadFailed")
      : !activeRuntimes.length
        ? t("sandbox.studio.noRuntime")
        : null;
  const validation = useMemo(() => {
    const errors: string[] = [];
    if (draft.name.trim() === "") errors.push(t("sandbox.studio.validation.name"));
    if (draft.runtimeProfileId === "")
      errors.push(runtimeStatus ?? t("sandbox.studio.validation.runtime"));
    if (!/^[a-zA-Z0-9._-]+$/.test(draft.entrypoint)) {
      errors.push(t("sandbox.studio.validation.entrypoint"));
    }
    if (draft.content.trim() === "") errors.push(t("sandbox.studio.validation.content"));
    try {
      const inputs = parseRecord<unknown>(draft.inputsText, t("sandbox.studio.inputs"));
      for (const spec of Object.values(inputs)) workflowDsl.ScriptInputSpecSchema.parse(spec);
    } catch {
      errors.push(t("sandbox.studio.jsonError", { field: t("sandbox.studio.inputs") }));
    }
    try {
      const outputs = parseRecord<unknown>(draft.outputsText, t("sandbox.studio.outputs"));
      for (const spec of Object.values(outputs)) workflowDsl.ScriptOutputSpecSchema.parse(spec);
    } catch {
      errors.push(t("sandbox.studio.jsonError", { field: t("sandbox.studio.outputs") }));
    }
    try {
      parseRecord(draft.fixturesText, t("sandbox.studio.fixtures"));
    } catch {
      errors.push(t("sandbox.studio.jsonError", { field: t("sandbox.studio.fixtures") }));
    }
    return errors;
  }, [draft, runtimeStatus, t]);

  const writePayload = (): SandboxScriptWrite => ({
    name: draft.name.trim(),
    version: draft.version.trim(),
    language: draft.language,
    runtimeProfileId: draft.runtimeProfileId,
    entrypoint: draft.entrypoint.trim(),
    content: draft.content,
    inputs: parseRecord<ScriptInputSpec>(draft.inputsText, "inputs"),
    outputs: parseRecord<ScriptOutputSpec>(draft.outputsText, "outputs"),
  });

  const saveInFlight = useRef(false);
  const saveMutation = useMutation({
    mutationFn: async () => {
      if (validation.length > 0) throw new Error(validation[0]);
      const payload = writePayload();
      if (!scriptId) return createSandboxScript(payload);
      return createSandboxScriptRevision(scriptId, {
        name: payload.name,
        version: payload.version,
        language: payload.language,
        runtimeProfileId: payload.runtimeProfileId,
        entrypoint: payload.entrypoint,
        content: payload.content,
        inputs: payload.inputs,
        outputs: payload.outputs,
        ...(draft.changelog.trim() ? { changelog: draft.changelog.trim() } : {}),
      });
    },
    onSuccess: async (result) => {
      dirty.current = false;
      toast.success(t("sandbox.studio.saved"));
      void queryClient.invalidateQueries({ queryKey: ["sandbox-scripts"] });
      if (!scriptId && "asset" in result) {
        queryClient.setQueryData(["sandbox-script", result.asset.id], {
          asset: result.asset,
          revisions: [result.revision],
          attestations: [],
        });
        await navigate({
          to: "/software/scripts/$scriptId",
          state: carryListReturn,
          params: { scriptId: result.asset.id },
        });
      } else if (scriptId) {
        await queryClient.invalidateQueries({ queryKey: ["sandbox-script", scriptId] });
      }
    },
    onSettled: () => {
      saveInFlight.current = false;
    },
    onError: (error) =>
      toast.error(toUserFacingError(error, t("software.governance.actionFailed"))),
  });

  const deleteMutation = useMutation({
    mutationFn: () => {
      if (!scriptId) throw new Error(t("sandbox.studio.deleteUnavailable"));
      return deleteSandboxScript(scriptId);
    },
    onSuccess: async () => {
      dirty.current = false;
      setDeleteOpen(false);
      toast.success(t("sandbox.studio.deleted"));
      await queryClient.invalidateQueries({ queryKey: ["sandbox-scripts"] });
      void navigate({ ...softwareCatalogDestination("scripts"), state: carryListReturn });
    },
    onError: (error) =>
      toast.error(toUserFacingError(error, t("software.governance.actionFailed"))),
  });

  const latestRevision = detailQuery.data?.revisions[0];
  const savedLatest =
    !!latestRevision && selectedRevision === latestRevision.revision && !dirty.current;
  const [fileSlot, setFileSlot] = useState<string | null>(null);
  const inputs = latestRevision?.payload.inputs ?? {};
  const isCurrentView = useWorkspaceGuard();
  const fixtureFiles: Array<{ descriptor: string; id: string; sha256: string }> = [];
  const fixtureErrors: string[] = [];
  let fixtures: Record<string, unknown> | null = null;
  try {
    fixtures = parseRecord(draft.fixturesText, "fixtures");
  } catch {
    fixtureErrors.push(t("sandbox.studio.jsonError", { field: t("sandbox.studio.fixtures") }));
  }
  if (fixtures) {
    for (const [field, spec] of Object.entries(inputs)) {
      const value = fixtures[field];
      if (value === undefined) {
        if (spec.required) fixtureErrors.push(t("sandbox.studio.requiredFixture", { field }));
      } else if (spec.type === "File" || spec.type === "FileBatch") {
        const files = Array.isArray(value) ? value : [value];
        if (
          !files.length ||
          (spec.type === "File" && files.length !== 1) ||
          files.some((file) => !workflowDsl.FileInputSchema.safeParse(file).success)
        ) {
          fixtureErrors.push(t("sandbox.studio.invalidFile", { field }));
        } else {
          for (const file of files) {
            fixtureFiles.push({ descriptor: field, id: file.fileMetadataId, sha256: file.hash });
          }
        }
      }
    }
  }
  const reviewMutation = useMutation({
    mutationFn: async () => {
      if (!detailQuery.data || !savedLatest) throw new Error("No saved draft");
      const asset = detailQuery.data.asset;
      return submitSoftwareAsset(asset.id, undefined, asset.updatedAt);
    },
    onSuccess: async () => {
      toast.success(t("software.governance.submitted"));
      await Promise.all([
        detailQuery.refetch(),
        queryClient.invalidateQueries({ queryKey: ["sandbox-scripts"] }),
        queryClient.invalidateQueries({ queryKey: ["software-review-queue"] }),
      ]);
    },
    onError: (error) =>
      toast.error(
        error instanceof ApiError && error.status === 409
          ? t("sandbox.studio.staleRevision")
          : toUserFacingError(error, t("software.governance.actionFailed")),
      ),
  });
  const testMutation = useMutation({
    mutationFn: async () => {
      if (!scriptId || !savedLatest || !fixtures || fixtureErrors.length)
        throw new Error("Invalid fixtures");
      if (fixtureFiles.length) {
        const listing = await listAllNetDriveFiles();
        if (!isCurrentView()) throw new Error("Workspace changed");
        const missing = unavailableFileFields(fixtureFiles, listing.data.files);
        if (missing.size) {
          throw new ApiError(422, "FILE_INPUT_UNAVAILABLE", "File input unavailable", {
            fields: [...missing].join(", "),
          });
        }
      }
      return runSandboxScriptTest(scriptId, {
        expectedRevision: latestRevision.revision,
        fixtures,
        plannerMode,
        ...(mappingId.trim() ? { mappingId: mappingId.trim() } : {}),
      });
    },
    onSuccess: () => toast.success(t("sandbox.studio.testSubmitted")),
  });
  const failedTestId = failedWorkflowRunId(testMutation.error);
  function changeFixtures(fixturesText: string) {
    testMutation.reset();
    // Test fixtures are local inputs, never part of a saved script revision.
    replaceDraft((current) => ({ ...current, fixturesText }));
  }
  function selectFixture(selection: PathPickerSelection) {
    if (!fileSlot || !fixtures || !selection.id || !selection.sha256 || selection.size == null) {
      toast.error(t("jobs.usecase.fileSelectionInvalid"));
      return;
    }
    const file = {
      fileMetadataId: selection.id,
      fileMetadataName: selection.name ?? selection.path,
      hash: selection.sha256,
      size: selection.size,
    };
    const previous = fixtures[fileSlot];
    const batch = Array.isArray(previous) ? previous : [];
    const value = inputs[fileSlot]?.type === "FileBatch" ? [...batch, file] : file;
    changeFixtures(JSON.stringify({ ...fixtures, [fileSlot]: value }, null, 2));
    setFileSlot(null);
  }

  const promptMutation = useMutation({
    mutationFn: () => {
      if (!scriptId) throw new Error(t("sandbox.studio.saveBeforePrompt"));
      return renderSandboxPrompt(scriptId, {
        locale: i18n.language.startsWith("zh") ? "zh-CN" : "en-US",
        ...(promptSource.trim() ? { sourceApp: promptSource.trim() } : {}),
        ...(promptTarget.trim() ? { targetApp: promptTarget.trim() } : {}),
        ...(promptUsecase.trim() ? { usecase: promptUsecase.trim() } : {}),
      });
    },
    onSuccess: setRenderedPrompt,
    onError: (error) =>
      toast.error(toUserFacingError(error, t("software.governance.actionFailed"))),
  });

  const updateLanguage = (language: SandboxLanguage) => {
    languageDrafts.current[draft.language] = {
      entrypoint: draft.entrypoint,
      content: draft.content,
      runtimeProfileId: draft.runtimeProfileId,
    };
    const saved = languageDrafts.current[language];
    const compatible = (runtimesQuery.data ?? []).filter(
      (candidate) => candidate.lifecycle === "active" && candidate.language === language,
    );
    const runtime =
      compatible.find((candidate) => candidate.id === saved?.runtimeProfileId) ?? compatible[0];
    setDraft((current) => ({
      ...current,
      language,
      entrypoint: saved?.entrypoint ?? entrypointFor(language),
      content: saved?.content ?? CODE_TEMPLATES[language],
      runtimeProfileId: runtime?.id ?? "",
    }));
  };

  const loadRevision = (revisionNumber: number) => {
    const detail = detailQuery.data;
    const revision = detail?.revisions.find((candidate) => candidate.revision === revisionNumber);
    if (!detail || !revision) return;
    if (dirty.current && !window.confirm(t("sandbox.studio.changeRevision"))) return;
    dirty.current = false;
    setSelectedRevision(revision.revision);
    languageDrafts.current = {};
    replaceDraft(draftFromPayload(detail.asset.name, detail.asset.version, revision.payload));
  };

  if (detailQuery.isLoading) {
    return (
      <div className="py-12 text-center text-sm text-muted-foreground">{t("common.loading")}</div>
    );
  }
  if (detailQuery.error instanceof Error && !detailQuery.data) {
    return (
      <div className="text-sm text-[var(--status-failed)]">
        {toUserFacingError(detailQuery.error, t("software.manage.scriptLoadFailed"))}
        <Button type="button" onClick={() => void detailQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  return (
    <PageShell data-testid="sandbox-script-studio">
      <UnsavedChangesDialog
        title={t("sandbox.studio.unsaved")}
        changed={() => dirty.current}
        saving={saveMutation.isPending || deleteMutation.isPending}
      />
      <PageHeader
        title={scriptId ? draft.name || t("sandbox.studio.title") : t("sandbox.studio.createTitle")}
        meta={
          <>
            {selectedRevision ? (
              <Badge variant="outline">
                {t("sandbox.studio.revision", { count: selectedRevision })}
              </Badge>
            ) : null}
            {detailQuery.data?.asset.lifecycle ? (
              <Badge variant="outline">
                {t(`software.governance.lifecycle.${detailQuery.data.asset.lifecycle}`)}
              </Badge>
            ) : null}
          </>
        }
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link state={carryListReturn} {...softwareCatalogDestination("scripts")}>
                <ArrowLeft />
                {t("sandbox.studio.back")}
              </Link>
            </Button>
            {canPublish && scriptId && detailQuery.data?.asset.lifecycle === "draft" ? (
              <>
                <Button
                  size="sm"
                  disabled={!savedLatest || reviewMutation.isPending || saveMutation.isPending}
                  onClick={() => reviewMutation.mutate()}
                >
                  {t("software.governance.submit")}
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={reviewMutation.isPending}
                  onClick={() => setDeleteOpen(true)}
                >
                  <Trash2 />
                  {t("sandbox.studio.delete")}
                </Button>
              </>
            ) : null}
            {canPublish ? (
              <Button
                size="sm"
                onClick={() => {
                  if (saveInFlight.current || savedLatest) return;
                  saveInFlight.current = true;
                  saveMutation.mutate();
                }}
                disabled={
                  savedLatest ||
                  saveMutation.isPending ||
                  reviewMutation.isPending ||
                  validation.length > 0
                }
              >
                <Save />
                {scriptId ? t("sandbox.studio.newRevision") : t("sandbox.studio.save")}
              </Button>
            ) : null}
          </>
        }
      />

      {canPublish && runtimeStatus && !runtimesQuery.isPending && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
        >
          <span>
            {runtimeStatus} · {t("sandbox.studio.runtimeHelp")}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={runtimesQuery.isFetching}
            onClick={() => void runtimesQuery.refetch()}
          >
            {t("common.retry")}
          </Button>
        </div>
      )}
      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => !deleteMutation.isPending && setDeleteOpen(open)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("sandbox.studio.deleteTitle")}</DialogTitle>
            <DialogDescription>{t("sandbox.studio.deleteDescription")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <p className="text-sm leading-6">
              {t("sandbox.studio.deleteConfirm", { name: draft.name })}
            </p>
          </DialogBody>
          <DialogFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              variant="outline"
              onClick={() => setDeleteOpen(false)}
              disabled={deleteMutation.isPending}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteMutation.mutate()}
              disabled={deleteMutation.isPending}
            >
              <Trash2 />
              {deleteMutation.isPending
                ? t("sandbox.studio.deleting")
                : t("sandbox.studio.confirmDelete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div className="grid min-w-0 grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.75fr)_minmax(0,1.15fr)]">
        <aside className="grid min-w-0 content-start gap-5">
          <StudioCard title={t("sandbox.studio.identity")}>
            <Field label={t("sandbox.studio.name")}>
              <Input
                value={draft.name}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, name: event.target.value }))
                }
              />
            </Field>
            <Field label={t("sandbox.studio.version")}>
              <Input
                value={draft.version}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, version: event.target.value }))
                }
              />
            </Field>
            {detailQuery.data?.revisions.length ? (
              <Field label={t("sandbox.studio.revisions")}>
                <ResourceSelectField
                  resourceType="script-revisions"
                  recent
                  expandable
                  value={selectedRevision ?? ""}
                  onChange={(event) => loadRevision(Number(event.target.value))}
                  className="w-full"
                >
                  {detailQuery.data.revisions.map((revision) => (
                    <option key={revision.id} value={revision.revision}>
                      {t("sandbox.studio.revision", { count: revision.revision })},{" "}
                      {revision.contentSha256?.slice(0, 10)}
                    </option>
                  ))}
                </ResourceSelectField>
              </Field>
            ) : null}
          </StudioCard>
          <StudioCard title={t("sandbox.studio.ioManifest")}>
            <Field label={t("sandbox.studio.inputs")}>
              <Textarea
                rows={8}
                className="font-mono text-xs"
                value={draft.inputsText}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, inputsText: event.target.value }))
                }
              />
            </Field>
            <Field label={t("sandbox.studio.outputs")}>
              <Textarea
                rows={12}
                className="font-mono text-xs"
                value={draft.outputsText}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, outputsText: event.target.value }))
                }
              />
            </Field>
          </StudioCard>
        </aside>

        <section className="min-w-0" aria-label={draft.entrypoint}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 text-sm font-medium [overflow-wrap:anywhere]">
              <FileCode2 className="size-4 shrink-0" />
              {draft.entrypoint}
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="outline">{draft.language}</Badge>
              <span className="text-[11px] text-muted-foreground">UTF-8 (LF)</span>
            </div>
          </div>
          <p className="mb-2 text-xs text-muted-foreground">{t("sandbox.studio.tabHint")}</p>
          <SandboxEditorPane
            entrypoint={draft.entrypoint}
            language={draft.language}
            value={draft.content}
            onChange={(content) => setDraft((current) => ({ ...current, content }))}
          />
          {scriptId ? (
            <Field label={t("sandbox.studio.changelog")} className="mt-3">
              <Input
                value={draft.changelog}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, changelog: event.target.value }))
                }
                placeholder={t("sandbox.studio.changelogPlaceholder")}
              />
            </Field>
          ) : null}
        </section>

        <aside className="grid min-w-0 content-start gap-5">
          <StudioCard title={t("sandbox.studio.runtime")}>
            <Field label={t("sandbox.studio.language")}>
              <NativeSelect
                value={draft.language}
                onChange={(event) => updateLanguage(event.target.value as SandboxLanguage)}
                className="w-full"
              >
                <option value="python">Python</option>
                <option value="nodejs">Node.js</option>
                <option value="bash">Bash</option>
              </NativeSelect>
            </Field>
            <Field label={t("sandbox.studio.runtimeProfile")}>
              <ResourceSelectField
                resourceType="runtime-profiles"
                wrapLabel
                disabled={!!runtimeStatus}
                recent
                expandable
                value={draft.runtimeProfileId}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, runtimeProfileId: event.target.value }))
                }
                className="w-full"
              >
                <option value="">{runtimeStatus ?? t("sandbox.studio.selectRuntime")}</option>
                {activeRuntimes.map((runtime) => (
                  <option key={runtime.id} value={runtime.id}>
                    {runtime.name} {runtime.languageVersion}
                  </option>
                ))}
              </ResourceSelectField>
            </Field>
            {runtimesQuery.isError && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={runtimesQuery.isFetching}
                onClick={() => runtimesQuery.refetch()}
              >
                {t("common.retry")}
              </Button>
            )}
            <Field label={t("sandbox.studio.entrypoint")}>
              <Input
                value={draft.entrypoint}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, entrypoint: event.target.value }))
                }
              />
            </Field>
            {selectedRuntime ? (
              <div className="grid min-w-0 gap-2 border-t border-border pt-3 text-xs">
                <ManifestLine label="OCI" value={selectedRuntime.ociDigest ?? "—"} mono />
                <ManifestLine label="SIF" value={selectedRuntime.sifDigest ?? "—"} mono />
                <ManifestLine
                  label={t("sandbox.studio.adapters")}
                  value={selectedRuntime.adapters.join(", ")}
                />
                <ManifestLine
                  label={t("sandbox.studio.dependencies")}
                  value={
                    selectedRuntime.dependencies.length > 0
                      ? selectedRuntime.dependencies
                          .map((dependency) => `${dependency.name}@${dependency.version}`)
                          .join(", ")
                      : "—"
                  }
                />
              </div>
            ) : null}
          </StudioCard>
          <StudioCard title={t("sandbox.studio.security")}>
            <SecurityLine icon={<CloudOff />} text={t("sandbox.studio.noNetwork")} />
            <SecurityLine icon={<ShieldCheck />} text={t("sandbox.studio.readOnlyRoot")} />
            <SecurityLine icon={<Gauge />} text={t("sandbox.studio.policyLimits")} />
            <p className="text-xs leading-5 text-muted-foreground">
              {t("sandbox.studio.artifactOnly")}
            </p>
          </StudioCard>
        </aside>
      </div>

      <section>
        <Tabs defaultValue="validation">
          <CardHeader className="pb-0">
            <TabsList className="flex h-auto flex-wrap">
              <TabsTrigger value="validation">{t("sandbox.studio.validationTab")}</TabsTrigger>
              <TabsTrigger value="test">{t("sandbox.studio.testTab")}</TabsTrigger>
              <TabsTrigger value="prompt">{t("sandbox.studio.promptTab")}</TabsTrigger>
              <TabsTrigger value="placement">{t("sandbox.studio.placementTab")}</TabsTrigger>
            </TabsList>
          </CardHeader>
          <CardContent>
            <TabsContent value="validation">
              {validation.length === 0 ? (
                <div className="flex items-center gap-2 text-sm text-[var(--status-succeeded)]">
                  <CheckCircle2 className="h-4 w-4" />
                  {t("sandbox.studio.validationPassed")}
                </div>
              ) : (
                <ul className="grid gap-1 text-sm text-[var(--status-failed)]">
                  {validation.map((error) => (
                    <li key={error}>• {error}</li>
                  ))}
                </ul>
              )}
            </TabsContent>
            <TabsContent value="test" className="kq-field-grid lg:grid-cols-[minmax(0,1fr)_280px]">
              <Field label={t("sandbox.studio.fixtures")}>
                <Textarea
                  rows={10}
                  className="font-mono text-xs"
                  value={draft.fixturesText}
                  disabled={testMutation.isPending}
                  onChange={(event) => changeFixtures(event.target.value)}
                />
              </Field>
              <div className="kq-field-grid grid-cols-1">
                {!savedLatest ? <p role="status">{t("sandbox.studio.latestOnly")}</p> : null}
                {Object.entries(inputs).map(([field, spec]) =>
                  spec.type === "File" || spec.type === "FileBatch" ? (
                    <Button
                      key={field}
                      variant="outline"
                      disabled={!fixtures || !savedLatest || testMutation.isPending}
                      onClick={() => setFileSlot(field)}
                    >
                      {t("jobs.usecase.chooseInputFile")} · {field}
                    </Button>
                  ) : null,
                )}
                <PathPickerSheet
                  open={fileSlot !== null}
                  mode="file"
                  locations={["cloud"]}
                  title={t("jobs.usecase.chooseInputFile")}
                  description={t("jobs.usecase.chooseInputFileDesc")}
                  onSelect={selectFixture}
                  onOpenChange={(open) => {
                    if (!open) setFileSlot(null);
                  }}
                />
                {fixtureErrors.map((error) => (
                  <p key={error} role="alert" className="text-sm text-status-failed">
                    {error}
                  </p>
                ))}
                <Field label={t("sandbox.studio.mappingId")}>
                  <Input
                    value={mappingId}
                    onChange={(event) => setMappingId(event.target.value)}
                    placeholder={t("sandbox.studio.mappingAuto")}
                  />
                </Field>
                <Button
                  onClick={() => testMutation.mutate()}
                  disabled={
                    testMutation.isPending || !scriptId || !savedLatest || fixtureErrors.length > 0
                  }
                >
                  <Play />
                  {t("sandbox.studio.runTest")}
                </Button>
                {testMutation.isError ? (
                  <p role="alert" className="text-sm text-status-failed">
                    {failedTestId ? (
                      <>
                        {t("workflows.run.errors.placementFailed.message")}{" "}
                        <Link
                          className="underline"
                          to="/workflows/$runId"
                          params={{ runId: failedTestId }}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {t("workflows.run.openFailedRun", { id: failedTestId.slice(0, 8) })}
                        </Link>
                      </>
                    ) : testMutation.error instanceof ApiError &&
                      testMutation.error.code === "FILE_INPUT_UNAVAILABLE" ? (
                      t("jobs.invalidFiles", {
                        fields: (testMutation.error.details as { fields: string }).fields,
                      })
                    ) : testMutation.error instanceof ApiError &&
                      testMutation.error.status === 409 ? (
                      t("sandbox.studio.staleRevision")
                    ) : (
                      toUserFacingError(testMutation.error, t("sandbox.studio.testFailed"))
                    )}
                  </p>
                ) : null}
                {testMutation.data ? (
                  <div className=" border-border p-3 text-xs">
                    <div className="font-medium">{testMutation.data.status}</div>
                    <div className="mt-1 font-mono text-muted-foreground">
                      {testMutation.data.runId}
                    </div>
                    <Button asChild variant="outline" size="sm" className="mt-3 w-full">
                      <Link to="/workflows/$runId" params={{ runId: testMutation.data.runId }}>
                        {t("sandbox.studio.openRun")}
                      </Link>
                    </Button>
                  </div>
                ) : null}
              </div>
            </TabsContent>
            <TabsContent
              value="prompt"
              className="kq-field-grid xl:grid-cols-[320px_minmax(0,1fr)]"
            >
              <div className="kq-field-grid grid-cols-1">
                <Field label={t("sandbox.studio.sourceApp")}>
                  <Input
                    value={promptSource}
                    onChange={(event) => setPromptSource(event.target.value)}
                  />
                </Field>
                <Field label={t("sandbox.studio.targetApp")}>
                  <Input
                    value={promptTarget}
                    onChange={(event) => setPromptTarget(event.target.value)}
                  />
                </Field>
                <Field label={t("sandbox.studio.usecase")}>
                  <Input
                    value={promptUsecase}
                    onChange={(event) => setPromptUsecase(event.target.value)}
                  />
                </Field>
                <Button
                  variant="outline"
                  onClick={() => promptMutation.mutate()}
                  disabled={!scriptId || promptMutation.isPending}
                >
                  <FlaskConical />
                  {t("sandbox.studio.renderPrompt")}
                </Button>
              </div>
              <div className="kq-form-field">
                <label htmlFor="sandbox-rendered-prompt">{t("sandbox.studio.promptTab")}</label>
                <Textarea
                  id="sandbox-rendered-prompt"
                  readOnly
                  rows={13}
                  className="font-mono text-xs"
                  value={renderedPrompt}
                  placeholder={t("sandbox.studio.promptPlaceholder")}
                />
                {renderedPrompt ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="justify-self-end"
                    onClick={() => {
                      void navigator.clipboard.writeText(renderedPrompt).then(
                        () => toast.success(t("sandbox.studio.copied")),
                        () => toast.error(t("sandbox.studio.copyFailed")),
                      );
                    }}
                  >
                    <Clipboard />
                    {t("sandbox.studio.copy")}
                  </Button>
                ) : null}
              </div>
            </TabsContent>
            <TabsContent value="placement" className="kq-field-grid md:grid-cols-3">
              <Field label={t("sandbox.studio.plannerMode")}>
                <NativeSelect
                  value={plannerMode}
                  onChange={(event) => setPlannerMode(event.target.value as PlannerMode)}
                  className="w-full"
                >
                  <option value="Global">Global</option>
                  <option value="Lookahead">Lookahead</option>
                  <option value="Greedy">Greedy</option>
                </NativeSelect>
              </Field>
              <PreviewMetric
                label={t("sandbox.studio.identityMode")}
                value={mappingId.trim() ? "MappedAccount" : "MappedAuto"}
              />
              <PreviewMetric
                label={t("sandbox.studio.localityPreview")}
                value={t("sandbox.studio.runtimePlacement")}
              />
            </TabsContent>
          </CardContent>
        </Tabs>
      </section>
    </PageShell>
  );
}

function StudioCard({ children, title }: { children: React.ReactNode; title: string }) {
  return (
    <Card>
      <CardHeader className="pt-0 pb-3">
        <h2 className="text-base font-semibold">{title}</h2>
      </CardHeader>
      <CardContent className="kq-field-grid grid-cols-1 py-0">{children}</CardContent>
    </Card>
  );
}

function Field({
  children,
  className,
  label,
}: {
  children: ReactElement<{ id?: string }>;
  className?: string;
  label: string;
}) {
  const generatedId = useId();
  const id = children.props.id ?? generatedId;
  return (
    <div className={`kq-form-field ${className ?? ""}`}>
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
    </div>
  );
}

function ManifestLine({
  label,
  mono = false,
  value,
}: {
  label: string;
  mono?: boolean;
  value: string;
}) {
  return (
    <div>
      <div className="text-muted-foreground">{label}</div>
      <div className={`mt-0.5 break-all text-foreground ${mono ? "font-mono text-[10px]" : ""}`}>
        {value}
      </div>
    </div>
  );
}

function SecurityLine({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="text-[var(--status-succeeded)] [&_svg]:h-4 [&_svg]:w-4">{icon}</span>
      <span>{text}</span>
    </div>
  );
}

function PreviewMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="kq-form-field">
      <div className="kq-field-label">{label}</div>
      <div className="leading-6 [overflow-wrap:anywhere]">{value}</div>
    </div>
  );
}
