import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/utils";
import { SurfaceBoundary } from "./surface";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;
export const DialogPortalContainerContext = React.createContext<HTMLElement | null>(null);

export const DialogOverlay = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "kq-motion kq-motion--overlay fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px]",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = "DialogOverlay";

type ModalFocusProps = Pick<
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>,
  "onOpenAutoFocus" | "onCloseAutoFocus"
>;

export function useModalFocusReturn(
  { onOpenAutoFocus, onCloseAutoFocus }: ModalFocusProps,
  fallbackToMain = true,
): ModalFocusProps {
  const opener = React.useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus(event) {
      const active = document.activeElement;
      // A menu item disappears as its dialog opens. Return to the persistent menu trigger.
      const menuTriggerId = active?.closest('[role="menu"]')?.getAttribute("aria-labelledby");
      const trigger = menuTriggerId ? document.getElementById(menuTriggerId) : null;
      const target = trigger?.matches('[aria-haspopup="menu"]') ? trigger : active;
      opener.current = target instanceof HTMLElement && target !== document.body ? target : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus(event) {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      const content = event.currentTarget;
      if (!(content instanceof HTMLElement)) return;
      const active = document.activeElement;
      if (active && active !== document.body && !content.contains(active)) {
        event.preventDefault();
        return;
      }
      const target = opener.current;
      if (target?.isConnected) {
        target.focus({ preventScroll: true });
        if (document.activeElement === target) {
          event.preventDefault();
          return;
        }
      }
      // A declared Radix trigger owns focus restoration when it is still available.
      const trigger = Array.from(
        document.querySelectorAll('[aria-haspopup="dialog"][aria-controls]'),
      ).find((element) => element.getAttribute("aria-controls") === content.id);
      if (trigger instanceof HTMLElement && !trigger.matches(":disabled")) return;
      if (fallbackToMain) document.getElementById("main-content")?.focus({ preventScroll: true });
      event.preventDefault();
    },
  };
}

export type OverlayDismissPolicy = "always" | "never" | "when-pristine";

interface DialogContentProps
  extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  dismissible?: boolean;
  dirty?: boolean;
  outsideDismissPolicy?: OverlayDismissPolicy;
}

export const DialogContent = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(
  (
    {
      className,
      children,
      onOpenAutoFocus,
      onCloseAutoFocus,
      dismissible = true,
      dirty = false,
      onEscapeKeyDown,
      onInteractOutside,
      outsideDismissPolicy = "always",
      ...props
    },
    ref,
  ) => {
    const { t } = useTranslation();
    const focusReturn = useModalFocusReturn({
      onOpenAutoFocus,
      onCloseAutoFocus,
    });
    const [container, setContainer] = React.useState<HTMLDivElement | null>(null);
    const contentRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        setContainer(node);
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      },
      [ref],
    );
    return (
      <DialogPrimitive.Portal>
        <DialogOverlay />
        <DialogPrimitive.Content
          {...focusReturn}
          ref={contentRef}
          data-kq-surface="region"
          className={cn(
            "fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-1.5rem)] w-[min(calc(100vw-1rem),42rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-visible rounded-lg border border-border bg-card text-card-foreground shadow-2xl shadow-black/15 outline-none",
            "kq-motion kq-motion--dialog",
            "[&>form]:min-h-0",
            className,
          )}
          onInteractOutside={(event) => {
            if (!dismissible) {
              event.preventDefault();
              return;
            }
            onInteractOutside?.(event);
            if (
              outsideDismissPolicy === "never" ||
              (outsideDismissPolicy === "when-pristine" && dirty)
            ) {
              event.preventDefault();
            }
          }}
          onEscapeKeyDown={(event) => {
            if (!dismissible) {
              event.preventDefault();
              return;
            }
            onEscapeKeyDown?.(event);
          }}
          {...props}
        >
          <DialogPortalContainerContext.Provider value={container}>
            <SurfaceBoundary>{children}</SurfaceBoundary>
          </DialogPortalContainerContext.Provider>
          <DialogPrimitive.Close
            aria-label={t("common.close")}
            disabled={!dismissible}
            className="absolute right-2 top-2 flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground opacity-80 transition-colors hover:bg-muted hover:text-foreground hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-[var(--ring)] sm:right-3"
          >
            <X className="h-4 w-4" />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    );
  },
);
DialogContent.displayName = "DialogContent";

export function DialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "shrink-0 border-b border-border py-4 pl-4 pr-[3.75rem] sm:pl-6 sm:pr-16",
        className,
      )}
      {...props}
    />
  );
}

export const DialogTitle = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(
      "kq-panel-title min-w-0 break-words text-base font-semibold leading-6 [overflow-wrap:anywhere] tracking-tight",
      className,
    )}
    {...props}
  />
));
DialogTitle.displayName = "DialogTitle";

export const DialogDescription = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("kq-prose mt-1 min-w-0 text-xs leading-5 text-muted-foreground", className)}
    {...props}
  />
));
DialogDescription.displayName = "DialogDescription";

export function DialogBody({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:px-6 sm:py-5",
        className,
      )}
      {...props}
    />
  );
}

export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "kq-fill-row shrink-0 items-stretch justify-end rounded-b-[inherit] border-t border-border px-4 py-3 sm:items-center sm:px-6 max-sm:[&_button]:min-h-11 fluent:[&>*]:grow-0",
        className,
      )}
      {...props}
    />
  );
}
