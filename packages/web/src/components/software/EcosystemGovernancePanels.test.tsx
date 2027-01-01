import { ApiError } from "@kuintessence/shared/browser";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { nativeControl } from "../../lib/test-resource-field";
import { LicenseEntitlementPanel, RuntimeAndMaterialPanel } from "./EcosystemGovernancePanels";

const softwareClient = vi.hoisted(() => ({
  bindRuntimeContract: vi.fn(),
  decideLicenseEntitlementClaim: vi.fn(),
  listLicenseEntitlementClaims: vi.fn(),
  listLicensedMaterialMappings: vi.fn(),
  listRuntimeContractBindings: vi.fn(),
  listSpackCatalog: vi.fn(),
  registerLicensedMaterialMapping: vi.fn(),
  submitLicenseEntitlementClaim: vi.fn(),
}));

const sandbox = vi.hoisted(() => ({
  listSandboxAgentSecurityViews: vi.fn(),
  listSandboxRuntimeProfiles: vi.fn(),
}));
const scope = vi.hoisted(() => ({ org: "provider-1", mobile: false }));
vi.mock("../../lib/use-organization-name", () => ({
  useOrganizationContext: () => ({
    data: { organizations: [{ orgId: "org-1", name: "Research", role: "admin" }] },
    isSuccess: true,
  }),
}));
vi.mock("../../lib/active-organization", () => ({ useActiveOrganizationId: () => scope.org }));
vi.mock("../../lib/use-mobile-mutation-blocked", () => ({
  useMobileMutationBlocked: () => scope.mobile,
}));
vi.mock("../../lib/sandbox-client", () => sandbox);
beforeEach(() => {
  scope.org = "provider-1";
  scope.mobile = false;
  sandbox.listSandboxAgentSecurityViews.mockResolvedValue([
    { agentId: "agent-1", providerOrgId: "provider-1", siteName: "Slurm", schedulerType: "slurm" },
    {
      agentId: "agent-2",
      providerOrgId: "provider-1",
      siteName: "Kubernetes",
      schedulerType: "kubernetes",
    },
    {
      agentId: "foreign",
      providerOrgId: "provider-2",
      siteName: "Other organization",
      schedulerType: "slurm",
    },
  ]);
  sandbox.listSandboxRuntimeProfiles.mockResolvedValue([
    {
      id: "profile",
      name: "Python runtime",
      language: "python",
      languageVersion: "3.12.4",
      lifecycle: "active",
      adapters: ["slurm", "kubernetes"],
      sifDigest: "sha256:sif",
      ociDigest: "sha256:oci",
    },
    {
      id: "revoked",
      name: "Revoked runtime",
      language: "python",
      languageVersion: "3.12",
      lifecycle: "revoked",
      adapters: ["slurm"],
      sifDigest: "sha256:old",
    },
  ]);
  softwareClient.listSpackCatalog.mockResolvedValue({
    packages: [
      {
        name: "VASP",
        asset: { id: "vasp-asset", version: "6.5" },
        licensePolicy: { identifiers: [{ value: "VASP" }] },
      },
      { name: "Unmanaged VASP" },
    ],
    hasNext: false,
  });
  softwareClient.listRuntimeContractBindings.mockResolvedValue([]);
  softwareClient.listLicensedMaterialMappings.mockResolvedValue([]);
});
vi.mock("../../lib/software-client", () => softwareClient);
vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

afterEach(() => {
  vi.resetAllMocks();
});

