import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { nativeControl } from "../../lib/test-resource-field";
import { DataMarketPage } from "./DataMarketPage";

const {
  catalog,
  cancelAccessRequest,
  files,
  createPrivateAsset,
  myAccessRequests,
  requestAccess,
  requestOwnerEntitlement,
  uploadAssetFile,
} = vi.hoisted(() => ({
  catalog: vi.fn(),
  cancelAccessRequest: vi.fn(),
  files: vi.fn(),
  createPrivateAsset: vi.fn(),
  myAccessRequests: vi.fn(),
  requestAccess: vi.fn(),
  requestOwnerEntitlement: vi.fn(),
  uploadAssetFile: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useBlocker: () => ({ status: "idle" }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      key === "dataMarket.requestStatus" ? `${key}:${values?.status}` : key,
  }),
}));

vi.mock("../../lib/data-market-client", () => ({
  dataMarketClient: {
    catalog,
    cancelAccessRequest,
    files,
    createPrivateAsset,
    myAccessRequests,
    requestAccess,
    requestOwnerEntitlement,
    uploadAssetFile,
  },
}));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: 0, retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  myAccessRequests.mockResolvedValue({
    activeUseAssetIds: [],
    requests: [],
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("DataMarketPage", () => {
  test("does not present a detached data-source selection action", async () => {
    catalog.mockResolvedValue({ assets: [], limit: 25, offset: 0, total: 0 });

    render(<DataMarketPage />, { wrapper });

    expect(await screen.findByText("dataMarket.empty")).toBeTruthy();
    expect(screen.queryByTestId("data-source-picker")).toBeNull();
    expect(screen.queryByText("dataMarket.picker.title")).toBeNull();
  });

  test("shows an asset detail and persists the returned access-request status", async () => {
    catalog.mockResolvedValue({
      assets: [
        {
          description: "受控数据集",
          id: "asset-1",
          kind: "scientific-dataset",
          name: "测试数据",
          lifecycle: "published",
          tags: [],
          accessMode: "request",
          sensitivity: "internal",
          visibility: "public",
        },
      ],
      limit: 25,
      offset: 0,
      total: 1,
    });
    requestAccess.mockResolvedValue({
      assetId: "asset-1",
      createdAt: "2026-07-24T00:00:00.000Z",
      id: "request-1",
      reason: null,
      requesterOrgId: "org-2",
      requesterUserId: "user-2",
      reviewedAt: null,
      reviewedBy: null,
      status: "pending",
    });
    myAccessRequests
      .mockResolvedValueOnce({ activeUseAssetIds: [], requests: [] })
      .mockResolvedValueOnce({
        activeUseAssetIds: [],
        requests: [{ assetId: "asset-1", id: "request-1", status: "pending" }],
      });

    render(<DataMarketPage />, { wrapper });

    const summary = await screen.findByTestId("data-asset-asset-1");
    expect(summary.textContent).toContain("asset-1");
    fireEvent.click(summary);
    fireEvent.click(await screen.findByText("dataMarket.requestAccess"));

    expect((await screen.findByTestId("data-access-request-status")).textContent).toBe(
      "dataMarket.requestStatus:pending",
    );
    expect(requestAccess).toHaveBeenCalledWith("asset-1", null);
    myAccessRequests.mockResolvedValueOnce({
      activeUseAssetIds: [],
      requests: [{ assetId: "asset-1", id: "request-1", status: "canceled" }],
    });
    vi.stubGlobal("confirm", () => true);
    try {
      fireEvent.click(screen.getByText("dataMarket.withdraw"));
      expect(await screen.findByText("dataMarket.requestStatus:canceled")).toBeTruthy();
      expect(cancelAccessRequest).toHaveBeenCalledWith("request-1");
      expect(screen.getByText("dataMarket.requestAccess")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("checks the selected asset and explains access granted by membership", async () => {
    catalog.mockResolvedValue({
      assets: [
        {
          id: "member",
          name: "Member data",
          kind: "scientific-dataset",
          lifecycle: "published",
          visibility: "organization",
          accessMode: "request",
        },
      ],
      limit: 25,
      offset: 0,
      total: 1,
    });
    myAccessRequests.mockResolvedValue({
      activeUseAssetIds: ["member"],
      directUseAssetIds: ["member"],
      readyVersions: { member: { total: 2, latest: ["release-2", "release-1"] } },
      requests: [],
    });
    render(<DataMarketPage />, { wrapper });
    fireEvent.click(await screen.findByTestId("data-asset-member"));
    expect(await screen.findByText("dataMarket.directUse")).toBeTruthy();
    expect(screen.getByText("release-2")).toBeTruthy();
    expect(screen.getByText("release-1")).toBeTruthy();
    expect(myAccessRequests).toHaveBeenCalledWith(["member"]);
    expect(screen.queryByText("dataMarket.requestAccess")).toBeNull();
  });

  test("a file browser link lands directly in personal data", async () => {
    const initial = window.location.href;
    window.history.replaceState(null, "", "/data-market#private");
    try {
      catalog.mockResolvedValue({ assets: [], total: 0, limit: 25, offset: 0 });
      render(<DataMarketPage />, { wrapper });
      expect(await screen.findByText("dataMarket.emptyPrivate")).toBeTruthy();
      expect(catalog).toHaveBeenLastCalledWith(expect.objectContaining({ scope: "private" }));
    } finally {
      window.history.replaceState(null, "", initial);
    }
  });

  test("a missed file name can be searched in private data without retyping it", async () => {
    catalog.mockResolvedValue({ assets: [], total: 0, limit: 25, offset: 0 });
    render(<DataMarketPage />, { wrapper });
    const input = nativeControl(await screen.findByLabelText("dataMarket.search"));
    fireEvent.change(input, { target: { value: "run.csv" } });
    fireEvent.click(await screen.findByText("dataMarket.findPrivateFile"));
    await vi.waitFor(() =>
      expect(catalog).toHaveBeenLastCalledWith(
        expect.objectContaining({ scope: "private", query: "run.csv", offset: 0 }),
      ),
    );
    expect(input).toHaveProperty("value", "run.csv");
    expect(screen.queryByText("dataMarket.findPrivateFile")).toBeNull();
  });

  test("a process link returns from private search to the unfiltered access catalog", async () => {
    catalog.mockResolvedValue({ assets: [], total: 0, limit: 25, offset: 0 });
    render(<DataMarketPage />, { wrapper });
    fireEvent.click(await screen.findByText("dataMarket.myPrivate"));
    const input = nativeControl(screen.getByLabelText("dataMarket.search"));
    fireEvent.change(input, { target: { value: "no matches" } });
    fireEvent(input, new CustomEvent("kq:flow-target", { detail: "g04.n2" }));
    expect(await screen.findByText("dataMarket.flowRequest")).toBeTruthy();
    expect(input).toHaveProperty("value", "");
    await vi.waitFor(() =>
      expect(catalog).toHaveBeenLastCalledWith(
        expect.objectContaining({ scope: "catalog", query: undefined, offset: 0 }),
      ),
    );
  });

  test("keeps the chosen file when switching from a duplicate name to a new version of an identified asset", async () => {
    const first = {
      id: "private-12345678",
      name: "Observation",
      visibility: "private",
      kind: "scientific-dataset",
      privateVersions: ["v1"],
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const second = { ...first, id: "private-87654321" };
    files.mockResolvedValue([]);
    catalog.mockImplementation(async ({ scope }) => ({
      assets: scope === "private" ? [first, second] : [],
      limit: 25,
      offset: 0,
      total: scope === "private" ? 2 : 0,
    }));
    uploadAssetFile.mockResolvedValue({
      id: "version-2",
      assetId: first.id,
      version: "v2",
      status: "ready",
      manifest: {},
    });
    render(<DataMarketPage />, { wrapper });
    fireEvent.change(nativeControl(await screen.findByLabelText("dataMarket.name")), {
      target: { value: first.name },
    });
    const file = new File(["1,2"], "observations.csv");
    fireEvent.change(nativeControl(screen.getByLabelText("dataMarket.privateFile")), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByText("dataMarket.privateUpload"));
    const warning = await screen.findByText("dataMarket.samePrivateName");
    expect(document.activeElement).toBe(warning);
    expect(screen.getByText(/12345678/)).toBeTruthy();
    expect(screen.getByText(/87654321/)).toBeTruthy();
    expect(createPrivateAsset).not.toHaveBeenCalled();
    expect(uploadAssetFile).not.toHaveBeenCalled();
    const add = screen.getAllByText("dataMarket.addVersion")[0];
    if (!add) throw new Error("Missing asset target");
    fireEvent.click(add);
    const version = nativeControl(screen.getByLabelText("dataMarket.version"));
    expect(version).toHaveProperty("value", "");
    fireEvent.change(version, { target: { value: "v2" } });
    first.privateVersions = ["v2", "v1"];
    fireEvent.click(screen.getByRole("button", { name: /dataMarket.addVersion.*12345678/ }));
    await vi.waitFor(() => expect(uploadAssetFile).toHaveBeenCalledWith(first.id, "v2", file));
    await screen.findByText("dataMarket.versionReady");
    const inspect = nativeControl(screen.getByLabelText("dataMarket.inspectFiles"));
    expect(inspect).toHaveProperty("value", "v2");
    fireEvent.change(inspect, { target: { value: "v1" } });
    expect(screen.queryByText("dataMarket.versionReady")).toBeNull();
    await vi.waitFor(() => expect(files).toHaveBeenLastCalledWith(first.id, "v1"));
    expect(createPrivateAsset).not.toHaveBeenCalled();
  });

  test("separates the inspected asset from the upload target until explicitly switched", async () => {
    const assets = ["12345678", "87654321"].map((id) => ({
      id,
      name: "Observations",
      kind: "scientific-dataset",
      visibility: "private",
      privateVersions: ["v1"],
      updatedAt: "2026-01-01T00:00:00Z",
    }));
    catalog.mockResolvedValue({ assets, total: 2, offset: 0, limit: 25 });
    render(<DataMarketPage />, { wrapper });
    fireEvent.click(screen.getByText("dataMarket.myPrivate"));
    fireEvent.click(await screen.findByTestId("data-asset-12345678"));
    fireEvent.click(await screen.findByText("dataMarket.addVersion"));
    fireEvent.change(nativeControl(screen.getByLabelText("dataMarket.privateFile")), {
      target: { files: [new File(["sample"], "observations-v2.csv")] },
    });
    fireEvent.change(nativeControl(screen.getByLabelText("dataMarket.version")), {
      target: { value: "v2" },
    });
    catalog.mockResolvedValue({ assets: assets.slice(1), total: 1, offset: 0, limit: 25 });
    fireEvent.change(nativeControl(screen.getByLabelText("dataMarket.search")), {
      target: { value: "87654321" },
    });
    expect(await screen.findByText("dataMarket.differentTarget")).toBeTruthy();
    fireEvent.click(screen.getByTestId("data-asset-87654321"));
    expect(await screen.findByText("dataMarket.differentTarget")).toBeTruthy();
    expect(screen.getByRole("button", { name: /dataMarket.addVersion.*12345678/ })).toBeTruthy();
    fireEvent.click(screen.getByText("dataMarket.useViewedTarget"));
    expect(screen.queryByText("dataMarket.differentTarget")).toBeNull();
    expect(screen.getByRole("button", { name: /dataMarket.addVersion.*87654321/ })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.getByText("observations-v2.csv")).toBeTruthy();
    expect(uploadAssetFile).not.toHaveBeenCalled();
  });

  test("opens the same personal asset in the private directory by its full ID", async () => {
    const asset = {
      id: "private-87654321",
      ownerKind: "user",
      ownerUserId: "me",
      visibility: "private",
      name: "Observation",
      kind: "scientific-dataset",
    };
    catalog.mockImplementation(async ({ scope }) => ({
      assets: [scope === "private" ? { ...asset, privateVersions: ["v1"] } : asset],
      total: 1,
      limit: 25,
      offset: 0,
    }));
    render(<DataMarketPage />, { wrapper });
    fireEvent.click(await screen.findByTestId("data-asset-private-87654321"));
    fireEvent.click(await screen.findByText("dataMarket.openPrivateVersions"));
    await screen.findByLabelText("dataMarket.inspectFiles");
    expect(catalog).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: "private", query: asset.id }),
    );
    expect(screen.queryByText("dataMarket.openPrivateVersions")).toBeNull();
  });

  test("can verify a private version by the file name and digest without showing a storage key", async () => {
    catalog.mockResolvedValue({
      assets: [
        {
          id: "private-a",
          name: "Observation",
          visibility: "private",
          kind: "scientific-dataset",
          privateVersions: ["newer", "v1"],
          matchingPrivateVersions: ["v1"],
          privateReadyVersions: ["v1"],
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ],
      total: 1,
      limit: 25,
      offset: 0,
    });
    files.mockResolvedValue([
      {
        id: "file-a",
        path: "observation.csv",
        sizeBytes: 23,
        checksum: "digest-1",
        objectKey: "storage-key",
      },
    ]);
    render(<DataMarketPage />, { wrapper });
    fireEvent.click(await screen.findByTestId("data-asset-private-a"));
    expect(nativeControl(await screen.findByLabelText("dataMarket.inspectFiles"))).toHaveProperty(
      "value",
      "v1",
    );
    expect(await screen.findByText(/observation.csv/)).toBeTruthy();
    expect(screen.getByText("digest-1")).toBeTruthy();
    expect(screen.queryByText("storage-key")).toBeNull();
    expect(files).toHaveBeenCalledWith("private-a", "v1");
    expect(screen.getByText("dataMarket.versionReady")).toBeTruthy();
    fireEvent.change(nativeControl(screen.getByLabelText("dataMarket.inspectFiles")), {
      target: { value: "newer" },
    });
    expect(screen.getByText("dataMarket.versionNotReady")).toBeTruthy();
    expect(screen.queryByText("dataMarket.versionReady")).toBeNull();
  });

  test("creates a private POTCAR as licensed material with its element set", async () => {
    catalog.mockResolvedValue({ assets: [], limit: 25, offset: 0, total: 0 });
    createPrivateAsset.mockResolvedValue({ id: "asset-potcar" });
    uploadAssetFile.mockResolvedValue({ id: "version-potcar" });
    render(<DataMarketPage />, { wrapper });

    fireEvent.change(nativeControl(await screen.findByLabelText("dataMarket.name")), {
      target: { value: "My POTCAR" },
    });
    fireEvent.change(nativeControl(screen.getByLabelText("dataMarket.privateKind")), {
      target: { value: "licensed-material" },
    });
    fireEvent.change(nativeControl(screen.getByLabelText("dataMarket.elements")), {
      target: { value: "Qq, Si" },
    });
    expect(await screen.findByText("dataMarket.invalidElements")).toBeTruthy();
    fireEvent.change(nativeControl(screen.getByLabelText("dataMarket.elements")), {
      target: { value: "si, O" },
    });
    fireEvent.change(nativeControl(screen.getByLabelText("dataMarket.privateFile")), {
      target: { files: [new File(["POTCAR"], "POTCAR")] },
    });
    fireEvent.click(screen.getByText("dataMarket.privateUpload"));

    await vi.waitFor(() => {
      expect(createPrivateAsset).toHaveBeenCalledWith(
        {
          name: "My POTCAR",
          kind: "licensed-material",
          accessMode: "entitlement",
          sensitivity: "restricted",
          elements: ["si", "O"],
        },
        expect.any(String),
      );
    });
  });

  test("shows owner access for an ordinary private asset without a failing request action", async () => {
    catalog.mockResolvedValue({
      assets: [
        {
          accessMode: "request",
          createdAt: "2026-08-07T00:00:00.000Z",
          id: "asset-private",
          kind: "scientific-dataset",
          lifecycle: "draft",
          name: "Private dataset",
          visibility: "private",
        },
      ],
      limit: 25,
      offset: 0,
      total: 1,
    });
    render(<DataMarketPage />, { wrapper });

    fireEvent.click(await screen.findByTestId("data-asset-asset-private"));

    expect(await screen.findByTestId("data-private-owner-access")).toBeTruthy();
    expect(screen.queryByText("dataMarket.requestAccess")).toBeNull();
  });

  test("submits a private licensed-material owner entitlement with an explicit reason", async () => {
    catalog.mockResolvedValue({
      assets: [
        {
          accessMode: "entitlement",
          createdAt: "2026-08-07T00:00:00.000Z",
          id: "asset-licensed",
          kind: "licensed-material",
          lifecycle: "draft",
          name: "Private licensed material",
          visibility: "private",
        },
      ],
      limit: 25,
      offset: 0,
      total: 1,
    });
    requestOwnerEntitlement.mockResolvedValue({
      assetId: "asset-licensed",
      id: "request-owner-1",
      status: "pending",
    });
    myAccessRequests
      .mockResolvedValueOnce({ activeUseAssetIds: [], requests: [] })
      .mockResolvedValueOnce({
        activeUseAssetIds: [],
        requests: [{ assetId: "asset-licensed", id: "request-owner-1", status: "pending" }],
      });
    render(<DataMarketPage />, { wrapper });

    fireEvent.click(await screen.findByTestId("data-asset-asset-licensed"));
    fireEvent.change(
      nativeControl(await screen.findByLabelText("dataMarket.ownerEntitlementReason")),
      {
        target: { value: "Approved research license" },
      },
    );
    fireEvent.click(screen.getByText("dataMarket.requestOwnerEntitlement"));

    await vi.waitFor(() => {
      expect(requestOwnerEntitlement).toHaveBeenCalledWith(
        "asset-licensed",
        "Approved research license",
      );
    });
    expect((await screen.findByTestId("data-access-request-status")).textContent).toContain(
      "pending",
    );
  });

  test("restores active owner entitlement state after a page reload", async () => {
    catalog.mockResolvedValue({
      assets: [
        {
          accessMode: "entitlement",
          createdAt: "2026-08-07T00:00:00.000Z",
          id: "asset-licensed",
          kind: "licensed-material",
          lifecycle: "draft",
          name: "Private licensed material",
          visibility: "private",
        },
      ],
      limit: 25,
      offset: 0,
      total: 1,
    });
    myAccessRequests.mockResolvedValue({
      activeUseAssetIds: ["asset-licensed"],
      requests: [{ assetId: "asset-licensed", id: "request-owner-1", status: "approved" }],
    });
    render(<DataMarketPage />, { wrapper });

    fireEvent.click(await screen.findByTestId("data-asset-asset-licensed"));

    expect((await screen.findByTestId("data-access-request-status")).textContent).toContain(
      "active",
    );
    expect(screen.queryByText("dataMarket.requestOwnerEntitlement")).toBeNull();
  });

  test("shows revoked owner entitlement as inactive and allows a new request", async () => {
    catalog.mockResolvedValue({
      assets: [
        {
          accessMode: "entitlement",
          createdAt: "2026-08-07T00:00:00.000Z",
          id: "asset-licensed",
          kind: "licensed-material",
          lifecycle: "draft",
          name: "Private licensed material",
          visibility: "private",
        },
      ],
      limit: 25,
      offset: 0,
      total: 1,
    });
    myAccessRequests.mockResolvedValue({
      activeUseAssetIds: [],
      requests: [{ assetId: "asset-licensed", id: "request-owner-1", status: "approved" }],
    });
    render(<DataMarketPage />, { wrapper });

    fireEvent.click(await screen.findByTestId("data-asset-asset-licensed"));

    expect((await screen.findByTestId("data-access-request-status")).textContent).toContain(
      "inactive",
    );
    expect(screen.getByText("dataMarket.requestOwnerEntitlement")).toBeTruthy();
  });

  test("keeps request actions closed while durable access state is loading", async () => {
    catalog.mockResolvedValue({
      assets: [
        {
          accessMode: "request",
          id: "asset-request",
          kind: "scientific-dataset",
          lifecycle: "published",
          name: "Request data",
          visibility: "organization",
        },
      ],
      limit: 25,
      offset: 0,
      total: 1,
    });
    myAccessRequests.mockReturnValue(new Promise(() => undefined));
    render(<DataMarketPage />, { wrapper });

    fireEvent.click(await screen.findByTestId("data-asset-asset-request"));

    expect(screen.getByTestId("data-access-state-unavailable").textContent).toBe(
      "dataMarket.accessStateLoading",
    );
    expect(screen.queryByText("dataMarket.requestAccess")).toBeNull();
  });

  test("keeps request actions closed when durable access state fails", async () => {
    catalog.mockResolvedValue({
      assets: [
        {
          accessMode: "request",
          id: "asset-request",
          kind: "scientific-dataset",
          lifecycle: "published",
          name: "Request data",
          visibility: "organization",
        },
      ],
      limit: 25,
      offset: 0,
      total: 1,
    });
    myAccessRequests.mockRejectedValue(new Error("access state unavailable"));
    render(<DataMarketPage />, { wrapper });

    fireEvent.click(await screen.findByTestId("data-asset-asset-request"));

    expect(await screen.findByText("dataMarket.accessStateUnavailable")).toBeTruthy();
    expect(screen.queryByText("dataMarket.requestAccess")).toBeNull();
    myAccessRequests.mockResolvedValue({ activeUseAssetIds: [], requests: [] });
    fireEvent.click(screen.getByText("common.retry"));
    expect(await screen.findByText("dataMarket.requestAccess")).toBeTruthy();
  });

  test.each(["rejected", "approved", "expired"])(
    "allows an ordinary request asset to be requested again after %s without active use",
    async (status) => {
      catalog.mockResolvedValue({
        assets: [
          {
            accessMode: "request",
            id: "asset-request",
            kind: "scientific-dataset",
            lifecycle: "published",
            name: "Request data",
            visibility: "organization",
          },
        ],
        limit: 25,
        offset: 0,
        total: 1,
      });
      myAccessRequests.mockResolvedValue({
        activeUseAssetIds: [],
        requests: [{ assetId: "asset-request", id: "request-1", status }],
      });
      render(<DataMarketPage />, { wrapper });

      fireEvent.click(await screen.findByTestId("data-asset-asset-request"));

      expect(await screen.findByText("dataMarket.requestAccess")).toBeTruthy();
    },
  );
});

vi.mock("../function-maps/FunctionMaps", () => ({ FunctionMaps: () => null }));
