import { Link, useNavigate } from "@tanstack/react-router";
import { Box, CalendarClock, CircleAlert, Edit3, Eye, GitBranch } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { formatVersion, formatVersionedName } from "../../lib/format";
import { stashPendingTemplate, type WorkflowTemplate } from "../../lib/software-client";
import { carryListReturn } from "../../lib/use-list-history";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CardContent, CardHeader } from "../ui/card";
import {
  cardActionLayerClass,
  cardContentLayerClass,
  cardSurfaceLinkClass,
  clickableCardClass,
} from "./card-navigation";
import { FavoriteButton } from "./SoftwareCatalogControls";

export interface SoftwareCardProps {
  favorite?: boolean;
  onEdit?: () => void;
  onToggleFavorite?: () => void;
  view: {
    template: WorkflowTemplate;
    nodeCount: number | null;
    edgeCount: number | null;
    nodeTypes: string[];
    usecaseRefs: string[];
    softwareRefs: string[];
    isValidWorkflow: boolean;
  };
}

function formatCreatedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function SoftwareCard({
  favorite = false,
  onEdit,
  onToggleFavorite,
  view,
}: SoftwareCardProps) {
  const { t } = useTranslation();
  const { template } = view;
  const label = formatVersionedName(template);
  return (
    <article
      data-testid={`software-card-${template.id}`}
      className={`flex h-full min-w-0 flex-col ${clickableCardClass}`}
    >
      <Link
        state={carryListReturn}
        to="/software/workflow-templates/$templateId"
        params={{ templateId: template.id }}
        className={cardSurfaceLinkClass}
        aria-label={`${t("software.manage.view")}: ${label}`}
        data-testid={`software-card-surface-${template.id}`}
      />
      <CardHeader
        className={`flex flex-row items-start justify-between gap-2 space-y-0 p-3 pb-1 ${cardContentLayerClass}`}
      >
        <div className="flex min-w-0 items-start gap-2">
          <Box className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 break-words text-sm font-semibold [overflow-wrap:anywhere]">
            {template.name}
          </span>
        </div>
        <div className={`flex shrink-0 items-center gap-1 ${cardActionLayerClass}`}>
          {onToggleFavorite ? (
            <FavoriteButton name={label} active={!!favorite} onClick={onToggleFavorite} />
          ) : null}
          <Badge variant="outline" className="font-mono">
            {formatVersion(template.version)}
          </Badge>
        </div>
      </CardHeader>
      <CardContent
        className={`flex flex-1 flex-col gap-2 p-3 pt-1 text-xs ${cardContentLayerClass}`}
      >
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <span className="flex items-center gap-1">
            <CalendarClock className="h-3 w-3" />
            {formatCreatedAt(template.createdAt)}
          </span>
          {view.isValidWorkflow && view.nodeCount !== null && view.edgeCount !== null ? (
            <dl className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
              <GraphMetric label={t("software.card.nodes")} value={view.nodeCount} />
              <GraphMetric label={t("software.card.edges")} value={view.edgeCount} />
            </dl>
          ) : null}
        </div>
        {template.description?.trim() && template.description.trim() !== template.name.trim() ? (
          <p className="line-clamp-2 text-muted-foreground">{template.description}</p>
        ) : null}
        {!view.isValidWorkflow ? (
          <div className="flex items-center gap-2 text-status-failed">
            <CircleAlert className="h-4 w-4 shrink-0" />
            {t("software.card.invalidWorkflow")}
          </div>
        ) : null}
        {view.nodeTypes.length > 0 ? (
          <div className="flex flex-wrap gap-1" data-testid={`software-node-types-${template.id}`}>
            {view.nodeTypes.map((type) => (
              <Badge key={type} variant="outline" className="max-w-full">
                <span className="truncate">
                  {t(`workflow.editor.nodeTypes.${type}`, {
                    defaultValue: t("software.card.workflowStep"),
                  })}
                </span>
              </Badge>
            ))}
          </div>
        ) : null}
        {view.usecaseRefs.length > 0 || view.softwareRefs.length > 0 ? (
          <div className="grid gap-1 border-border p-2">
            <RefLine label={t("software.card.usecaseRefs")} values={view.usecaseRefs} />
            <RefLine label={t("software.card.softwareRefs")} values={view.softwareRefs} />
          </div>
        ) : null}
        {template.tags.length > 0 ? (
          <div className="flex flex-wrap gap-1" data-testid={`software-tags-${template.id}`}>
            {template.tags.map((tag) => (
              <Badge key={tag} variant="brand">
                {tag}
              </Badge>
            ))}
          </div>
        ) : null}
        <div className={`mt-auto flex flex-wrap gap-1.5 pt-1 ${cardActionLayerClass}`}>
          <Button asChild variant="outline" size="sm" data-testid={`software-view-${template.id}`}>
            <Link
              aria-label={`${t("software.manage.view")}: ${label}`}
              state={carryListReturn}
              to="/software/workflow-templates/$templateId"
              params={{ templateId: template.id }}
            >
              <Eye />
              {t("software.manage.view")}
            </Link>
          </Button>
          {onEdit ? (
            <Button
              variant="outline"
              size="sm"
              onClick={onEdit}
              aria-label={`${t("software.manage.edit")}: ${label}`}
              data-testid={`software-edit-template-${template.id}`}
            >
              <Edit3 />
              {t("software.manage.edit")}
            </Button>
          ) : null}
          <UseWorkflowTemplateButton template={template} valid={view.isValidWorkflow} />
        </div>
      </CardContent>
    </article>
  );
}

export function UseWorkflowTemplateButton({
  template,
  valid,
}: {
  template: WorkflowTemplate;
  valid: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <Button
      size="sm"
      aria-label={`${t("software.card.use")}: ${formatVersionedName(template)}`}
      data-testid={`software-use-${template.id}`}
      disabled={!valid}
      title={valid ? undefined : t("software.card.invalidUseUnavailable")}
      onClick={() => {
        if (!valid) return;
        stashPendingTemplate({ yaml: template.yamlContent, source: template.name });
        toast.success(
          t("software.card.loaded", {
            name: template.name,
            version: formatVersion(template.version),
          }),
        );
        navigate({ to: "/workflows/new" });
      }}
    >
      <GitBranch />
      {t("software.card.use")}
    </Button>
  );
}

function RefLine({ label, values }: { label: string; values: string[] }) {
  if (values.length === 0) return null;
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="truncate font-mono text-[11px]" title={values.join(", ")}>
        {values.map((value) => (value.length > 8 ? value.slice(0, 8) : value)).join(", ")}
      </div>
    </div>
  );
}

function GraphMetric({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
