import {
  ApiError,
  apiErrorReason,
  type NetDriveFile,
  type NetDriveListItem,
  NetDrivePathSchema,
  PERSONAL_CLOUD_ROOT,
} from "@kuintessence/shared/browser";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api-client";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";

export function MoveCloudFileDialog({
  file,
  entries,
  onCancel,
  onMoved,
}: {
  file: NetDriveListItem;
  entries: NetDriveListItem[];
  onCancel: () => void;
  onMoved: (file: NetDriveFile) => void;
}) {
  const { t } = useTranslation();
  const isCurrent = useWorkspaceGuard();
  const [relative, setRelative] = useState(file.path.slice(PERSONAL_CLOUD_ROOT.length));
  const [pending, setPending] = useState(false);
  const running = useRef(false);
  const pathInput = useRef<HTMLInputElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const to = relative.startsWith(PERSONAL_CLOUD_ROOT) ? relative : PERSONAL_CLOUD_ROOT + relative;
  const changed = to !== file.path;
  const available = entries.some(
    (entry) => entry.id === file.id && entry.path === file.path && entry.canDelete,
  );
  const invalid = !NetDrivePathSchema.safeParse(to).success;
  const collision =
    changed &&
    entries.some(
      (entry) =>
        entry.ownerId === file.ownerId &&
        (entry.path === to || entry.path.startsWith(`${to}/`) || to.startsWith(`${entry.path}/`)),
    );
  const error = !available
    ? t("files.move.changed")
    : invalid
      ? t("files.invalidFolder")
      : collision
        ? t("files.move.exists")
        : failure;

  async function confirm() {
    if (!changed || !available || invalid || collision || running.current) return;
    running.current = true;
    setPending(true);
    setFailure(null);
    try {
      const result = await api.post<{ data: NetDriveFile }>("/netdrive/files/move", {
        fileId: file.id,
        from: file.path,
        to,
      });
      if (isCurrent()) onMoved(result.data);
    } catch (err) {
      if (!isCurrent()) return;
      const reason = err instanceof ApiError ? apiErrorReason(err) : undefined;
      setFailure(
        reason === "NETDRIVE_PATH_CHANGED" || (err instanceof ApiError && err.status === 404)
          ? t("files.move.changed")
          : reason === "NETDRIVE_PATH_EXISTS"
            ? t("files.move.exists")
            : reason === "NETDRIVE_PATH_IN_USE"
              ? t("files.move.busy")
              : toUserFacingError(err, t("files.move.failed")),
      );
    } finally {
      running.current = false;
      if (isCurrent()) setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onCancel()}>
      <DialogContent
        dismissible={!pending}
        outsideDismissPolicy="never"
        onOpenAutoFocus={(event) => {
          const input = pathInput.current;
          if (!input) return;
          event.preventDefault();
          input.focus({ preventScroll: true });
          // Typing a new filename must not discard the existing directory.
          input.setSelectionRange(input.value.lastIndexOf("/") + 1, input.value.length);
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("files.move.title")}</DialogTitle>
          <DialogDescription>{t("files.move.hint")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <p className="break-all text-sm">{file.path}</p>
          <label className="grid gap-1 text-sm">
            {t("files.move.destination")}
            <Input
              ref={pathInput}
              value={relative}
              disabled={pending}
              aria-invalid={invalid || collision}
              aria-describedby="file-move-result"
              onChange={(event) => {
                setRelative(event.target.value);
                setFailure(null);
              }}
            />
          </label>
          <div id="file-move-result" className="break-all text-sm text-muted-foreground">
            {error ? (
              <p className="text-status-failed" role="alert">
                {error}
              </p>
            ) : (
              to
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={!changed || pending || !available || invalid || collision}
            onClick={() => void confirm()}
          >
            {pending ? t("common.loading") : t("files.move.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
