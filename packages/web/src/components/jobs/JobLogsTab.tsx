import { useQuery } from "@tanstack/react-query";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { Loader2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, api, saveBlob } from "../../lib/api-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import { useTheme } from "../ThemeProvider";
import { Button } from "../ui/button";

interface LogsResp {
  text: string;
}

const POLL_MS = 3_000;

interface JobLogsTabProps {
  jobId: string;
  status?: string;
  exitCode?: number | null;
  restrictedNoEgress?: boolean;
}

export function JobLogsTab({ jobId, status, exitCode, restrictedNoEgress }: JobLogsTabProps) {
  const { t } = useTranslation();
  const { resolved } = useTheme();
  const terminal = ["cancelled", "failed", "completed"].includes(status?.toLowerCase() ?? "");
  const exitSummary =
    terminal && exitCode != null ? (
      <p className="text-sm">{t("jobs.overview.exitCode", { value: exitCode })}</p>
    ) : null;
  const logsQ = useQuery({
    queryKey: ["job-logs", jobId],
    queryFn: () => api.get<LogsResp>(`/jobs/${jobId}/logs?text=1`),
    enabled: !restrictedNoEgress,
    retry: false,
    refetchInterval: (query) =>
      terminal &&
      query.state.error instanceof ApiError &&
      query.state.error.code === "JOB_DISPATCH_FAILED"
        ? false
        : POLL_MS,
  });
  if (restrictedNoEgress) {
    return (
      <p role="status" className="py-3 text-sm text-muted-foreground">
        {t("jobs.logs.restricted")}
      </p>
    );
  }
  if (
    logsQ.error instanceof ApiError &&
    logsQ.error.code === "JOB_DISPATCH_FAILED" &&
    logsQ.error.status === 409
  ) {
    return (
      <>
        {exitSummary}
        <p
          role="status"
          className="py-3 text-sm text-muted-foreground"
          data-testid="job-logs-unavailable"
        >
          {t(terminal ? "jobs.logs.noSchedulerLog" : "jobs.logs.waitingForScheduler")}
        </p>
      </>
    );
  }
  const error = logsQ.error
    ? logsQ.error instanceof ApiError && logsQ.error.code === "JOB_LOG_UNAVAILABLE"
      ? t("jobs.logs.unavailable")
      : toUserFacingError(logsQ.error, t("jobs.logs.loadFailed"))
    : null;
  const text = logsQ.data?.text ?? "";

  return (
    <div className="space-y-2" data-testid="job-logs-tab">
      {exitSummary}
      {logsQ.isPending ? (
        <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> {t("jobs.logs.connecting")}
        </div>
      ) : null}
      {error ? (
        <div
          className=" border-border p-3 text-xs text-muted-foreground"
          data-testid="job-logs-unavailable"
        >
          <p role="alert">{error}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-2"
            disabled={logsQ.isFetching}
            onClick={() => void logsQ.refetch()}
          >
            {logsQ.isFetching ? t("common.loading") : t("common.retry")}
          </Button>
        </div>
      ) : null}
      {logsQ.isSuccess && !text ? (
        <p role="status" className="py-3 text-sm text-muted-foreground">
          {t("jobs.logs.empty")}
        </p>
      ) : null}
      {logsQ.isSuccess && text ? (
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              saveBlob(new Blob([text], { type: "text/plain;charset=utf-8" }), `job-${jobId}.log`)
            }
          >
            {t("jobs.logs.downloadDisplayed")}
          </Button>
          <LogTerminal key={`${jobId}:${resolved}`} theme={resolved} text={text} />
        </>
      ) : null}
    </div>
  );
}

function LogTerminal({ text, theme }: { text: string; theme: "light" | "dark" }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const lastTextRef = useRef("");
  // A new terminal needs the full snapshot, even if the log text has not changed.
  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Terminal({
      convertEol: true,
      cursorBlink: false,
      disableStdin: true,
      scrollback: 5000,
      fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: 12,
      theme:
        theme === "dark"
          ? { background: "#1a1d27", foreground: "#cdd1da" }
          : { background: "#ffffff", foreground: "#1f2330" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);
    const frame = requestAnimationFrame(() => fit.fit());
    termRef.current = term;
    lastTextRef.current = "";

    const onResize = () => fit.fit();
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      term.dispose();
      termRef.current = null;
      lastTextRef.current = "";
    };
  }, [theme]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const previous = lastTextRef.current;
    if (text === previous) return;
    if (text.startsWith(previous)) term.write(text.slice(previous.length));
    else {
      term.reset();
      term.write(text);
    }
    lastTextRef.current = text;
  }, [text]);

  return (
    <div
      ref={containerRef}
      className="h-[50vh] w-full overflow-hidden border-border "
      data-testid="job-logs-terminal"
    />
  );
}
