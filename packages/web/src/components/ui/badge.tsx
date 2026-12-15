import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 px-0 py-0.5 text-xs font-medium fluent:rounded-sm fluent:px-1.5 fluent:font-semibold",
  {
    variants: {
      variant: {
        default: "text-foreground",
        outline: "text-foreground",
        brand: "fluent:bg-brand/10 text-foreground",
        pending: "fluent:bg-status-pending/10 text-status-pending",
        running: "fluent:bg-status-running/10 text-[var(--status-running)]",
        succeeded: "fluent:bg-status-succeeded/10 text-[var(--status-succeeded)]",
        failed: "fluent:bg-status-failed/10 text-[var(--status-failed)]",
        cancelled: "fluent:bg-status-cancelled/10 text-[var(--status-cancelled)]",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { badgeVariants };
