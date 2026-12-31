import { Button as FluentButton } from "@fluentui/react-components";
import { Check, ChevronDown, Plus, ShieldCheck, Upload } from "lucide-react";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { statusLabel } from "../../lib/format";
import { isLocalMode } from "../../lib/local-mode";
import { cn } from "../../lib/utils";
import { SchedulingOrganizationRequired } from "../SchedulingOrganization";
import { useFluentAppearance } from "../ThemeProvider";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { ListToolbar } from "../ui/list-toolbar";
import { NativeSelect } from "../ui/native-select";
import { statusFilterClasses, ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  ACCESS_SCOPE_FILTERS,
  type AccessScopeFilter,
  STATUS_FILTERS,
  type StatusFilter,
} from "./types";

export interface JobsToolbarProps extends JobActionsProps {
  search: string;
  onSearchChange: (next: string) => void;
  status: StatusFilter;
  onStatusChange: (next: StatusFilter) => void;
  scope: AccessScopeFilter;
  onScopeChange: (next: AccessScopeFilter) => void;
}

export function JobsToolbar({
  search,
  onSearchChange,
  status,
  onStatusChange,
  scope,
  onScopeChange,
  ...actions
}: JobsToolbarProps) {
  const { t, i18n } = useTranslation();
  const fluent = useFluentAppearance();
  const statusFilters = (
    <ToggleGroup
      type="single"
      role="radiogroup"
      value={status}
      onValueChange={(value) => {
        if (value) onStatusChange(value as StatusFilter);
      }}
      className="hidden sm:flex"
      aria-label={t("dashboard.status")}
      data-testid="jobs-status-filter"
    >
      {STATUS_FILTERS.map((filter) => (
        <ToggleGroupItem
          key={filter}
          value={filter}
          data-testid={`status-chip-${filter.toLowerCase()}`}
          className={cn("px-2.5", statusFilterClasses)}
        >
          {filter === "ALL"
            ? t("common.all")
            : statusLabel(filter, i18n?.resolvedLanguage ?? i18n?.language)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
  return (
    <div className="fluent:space-y-2">
      <ListToolbar
        search={{
          type: "search",
          value: search,
          onChange: (e) => onSearchChange(e.target.value),
          placeholder: t("jobs.searchPlaceholder"),
          "aria-label": t("jobs.searchPlaceholder"),
          "data-testid": "jobs-search",
        }}
        actions={!fluent && <JobActions {...actions} />}
        filters={fluent && statusFilters}
      >
        <NativeSelect
          className="max-w-full sm:hidden"
          aria-label={t("dashboard.status")}
          value={status}
          onChange={(event) => onStatusChange(event.target.value as StatusFilter)}
          data-testid="jobs-status-select"
        >
          {STATUS_FILTERS.map((filter) => (
            <option key={filter} value={filter}>
              {filter === "ALL"
                ? t("common.all")
                : statusLabel(filter, i18n?.resolvedLanguage ?? i18n?.language)}
            </option>
          ))}
        </NativeSelect>
        {!fluent && statusFilters}
        {!isLocalMode() && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="h-9 fluent:text-sm fluent:sm:flex-none fluent:font-normal"
                data-testid="jobs-scope-filter"
              >
                {!fluent && <ShieldCheck className="h-4 w-4" />}
                {t(`jobs.scope.${scope}`)}
                <ChevronDown className="h-3.5 w-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>{t("jobs.scope.label")}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {ACCESS_SCOPE_FILTERS.map((option) => (
                <DropdownMenuItem
                  key={option}
                  onSelect={() => onScopeChange(option)}
                  data-testid={`jobs-scope-${option}`}
                >
                  <Check className={cn("h-4 w-4", option !== scope && "opacity-0")} />
                  {t(`jobs.scope.${option}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ListToolbar>
    </div>
  );
}

interface JobActionsProps {
  submitButtonRef?: React.Ref<HTMLButtonElement>;
  onSubmitJob: () => void;
  onImportJson: () => void;
  onCreateFromUsecase: () => void;
  actionsDisabled?: boolean;
}

export function JobActions({
  submitButtonRef,
  onSubmitJob,
  onImportJson,
  onCreateFromUsecase,
  actionsDisabled = false,
}: JobActionsProps) {
  const { t } = useTranslation();
  const fluent = useFluentAppearance();
  const organizationRequired = useContext(SchedulingOrganizationRequired);
  return (
    <>
      {fluent ? (
        <FluentButton
          appearance="primary"
          icon={<Plus size={18} />}
          className="kq-submit-primary min-w-0"
          onClick={onSubmitJob}
          disabled={actionsDisabled}
          ref={submitButtonRef}
          data-testid="jobs-submit-button"
        >
          {t("jobs.submitJob")}
        </FluentButton>
      ) : (
        <Button
          className="min-w-0"
          onClick={onSubmitJob}
          disabled={actionsDisabled}
          ref={submitButtonRef}
          data-testid="jobs-submit-button"
        >
          <Plus />
          {t("jobs.submitJob")}
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant={fluent ? "default" : "outline"}
            className="kq-submit-menu fluent:rounded-l-none fluent:border-l fluent:border-white/40"
            size="icon"
            disabled={actionsDisabled}
            data-testid="jobs-submit-menu"
            aria-label={t("jobs.moreOptions")}
          >
            <ChevronDown className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>{t("jobs.moreOptions")}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={organizationRequired}
            onSelect={onImportJson}
            data-testid="jobs-submit-upload"
          >
            <Upload />
            {t("jobs.uploadJson")}
          </DropdownMenuItem>
          {!isLocalMode() && (
            <DropdownMenuItem onSelect={onCreateFromUsecase} data-testid="jobs-submit-template">
              {t("jobs.fromTemplate")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
