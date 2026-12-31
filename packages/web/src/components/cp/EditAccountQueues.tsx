import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type SandboxExecutionAccount, updateSandboxAccountQueues } from "../../lib/sandbox-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../ui/dialog";
import { AccountQueuesField, parseAccountQueues } from "./AccountQueuesField";

export function EditAccountQueues({
  account,
  onClose,
  onSaved,
}: {
  account: SandboxExecutionAccount;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const submissionPending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submissionPending.current) onClose();
      }}
    >
      <DialogContent dirty outsideDismissPolicy="never">
        <DialogHeader>
          <DialogTitle>
            {t("cp.accounts.editQueues")}, {account.displayName}
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4 overflow-y-auto p-5"
          onSubmit={async (event) => {
            event.preventDefault();
            if (submissionPending.current) return;
            submissionPending.current = true;
            setBusy(true);
            setError("");
            try {
              const data = new FormData(event.currentTarget);
              await updateSandboxAccountQueues(
                account.id,
                parseAccountQueues(String(data.get("allowedQueues") ?? "")),
              );
              await onSaved();
            } catch (error) {
              setError(toUserFacingError(error, t("cp.accounts.queuesSaveFailed")));
            } finally {
              submissionPending.current = false;
              setBusy(false);
            }
          }}
        >
          <AccountQueuesField
            agentId={account.agentId}
            initialQueues={account.allowedQueues}
            disabled={busy}
          />
          {error && (
            <p role="alert" className="text-sm text-status-failed">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t("cp.common.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {t(busy ? "cp.common.saving" : "cp.common.save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
