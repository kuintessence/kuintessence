import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  ApiError,
  api,
  downloadAuthedFile,
  resolveSoftwareAvailability,
  submitSoftwareAsset,
  uploadFileToNetDrive,
} from "./api-client";
import { getAuthState, setAuth } from "./auth";
import { refreshAuthSession } from "./authenticated-fetch";

import { setMobileManagementPolicy } from "./mobile-management-policy";

type FetchSpy = ReturnType<typeof makeFetchSpy>;

function makeFetchSpy(body: BodyInit, init: ResponseInit) {
  return vi.fn((_url: RequestInfo | URL, _opts?: RequestInit) =>
    Promise.resolve(new Response(body, init)),
  );
}

function getInit(spy: FetchSpy, callIndex = 0): RequestInit | undefined {
  return spy.mock.calls[callIndex]?.[1];
}

function getUrl(spy: FetchSpy, callIndex = 0): string {
  const u = spy.mock.calls[callIndex]?.[0];
  return typeof u === "string" ? u : (u as URL).toString();
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  window.__KQ_LOCAL__ = undefined;
});

test("resolves a software spec on mobile while software changes still require desktop", async () => {
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
  setMobileManagementPolicy(true);
  try {
    const organizationId = "00000000-0000-4000-8000-000000000123";
    localStorage.setItem("kq_active_organization_id", organizationId);
    const result = {
      spec: "demo",
      installedAvailable: [],
      installableAvailable: [],
      blocked: [],
      explanations: [],
    };
    const spy = makeFetchSpy(JSON.stringify({ success: true, data: result }), { status: 200 });
    vi.stubGlobal("fetch", spy);
    const spec = { rawSpec: "demo", installable: true };
    await expect(resolveSoftwareAvailability(spec)).resolves.toEqual(result);
    expect(getUrl(spy)).toMatch(/\/software\/resolve-availability$/);
    expect(getInit(spy)).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      headers: { "X-KQ-Active-Organization": organizationId },
      body: JSON.stringify(spec),
    });
    await expect(submitSoftwareAsset("demo")).rejects.toMatchObject({
      code: "MOBILE_HIGH_RISK_MUTATION_BLOCKED",
    });
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    setMobileManagementPolicy(false);
  }
});

describe("api.get", () => {
  test("returns parsed JSON on 200", async () => {
    vi.stubGlobal("fetch", makeFetchSpy(JSON.stringify({ ok: true }), { status: 200 }));
    await expect(api.get<{ ok: boolean }>("/jobs")).resolves.toEqual({ ok: true });
  });

  test("attaches Authorization header when a token exists", async () => {
    localStorage.setItem("kq_token", "tok-xyz");
    const spy = makeFetchSpy(JSON.stringify({}), { status: 200 });
    vi.stubGlobal("fetch", spy);
    await api.get("/jobs");
    expect(getInit(spy)?.headers).toEqual({ Authorization: "Bearer tok-xyz" });
    expect(getInit(spy)?.credentials).toBe("same-origin");
  });

  test("attaches the active organization header to queue reads", async () => {
    localStorage.setItem("kq_active_organization_id", "00000000-0000-4000-8000-000000000123");
    const spy = makeFetchSpy(JSON.stringify({ queues: [] }), { status: 200 });
    vi.stubGlobal("fetch", spy);

    await api.get("/queues/visible");

    expect(getInit(spy)?.headers).toEqual({
      "X-KQ-Active-Organization": "00000000-0000-4000-8000-000000000123",
    });
  });

  test("throws ApiError shaped from the JSON body on a 4xx response", async () => {
    vi.stubGlobal(
      "fetch",
      makeFetchSpy(
        JSON.stringify({ error: { code: "FORBIDDEN", message: "no", details: { reason: "R" } } }),
        {
          status: 403,
        },
      ),
    );
    try {
      await api.get("/audit-log");
      throw new Error("did not throw");
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      const err = e as ApiError;
      expect(err.status).toBe(403);
      expect(err.code).toBe("FORBIDDEN");
      expect(err.message).toBe("no");
      expect(err.details).toEqual({ reason: "R" });
    }
  });

  test("falls back to HTTP_ERROR + statusText when body parse fails", async () => {
    vi.stubGlobal("fetch", makeFetchSpy("plain text", { status: 500, statusText: "Server Error" }));
    try {
      await api.get("/jobs");
      throw new Error("did not throw");
    } catch (e) {
      const err = e as ApiError;
      expect(err.status).toBe(500);
      expect(err.code).toBe("HTTP_ERROR");
      expect(err.message).toBe("Server Error");
    }
  });

  test.each([false, true])(
    "preserves cache identity when renewing the same cookie session (rotate: %s)",
    async (rotate) => {
      setAuth({ token: null, email: "user@test.com", role: "user", expiresIn: 60 });
      const before = getAuthState();
      const spy = vi.fn();
      if (rotate) spy.mockResolvedValueOnce(new Response(JSON.stringify({ authenticated: false })));
      spy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authenticated: true,
            expiresIn: 900,
            user: { email: "user@test.com", role: "user" },
          }),
        ),
      );
      vi.stubGlobal("fetch", spy);
      await expect(refreshAuthSession()).resolves.toBe(true);
      expect(getAuthState().revision).toBe(before.revision);
      expect(getAuthState().expiresAt).toBeGreaterThan(before.expiresAt ?? 0);
      expect(spy).toHaveBeenCalledTimes(rotate ? 2 : 1);
    },
  );

  test.each([
    { email: "other@test.com", role: "user" },
    { email: "user@test.com", role: "operator" },
  ])("changes cache identity when the refreshed principal changes: %j", async (user) => {
    setAuth({ email: "user@test.com", role: "user", expiresIn: 900 });
    const revision = getAuthState().revision;
    vi.stubGlobal(
      "fetch",
      makeFetchSpy(JSON.stringify({ authenticated: true, expiresIn: 900, user }), { status: 200 }),
    );
    await expect(refreshAuthSession()).resolves.toBe(true);
    expect(getAuthState().revision).not.toBe(revision);
  });

  test("refreshes a cookie session once and retries the request after 401", async () => {
    localStorage.setItem("kq_token", "expired-access-token");
    const spy = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "expired" }), { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ authenticated: false }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authenticated: true,
            expiresIn: 900,
            user: { email: "user@test.com", role: "user" },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ jobs: [] }), { status: 200 }));
    vi.stubGlobal("fetch", spy);

    await expect(api.get<{ jobs: unknown[] }>("/jobs")).resolves.toEqual({ jobs: [] });
    expect(getUrl(spy, 1)).toBe("/platform/api/auth/session");
    expect(getUrl(spy, 2)).toBe("/platform/api/auth/session/refresh");
    expect(getUrl(spy, 3)).toBe("/platform/api/jobs");
    expect(getInit(spy, 3)?.headers).toEqual({});
    expect(localStorage.getItem("kq_token")).toBeNull();
    expect(localStorage.getItem("kq_role")).toBe("user");
  });
});

