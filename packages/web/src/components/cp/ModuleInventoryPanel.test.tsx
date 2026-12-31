import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test, vi } from "vitest";
import { runNativeTrial, submitNativeBuild } from "../../lib/cp-client";
import { ModuleInventoryPanel } from "./ModuleInventoryPanel";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: () => ({ status: "idle" }),
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../lib/cp-client", async (load) => ({
  ...(await load<typeof import("../../lib/cp-client")>()),
  getModuleInventory: async () => ({
    revision: 1,
    modules: [
      { name: "old" },
      { name: "constructor", external: { spec: "tool@1", prefix: "/opt/example" } },
      { name: "broken", scope: ["gcc"] },
      { name: "unscanned", scope: ["mpi"] },
    ],
  }),
  getModuleScan: async () => ({
    revision: 0,
    scopes: [["gcc"]],
    capability: "offline",
    lastAttempt: "2026-01-01T00:00:00.000Z",
    observations: [
      { scope: [], names: [], error: null },
      { scope: ["gcc"], names: [], error: "offline" },
      { scope: ["mpi"], names: ["previous"], error: null, unavailable: true },
    ],
  }),
  listNativeTrials: vi.fn(async (_id: string, profile: string, offset: number) => ({
    items: [
      {
        id: offset ? "older-trial" : "recent-trial",
        profile,
        status: "completed",
        slurm: null,
        sample: null,
      },
    ],
    more: !offset,
  })),
  listNativeHistory: async () => ({
    items: [
      {
        jobId: "historic-base",
        verified: true,
        kind: "build",
        revision: "a".repeat(64),
        queueId: "cpu",
        spec: "example@1",
      },
    ],
    queues: ["cpu"],
    more: false,
  }),
  listNativeBuilds: async () => ({
    items: [
      {
        spec: "example@1",
        queueId: "cpu",
        revision: "a".repeat(64),
        trees: ["/opt/upstream"],
        externalRoots: ["/opt/example"],
      },
    ],
    history: [{ jobId: "base-job", spec: "example@1", verified: true, samples: ["activation"] }],
  }),
  inspectModule: async () => ({ name: "constructor", hints: [] }),
  submitNativeBuild: vi.fn(),
  runNativeTrial: vi.fn(),
}));

test("recover a lost native submission response after refreshing the cluster page", async () => {
  sessionStorage.clear();
  vi.mocked(submitNativeBuild)
    .mockRejectedValueOnce(new TypeError("connection lost"))
    .mockResolvedValueOnce({ id: "original-job" });
  const mount = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ModuleInventoryPanel agentId="site" canManage />
      </QueryClientProvider>,
    );
  const first = mount();
  fireEvent.click(await screen.findByText("example@1 · cpu"));
  fireEvent.click(screen.getByText("cp.modules.approve"));
  await screen.findByText("connection lost");
  first.unmount();
  mount();
  fireEvent.click(await screen.findByText(/cp.modules.resumeSubmission/));
  await screen.findByText(/original-job/);
  const calls = vi.mocked(submitNativeBuild).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[0]?.[2]).toMatch(/^[a-f0-9-]{36}$/);
  await waitFor(() => expect(screen.queryByText(/cp.modules.resumeSubmission/)).toBeNull());
});

test("trial resumes with the original key after the response is lost", async () => {
  sessionStorage.clear();
  vi.mocked(runNativeTrial)
    .mockRejectedValueOnce(new TypeError("trial connection lost"))
    .mockResolvedValueOnce({ id: "original-trial" });
  const mount = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ModuleInventoryPanel agentId="site" canManage />
      </QueryClientProvider>,
    );
  const first = mount();
  fireEvent.click(await screen.findByRole("button", { name: /^cp\.modules\.trial ·/ }));
  await screen.findByText("trial connection lost");
  first.unmount();
  mount();
  fireEvent.click(await screen.findByText(/cp.modules.resumeSubmission/));
  await screen.findByText(/original-trial/);
  const calls = vi.mocked(runNativeTrial).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[0]).toEqual([
    "site",
    { jobId: "base-job", sample: "activation" },
    expect.stringMatching(/^[a-f0-9-]{36}$/),
  ]);
});

test("missing modules only include successfully scanned scopes", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ModuleInventoryPanel agentId="site" canManage={false} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText("cp.modules.scan"));
  fireEvent.click(await screen.findByText("cp.modules.missing"));
  expect(screen.getByText("cp.modules.scanOffline")).toBeTruthy();
  expect(screen.getByText(/cp.modules.notConfigured/)).toBeTruthy();
  expect(await screen.findByText("old", { selector: "div" })).toBeTruthy();
  expect(screen.queryByText("gcc > broken", { selector: "div" })).toBeNull();
  expect(screen.queryByText("mpi > unscanned", { selector: "div" })).toBeNull();
});
test("an older verified build can be used for an upstream check", async () => {
  sessionStorage.clear();
  vi.mocked(submitNativeBuild).mockResolvedValueOnce({ id: "upstream-verification" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ModuleInventoryPanel agentId="site" canManage />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByLabelText("cp.modules.browseHistory"));
  const row = (await screen.findByText(/historic-base/)).parentElement;
  if (!row) throw Error("Missing historic build row");
  fireEvent.click(within(row).getByRole("button", { name: "/opt/upstream" }));
  await screen.findByText(/upstream-verification/);
  expect(submitNativeBuild).toHaveBeenLastCalledWith(
    "site",
    {
      spec: "example@1",
      revision: "a".repeat(64),
      baseJobId: "historic-base",
      upstream: "/opt/upstream",
    },
    expect.any(String),
  );
});

test("browse earlier trials for the selected environment", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ModuleInventoryPanel agentId="site" canManage={false} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText("cp.modules.trialHistory"));
  await screen.findByText(/recent-trial/);
  fireEvent.click(screen.getByRole("button", { name: "cp.modules.nextPage" }));
  await screen.findByText(/older-trial/);
  expect(screen.queryByText(/recent-trial/)).toBeNull();
});

test("external verification submits the reviewed spec and prefix even for a module named constructor", async () => {
  sessionStorage.clear();
  vi.mocked(submitNativeBuild).mockResolvedValueOnce({ id: "external-job" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ModuleInventoryPanel agentId="site" canManage />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText("example@1 · cpu"));
  const select = screen.getByRole("combobox", { name: "cp.modules.verifyExternal" });
  expect(screen.queryByPlaceholderText("bin/example")).toBeNull();
  const option = within(select).getByText(/constructor/) as HTMLOptionElement;
  fireEvent.change(select, { target: { value: option.value } });
  fireEvent.change(screen.getByPlaceholderText("bin/example"), { target: { value: "bin/tool" } });
  fireEvent.click(screen.getByRole("button", { name: "cp.modules.verifyExternal" }));
  await screen.findByText(/external-job/);
  expect(submitNativeBuild).toHaveBeenLastCalledWith(
    "site",
    expect.objectContaining({
      externals: [
        {
          name: "constructor",
          probe: "bin/tool",
          external: { spec: "tool@1", prefix: "/opt/example" },
        },
      ],
    }),
    expect.any(String),
  );
});
