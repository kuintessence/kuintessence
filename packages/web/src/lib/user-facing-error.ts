import { isLocalMode } from "./local-runtime";

type ErrorShape = {
  status?: unknown;
  code?: unknown;
  details?: unknown;
  message?: unknown;
};

type Language = "zh" | "en";

const COPY: Record<
  Language,
  {
    unauthorized: string;
    forbidden: string;
    desktopRequired: string;
    notFound: string;
    conflict: string;
    validation: string;
    invalidNetDrivePath: string;
    rateLimited: string;
    unavailable: string;
    unknown: string;
  }
> = {
  zh: {
    unauthorized: "登录状态已失效，请重新登录。",
    forbidden: "当前账号没有执行此操作的权限，请联系组织管理员或切换组织后重试。",
    desktopRequired: "请在电脑端执行此操作；手机端仅支持查看和审批。",
    notFound: "资源不存在、已删除或当前不可见，请刷新后重试。",
    conflict: "资源状态已发生变化，请刷新后重试。",
    validation: "提交内容无法处理，请检查输入后重试。",
    invalidNetDrivePath:
      "请检查文件和目录名。可用中文、字母、数字、点、下划线、短横线、半角括号和内部空格。完整路径最多 2,048 字节。",
    rateLimited: "操作过于频繁，请稍后再试。",
    unavailable: "平台服务暂时不可用，请稍后重试。",
    unknown: "操作未完成，请稍后重试。",
  },
  en: {
    unauthorized: "Your session has expired. Please sign in again.",
    forbidden:
      "Your account does not have permission to perform this action. Contact your organization administrator or switch organizations and try again.",
    desktopRequired: "Use a desktop for this action. Mobile supports viewing and approvals only.",
    notFound:
      "This resource may not exist, have been deleted, or be unavailable to your account. Refresh and try again.",
    conflict: "The resource changed while you were working. Refresh and try again.",
    validation: "The request could not be processed. Check the inputs and try again.",
    invalidNetDrivePath:
      "Use letters, numbers, dots, underscores, hyphens, parentheses and internal spaces in file and folder names. Keep the path within 2,048 UTF-8 bytes.",
    rateLimited: "There have been too many requests. Please try again shortly.",
    unavailable: "The platform is temporarily unavailable. Please try again shortly.",
    unknown: "The operation did not complete. Please try again shortly.",
  },
};

const softwarePrerequisites = new Map<string, Record<Language, string>>([
  [
    "GOVERNED_USECASE_REQUIRED",
    {
      zh: "此用例尚未绑定受管软件。请联系发布者选用有许可策略的已发布软件，重新发布用例。",
      en: "This use case has no managed software binding. Ask the publisher to link a published package with a license policy.",
    },
  ],
  [
    "LICENSE_POLICY_UNAVAILABLE",
    {
      zh: "无法核对该软件版本的许可策略。请联系软件管理员检查已发布版本和许可策略，或更换用例。",
      en: "The license policy for this revision is unavailable. Ask the software administrator to check the published revision and policy, or choose a different use case.",
    },
  ],
  [
    "LICENSE_PROVIDER_ENTITLEMENT_REQUIRED",
    {
      zh: "算力中心缺少软件来源或安装授权。请联系算力中心管理员核实。",
      en: "Ask the provider administrator to verify the software source and installation entitlements.",
    },
  ],
  [
    "LICENSE_CONSUMER_ENTITLEMENT_REQUIRED",
    {
      zh: "需要软件使用授权。请在软件生态的授权与发布管理中申请。",
      en: "Request permission to use the software under Access and publishing management in the Software Center.",
    },
  ],
  [
    "LICENSE_ACCEPTANCE_REQUIRED",
    {
      zh: "使用该软件前需要确认许可条款。请在软件生态核对授权。",
      en: "Review the software terms and confirm license acceptance in the Software Center.",
    },
  ],
  [
    "LICENSE_UNKNOWN_AUTO_INSTALL_DENIED",
    {
      zh: "许可策略不允许自动安装。请关闭自动安装并选择已安装该软件的集群。",
      en: "Automatic installation is unavailable under this license. Disable it and choose a cluster with the software installed.",
    },
  ],
]);

