import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./api-client";
import { clearAuth, getAuthState } from "./auth";
import {
  __resetLocalCapabilitiesCache,
  ensureLocalSession,
  fetchLocalCapabilities,
} from "./local-mode";

afterEach(() => {
  vi.restoreAllMocks();
  __resetLocalCapabilitiesCache();
  clearAuth();
  window.__KQ_LOCAL__ = undefined;
});

describe("ensureLocalSession", () => {
  test("outside local mode it never creates a session", () => {
    expect(ensureLocalSession()).toBe(false);
    expect(getAuthState().isAuthenticated).toBe(false);
  });

  test("promotes the injected token into a persisted session", () => {
    window.__KQ_LOCAL__ = { baseUrl: "http://127.0.0.1:9999/api", token: "local-t" };
    expect(ensureLocalSession()).toBe(true);
    const auth = getAuthState();
    expect(auth.isAuthenticated).toBe(true);
    expect(auth.email).toBe("local");
    expect(auth.role).toBe("user");
  });

  test("is a no-op when local mode injects no token", () => {
    window.__KQ_LOCAL__ = { baseUrl: "http://127.0.0.1:9999/api" };
    expect(ensureLocalSession()).toBe(false);
    expect(getAuthState().isAuthenticated).toBe(false);
  });

  test("does not overwrite an existing authenticated session", () => {
    window.__KQ_LOCAL__ = { baseUrl: "http://127.0.0.1:9999/api", token: "local-t" };
    localStorage.setItem("kq_token", "existing");
    localStorage.setItem("kq_email", "server-user@test.com");
    expect(ensureLocalSession()).toBe(true);
    expect(getAuthState().email).toBe("server-user@test.com");
  });
});

test("shares a local capability request and retries after a temporary failure", async () => {
  window.__KQ_LOCAL__ = { baseUrl: "http://127.0.0.1:9999/api" };
  const capabilities = {
    jobs: true,
    submit: true,
    logs: true,
    workflows: false,
    agents: false,
    metrics: false,
    software: false,
    ssh: false,
  };
  const get = vi
    .spyOn(api, "get")
    .mockRejectedValueOnce(new Error("starting"))
    .mockResolvedValueOnce(capabilities);
  const pending = fetchLocalCapabilities();
  expect(fetchLocalCapabilities()).toBe(pending);
  expect(await pending).toBeNull();
  expect(await fetchLocalCapabilities()).toBe(capabilities);
  expect(await fetchLocalCapabilities()).toBe(capabilities);
  expect(get).toHaveBeenCalledTimes(2);
});