test("submits a metadata-only consumer entitlement claim", async () => {
  softwareClient.listSpackCatalog.mockResolvedValue({
    packages: [
      {
        name: "Solver",
        asset: { id: "12b8e2e3-2f8d-419f-b656-ce6a1ba8dce1", version: "1.0" },
        licensePolicy: { identifiers: [{ value: "License A" }] },
      },
    ],
  });
  softwareClient.submitLicenseEntitlementClaim.mockResolvedValue({ id: "claim-1" });
  render(<LicenseEntitlementPanel canReview={false} canSubmit={true} defaultClaimantId="org-1" />, {
    wrapper: wrapper(),
  });
  await screen.findByRole("option", { name: /Solver/, hidden: true });
  fireEvent.click(screen.getByRole("button", { name: "software.license.submitClaim" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(softwareClient.submitLicenseEntitlementClaim).not.toHaveBeenCalled();
  fireEvent.change(nativeControl(screen.getByLabelText("software.license.subject")), {
    target: { value: "12b8e2e3-2f8d-419f-b656-ce6a1ba8dce1" },
  });
  fireEvent.change(nativeControl(screen.getByLabelText("software.license.evidenceReference")), {
    target: { value: "ticket-1024" },
  });
  fireEvent.change(nativeControl(screen.getByLabelText("software.license.evidenceSummary")), {
    target: { value: "Institutional entitlement confirmed" },
  });
  const expiry = screen.getByLabelText("software.license.expiresAt");
  fireEvent.change(expiry, { target: { value: "2000-01-01T10:00" } });
  const submit = screen.getByRole("button", { name: "software.license.submitClaim" });
  fireEvent.click(submit);
  expect(document.activeElement).toBe(expiry);
  expect(softwareClient.submitLicenseEntitlementClaim).not.toHaveBeenCalled();
  const future = "2099-01-01T12:30";
  fireEvent.change(expiry, { target: { value: future } });
  fireEvent.click(submit);
  fireEvent.click(submit);
  await waitFor(() =>
    expect(softwareClient.submitLicenseEntitlementClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        expiresAt: new Date(future).toISOString(),
        claimantId: "org-1",
        entitlement: "consumer-use",
        assetId: "12b8e2e3-2f8d-419f-b656-ce6a1ba8dce1",
      }),
      expect.anything(),
    ),
  );
  expect(softwareClient.submitLicenseEntitlementClaim).toHaveBeenCalledTimes(1);
});

test("reviews the selected evidence once and refreshes a conflicting decision", async () => {
  const pending = {
    id: "claim-1",
    status: "pending",
    assetId: "asset-1",
    assetName: "Solver",
    assetVersion: "1.0",
    licenseSubject: "Solver license",
    entitlement: "consumer-use",
    claimantKind: "org",
    claimantId: "org-1",
    claimantOrgName: "Research",
    submittedBy: "applicant",
    submittedAt: "2026-01-01T00:00:00Z",
    evidenceReference: "ticket-1",
    evidenceSummary: "First agreement",
    expiresAt: null,
  };
  const other = {
    ...pending,
    id: "claim-2",
    evidenceReference: "ticket-2",
    evidenceSummary: "Second agreement",
    expiresAt: "2000-01-01T12:00:00Z",
  };
  const revoked = {
    ...pending,
    status: "revoked",
    reviewedBy: "reviewer",
    reviewedAt: "2026-01-02T00:00:00Z",
    decisionReason: "Original approval",
    revokedAt: "2026-01-03T00:00:00Z",
    revokedBy: "manager",
    revocationReason: "Agreement ended",
  };
  softwareClient.listLicenseEntitlementClaims
    .mockResolvedValueOnce([pending, other])
    .mockResolvedValue([revoked, other]);
  softwareClient.decideLicenseEntitlementClaim.mockRejectedValue(
    new ApiError(409, "VALIDATION_ERROR", "Conflict"),
  );
  render(<LicenseEntitlementPanel canReview canSubmit={false} />, { wrapper: wrapper() });
  const [first, second] = await screen.findAllByRole("button", {
    name: "software.license.viewClaim",
  });
  if (!first || !second) throw new Error("Both evidence records should be visible");
  fireEvent.click(second);
  expect(await screen.findByText("Second agreement")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "software.license.approve" })).toBeNull();
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.click(first);
  expect(await screen.findByText("First agreement")).toBeTruthy();
  expect(screen.getByRole("dialog").textContent).toContain("Solver · 1.0");
  fireEvent.change(screen.getByLabelText("software.license.reviewReason"), {
    target: { value: " Verified scope " },
  });
  const approve = screen.getByRole("button", { name: "software.license.approve" });
  fireEvent.click(approve);
  fireEvent.click(approve);
  await screen.findByText("software.license.status.revoked");
  expect(softwareClient.decideLicenseEntitlementClaim).toHaveBeenCalledTimes(1);
  expect(softwareClient.decideLicenseEntitlementClaim).toHaveBeenCalledWith(
    "claim-1",
    "approved",
    "Verified scope",
  );
  expect(toast.error).toHaveBeenCalledWith("software.license.claimChanged");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(first);
  expect(await screen.findByText("Original approval")).toBeTruthy();
  expect(screen.getByText("Agreement ended")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "software.license.approve" })).toBeNull();
  expect(screen.queryByRole("button", { name: "software.license.revoke" })).toBeNull();
});