function language(): Language {
  let current = "";
  try {
    const stored = localStorage.getItem("kq.lang");
    if (stored) current = stored;
  } catch {
    // Browser storage may be unavailable in private mode.
  }
  if (!current && typeof navigator !== "undefined") {
    current = navigator.language ?? "";
  }
  return current.startsWith("en") ? "en" : "zh";
}

const storageFailures: Record<string, Record<Language, string>> = {
  STORAGE_CAPACITY_BYTES: {
    zh: "集群工作目录的可用空间不足。请联系计算中心检查磁盘剩余空间和预留空间，恢复后重试。",
    en: "The cluster work directory has insufficient free space. Ask the compute center to check available and reserved disk space before retrying.",
  },
  STORAGE_CAPACITY_INODES: {
    zh: "集群无法再创建文件。请联系计算中心检查可用文件节点，恢复后重试。",
    en: "The cluster cannot create more files. Ask the compute center to check free inodes before retrying.",
  },
  STORAGE_CAPACITY_QUOTA: {
    zh: "已达到集群存储配额。请检查集群账号的用量，或联系计算中心调整配额后重试。",
    en: "The cluster storage quota has been reached. Check account usage or ask the compute center to adjust the quota before retrying.",
  },
  STORAGE_CAPACITY_UNAVAILABLE: {
    zh: "无法检查集群存储空间。请稍后重试，持续失败时联系计算中心检查存储挂载。",
    en: "Cluster storage could not be checked. Retry later or ask the compute center to check the storage mount.",
  },
  STORAGE_CAPACITY_INVALID: {
    zh: "无法核对集群存储需求。请联系计算中心检查存储配置后重试。",
    en: "Storage requirements could not be verified. Ask the compute center to check the storage configuration before retrying.",
  },
};

export function storageFailureMessage(message: string): string | null {
  const match = /^(Input staging failed: )?(STORAGE_CAPACITY_[A-Z]+)$/.exec(message.trim());
  const code = match?.[2];
  const explanation = code ? storageFailures[code] : undefined;
  if (!explanation) return null;
  const lang = language();
  const prefix = match?.[1]
    ? lang === "zh"
      ? "准备输入文件时失败，程序尚未运行。"
      : "Input staging failed before the program started. "
    : "";
  return prefix + explanation[lang];
}

const schedulerFailures = new Map<string, Record<Language, string>>([
  [
    "sbatch failed (NODE_CONFIGURATION_UNAVAILABLE)",
    {
      zh: "调度器无法满足节点配置。请核对节点数、每节点的 CPU、内存和 GPU 需求，或改选队列后重新预检。",
      en: "The scheduler cannot satisfy the node configuration. Review node count, CPU, memory and GPU per node, or choose another queue and run preflight again.",
    },
  ],
  [
    "sbatch failed (INVALID_PARTITION)",
    {
      zh: "调度器未识别所选分区。请刷新队列并重新选择，若仍失败请联系计算中心。",
      en: "The scheduler did not recognize this partition. Refresh the queue list and choose a queue again, or contact the compute center.",
    },
  ],
  [
    "sbatch failed (INVALID_ACCOUNT)",
    {
      zh: "当前执行账号不能在该分区提交。请联系计算中心核对账号和队列权限。",
      en: "This execution account cannot submit to the partition. Ask the compute center to check account and queue access.",
    },
  ],
  [
    "sbatch failed (SCHEDULER_POLICY)",
    {
      zh: "调度器策略拒绝了本次提交。请联系计算中心核对队列、资源时限和服务等级。",
      en: "Scheduler policy rejected the request. Ask the compute center to check queue access, resource limits and quality of service.",
    },
  ],
  [
    "Restricted no-egress jobs require an Agent advertising trusted restricted-data isolation",
    {
      zh: "所选输入要求受限数据隔离，当前没有符合条件的集群。请选择支持隔离的队列，或联系算力中心确认集群配置。",
      en: "These inputs require restricted data isolation. No eligible cluster supports it. Choose a queue with isolation support or contact the compute center.",
    },
  ],
  [
    "sbatch failed",
    {
      zh: "调度器拒绝了提交，程序尚未运行。请核对队列、资源申请和执行账号，或提供作业编号让计算中心排查。",
      en: "The scheduler rejected the submission before execution. Check the queue, resources and execution account or give the job ID to the compute center.",
    },
  ],
  [
    "No eligible agent found for this job. Open the placement tab for rejection details.",
    {
      zh: "没有集群满足本次申请。请打开“选址”查看未通过的阶段，调整资源或队列后重新预检。",
      en: "No cluster matched this job. Check the rejected stages under Placement, adjust resources or queue and run preflight again.",
    },
  ],
]);

