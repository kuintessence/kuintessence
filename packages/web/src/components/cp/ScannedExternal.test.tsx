import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { saveModuleInventory } from "../../lib/cp-client";
import { ScannedExternal } from "./ScannedExternal";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("../../lib/cp-client", () => ({
  inspectModule: async () => ({
    name: "example/1",
    hints: [{ prefix: "/site/example", evidence: "EXAMPLE_ROOT", probes: ["bin/example"] }],
  }),
  listNativeBuilds: async () => ({ items: [], history: [] }),
  saveModuleInventory: vi.fn().mockResolvedValue({ revision: 8, modules: [] }),
}));
test("confirm a discovered external against the current inventory revision and preserve other entries", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ScannedExternal
        scope={["provider", "site"]}
        agentId="site"
        modules={[{ name: "example/1" }]}
        inventory={{ revision: 7, modules: [{ name: "other/1" }, { name: "example/1" }] }}
      />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "example/1" } });
  await screen.findByText("/site/example · EXAMPLE_ROOT");
  expect(saveModuleInventory).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "cp.modules.save" }));
  await waitFor(() =>
    expect(saveModuleInventory).toHaveBeenCalledWith("site", {
      revision: 7,
      modules: [
        { name: "other/1" },
        { name: "example/1", external: { spec: "example@1", prefix: "/site/example" } },
      ],
    }),
  );
});

test("batch confirmation preserves separate scopes and excludes ambiguous same-scope specs", async () => {
  vi.mocked(saveModuleInventory).mockClear();
  const modules = [
    { name: "x/1", scope: ["gcc/1"] },
    { name: "x/1", scope: ["intel/1"] },
    { name: "y/2_gcc" },
    { name: "y/2_intel" },
  ];
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ScannedExternal
        agentId="site"
        scope={["batch"]}
        modules={modules}
        inventory={{ revision: 2, modules }}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByText("cp.modules.bulk"));
  fireEvent.click(screen.getByRole("button", { name: "cp.modules.previewBatch" }));
  await screen.findAllByRole("checkbox");
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  expect(saveModuleInventory).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "cp.modules.confirmBatch" }));
  await waitFor(() =>
    expect(saveModuleInventory).toHaveBeenCalledWith("site", {
      revision: 2,
      modules: modules.map((m) =>
        m.scope ? { ...m, external: { spec: "x@1", prefix: "/site/example" } } : m,
      ),
    }),
  );
});
