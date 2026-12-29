import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";
import { Card } from "./card";

export function PageShell({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <Card className={cn("kq-page-shell min-w-0 space-y-5 py-4 sm:py-5", className)} {...props} />
  );
}

interface PageHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  title: ReactNode;
  subtitle?: ReactNode;
  meta?: ReactNode;
  breadcrumb?: ReactNode;
  mapAction?: ReactNode;
  flowTarget?: string;
  actions?: ReactNode;
}

export function PageHeader({
  title,
  subtitle,
  meta,
  breadcrumb,
  mapAction,
  flowTarget,
  actions,
  className,
  ...props
}: PageHeaderProps) {
  return (
    <div
      className={cn(
        "kq-page-header min-w-0 border-b border-border pb-5 fluent:border-b-0 fluent:pb-0",
        className,
      )}
      {...props}
    >
      {breadcrumb}
      <div
        className={cn(
          "kq-heading-row flex min-w-0 flex-wrap gap-3",
          meta || subtitle ? "items-start" : "items-center",
        )}
      >
        <div className="min-w-0 flex-[3_1_20rem] fluent:flex-auto">
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
            <h1
              data-flow-target={flowTarget}
              tabIndex={flowTarget ? -1 : undefined}
              className="kq-page-title min-w-0 break-words rounded-sm text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            >
              {title}
            </h1>
            {mapAction}
          </div>
          {meta ? <div className="mt-2 flex flex-wrap items-center gap-2">{meta}</div> : null}
          {subtitle ? (
            <p className="kq-prose mt-1 fluent:mt-2 max-w-prose break-words [overflow-wrap:anywhere] text-sm leading-6 text-muted-foreground">
              {subtitle}
            </p>
          ) : null}
        </div>
        {actions ? (
          <div className="kq-heading-actions flex min-w-0 max-w-full flex-wrap items-center gap-2 max-sm:w-full fluent:min-h-9">
            {actions}
          </div>
        ) : null}
      </div>
    </div>
  );
}
