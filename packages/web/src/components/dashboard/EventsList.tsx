import { auditSubjectGroups } from "@kuintessence/shared/browser";
import { Activity } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AuditEntry } from "../../lib/dashboard-data";
import { compactUuid } from "../../lib/format";

export interface EventsListProps {
  entries: AuditEntry[];
  forbidden?: boolean;
  limit?: number;
}

type EventCopy = {
  labelKey: string;
  defaultLabel: string;
  categoryKey: string;
  defaultCategory: string;
  subject: string;
};

function relative(iso: string, now: Date = new Date(), locale?: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const seconds = Math.max(0, Math.floor((now.getTime() - ts) / 1000));
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (seconds < 60) return formatter.format(-seconds, "second");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return formatter.format(-minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return formatter.format(-hours, "hour");
  const days = Math.floor(hours / 24);
  return formatter.format(-days, "day");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type EventDetails = Pick<AuditEntry, "actor" | "action" | "target"> & {
  diff?: unknown;
};

function subjectName(entry: EventDetails): string | null {
  const group = auditSubjectGroups.find(({ actions }) => actions.includes(entry.action));
  const parts: string[] = [];
  for (const path of group?.paths ?? ["after.path", "before.path"]) {
    let value: unknown = entry.diff;
    for (const key of path.split(".")) {
      value = isRecord(value) ? value[key] : undefined;
    }
    if (typeof value !== "string" || value.length === 0) continue;
    if (!group?.separator) return value;
    parts.push(value);
  }
  return parts.length ? parts.join(group?.separator) : null;
}

function readableTarget(target: string): string | null {
  if (target.length === 0) return null;
  if (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(target)) return null;
  return target;
}

function actorLabel(actor: string): string | null {
  if (actor.includes("@")) return actor;
  if (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(actor)) return null;
  return actor.length > 0 ? actor : null;
}

export function describeEvent(entry: EventDetails, fallbackSubject = ""): EventCopy {
  const name = subjectName(entry);
  const actor = actorLabel(entry.actor);
  const subject =
    name ?? readableTarget(entry.target) ?? (compactUuid(entry.target) || actor || fallbackSubject);
  if (entry.action === "preferences.cluster_cost_rates.update") {
    return {
      labelKey: "dashboard.events.costRatesUpdated",
      defaultLabel: "修改集群成本费率",
      categoryKey: "dashboard.events.categoryCompute",
      defaultCategory: "算力",
      subject: compactUuid(entry.target) || subject,
    };
  }
  const mapping =
    /^sandbox\.account-mapping\.(request|withdraw|approved|rejected|revoked|default)$/.exec(
      entry.action,
    );
  if (mapping) {
    return {
      labelKey: `cp.audit.accountActions.${mapping[1]}`,
      defaultLabel: entry.action,
      categoryKey: "dashboard.events.categoryAccess",
      defaultCategory: "访问",
      subject: compactUuid(entry.target) || subject,
    };
  }
  const userAction = /^platform\.user\.(create|update|status|delete)$/.exec(entry.action);
  if (userAction) {
    const after = isRecord(entry.diff) ? entry.diff.after : undefined;
    const action =
      userAction[1] === "status" && isRecord(after) && typeof after.suspended === "boolean"
        ? after.suspended
          ? "disable"
          : "enable"
        : userAction[1];
    return {
      labelKey: `dashboard.events.user_${action}`,
      defaultLabel: entry.action,
      categoryKey: "dashboard.events.categoryPlatform",
      defaultCategory: "平台",
      subject: compactUuid(entry.target) || subject,
    };
  }
  const quota = /^storage\.quota\.request\.(create|approved|rejected|cancelled)$/.exec(
    entry.action,
  );
  if (quota) {
    return {
      labelKey: `dashboard.events.quota_${quota[1]}`,
      defaultLabel: entry.action,
      categoryKey: "dashboard.events.categoryPlatform",
      defaultCategory: "平台",
      subject: compactUuid(entry.target) || subject,
    };
  }
  const resource =
    /^(compute-provider|interconnect\.(center|cluster|link))\.(create|update|delete)$/.exec(
      entry.action.replace(/\.delete\.update$/, ".delete"),
    );
  if (resource) {
    const kind = resource[1] === "compute-provider" ? "provider" : resource[2];
    const labels: Record<string, string> = {
      provider: "算力中心",
      center: "可用区",
      cluster: "集群",
      link: "互联链路",
    };
    const verbs: Record<string, string> = { create: "新增", update: "修改", delete: "删除" };
    return {
      labelKey: `dashboard.events.${kind}_${resource[3]}`,
      defaultLabel: `${verbs[resource[3] ?? ""]}${labels[kind ?? ""]}`,
      categoryKey: "dashboard.events.categoryCompute",
      defaultCategory: "算力",
      subject: name ?? entry.target,
    };
  }
  if (
    entry.action === "sandbox.execution-account.create" ||
    entry.action === "sandbox.execution-account.allowed-queues.update"
  ) {
    const created = entry.action === "sandbox.execution-account.create";
    return {
      labelKey: created
        ? "dashboard.events.executionAccountCreated"
        : "dashboard.events.executionAccountQueuesUpdated",
      defaultLabel: created ? "登记集群账号" : "修改账号队列授权",
      categoryKey: "dashboard.events.categoryAccess",
      defaultCategory: "访问",
      subject: name ?? entry.target,
    };
  }
  switch (entry.action) {
    case "netdrive.upload-url.mint":
      return {
        labelKey: "dashboard.events.netdriveUploadPrepared",
        defaultLabel: "准备上传文件",
        categoryKey: "dashboard.events.categoryFiles",
        defaultCategory: "云盘",
        subject,
      };
    case "netdrive.multipart.init":
      return {
        labelKey: "dashboard.events.netdriveMultipartStarted",
        defaultLabel: "开始上传大文件",
        categoryKey: "dashboard.events.categoryFiles",
        defaultCategory: "云盘",
        subject,
      };
    case "netdrive.multipart.complete":
      return {
        labelKey: "dashboard.events.netdriveMultipartCompleted",
        defaultLabel: "完成大文件上传",
        categoryKey: "dashboard.events.categoryFiles",
        defaultCategory: "云盘",
        subject,
      };
    case "netdrive.multipart.abort":
      return {
        labelKey: "dashboard.events.netdriveMultipartAborted",
        defaultLabel: "取消大文件上传",
        categoryKey: "dashboard.events.categoryFiles",
        defaultCategory: "云盘",
        subject,
      };
    case "netdrive.file.commit":
      return {
        labelKey: "dashboard.events.netdriveFileSaved",
        defaultLabel: "保存了云盘文件",
        categoryKey: "dashboard.events.categoryFiles",
        defaultCategory: "云盘",
        subject,
      };
    case "netdrive.file.move":
      return {
        labelKey: "dashboard.events.netdriveFileMoved",
        defaultLabel: "移动或重命名了云盘文件",
        categoryKey: "dashboard.events.categoryFiles",
        defaultCategory: "云盘",
        subject,
      };
    case "netdrive.file.delete":
      return {
        labelKey: "dashboard.events.netdriveFileDeleted",
        defaultLabel: "删除了云盘文件",
        categoryKey: "dashboard.events.categoryFiles",
        defaultCategory: "云盘",
        subject,
      };
    case "job.create":
    case "job.submit":
      return {
        labelKey: "dashboard.events.jobSubmitted",
        defaultLabel: "提交了作业",
        categoryKey: "dashboard.events.categoryJobs",
        defaultCategory: "作业",
        subject: compactUuid(entry.target) || subject,
      };
    case "job.logs.read":
      return {
        labelKey: "dashboard.events.jobLogsRead",
        defaultLabel: "读取了作业日志",
        categoryKey: "dashboard.events.categoryJobs",
        defaultCategory: "作业",
        subject: compactUuid(entry.target?.replace(/^job:/, "") ?? "") || subject,
      };
    case "job.cancel":
      return {
        labelKey: "dashboard.events.jobCanceled",
        defaultLabel: "取消了作业",
        categoryKey: "dashboard.events.categoryJobs",
        defaultCategory: "作业",
        subject: compactUuid(entry.target) || subject,
      };
    case "ssh.session_open":
      return {
        labelKey: "dashboard.events.sshOpened",
        defaultLabel: "打开了 SSH 会话",
        categoryKey: "dashboard.events.categoryAccess",
        defaultCategory: "访问",
        subject,
      };
    case "ssh.session_close":
      return {
        labelKey: "dashboard.events.sshClosed",
        defaultLabel: "关闭了 SSH 会话",
        categoryKey: "dashboard.events.categoryAccess",
        defaultCategory: "访问",
        subject,
      };
    case "automation.credential.create":
      return {
        labelKey: "dashboard.events.automationCredentialCreated",
        defaultLabel: "创建了自动化凭据",
        categoryKey: "dashboard.events.categorySecurity",
        defaultCategory: "安全",
        subject,
      };
    case "automation.credential.revoke":
      return {
        labelKey: "dashboard.events.automationCredentialRevoked",
        defaultLabel: "撤销了自动化凭据",
        categoryKey: "dashboard.events.categorySecurity",
        defaultCategory: "安全",
        subject,
      };
    case "sso.config.update":
      return {
        labelKey: "dashboard.events.ssoUpdated",
        defaultLabel: "更新了单点登录配置",
        categoryKey: "dashboard.events.categorySecurity",
        defaultCategory: "安全",
        subject,
      };
    default:
      return {
        labelKey: `dashboard.events.action.${entry.action}`,
        defaultLabel: entry.action,
        categoryKey: "dashboard.events.categoryPlatform",
        defaultCategory: "平台",
        subject,
      };
  }
}

export function EventsList({ entries, forbidden, limit = 10 }: EventsListProps) {
  const { t, i18n } = useTranslation();
  if (forbidden) {
    return (
      <div
        className="flex items-center gap-2 border-border p-3 text-xs text-muted-foreground"
        data-testid="events-forbidden"
      >
        <Activity className="h-3.5 w-3.5" />
        {t("dashboard.auditForbidden")}
      </div>
    );
  }
  if (entries.length === 0) {
    return (
      <div
        className="flex h-32 items-center justify-center border-border text-sm text-muted-foreground"
        data-testid="events-empty"
      >
        {t("dashboard.noRecentEvents")}
      </div>
    );
  }
  return (
    <ul className="space-y-2" data-testid="events-list">
      {entries.slice(0, limit).map((e) => {
        const copy = describeEvent(e, t("dashboard.events.platformRecord"));
        return (
          <li
            key={e.id}
            className="grid grid-cols-[72px_minmax(0,1fr)] gap-3 px-2 py-1.5 text-sm fluent:sm:grid-cols-[7rem_minmax(0,1fr)] fluent:sm:items-baseline fluent:sm:px-0 fluent:sm:py-3"
            title={`${t(copy.labelKey, { defaultValue: copy.defaultLabel })}: ${copy.subject}`}
          >
            <span className="text-xs text-muted-foreground tabular-nums" title={e.createdAt}>
              {relative(e.createdAt, new Date(), i18n?.language)}
            </span>
            <span className="min-w-0 space-y-0.5 fluent:sm:grid fluent:sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] fluent:sm:gap-3 fluent:sm:space-y-0 fluent:sm:items-baseline">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium">
                  {t(copy.labelKey, { defaultValue: copy.defaultLabel })}
                </span>
                <span className=" border-border px-1.5 py-0.5 text-[11px] fluent:text-xs fluent:bg-background fluent:rounded leading-none text-muted-foreground">
                  {t(copy.categoryKey, { defaultValue: copy.defaultCategory })}
                </span>
              </span>
              <span className="block truncate text-xs fluent:text-sm text-muted-foreground">
                {compactUuid(copy.subject)}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
