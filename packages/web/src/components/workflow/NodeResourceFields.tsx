import { workflowDsl } from "@kuintessence/shared/browser";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "../ui/input";

type ComputeNode = Extract<
  workflowDsl.WorkflowNode,
  { type: "SoftwareUsecaseComputing" | "Script" }
>;
type Requirements = NonNullable<ComputeNode["requirements"]>;

function localDeadline(seconds: number) {
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}

export function NodeResourceFields({
  node,
  onChange,
}: {
  node: ComputeNode;
  onChange: (requirements?: Requirements) => void;
}) {
  const { t } = useTranslation();
  const prefix = useId();
  const requirements = node.requirements;
  const issue = workflowDsl.requirementIssue(node);
  const showNodes = node.type !== "Script" || (requirements?.nodeCount ?? 1) > 1;
  const invalidFields = {
    positiveCpu: "cpuCores",
    positiveWallTime: "maxWallTime",
    singleNodeScript: "nodeCount",
    unevenCpus: "cpuCores",
    incompatibleTimeLimits: "maxCpuTime",
    deadlineNeedsWallTime: "maxWallTime",
  };

  function changeField(field: keyof Requirements, text: string) {
    const next = { ...requirements };
    if (text === "") {
      delete next[field];
    } else {
      next[field] = field === "stopTime" ? new Date(text).getTime() / 1000 : Number(text);
    }
    onChange(Object.keys(next).length ? next : undefined);
  }

  function fieldInput(field: keyof Requirements) {
    const value = requirements?.[field];
    const deadline = field === "stopTime";
    const valid = workflowDsl.RequirementsSchema.shape[field].safeParse(value).success;
    let error = "";
    if (!valid) error = t("workflow.editor.properties.resource.integer");
    else if (issue && invalidFields[issue] === field)
      error = t(`workflow.editor.properties.resource.${issue}`);
    const inputId = `${prefix}-rf-requirement-${field}`;
    return (
      <div className="min-w-0 space-y-1">
        <div
          className={
            deadline
              ? "grid min-w-0 gap-1"
              : "grid grid-cols-[minmax(0,1fr)_minmax(5.25rem,45%)] items-center gap-2"
          }
        >
          <label
            htmlFor={inputId}
            className="text-xs leading-5 text-muted-foreground fluent:text-sm"
          >
            {t(`workflow.editor.properties.resource.${field}`)}
          </label>
          <Input
            id={inputId}
            data-testid={`rf-prop-req-${field}`}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${inputId}-error` : undefined}
            type={deadline ? "datetime-local" : "number"}
            min={deadline ? undefined : 1}
            step={1}
            className="min-w-0 max-w-full tabular-nums fluent:px-1.5 [&::-webkit-inner-spin-button]:appearance-none"
            value={deadline && value != null ? localDeadline(value) : (value ?? "")}
            onChange={(event) => changeField(field, event.target.value)}
          />
        </div>
        {error ? (
          <p id={`${inputId}-error`} role="alert" className="text-xs leading-5 text-status-failed">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="mb-1 font-semibold fluent:text-sm">
        {t("workflow.editor.properties.requirements")}
      </legend>
      {fieldInput("cpuCores")}
      {showNodes ? fieldInput("nodeCount") : null}
      {fieldInput("maxWallTime")}
      <details
        open={requirements?.maxCpuTime != null || requirements?.stopTime != null}
        className="space-y-2"
      >
        <summary className="cursor-pointer py-1 text-muted-foreground fluent:text-sm">
          {t("workflow.editor.properties.resource.scheduler")}
        </summary>
        {fieldInput("maxCpuTime")}
        {fieldInput("stopTime")}
        <p className="text-xs leading-5 text-muted-foreground">
          {t("workflow.editor.properties.resource.localDeadline")}
        </p>
      </details>
    </fieldset>
  );
}
