import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/utils";

export type WorkflowCreationStep = "edit" | "inputs" | "resources" | "review";

const STEPS: WorkflowCreationStep[] = ["edit", "inputs", "resources", "review"];

export function WorkflowCreationStepper({
  blocked = false,
  completed,
  current,
  embedded = false,
  onChange,
}: {
  blocked?: boolean;
  completed: Partial<Record<WorkflowCreationStep, boolean>>;
  current: WorkflowCreationStep;
  embedded?: boolean;
  onChange: (step: WorkflowCreationStep) => void;
}) {
  const { t } = useTranslation();
  const currentIndex = STEPS.indexOf(current);

  return (
    <nav
      aria-label={t("workflows.creation.stepsLabel")}
      className={cn(
        "kq-flow-steps grid grid-cols-2 overflow-hidden bg-card sm:grid-cols-4",
        embedded ? "border-t border-border" : "rounded-xl border border-border shadow-sm",
      )}
      data-testid="workflow-creation-steps"
    >
      {STEPS.map((step, index) => {
        const active = step === current;
        const complete = index < currentIndex && completed[step];
        return (
          <button
            key={step}
            type="button"
            aria-current={active ? "step" : undefined}
            disabled={blocked}
            onClick={() => onChange(step)}
            className={cn(
              "flex min-w-0 items-center gap-2 border-b-2 border-transparent px-3 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring sm:gap-3 ",
              active && "border-brand bg-brand-soft text-brand font-semibold",
              blocked && "cursor-not-allowed",
              blocked && !active && "text-muted-foreground",
            )}
            data-testid={`workflow-step-${step}`}
          >
            <span
              className={cn(
                "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
                active || complete
                  ? "border-brand bg-brand text-white fluent:text-brand-foreground"
                  : "border-border bg-background text-muted-foreground",
              )}
            >
              {complete ? <Check className="h-4 w-4" /> : index + 1}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm">
                {t(`workflows.creation.steps.${step}.title`)}
              </span>
            </span>
          </button>
        );
      })}
    </nav>
  );
}
