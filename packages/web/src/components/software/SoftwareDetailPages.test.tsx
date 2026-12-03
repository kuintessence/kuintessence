import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ThemeProvider } from "../ThemeProvider";
import {
  SoftwareSpackDetailPage,
  SoftwareUsecaseDetailPage,
  SoftwareWorkflowTemplateDetailPage,
} from "./SoftwareDetailPages";

const softwareClient = vi.hoisted(() => ({
  getWorkflowTemplate: vi.fn(),
  getUsecasePackage: vi.fn(),
  listSpackCatalog: vi.fn(),
  listUsecasePackages: vi.fn(),
  listWorkflowTemplates: vi.fn(),
  stashPendingTemplate: vi.fn(),
}));

vi.mock("../../lib/software-client", () => softwareClient);
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const apiClient = vi.hoisted(() => ({
  resolveSoftwareAvailability: vi.fn(),
}));

vi.mock("../../lib/api-client", () => apiClient);

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  Link: ({
    children,
    hash,
    params,
    to,
    ...props
  }: {
    children: ReactNode;
    hash?: string;
    params?: Record<string, string>;
    to: string;
    [key: string]: unknown;
  }) => (
    <a
      href={`${Object.entries(params ?? {}).reduce(
        (path, [key, value]) => path.replace(`$${key}`, value),
        to,
      )}${hash ? `#${hash}` : ""}`}
      {...props}
    >
      {children}
    </a>
  ),
}));

vi.mock("@xyflow/react", () => ({
  Background: () => null,
  Controls: () => null,
  Handle: () => null,
  MarkerType: { ArrowClosed: "arrowclosed" },
  Position: { Left: "left", Right: "right" },
  ReactFlow: ({
    children,
    nodes,
  }: {
    children?: ReactNode;
    nodes?: Array<{ data?: { label?: string } }>;
  }) => (
    <div data-testid="mock-react-flow">
      {nodes?.map((node) => (
        <span key={node.data?.label}>{node.data?.label}</span>
      ))}
      {children}
    </div>
  ),
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({
    t: (key: string) => {
      const labels: Record<string, string> = {
        "common.error": "Error",
        "common.loading": "Loading",
        "software.detail.basicInfo": "Basic information",
        "software.detail.createdAt": "Created at",
        "software.detail.dependencies": "Dependencies",
        "software.detail.environments": "Environment variables",
        "software.detail.fileInputs": "File inputs",
        "software.detail.fileOutputs": "File outputs",
        "software.detail.files": "Files",
        "software.detail.inputSlots": "Input slots",
        "software.detail.inputsOutputs": "Inputs and outputs",
        "software.detail.metadata": "Metadata",
        "software.detail.moduleCapabilities": "Module capabilities",
        "software.detail.none": "None",
        "software.detail.arguments": "Arguments",
        "software.detail.copySpec": "Copy spec",
        "software.detail.edges": "Edges",
        "software.detail.homepage": "Open homepage",
        "software.detail.installSpec": "Install spec",
        "software.detail.invalid": "Invalid",
        "software.detail.invalidWorkflow": "Invalid workflow",
        "software.detail.nodes": "Nodes",
        "software.detail.nodeTypes": "Node types",
        "software.detail.openBoundPackage": "Open bound package",
        "software.detail.packageIdentity": "Package identity",
        "software.detail.renderedGraph": "Rendered graph",
        "software.detail.runtime": "Runtime",
        "software.detail.valid": "Valid",
        "software.detail.validation": "Validation",
        "software.detail.validWorkflow": "Valid workflow",
        "software.detail.versions": "Versions",
        "software.detail.yamlSource": "YAML source",
        "software.manage.backToSoftware": "Back",
        "software.manage.boundSoftware": "Bound software",
        "software.manage.catalogPackageSource": "Source",
        "software.manage.commandFile": "commandFile",
        "software.manage.compiler": "Compiler",
        "software.manage.module": "Module",
        "software.manage.ownerOrg": "Owner org",
        "software.manage.packageName": "Package name",
        "software.manage.softwareVersion": "Software version",
        "software.manage.tags": "Tags",
        "software.manage.variantRef": "Variant ref",
        "software.manage.variants": "Variants",
        "software.manage.version": "Version",
      };
      return labels[key] ?? key;
    },
  }),
}));

function wrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <ThemeProvider>{children}</ThemeProvider>
    </QueryClientProvider>
  );
}

