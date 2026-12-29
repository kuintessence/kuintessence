import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { setAuth } from "../../lib/auth";
import { setLang } from "../../lib/i18n";
import { PageHeader } from "../ui/page";
import { FunctionMapRegion } from "./FunctionMapRegion";
import { MapPreferencesPanel } from "./MapPreferencesPanel";

const key = "kq.function-maps.v1:member%40example.test";
beforeEach(() => {
  localStorage.clear();
  setLang("zh");
  setAuth({ email: "member@example.test", role: "user", token: null });
});
afterEach(cleanup);
test("opening and dismissing the diagram keeps the task visible with the same input", () => {
  const legacy = JSON.stringify({ dual: { mode: "fixed", fixed: "diagram" } });
  localStorage.setItem(key, legacy);
  render(
    <>
      <PageHeader
        title="提供方"
        mapAction={
          <FunctionMapRegion page="D02" title="提供方资源" type="dependency">
            {() => <p>资源依赖</p>}
          </FunctionMapRegion>
        }
      />
      <input aria-label="筛选" defaultValue="全部" />
    </>,
  );
  const trigger = screen.getByRole("button", { name: "资源关系" });
  const field = screen.getByLabelText("筛选");
  expect(screen.getByRole("heading", { name: "提供方" }).nextElementSibling).toBe(trigger);
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.change(field, { target: { value: "已选集群" } });
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "提供方资源" });
  expect(dialog.textContent).toContain("资源依赖");
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByDisplayValue("已选集群")).toBe(field);
  expect(localStorage.getItem(key)).toBe(legacy);
});

test("central preferences are isolated by account", () => {
  const view = render(<MapPreferencesPanel />);
  fireEvent.change(screen.getByLabelText("连线效果"), { target: { value: "flow" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  view.unmount();
  setAuth({ email: "another@example.test", role: "user", token: null });
  render(<MapPreferencesPanel />);
  expect((screen.getByLabelText("连线效果") as HTMLSelectElement).value).toBe("static");
  expect(JSON.parse(localStorage.getItem(key) ?? "{}").appearance.flow).toBe(true);
});
