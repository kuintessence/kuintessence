import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useContext,
  useEffect,
  useState,
} from "react";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { getAuthState } from "../../lib/auth";

interface DatasetIdentity {
  assetId: string;
  manifestDigest: string;
  versionId: string;
}

interface DatasetOptionLabel extends DatasetIdentity {
  assetName: string;
  version: string;
  fileName?: string;
}

export function datasetLabel(option: DatasetOptionLabel) {
  const label = `${option.assetName} / ${option.version} · ${option.assetId.slice(-8)}`;
  return option.fileName ? `${label} · ${option.fileName}` : label;
}

export function useDatasetScope() {
  const organizationId = useActiveOrganizationId();
  const { email, revision } = getAuthState();
  return [organizationId, email, revision] as const;
}

type Labels = Record<string, string>;
const LabelsContext = createContext<Labels>({});
const RememberContext = createContext<Dispatch<SetStateAction<Labels>> | null>(null);

// A form can outlive the query for a particular search page. Leave display labels out of saved inputs.
export function DatasetLabels({ children }: { children: ReactNode }) {
  const [labels, remember] = useState<Labels>({});
  return (
    <RememberContext.Provider value={remember}>
      <LabelsContext.Provider value={labels}>{children}</LabelsContext.Provider>
    </RememberContext.Provider>
  );
}

function useLabelKey(value: DatasetIdentity | undefined) {
  const scope = useDatasetScope();
  return value
    ? JSON.stringify([...scope, value.assetId, value.versionId, value.manifestDigest])
    : "";
}

export function useSelectedDatasetLabel(option: DatasetOptionLabel | undefined) {
  const remember = useContext(RememberContext);
  const key = useLabelKey(option);
  const label = option ? datasetLabel(option) : "";
  useEffect(() => {
    if (key && remember)
      remember((current) => (current[key] === label ? current : { ...current, [key]: label }));
  }, [remember, key, label]);
}

export function DatasetReference({ value }: { value: DatasetIdentity }) {
  const labels = useContext(LabelsContext);
  const key = useLabelKey(value);
  return (
    <span className="[overflow-wrap:anywhere]" title={value.versionId}>
      {labels[key] ?? `${value.assetId.slice(-8)} · ${value.versionId}`}
    </span>
  );
}