export function executionGuidance(message: string): string | null {
  if (message.endsWith("NetDrive input file is unavailable or no longer authorized")) {
    return language() === "zh"
      ? "准备输入文件时失败，程序尚未运行。云盘文件已删除、被替换或不再共享。请重新选择文件后提交。"
      : "The program did not start. A cloud file was deleted, replaced or unshared. Choose the file again before submitting.";
  }
  return storageFailureMessage(message) ?? schedulerFailures.get(message)?.[language()] ?? null;
}

export function failedWorkflowRunId(error: unknown): string | null {
  const details = asShape(asShape(error)?.details);
  return stringValue((details as { failedRunId?: unknown } | null)?.failedRunId);
}

function asShape(error: unknown): ErrorShape | null {
  if (!error || typeof error !== "object") return null;
  return error as ErrorShape;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function statusValue(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function codeValue(error: ErrorShape, details: unknown): string | null {
  const direct = stringValue(error.code);
  if (direct) return direct.toUpperCase();
  if (!details || typeof details !== "object") return null;
  return stringValue((details as { reason?: unknown }).reason)?.toUpperCase() ?? null;
}

function isTechnicalMessage(message: string): boolean {
  return (
    /^[A-Z][A-Z0-9_.-]{2,}$/.test(message.trim()) ||
    /authorization denied|access denied|forbidden|unauthorized|permission denied|failed to fetch|network error|econn|enotfound|timed? ?out|http\s*\d{3}|status\s*code|internal server|non-json|stack trace/i.test(
      message,
    )
  );
}

function isNetworkMessage(message: string): boolean {
  return /failed to fetch|network error|network request|econn|enotfound|timed? ?out|timeout/i.test(
    message,
  );
}

function isLocalValidationMessage(error: unknown, message: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = "name" in error && typeof error.name === "string" ? error.name : "";
  if (name === "ZodError" || name === "YAMLParseError") return true;
  return /^(yaml|json)\b/i.test(message.trim());
}

function isRestrictedExecutionMessage(message: string): boolean {
  return (
    /authorization denied|not authorized|\bforbidden\b|\bunauthorized\b|http\s*\d{3}|status\s*code|internal server|stack trace|(?:^|\n)\s*at\s+\S+|failed to fetch|network error|econn|enotfound|sqlstate|postgres|drizzle|sqlite(?:error)?|database disk image/i.test(
      message,
    ) ||
    /(?:authorization|proxy-authorization):\s*(?:bearer|basic)|\b(?:bearer|basic)\s+[a-z0-9._~+/-]+=*|(?:api[_-]?key|access[_-]?key(?:[_-]?id)?|credential|private[_-]?key|token|secret|password)\s*[:=]\s*\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(
      message,
    )
  );
}

/**
 * Present persisted scheduler or scientific-program failure details. Unlike
 * transport errors, these messages are useful experiment diagnostics and are
 * preserved unless they contain platform authorization, network, stack, or
 * secret-bearing internals.
 */
export function toUserFacingExecutionFailure(message: unknown, fallback?: string): string {
  const value = stringValue(message);
  const safeFallback = fallback && !isTechnicalMessage(fallback) ? fallback : undefined;
  if (!value || isRestrictedExecutionMessage(value)) {
    return safeFallback || COPY[language()].unknown;
  }
  const guidance = executionGuidance(value);
  if (guidance) return guidance;
  return value.length > 4_000 ? `${value.slice(0, 4_000)}…` : value;
}

/**
 * Convert transport and API failures into text suitable for a scientific user.
 * The original Error fields remain untouched for logs, retry decisions, and
 * support diagnostics; only the returned value is intended for UI rendering.
 */
export function toUserFacingError(error: unknown, fallback?: string): string {
  const lang = language();
  const copy = COPY[lang];
  const safeFallback = fallback && !isTechnicalMessage(fallback) ? fallback : undefined;
  const shape = asShape(error);
  const status = statusValue(shape?.status);
  const details = shape?.details;
  const code = shape ? codeValue(shape, details) : null;
  const reason =
    details && typeof details === "object"
      ? stringValue((details as { reason?: unknown }).reason)?.toUpperCase()
      : null;
  const effectiveCode = code ?? reason;
  if (code === "STORAGE_QUOTA_EXCEEDED" || reason === "STORAGE_QUOTA_EXCEEDED") {
    return lang === "zh"
      ? "云盘可用空间不足。请检查未完成的传输占用的预留空间、清理文件或申请更高配额。"
      : "Insufficient cloud space. Check space reserved for pending transfers, remove files or request a higher quota.";
  }

  const storageFailure = storageFailureMessage(reason ?? effectiveCode ?? "");
  if (storageFailure) return storageFailure;
  if (effectiveCode === "NETDRIVE_INVALID_PATH") return copy.invalidNetDrivePath;
  if (status === 401 || effectiveCode === "UNAUTHORIZED") return copy.unauthorized;
  if (status === 403 && reason) {
    const specific = softwarePrerequisites.get(reason);
    if (specific) return specific[lang];
  }
  if (effectiveCode === "MOBILE_HIGH_RISK_MUTATION_BLOCKED") return copy.desktopRequired;
  if (
    status === 403 ||
    effectiveCode === "FORBIDDEN" ||
    effectiveCode === "AUTHORIZATION_DENIED" ||
    effectiveCode === "PERMISSION_DENIED"
  ) {
    return copy.forbidden;
  }
  if (status === 404 || effectiveCode === "NOT_FOUND") return copy.notFound;
  if (status === 422 && reason === "SOFTWARE_REVISION_UNAVAILABLE") {
    return lang === "zh"
      ? "此用例没有可验证的已启用软件版本。请改选其他版本，或请平台管理员检查发布状态和签名配置。"
      : "This use case has no active, verified software revision. Choose another version or ask the platform administrator to check the release and signing configuration.";
  }
  if (status === 422 && reason === "NO_PLACEMENT_CANDIDATE") {
    return lang === "zh"
      ? "没有满足条件的执行节点。请检查执行账号、队列和数据位置，并确认集群已安装所选运行环境。"
      : "No execution target matches. Check the execution account, queue and data location, and confirm that the selected runtime is installed on the cluster.";
  }
  if (status === 422 && reason === "SCRIPT_VERSION_PUBLISHED") {
    return lang === "zh"
      ? "已有同名同版本的官方脚本。请在私有草稿中修改版本号，保存后重新提交审核。"
      : "An official script with this name and version already exists. Change the version in a private draft, save it, and resubmit for review.";
  }
  if (status === 422 && reason === "SCRIPT_REVISION_INVALID") {
    return lang === "zh"
      ? "脚本修订与内容摘要不符，无法发布。请让作者重新保存脚本并提交审核。"
      : "The script revision failed its content check. Ask the author to save the script again and resubmit it for review.";
  }
  if (
    status === 409 &&
    (code === "SCHEDULING_ORGANIZATION_REQUIRED" || reason === "SCHEDULING_ORGANIZATION_REQUIRED")
  ) {
    return lang === "zh"
      ? "请先在页面上方选择当前机构，再查看可用队列或提交。"
      : "Select an organization at the top of the page before viewing queues or submitting.";
  }
  if (status === 409 && code === "ORGANIZATION_CONTEXT_CHANGED") {
    return lang === "zh"
      ? "当前机构或登录账号已变更。请刷新页面，核对机构后重试。"
      : "Your organization or account changed. Refresh the page and verify the organization before trying again.";
  }
  if (status === 409 && reason === "ACCOUNT_MAPPING_CHANGED") {
    return lang === "zh"
      ? "申请已更新，请刷新后核对最新状态。"
      : "The request has changed. Refresh to check its latest status.";
  }
  if (status === 409 && reason === "EXECUTION_IDENTITY_REGISTERED") {
    return lang === "zh"
      ? "此集群已登记相同的执行身份。请在账号池中核对已有账号，或使用其他执行身份。"
      : "This execution identity is already registered on this cluster. Check the account pool or use a different identity.";
  }
  if (status === 409 && reason === "EXECUTION_ACCOUNT_DISABLED") {
    return lang === "zh"
      ? "账号已停用，请刷新并选择其他执行账号。"
      : "Account disabled. Refresh and choose another execution account.";
  }
  if (status === 409 && reason === "SPACK_CATALOG_NAME_CONFLICT") {
    return lang === "zh"
      ? "此目录已有同名软件包。请编辑已有条目，或更改软件包名称。"
      : "This catalog already has a package with this name. Edit the existing entry or choose another name.";
  }
  if (status === 409 && reason === "PUBLISHED_VERSION_CONFLICT") {
    return lang === "zh"
      ? "此名称和版本已有不同的发布内容。请改用新版本号后重新提交。"
      : "Different content is already published under this name and version. Change the version number and submit again.";
  }
  if (status === 409 || effectiveCode === "CONFLICT") return copy.conflict;
  if (
    status === 400 ||
    status === 422 ||
    effectiveCode === "VALIDATION_ERROR" ||
    effectiveCode === "INVALID_ARGUMENT" ||
    effectiveCode === "EXPORT_FORMAT_NOT_SUPPORTED"
  ) {
    return safeFallback || copy.validation;
  }
  if (status === 429 || effectiveCode === "RATE_LIMITED") return copy.rateLimited;
  if (
    status === 408 ||
    (status !== null && status >= 500) ||
    effectiveCode === "NETWORK_ERROR" ||
    effectiveCode === "AGENT_OFFLINE" ||
    effectiveCode === "TERMINAL_AGENT_UNAVAILABLE" ||
    effectiveCode === "TERMINAL_EXEC_TIMEOUT" ||
    effectiveCode === "REGISTRY_UNREACHABLE" ||
    effectiveCode === "SERVICE_UNAVAILABLE"
  ) {
    return safeFallback || copy.unavailable;
  }

  const message = stringValue(shape?.message) ?? (error instanceof Error ? error.message : null);
  if (message && isNetworkMessage(message)) return safeFallback || copy.unavailable;
  if (message && isLocalValidationMessage(error, message)) return safeFallback || message;
  return safeFallback || copy.unknown;
}

// A transport failure after submitting work does not tell us whether the platform accepted it.
export function jobSubmissionError(error: unknown, fallback: string): string {
  const shape = asShape(error);
  const status = statusValue(shape?.status);
  const message = stringValue(shape?.message);
  if (
    (message && isNetworkMessage(message)) ||
    error instanceof TypeError ||
    error instanceof SyntaxError ||
    status === 408 ||
    (status !== null && status >= 500)
  ) {
    if (isLocalMode()) {
      return language() === "zh"
        ? "未收到提交回执，作业可能已创建。恢复连接后先在作业列表核对名称和提交时间，确认未创建再重试。"
        : "No receipt was received. Once reconnected, check the job list by name and submission time before trying again.";
    }
    return language() === "zh"
      ? "未收到提交回执，作业可能已创建。请先查看“本人提交”，或在当前页面保留原内容重试。"
      : "No receipt was received. The job may already exist. Check My submissions or retry here without changing the inputs.";
  }
  return toUserFacingError(error, fallback);
}
