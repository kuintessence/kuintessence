import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { favoriteKey, useSoftwareFavorites } from "./software-favorites";

const session = vi.hoisted(() => ({ email: "one@example.test" }));
vi.mock("./auth", () => ({ getAuthState: () => session }));

afterEach(() => {
  localStorage.clear();
  session.email = "one@example.test";
});

test("synchronizes stars across both entry points without sharing accounts or organizations", () => {
  localStorage.setItem("kq_workflow_template_favorites", JSON.stringify(["unscoped"]));
  const picker = renderHook(() => useSoftwareFavorites("center"));
  const catalog = renderHook((org: string) => useSoftwareFavorites(org), {
    initialProps: "center",
  });
  const template = favoriteKey("template", "sample");
  expect(picker.result.current.favorites.size).toBe(0);
  act(() => picker.result.current.toggleFavorite(template));
  expect(catalog.result.current.favorites.has(template)).toBe(true);
  catalog.rerender("another");
  expect(catalog.result.current.favorites.has(template)).toBe(false);
  session.email = "two@example.test";
  catalog.rerender("center");
  expect(catalog.result.current.favorites.has(template)).toBe(false);
  session.email = "one@example.test";
  catalog.rerender("center");
  act(() => catalog.result.current.toggleFavorite(template));
  expect(picker.result.current.favorites.has(template)).toBe(false);
});