const yaml = [
  "name: hello",
  "parameters: []",
  "spec:",
  "  nodeDrafts:",
  "    - type: SoftwareUsecaseComputing",
  "      id: a",
  "      name: Mesh",
  '      usecaseVersionId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301"',
  '      softwareVersionId: "7c9e6679-7425-40de-944b-e07fc1f90ae7"',
  "      inputSlots:",
  "        - type: Text",
  "          descriptor: script",
  "          from:",
  "            expr: \"'echo hi'\"",
  "    - type: NoAction",
  "      id: b",
  "      name: Done",
  "  nodeRelations:",
  "    - fromId: a",
  "      toId: b",
  "      slotRelations: []",
  "",
].join("\n");

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  apiClient.resolveSoftwareAvailability.mockResolvedValue({
    blocked: [],
    installableAvailable: [],
    installedAvailable: [],
  });
  softwareClient.getWorkflowTemplate.mockResolvedValue({
    id: "tpl-1",
    name: "Docker hello",
    version: "0.1.0",
    description: "workflow template",
    yamlContent: yaml,
    tags: ["demo"],
    createdAt: "2026-06-11T00:00:00.000Z",
  });
  softwareClient.getUsecasePackage.mockResolvedValue({
    id: "uc-1",
    name: "OpenFOAM solve",
    version: "0.1.0",
    description: null,
    createdAt: "2026-06-11T00:00:00.000Z",
    spec: {
      usecase: {
        commandFile: "simpleFoam",
        inputSlots: [
          {
            kind: "Text",
            descriptor: "caseDir",
            refMaterials: [{ kind: "ArgRef", descriptor: "caseDir", sort: 0 }],
          },
        ],
      },
      software: {
        kind: "Spack",
        name: "openfoam@2312%gcc@13.2.0",
        version: "2312",
        compiler: "gcc@13.2.0",
        moduleName: "openfoam/2312",
        variantRef: "catalog:upstream:openfoam",
        argumentList: ["+mpi"],
      },
      arguments: [{ descriptor: "caseDir", valueFormat: "--case {}" }],
      environments: [{ descriptor: "omp", key: "OMP_NUM_THREADS", valueFormat: "8" }],
      filesomeInputs: [],
      filesomeOutputs: [{ descriptor: "log", fileKind: { kind: "Normal", name: "log.txt" } }],
      valueOutputs: [],
    },
  });
  softwareClient.listSpackCatalog.mockResolvedValue({
    source: "spack",
    sourceRepository: "spack/spack-packages",
    sourceRef: "develop",
    generatedAt: "2026-06-11",
    packageCount: 1,
    upstreamCount: 1,
    customCount: 0,
    totalCount: 1,
    page: 1,
    pageSize: 100,
    totalPages: 1,
    hasNext: false,
    hasPrevious: false,
    packages: [
      {
        name: "openfoam",
        source: "upstream",
        tags: ["cfd"],
        metadata: {
          name: "openfoam",
          homepage: "https://openfoam.org",
          licenses: ["GPL-3.0-only"],
          maintainers: ["spack"],
          versions: ["2312"],
          variants: [{ name: "mpi", default: "True", description: "MPI", values: [] }],
          dependencies: ["mpi", "elpa+openmp"],
          provides: ["cfd-solver"],
          conflicts: ["platform=darwin"],
        },
      },
    ],
  });
});