describe("api.post", () => {
  test("sends JSON content-type + body", async () => {
    const spy = makeFetchSpy(JSON.stringify({ id: "x" }), { status: 201 });
    vi.stubGlobal("fetch", spy);
    await api.post("/jobs", { name: "n" });
    const init = getInit(spy);
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("same-origin");
    expect((init?.headers as Record<string, string>)?.["Content-Type"]).toBe("application/json");
    expect(init?.body).toBe(JSON.stringify({ name: "n" }));
  });

  test("body is undefined when no payload is given", async () => {
    const spy = makeFetchSpy(JSON.stringify({}), { status: 200 });
    vi.stubGlobal("fetch", spy);
    await api.post("/jobs/abc/cancel");
    expect(getInit(spy)?.body).toBeUndefined();
  });
});

describe("api.delete", () => {
  test("sends DELETE", async () => {
    const spy = makeFetchSpy(JSON.stringify({ ok: true }), { status: 200 });
    vi.stubGlobal("fetch", spy);
    await api.delete("/agents/abc");
    expect(getInit(spy)?.method).toBe("DELETE");
    expect(getInit(spy)?.credentials).toBe("same-origin");
  });
});

describe("downloadAuthedFile", () => {
  test("throws ApiError shaped from the JSON body on a failed file response", async () => {
    vi.stubGlobal(
      "fetch",
      makeFetchSpy(
        JSON.stringify({
          error: {
            code: "EXPORT_FORMAT_NOT_SUPPORTED",
            message: "Parquet export is not enabled",
            details: { reason: "EXPORT_FORMAT_NOT_SUPPORTED" },
          },
        }),
        { status: 422 },
      ),
    );

    try {
      await downloadAuthedFile("/metering/export?format=parquet", "metering.parquet");
      throw new Error("did not throw");
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      const err = e as ApiError;
      expect(err.status).toBe(422);
      expect(err.code).toBe("EXPORT_FORMAT_NOT_SUPPORTED");
      expect(err.message).toBe("Parquet export is not enabled");
      expect(err.details).toEqual({ reason: "EXPORT_FORMAT_NOT_SUPPORTED" });
    }
  });
});

describe("uploadFileToNetDrive", () => {
  test("preserves the same Unicode path through upload and commit", async () => {
    const committed = {
      id: "3f2504e0-4f89-41d3-9a0c-0305e82c3399",
      path: "workflows/drafts/draft-1/苹果硬件资料/实验甲 (1).gro",
      size: 3,
      sha256: "a".repeat(64),
      contentType: "text/plain",
      storageKey: "owner/workflows/drafts/draft-1/苹果硬件资料/实验甲 (1).gro",
      mtime: "2026-07-15T00:00:00.000Z",
      createdAt: "2026-07-15T00:00:00.000Z",
    };
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              uploadUrl: "https://storage.example/upload",
              storageKey: committed.storageKey,
              commitToken: "token",
              expiresAt: "2026-07-15T01:00:00.000Z",
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200, headers: { etag: "etag" } }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: committed }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchSpy);

    await uploadFileToNetDrive(
      new File(["gro"], "实验甲 (1).gro", { type: "text/plain" }),
      "workflows/drafts/draft-1/苹果硬件资料",
    );

    expect(fetchSpy.mock.calls[0]?.[0]).toMatch(/\/netdrive\/upload-preflight$/);
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toEqual({
      path: committed.path,
      size: committed.size,
    });
    const mintBody = JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body)) as { path: string };
    const commitBody = JSON.parse(String(fetchSpy.mock.calls[3]?.[1]?.body)) as { path: string };
    expect(mintBody.path).toBe(committed.path);
    expect(commitBody.path).toBe(committed.path);
  });
});

