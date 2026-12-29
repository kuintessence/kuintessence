import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { setLang } from "../../lib/i18n";
import { describeEvent, EventsList } from "./EventsList";

const entries = Array.from({ length: 15 }, (_, i) => ({
  id: `event-${i}`,
  actor: "admin@example.test",
  action:
    i === 0
      ? "interconnect.center.create"
      : i === 1
        ? "compute-provider.update"
        : "unrecognized.action",
  target: `target-${i}`,
  diff: { after: i === 0 ? { metadata: { name: "北京中心" } } : { name: "科研提供者" } },
  createdAt: "2026-11-03T00:00:00Z",
}));
test("resource audits retain action/object meaning and configurable feed length", () => {
  setLang("zh");
  const { rerender } = render(<EventsList entries={entries} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(10);
  expect(screen.getByText("新增可用区")).toBeTruthy();
  expect(screen.getByText("北京中心")).toBeTruthy();
  expect(screen.getByText("修改算力中心")).toBeTruthy();
  expect(screen.getByText("科研提供者")).toBeTruthy();
  expect(screen.queryByText("更新了平台配置")).toBeNull();
  expect(screen.getAllByText("unrecognized.action").length).toBeGreaterThan(0);
  rerender(<EventsList entries={entries} limit={100} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(15);
});

test("legacy delete.update events remain recognizable without inventing object names", () => {
  setLang("zh");
  render(
    <EventsList
      entries={[
        {
          id: "legacy",
          actor: "admin",
          action: "interconnect.center.delete.update",
          target: "legacy-center",
          createdAt: "2026-11-03T00:00:00Z",
          diff: { after: { id: "legacy-center" } },
        },
      ]}
    />,
  );
  expect(screen.getByText("删除可用区")).toBeTruthy();
  expect(screen.getByText("legacy-center")).toBeTruthy();
});

test("execution account audits show translated actions and preserved names, including old records", () => {
  setLang("zh");
  const rows = [
    {
      id: "new",
      actor: "admin",
      action: "sandbox.execution-account.create",
      target: "account-id",
      diff: { after: { displayName: "Slurm user" } },
      createdAt: "2026-11-03T00:00:00Z",
    },
    {
      id: "legacy",
      actor: "admin",
      action: "sandbox.execution-account.allowed-queues.update",
      target: "legacy-account",
      diff: null,
      createdAt: "2026-11-03T00:00:00Z",
    },
  ];
  const { rerender } = render(<EventsList entries={rows} />);
  expect(screen.getByText("登记集群账号")).toBeTruthy();
  expect(screen.getByText("Slurm user")).toBeTruthy();
  expect(screen.getByText("修改账号队列授权")).toBeTruthy();
  expect(screen.getByText("legacy-account")).toBeTruthy();
  setLang("en");
  rerender(<EventsList entries={rows} />);
  expect(screen.getByText("Registered execution account")).toBeTruthy();
  expect(screen.getByText("Updated account queue access")).toBeTruthy();
});

test("job and account mapping events identify the target even with an opaque actor", () => {
  const target = "12098765-4321-4321-bacd-998877665544";
  for (const action of ["job.submit", "job.cancel", "sandbox.account-mapping.approved"]) {
    const event = describeEvent({ action, target, actor: "staff@example.test" });
    expect(event.subject).toContain("1209");
    expect(event.subject).not.toContain("staff");
  }
});

test("identifies both ends of a personal file move", () => {
  const event = describeEvent({
    action: "netdrive.file.move",
    actor: "member",
    target: "file-id",
    diff: { before: { path: "old/sample.txt" }, after: { path: "new/reviewed.txt" } },
  });
  expect(event.labelKey).toBe("dashboard.events.netdriveFileMoved");
  expect(event.subject).toBe("old/sample.txt → new/reviewed.txt");
});