test("registers VASP metadata without accepting material bytes", async () => {
  softwareClient.listRuntimeContractBindings.mockResolvedValue([]);
  softwareClient.listLicensedMaterialMappings.mockResolvedValue([]);
  softwareClient.registerLicensedMaterialMapping.mockResolvedValue({ id: "mapping-1" });
  render(<RuntimeAndMaterialPanel canManage />, { wrapper: wrapper() });
  const agentInput = await screen.findByRole("combobox", {
    name: "cp.accounts.registration.agent",
  });
  fireEvent.change(nativeControl(agentInput), {
    target: { value: "agent-1" },
  });
  fireEvent.change(nativeControl(screen.getByLabelText("software.license.materialSelector")), {
    target: { value: "vasp-potcar-paw-pbe-2025" },
  });
  fireEvent.change(nativeControl(screen.getByLabelText("software.license.materialVersion")), {
    target: { value: "PBE-2025" },
  });
  fireEvent.change(nativeControl(screen.getByLabelText("software.license.elements")), {
    target: { value: "Si, O" },
  });
  fireEvent.change(nativeControl(screen.getByLabelText("software.license.fingerprint")), {
    target: { value: "sha256:local" },
  });
  const submit = screen.getByRole("button", { name: "software.license.registerMaterial" });
  expect(submit).toHaveProperty("disabled", true);
  expect(screen.queryByRole("option", { hidden: true, name: "Unmanaged VASP" })).toBeNull();
  fireEvent.change(
    nativeControl(screen.getByRole("combobox", { name: "software.license.materialSoftware" })),
    {
      target: { value: "vasp-asset" },
    },
  );
  fireEvent.click(submit);
  await waitFor(() =>
    expect(softwareClient.registerLicensedMaterialMapping).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: "agent-1",
        assetId: "vasp-asset",
        elementSet: ["Si", "O"],
        providerOrgId: "provider-1",
      }),
      expect.anything(),
    ),
  );
});

