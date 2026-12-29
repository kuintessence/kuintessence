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
