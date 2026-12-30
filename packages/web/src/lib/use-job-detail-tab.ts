import { useState } from "react";
import { useReloadSnapshot } from "./use-list-history";

export function useJobDetailTab(jobId: string | null, logsVisible: boolean, hasPlacement: boolean) {
  const previous: string | null = useReloadSnapshot<string>("jobTab", jobId ?? "", () =>
    jobId ? selection.tab : null,
  );
  const [selection, setSelection] = useState({ jobId, tab: previous ?? "overview" });
  if (selection.jobId !== jobId) {
    setSelection({ jobId, tab: "overview" });
  }
  const available =
    selection.tab === "resources" ||
    selection.tab === "files" ||
    (selection.tab === "logs" && logsVisible) ||
    (selection.tab === "placement" && hasPlacement);
  return {
    value: available ? selection.tab : "overview",
    onValueChange: (tab: string) => setSelection({ jobId, tab }),
  };
}