test("runtime selection derives scheduler digest, excludes revoked profiles and resets on scope changes", async () => {
  const view = render(<RuntimeAndMaterialPanel canManage />, { wrapper: wrapper() });
  const agent = await screen.findByRole("combobox", { name: "cp.accounts.registration.agent" });
  expect(screen.queryByRole("option", { hidden: true, name: /Other organization/ })).toBeNull();
  fireEvent.change(nativeControl(agent), { target: { value: "agent-1" } });
  expect(screen.queryByRole("option", { hidden: true, name: /Revoked/ })).toBeNull();
  fireEvent.change(
    nativeControl(screen.getByRole("combobox", { name: "software.license.runtimeProfile" })),
    {
      target: { value: "profile" },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "software.license.bindRuntime" }));
  await waitFor(() =>
    expect(softwareClient.bindRuntimeContract).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "agent-1", runtimeDigest: "sha256:sif" }),
      expect.anything(),
    ),
  );
  fireEvent.change(nativeControl(agent), { target: { value: "agent-2" } });
  expect(
    nativeControl(screen.getByRole("combobox", { name: "software.license.runtimeProfile" })),
  ).toHaveProperty("value", "");
  fireEvent.change(
    nativeControl(screen.getByRole("combobox", { name: "software.license.runtimeProfile" })),
    {
      target: { value: "profile" },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "software.license.bindRuntime" }));
  await waitFor(() =>
    expect(softwareClient.bindRuntimeContract).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentId: "agent-2", runtimeDigest: "sha256:oci" }),
      expect.anything(),
    ),
  );
  scope.org = "provider-2";
  view.rerender(<RuntimeAndMaterialPanel canManage />);
  await waitFor(() =>
    expect(
      nativeControl(screen.getByRole("combobox", { name: "cp.accounts.registration.agent" })),
    ).toHaveProperty("value", ""),
  );
  fireEvent.click(screen.getByRole("button", { name: "software.license.bindRuntime" }));
  expect(softwareClient.bindRuntimeContract).toHaveBeenCalledTimes(2);
});
test("runtime read failure is not rendered as an empty configuration", async () => {
  softwareClient.listRuntimeContractBindings.mockRejectedValue(new Error("unavailable"));
  render(<RuntimeAndMaterialPanel canManage />, { wrapper: wrapper() });
  await screen.findByRole("alert");
  expect(screen.queryByText("software.license.noRuntimeBindings")).toBeNull();
  expect(screen.queryByRole("button", { name: "software.license.bindRuntime" })).toBeNull();
});
test("mobile and revoked management permission block runtime writes", async () => {
  scope.mobile = true;
  const view = render(<RuntimeAndMaterialPanel canManage />, { wrapper: wrapper() });
  fireEvent.change(
    nativeControl(await screen.findByRole("combobox", { name: "cp.accounts.registration.agent" })),
    {
      target: { value: "agent-1" },
    },
  );
  expect(screen.getByTestId("runtime-material-readonly-summary")).toBeTruthy();
  expect(screen.queryByLabelText("software.license.runtimeProfile")).toBeNull();
  expect(screen.queryByLabelText("software.license.materialSelector")).toBeNull();
  expect(screen.queryByRole("button", { name: "software.license.bindRuntime" })).toBeNull();
  expect(softwareClient.listSpackCatalog).not.toHaveBeenCalled();
  scope.mobile = false;
  view.rerender(<RuntimeAndMaterialPanel canManage={false} />);
  expect(screen.getByRole("combobox", { name: "software.license.runtimeProfile" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(softwareClient.bindRuntimeContract).not.toHaveBeenCalled();
});

test("mobile runtime summaries keep existing bindings and filter by agent", async () => {
  scope.mobile = true;
  softwareClient.listRuntimeContractBindings.mockResolvedValue([
    {
      runtimeContractRef: "python-3.12-stdlib-v1",
      runtimeProfileId: "profile",
      agentId: "agent-1",
    },
    { runtimeContractRef: "other-runtime", runtimeProfileId: "profile", agentId: "agent-2" },
  ]);
  softwareClient.listLicensedMaterialMappings.mockResolvedValue([
    { selector: "local-pbe", materialVersion: "2025", elementSet: ["Si"], agentId: "agent-1" },
  ]);
  render(<RuntimeAndMaterialPanel canManage />, { wrapper: wrapper() });
  await screen.findByText(/local-pbe/);
  expect(screen.getByText(/other-runtime/)).toBeTruthy();
  fireEvent.change(
    nativeControl(screen.getByRole("combobox", { name: "cp.accounts.registration.agent" })),
    {
      target: { value: "agent-1" },
    },
  );
  expect(screen.queryByText(/other-runtime/)).toBeNull();
  expect(screen.getByText(/python-3.12-stdlib-v1/)).toBeTruthy();
  expect(softwareClient.bindRuntimeContract).not.toHaveBeenCalled();
  expect(softwareClient.registerLicensedMaterialMapping).not.toHaveBeenCalled();
});