describe("Software detail pages", () => {
  test("renders workflow metadata and a read-only graph", async () => {
    render(<SoftwareWorkflowTemplateDetailPage templateId="tpl-1" />, { wrapper: wrapper() });

    expect(await screen.findByText("Docker hello")).toBeDefined();
    expect(screen.getByTestId("mock-react-flow").textContent).toContain("Mesh");
    expect(screen.getByText("demo")).toBeDefined();
    const list = screen.getByText("software.detail.nodeList").closest("details");
    expect(list?.textContent).toContain("b, NoAction");
    fireEvent.click(screen.getByTestId("software-use-tpl-1"));
    expect(softwareClient.stashPendingTemplate).toHaveBeenCalledWith({
      yaml,
      source: "Docker hello",
    });
    expect(navigate).toHaveBeenCalledWith({ to: "/workflows/new" });
    expect(screen.getByText("Valid workflow")).toBeDefined();
    expect(screen.getByText("Nodes")).toBeDefined();
    expect(screen.getByText("Edges")).toBeDefined();
    expect(screen.getByRole("link", { name: "Back" }).getAttribute("href")).toBe(
      "/software#workflow-templates",
    );
  });

  test.each([
    [yaml.replace("id: a", "id: invalid-slug"), "spec.nodeDrafts.0.id"],
    [`${yaml}advanced: {skipStaticValidation: true}`, "cannot skip static validation"],
  ])(
    "shows a rejected template's diagnostic and prevents loading it",
    async (yamlContent, diagnostic) => {
      softwareClient.getWorkflowTemplate.mockResolvedValueOnce({
        id: "invalid",
        name: "Calibration",
        version: "1",
        tags: [],
        yamlContent,
        createdAt: "2026-06-11",
      });
      render(<SoftwareWorkflowTemplateDetailPage templateId="invalid" />, { wrapper: wrapper() });
      expect((await screen.findByRole("alert")).textContent).toContain(diagnostic);
      expect(screen.queryByText("Nodes")).toBeNull();
      expect(screen.queryByTestId("mock-react-flow")).toBeNull();
      const button = screen.getByTestId("software-use-invalid") as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
      expect(softwareClient.stashPendingTemplate).not.toHaveBeenCalled();
    },
  );

  test("renders workflow template query errors instead of not found", async () => {
    softwareClient.getWorkflowTemplate.mockRejectedValueOnce(new Error("templates forbidden"));

    render(<SoftwareWorkflowTemplateDetailPage templateId="tpl-1" />, { wrapper: wrapper() });

    expect((await screen.findByTestId("software-detail-error")).textContent).toContain(
      "software.unreachable",
    );
    expect(screen.getByTestId("software-detail-error").textContent).not.toContain(
      "templates forbidden",
    );
    expect(screen.queryByText("software.detail.notFound")).toBeNull();
  });

  test("renders usecase slots and Spack runtime", async () => {
    render(<SoftwareUsecaseDetailPage usecaseId="uc-1" />, { wrapper: wrapper() });

    expect(await screen.findByText("OpenFOAM solve")).toBeDefined();
    expect(screen.getByText("simpleFoam")).toBeDefined();
    expect(screen.getByText("gcc@13.2.0")).toBeDefined();
    expect(screen.getByText("openfoam/2312")).toBeDefined();
    expect(screen.getAllByText("caseDir").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: /Open bound package/i }).getAttribute("href")).toBe(
      "/software/spack/upstream/openfoam",
    );
    expect(screen.getAllByText("Arguments").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Back" }).getAttribute("href")).toBe(
      "/software#usecases",
    );
  });

  test("renders usecase query errors instead of not found", async () => {
    softwareClient.getUsecasePackage.mockRejectedValueOnce(new Error("usecases forbidden"));

    render(<SoftwareUsecaseDetailPage usecaseId="uc-1" />, { wrapper: wrapper() });

    expect((await screen.findByTestId("software-detail-error")).textContent).toContain(
      "software.unreachable",
    );
    expect(screen.getByTestId("software-detail-error").textContent).not.toContain(
      "usecases forbidden",
    );
    expect(screen.queryByText("software.detail.notFound")).toBeNull();
  });

  test("renders Spack metadata, versions, capabilities, and dependencies", async () => {
    render(<SoftwareSpackDetailPage name="openfoam" source="upstream" />, { wrapper: wrapper() });

    expect((await screen.findAllByText("openfoam")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("openfoam@2312").length).toBeGreaterThan(0);
    expect(screen.getByText("Copy spec")).toBeDefined();
    expect(screen.getByRole("link", { name: /Open homepage/i }).getAttribute("href")).toBe(
      "https://openfoam.org",
    );
    expect(screen.getByText("GPL-3.0-only")).toBeDefined();
    expect(screen.getByText("2312")).toBeDefined();
    expect(screen.getByText("cfd-solver")).toBeDefined();
    expect(screen.getAllByText("mpi").length).toBeGreaterThan(0);
    expect(screen.getByText("elpa+openmp").closest("a")?.getAttribute("href")).toBe(
      "/software/spack/upstream/elpa",
    );
    expect(screen.getByRole("link", { name: "Back" }).getAttribute("href")).toBe("/software#spack");
  });

  test("shows counts only after resolving availability and supports retry and all nodes", async () => {
    let fail!: (error: Error) => void;
    const nodes = Array.from({ length: 8 }, (_, i) => ({
      siteName: "West campus",
      agentId: `agent-${i}`,
      reasons: [],
    }));
    apiClient.resolveSoftwareAvailability
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            fail = reject;
          }),
      )
      .mockResolvedValueOnce({
        installedAvailable: nodes,
        installableAvailable: [],
        blocked: [
          {
            siteName: "East campus",
            agentId: "blocked",
            reasons: [
              "agent control channel is offline",
              "principal lacks install permission",
              "blocked by provider deny list",
            ],
          },
        ],
      });
    render(<SoftwareSpackDetailPage name="openfoam" source="upstream" />, { wrapper: wrapper() });
    expect((await screen.findByRole("status")).textContent).toBe("Loading");
    expect(screen.queryByText("software.detail.installedAvailable")).toBeNull();
    await act(() => fail(new Error("backend diagnostic")));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "software.detail.availabilityFailed",
    );
    expect(screen.queryByText("software.detail.installedAvailable")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    await screen.findByText("agent-5");
    expect(screen.queryByText("agent-7")).toBeNull();
    expect(screen.getByText("software.availabilityReason.providerDenyList")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "software.detail.moreNodes" }));
    expect(screen.getByText("agent-7")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "software.detail.fewerNodes" }));
    expect(screen.queryByText("agent-7")).toBeNull();
    expect(apiClient.resolveSoftwareAvailability).toHaveBeenCalledTimes(2);
  });

  test("exposes older recipe versions and can collapse the list again", async () => {
    const versions = Array.from({ length: 15 }, (_, i) => `release-${i}`);
    softwareClient.listSpackCatalog.mockResolvedValueOnce({
      packages: [
        {
          name: "demo",
          source: "official",
          tags: [],
          metadata: {
            name: "demo",
            versions,
            variants: [],
            licenses: [],
            maintainers: [],
            dependencies: [],
            provides: [],
            conflicts: [],
          },
        },
      ],
    });
    render(<SoftwareSpackDetailPage name="demo" source="official" />, { wrapper: wrapper() });
    const expand = await screen.findByRole("button", { name: "software.detail.moreVersions" });
    expect(screen.queryByText("release-14")).toBeNull();
    fireEvent.click(expand);
    expect(screen.getByText("release-14")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "software.detail.fewerVersions" }));
    expect(screen.queryByText("release-14")).toBeNull();
  });

  test("uses the signed imported spec instead of deriving one from the display name", async () => {
    const defaultSpec = "hello@2.12.1+example target=x86_64";
    softwareClient.listSpackCatalog.mockResolvedValueOnce({
      packages: [
        {
          name: "Imported Hello",
          source: "official",
          tags: [],
          defaultSpec,
        },
      ],
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<SoftwareSpackDetailPage name="Imported Hello" source="official" />, {
      wrapper: wrapper(),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Copy spec" }));
    expect(writeText).toHaveBeenCalledWith(defaultSpec);
    expect(screen.queryByText("Versions")).toBeNull();
    expect(apiClient.resolveSoftwareAvailability).toHaveBeenCalledWith({
      rawSpec: defaultSpec,
      installable: true,
    });
  });

  test("shows copied only after the clipboard write completes", async () => {
    let finishCopy: (() => void) | undefined;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishCopy = resolve;
        }),
    );
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<SoftwareSpackDetailPage name="openfoam" source="upstream" />, { wrapper: wrapper() });
    fireEvent.click(await screen.findByRole("button", { name: "Copy spec" }));
    expect(writeText).toHaveBeenCalledWith("openfoam@2312");
    expect(screen.queryByRole("button", { name: "software.detail.copied" })).toBeNull();
    await act(async () => {
      finishCopy?.();
    });
    expect(screen.getByRole("button", { name: "software.detail.copied" })).toBeDefined();
    expect(toast.error).not.toHaveBeenCalled();
  });

  test.each(["denied", "unavailable"])(
    "reports %s clipboard access and permits retry",
    async (access) => {
      vi.stubGlobal("navigator", {
        clipboard:
          access === "denied"
            ? { writeText: vi.fn().mockRejectedValue(new Error("Denied")) }
            : undefined,
      });
      render(<SoftwareSpackDetailPage name="openfoam" source="upstream" />, { wrapper: wrapper() });
      fireEvent.click(await screen.findByRole("button", { name: "Copy spec" }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("software.detail.copyFailed"));
      expect(screen.queryByRole("button", { name: "software.detail.copied" })).toBeNull();
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      fireEvent.click(screen.getByRole("button", { name: "Copy spec" }));
      await screen.findByRole("button", { name: "software.detail.copied" });
      expect(writeText).toHaveBeenCalledWith("openfoam@2312");
    },
  );

  test("renders Spack catalog query errors instead of not found", async () => {
    softwareClient.listSpackCatalog.mockRejectedValueOnce(new Error("catalog forbidden"));

    render(<SoftwareSpackDetailPage name="openfoam" source="upstream" />, { wrapper: wrapper() });

    expect((await screen.findByTestId("software-detail-error")).textContent).toContain(
      "software.unreachable",
    );
    expect(screen.getByTestId("software-detail-error").textContent).not.toContain(
      "catalog forbidden",
    );
    expect(screen.queryByText("software.detail.notFound")).toBeNull();
  });
});
