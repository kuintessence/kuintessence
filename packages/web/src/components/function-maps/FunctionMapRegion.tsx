import { Activity, Boxes, Network } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";

const icons = { process: Network, dependency: Boxes, runtime: Activity };

interface FunctionMapRegionProps {
  page: string;
  title: string;
  selector?: ReactNode;
  type: keyof typeof icons;
  initiallyOpen?: boolean;
  children: (openDestination: () => void, initialVisit: boolean) => ReactNode;
}

export function FunctionMapRegion({
  page,
  title,
  selector,
  type,
  initiallyOpen = false,
  children,
}: FunctionMapRegionProps) {
  const { t } = useTranslation();
  const [openedBy, setOpenedBy] = useState<"link" | "button" | null>(initiallyOpen ? "link" : null);
  const navigating = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const Icon = icons[type];
  const separator = type === "process" ? title.indexOf("：") : -1;

  function changeOpen(next: boolean) {
    if (next) navigating.current = false;
    setOpenedBy(next ? "button" : null);
  }

  function openDestination() {
    navigating.current = true;
    changeOpen(false);
  }

  return (
    <Dialog open={openedBy !== null} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          data-map-region={page}
          className="h-9 shrink-0 rounded-lg bg-brand/10 px-3 font-semibold text-brand hover:bg-brand/15 active:bg-brand/20 fluent:text-[var(--brand-hover)]"
        >
          <Icon aria-hidden="true" />
          {t(`functionMaps.views.${type}`)}
        </Button>
      </DialogTrigger>
      <DialogContent
        className={
          type === "process"
            ? "w-[min(76rem,calc(100vw-1rem))] md:w-[min(76rem,calc(100vw-3rem))]"
            : "w-[calc(100vw-1rem)] md:w-max md:min-w-[32rem] md:max-w-[calc(100vw-3rem)]"
        }
        data-map-dialog={page}
        onBlurCapture={(event) => {
          // A second click can land on the opening overlay and leave focus on body.
          if (event.relatedTarget) return;
          const previous = event.target;
          const content = event.currentTarget;
          requestAnimationFrame(() => {
            if (
              content.dataset.state === "open" &&
              previous.isConnected &&
              document.activeElement === document.body &&
              document.hasFocus()
            ) {
              previous.focus({ preventScroll: true });
            }
          });
        }}
        aria-describedby={undefined}
        onOpenAutoFocus={() => {
          const disclosure = trigger.current?.closest("details");
          if (disclosure) disclosure.open = true;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!navigating.current) trigger.current?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle className={selector ? "sr-only" : undefined} aria-label={title}>
            {separator < 0 ? (
              title
            ) : (
              <>
                <span className="inline-block">{title.slice(0, separator + 1)}</span>
                <span className="inline-block max-w-full">{title.slice(separator + 1)}</span>
              </>
            )}
          </DialogTitle>
          {selector}
        </DialogHeader>
        <DialogBody>{children(openDestination, openedBy === "link")}</DialogBody>
      </DialogContent>
    </Dialog>
  );
}