describe("local mode (window.__KQ_LOCAL__)", () => {
  test("targets the injected base URL + token", async () => {
    window.__KQ_LOCAL__ = { baseUrl: "http://127.0.0.1:8799/api", token: "t" };
    const spy = makeFetchSpy(JSON.stringify({}), { status: 200 });
    vi.stubGlobal("fetch", spy);

    await api.get("/jobs");

    expect(getUrl(spy)).toBe("http://127.0.0.1:8799/api/jobs");
    expect(getInit(spy)?.headers).toEqual({ Authorization: "Bearer t" });
  });

  test("injected token takes precedence over localStorage", async () => {
    localStorage.setItem("kq_token", "stale-local-storage-token");
    window.__KQ_LOCAL__ = { baseUrl: "http://127.0.0.1:8799/api", token: "injected" };
    const spy = makeFetchSpy(JSON.stringify({}), { status: 200 });
    vi.stubGlobal("fetch", spy);

    await api.get("/jobs");

    expect(getInit(spy)?.headers).toEqual({ Authorization: "Bearer injected" });
  });

  test("uses the platform API prefix and localStorage token outside local mode", async () => {
    window.__KQ_LOCAL__ = undefined;
    localStorage.setItem("kq_token", "tok-xyz");
    const spy = makeFetchSpy(JSON.stringify({}), { status: 200 });
    vi.stubGlobal("fetch", spy);

    await api.get("/jobs");

    expect(getUrl(spy)).toBe("/platform/api/jobs");
    expect(getInit(spy)?.headers).toEqual({ Authorization: "Bearer tok-xyz" });
  });
});

describe("organization-bound requests", () => {
  const organizationId = "00000000-0000-4000-8000-000000000123";
  function scope() {
    setAuth({ token: null, email: "signer@example.test", role: "user", expiresIn: 60 });
    localStorage.setItem("kq_active_organization_id", organizationId);
    return { organizationId, authRevision: getAuthState().revision };
  }

  test.each(["post", "patch"] as const)(
    "rejects a stale organization before sending a %s write",
    async (method) => {
      const bound = scope();
      const spy = makeFetchSpy("{}", { status: 200 });
      vi.stubGlobal("fetch", spy);
      localStorage.setItem("kq_active_organization_id", "another-org");
      await expect(api[method]("/federation/agreements/approve", {}, bound)).rejects.toMatchObject({
        code: "ORGANIZATION_CONTEXT_CHANGED",
      });
      expect(spy).not.toHaveBeenCalled();
    },
  );

  test("rejects a stale login before sending a read", async () => {
    const bound = scope();
    const spy = makeFetchSpy("{}", { status: 200 });
    vi.stubGlobal("fetch", spy);
    setAuth({ token: null, email: "other@example.test", role: "user" });
    await expect(api.get("/federation/agreements", bound)).rejects.toMatchObject({
      code: "ORGANIZATION_CONTEXT_CHANGED",
    });
    expect(spy).not.toHaveBeenCalled();
  });

  test.each(["organization", "login", "unchanged"])(
    "checks %s scope again after 401 refresh",
    async (change) => {
      const bound = scope();
      const spy = vi
        .fn()
        .mockResolvedValueOnce(new Response("{}", { status: 401 }))
        .mockImplementationOnce(async () => {
          if (change === "organization")
            localStorage.setItem("kq_active_organization_id", "other-org");
          return new Response(
            JSON.stringify({
              authenticated: true,
              expiresIn: 900,
              user: {
                email: change === "login" ? "other@example.test" : "signer@example.test",
                role: "user",
              },
            }),
          );
        })
        .mockResolvedValueOnce(new Response('{"success":true}'));
      vi.stubGlobal("fetch", spy);
      const result = api.post("/federation/agreements/approve", { terms: "reviewed" }, bound);
      if (change === "unchanged") {
        await expect(result).resolves.toEqual({ success: true });
        expect(spy).toHaveBeenCalledTimes(3);
        expect(spy.mock.calls[2]?.[1]).toMatchObject({
          headers: { "X-KQ-Active-Organization": organizationId },
          body: '{"terms":"reviewed"}',
        });
      } else {
        await expect(result).rejects.toMatchObject({ code: "ORGANIZATION_CONTEXT_CHANGED" });
        expect(spy).toHaveBeenCalledTimes(2);
      }
    },
  );
});
