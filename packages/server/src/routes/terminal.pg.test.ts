import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  agents,
  clusterExecutionAccounts,
  createPgDb,
  orgs,
  userClusterAccountMappings,
  users,
} from "@kuintessence/db";
import { AppError, ErrorCode } from "@kuintessence/shared";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import pino from "pino";
import type { AuthzCheck, AuthzService, ShadowCheckInput } from "../authz/service";
import { type AgentChannel, AgentDispatcher } from "../grpc/dispatcher";
import { createErrorHandler } from "../middleware/error-handler";
import { ShellExecRegistry } from "../services/shell-exec-registry";
import { TerminalService } from "../services/terminal-service";
import { createTerminalRoutes } from "./terminal";

const url = process.env.DATABASE_URL;
if (!url || !/^\/kuintessence_unit_[a-z0-9_]+$/.test(new URL(url).pathname))
  throw new Error("Terminal tests require an isolated unit database");
const db = createPgDb(url, { max: 3 });
const terminalUserId = crypto.randomUUID();
const providerOrgId = crypto.randomUUID();
const agentAId = "terminal-agent-a";
const agentBId = "terminal-agent-b";
const secondMappingId = crypto.randomUUID();

beforeAll(async () => {
  await db.insert(orgs).values({ id: providerOrgId, name: "Terminal provider" });
  await db.insert(users).values({ id: terminalUserId, email: "terminal@example.test" });
  for (const agentId of [agentAId, agentBId]) {
    await db.insert(agents).values({
      agentId,
      providerOrgId,
      siteName: agentId,
      schedulerType: "slurm",
      schedulerVersion: "23.11",
    });
    const accountId = crypto.randomUUID();
    await db.insert(clusterExecutionAccounts).values({
      id: accountId,
      providerOrgId,
      agentId,
      displayName: "Terminal account",
      backendType: "unix",
      username: "me",
      uid: 2101,
      gid: 2101,
    });
    await db.insert(userClusterAccountMappings).values({
      id: agentId === agentBId ? secondMappingId : crypto.randomUUID(),
      accountId,
      userId: terminalUserId,
      status: "approved",
    });
  }
});

afterAll(async () => {
  await db.delete(agents).where(eq(agents.providerOrgId, providerOrgId));
  await db.delete(users).where(eq(users.id, terminalUserId));
  await db.delete(orgs).where(eq(orgs.id, providerOrgId));
  await db.$client.end();
});
const terminal = () => new TerminalService(db, "test-terminal-cipher-key-at-least-32-chars", 7);
const silent = pino({ level: "silent" });

function makeApp(
  dispatcher: AgentDispatcher,
  shellExecRegistry: ShellExecRegistry,
  authz?: AuthzService,
  options: {
    principalEmail?: string;
    principalRole?: string | null;
    principalUserId?: string | null;
    principalOrgId?: string | null;
    principalOrgIds?: string[];
    resolveAgentProviderOrg?: (agentId: string) => Promise<string | null | undefined>;
    shellExecTimeoutMs?: number;
    userEmail?: string;
  } = {},
) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    const userEmail = options.userEmail ?? "admin@terminal.test";
    const principalEmail = options.principalEmail ?? userEmail;
    const principalRole =
      options.principalRole === undefined ? "platform_admin" : options.principalRole;
    c.set("user", {
      sub: userEmail,
      email: userEmail,
      role: "platform_admin",
    });
    c.set("principal" as never, {
      sub: userEmail,
      email: principalEmail,
      role: principalRole,
      userId: options.principalUserId === undefined ? terminalUserId : options.principalUserId,
      orgId: options.principalOrgId ?? null,
      orgIds: options.principalOrgIds ?? [],
      memberships: [],
    });
    await next();
  });
  app.onError(createErrorHandler(silent));
  app.route(
    "/api",
    createTerminalRoutes(terminal(), {
      dispatcher,
      shellExecRegistry,
      authz,
      resolveAgentProviderOrg: options.resolveAgentProviderOrg ?? (async () => providerOrgId),
      shellExecTimeoutMs: options.shellExecTimeoutMs,
    }),
  );
  return app;
}

function enforcingAuthz(handler: (check: AuthzCheck) => Promise<void> | void): AuthzService {
  return {
    mode: "enforce",
    requirePermission: handler,
    shadowCheck: async () => undefined,
  } as unknown as AuthzService;
}

function noopChannel(): AgentChannel {
  return {
    push: () => {},
    close: () => {},
  };
}

describe("terminal routes", () => {
  test("session ownership uses canonical principal user id instead of token email", async () => {
    const dispatcher = new AgentDispatcher();
    const shellExecRegistry = new ShellExecRegistry();
    const service = terminal();
    dispatcher.register(agentAId, {
      push: (message) => {
        if (message.payload.case === "shellExecRequest") {
          shellExecRegistry.resolve(message.payload.value.requestId, {
            stdout: "/scratch\n",
            stderr: "",
            exitCode: 0,
            error: "",
          });
        }
      },
      close: () => {},
    });
    const createApp = (email: string) => {
      const app = new Hono();
      app.use("*", async (c, next) => {
        c.set("user", { sub: email, email, role: "platform_admin" });
        c.set("principal" as never, {
          sub: email,
          email,
          role: "platform_admin",
          userId: terminalUserId,
          orgId: null,
          orgIds: [],
          memberships: [],
        });
        await next();
      });
      app.onError(createErrorHandler(silent));
      app.route(
        "/api",
        createTerminalRoutes(service, {
          dispatcher,
          shellExecRegistry,
          resolveAgentProviderOrg: async () => providerOrgId,
        }),
      );
      return app;
    };

    const created = await createApp("old-email@terminal.test").request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: "site-a",
        agentId: agentAId,
        remoteUser: "me",
        authMethod: "key",
      }),
    });
    expect(created.status).toBe(201);
    const session = (await created.json()) as { id: string; userId: string };
    expect(session.userId).toBe(terminalUserId);

    const exec = await createApp("new-email@terminal.test").request(
      `/api/terminal/sessions/${session.id}/exec`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: "pwd\n" }),
      },
    );

    expect(exec.status).toBe(200);
  });

  test("exec dispatches to the agent selected for the session", async () => {
    const dispatcher = new AgentDispatcher();
    const shellExecRegistry = new ShellExecRegistry();
    let agentAPushes = 0;
    let agentBPushes = 0;
    const agentA: AgentChannel = {
      push: () => {
        agentAPushes += 1;
      },
      close: () => {},
    };
    const agentB: AgentChannel = {
      push: (msg) => {
        agentBPushes += 1;
        const payload = msg.payload;
        if (payload.case === "shellExecRequest") {
          shellExecRegistry.resolve(payload.value.requestId, {
            stdout: "from selected agent\n",
            stderr: "",
            exitCode: 0,
            error: "",
          });
        }
      },
      close: () => {},
    };
    dispatcher.register(agentAId, agentA);
    dispatcher.register(agentBId, agentB);
    const app = makeApp(dispatcher, shellExecRegistry);

    const created = await app.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: "site-b",
        agentId: agentBId,
        mappingId: secondMappingId,
        remoteUser: "me",
        authMethod: "key",
      }),
    });
    expect(created.status).toBe(201);
    const session = (await created.json()) as { id: string };

    const exec = await app.request(`/api/terminal/sessions/${session.id}/exec`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: "pwd\n" }),
    });

    expect(exec.status).toBe(200);
    expect(agentAPushes).toBe(0);
    expect(agentBPushes).toBe(1);
    const body = (await exec.json()) as { output: string };
    expect(body.output).toContain("from selected agent");

    await db
      .update(userClusterAccountMappings)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(userClusterAccountMappings.id, secondMappingId));
    await expect(terminal().admitExec(terminalUserId, session.id, "pwd")).rejects.toMatchObject({
      statusCode: 403,
    });
    const expired = await app.request(`/api/terminal/sessions/${session.id}/exec`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: "pwd\n" }),
    });
    expect(expired.status).toBe(403);
    expect(agentBPushes).toBe(1);
    expect(await terminal().get(terminalUserId, session.id)).toMatchObject({
      state: "closed",
      reason: "TERMINAL_MAPPING_UNAVAILABLE",
    });
    const frames = await terminal().audit(terminalUserId, session.id);
    expect(frames.map((frame) => frame.kind)).toEqual(["stdout", "stdin", "stdout", "exit"]);
  });

  test("create rejects when SpiceDB denies agent operate", async () => {
    const calls: AuthzCheck[] = [];
    const authz = enforcingAuthz((check) => {
      calls.push(check);
      throw new AppError(ErrorCode.FORBIDDEN, "denied", 403);
    });
    const app = makeApp(new AgentDispatcher(), new ShellExecRegistry(), authz, {
      principalEmail: "bound-terminal@terminal.test",
      userEmail: "stale-token-terminal@terminal.test",
    });

    const res = await app.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: "site-a",
        agentId: agentAId,
        remoteUser: "me",
        authMethod: "key",
      }),
    });

    expect(res.status).toBe(403);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.resource).toEqual({ type: "agent", id: agentAId });
    expect(calls[0]?.permission).toBe("operate");
    expect(calls[0]?.subject.id).toBe(terminalUserId);
    expect(calls[0]?.actorEmail).toBe("bound-terminal@terminal.test");
    expect(calls[0]?.context?.source).toBe("terminal-session-create");
  });

  test("create degraded fallback does not trust JWT platform_admin without a bound role", async () => {
    const fallbackDecisions: boolean[] = [];
    const authz = {
      mode: "enforce",
      requirePermission: async (_check: AuthzCheck, isPlatformAdmin: boolean) => {
        fallbackDecisions.push(isPlatformAdmin);
      },
      shadowCheck: async () => undefined,
    } as unknown as AuthzService;
    const dispatcher = new AgentDispatcher();
    dispatcher.register(agentAId, noopChannel());
    const app = makeApp(dispatcher, new ShellExecRegistry(), authz, {
      principalRole: null,
    });

    const res = await app.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: "site-a",
        agentId: agentAId,
        remoteUser: "me",
        authMethod: "key",
      }),
    });

    expect(res.status).toBe(201);
    expect(fallbackDecisions).toEqual([false]);
  });

  test("create rejects after SpiceDB allows when the agent is offline", async () => {
    const calls: AuthzCheck[] = [];
    const authz = enforcingAuthz((check) => {
      calls.push(check);
    });
    const app = makeApp(new AgentDispatcher(), new ShellExecRegistry(), authz);

    const res = await app.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: "site-a",
        agentId: agentAId,
        remoteUser: "me",
        authMethod: "key",
      }),
    });

    expect(res.status).toBe(503);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.context?.source).toBe("terminal-session-create");
  });

  test("create fails closed in shadow mode without a canonical principal", async () => {
    const calls: ShadowCheckInput[] = [];
    const authz = {
      mode: "shadow",
      shadowCheck: async (check: ShadowCheckInput) => {
        calls.push(check);
        return check.localAllowed ?? false;
      },
      requirePermission: async () => undefined,
    } as unknown as AuthzService;
    const app = makeApp(new AgentDispatcher(), new ShellExecRegistry(), authz, {
      principalUserId: null,
    });

    const res = await app.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: "site-a",
        agentId: agentAId,
        remoteUser: "me",
        authMethod: "key",
      }),
    });

    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("exec rejects when SpiceDB denies agent operate after session creation", async () => {
    const calls: AuthzCheck[] = [];
    const authz = enforcingAuthz((check) => {
      calls.push(check);
      if (check.context?.source === "terminal-exec") {
        throw new AppError(ErrorCode.FORBIDDEN, "denied", 403);
      }
    });
    const dispatcher = new AgentDispatcher();
    dispatcher.register(agentAId, noopChannel());
    const app = makeApp(dispatcher, new ShellExecRegistry(), authz, {
      principalEmail: "bound-terminal@terminal.test",
      userEmail: "stale-token-terminal@terminal.test",
    });
    const created = await app.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: "site-a",
        agentId: agentAId,
        remoteUser: "me",
        authMethod: "key",
      }),
    });
    expect(created.status).toBe(201);
    const session = (await created.json()) as { id: string };

    const exec = await app.request(`/api/terminal/sessions/${session.id}/exec`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: "pwd\n" }),
    });

    expect(exec.status).toBe(403);
    expect(calls.map((check) => check.context?.source)).toEqual([
      "terminal-session-create",
      "terminal-exec",
    ]);
    expect(calls.map((check) => check.actorEmail)).toEqual([
      "bound-terminal@terminal.test",
      "bound-terminal@terminal.test",
    ]);
  });

  test("exec rejects after SpiceDB allows when the agent disconnected", async () => {
    const calls: AuthzCheck[] = [];
    const authz = enforcingAuthz((check) => {
      calls.push(check);
    });
    const dispatcher = new AgentDispatcher();
    const channel = noopChannel();
    dispatcher.register(agentAId, channel);
    const app = makeApp(dispatcher, new ShellExecRegistry(), authz);
    const created = await app.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: "site-a",
        agentId: agentAId,
        remoteUser: "me",
        authMethod: "key",
      }),
    });
    expect(created.status).toBe(201);
    const session = (await created.json()) as { id: string };
    dispatcher.unregister(agentAId, channel);

    const exec = await app.request(`/api/terminal/sessions/${session.id}/exec`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: "pwd\n" }),
    });

    expect(exec.status).toBe(503);
    expect(calls.map((check) => check.context?.source)).toEqual([
      "terminal-session-create",
      "terminal-exec",
    ]);
  });

  test("off mode denies an ordinary user before creating a command session", async () => {
    const dispatcher = new AgentDispatcher();
    dispatcher.register(agentAId, noopChannel());
    const app = makeApp(dispatcher, new ShellExecRegistry(), undefined, {
      principalRole: "user",
      principalOrgId: providerOrgId,
      principalOrgIds: [providerOrgId],
    });

    const res = await app.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: "site-a",
        agentId: agentAId,
        remoteUser: "me",
        authMethod: "key",
      }),
    });

    expect(res.status).toBe(404);
  });

  test("off mode allows only an administrator of the Agent provider organization", async () => {
    const dispatcher = new AgentDispatcher();
    dispatcher.register(agentAId, noopChannel());
    const matching = makeApp(dispatcher, new ShellExecRegistry(), undefined, {
      principalRole: "org_admin",
      principalOrgId: providerOrgId,
      principalOrgIds: [providerOrgId],
    });
    const other = makeApp(dispatcher, new ShellExecRegistry(), undefined, {
      principalRole: "org_admin",
      principalOrgId: "other-provider",
      principalOrgIds: ["other-provider"],
    });
    const body = JSON.stringify({
      siteId: "site-a",
      agentId: agentAId,
      remoteUser: "me",
      authMethod: "key",
    });

    const allowed = await matching.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    const denied = await other.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });

    expect(allowed.status).toBe(201);
    expect(denied.status).toBe(404);
  });

  test("shadow mode records and enforces the local provider decision", async () => {
    const calls: ShadowCheckInput[] = [];
    const authz = {
      mode: "shadow",
      shadowCheck: async (check: ShadowCheckInput) => {
        calls.push(check);
        return check.localAllowed ?? false;
      },
      requirePermission: async () => undefined,
    } as unknown as AuthzService;
    const dispatcher = new AgentDispatcher();
    dispatcher.register(agentAId, noopChannel());
    const app = makeApp(dispatcher, new ShellExecRegistry(), authz, {
      principalRole: "org_admin",
      principalOrgId: "other-provider",
      principalOrgIds: ["other-provider"],
    });

    const res = await app.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: "site-a",
        agentId: agentAId,
        remoteUser: "me",
        authMethod: "key",
      }),
    });

    expect(res.status).toBe(404);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.localAllowed).toBe(false);
  });

  test("exec timeout returns AGENT_OFFLINE instead of simulated output", async () => {
    const dispatcher = new AgentDispatcher();
    dispatcher.register(agentAId, noopChannel());
    const app = makeApp(dispatcher, new ShellExecRegistry(), undefined, {
      shellExecTimeoutMs: 5,
    });
    const created = await app.request("/api/terminal/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: "site-a",
        agentId: agentAId,
        remoteUser: "me",
        authMethod: "key",
      }),
    });
    const session = (await created.json()) as { id: string };

    const exec = await app.request(`/api/terminal/sessions/${session.id}/exec`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: "pwd\n" }),
    });
    const response = (await exec.json()) as {
      error?: { code?: string; details?: { reason?: string } };
    };

    expect(exec.status).toBe(504);
    expect(response.error?.code).toBe("AGENT_OFFLINE");
    expect(response.error?.details?.reason).toBe("TERMINAL_EXEC_TIMEOUT");
  });
});

test("another Server reads the encrypted audit, closes admission, and records an already admitted reply", async () => {
  const first = terminal(),
    second = terminal();
  const owner = terminalUserId;
  const session = await first.create(owner, {
    siteId: "site-a",
    agentId: agentAId,
    remoteUser: "me",
    authMethod: "key",
  });
  await first.admitExec(owner, session.id, "pwd");
  await second.close(owner, session.id);
  await expect(first.admitExec(owner, session.id, "date")).rejects.toMatchObject({
    statusCode: 409,
  });
  await first.recordOutput(owner, session.id, "/scratch");
  expect((await second.get(owner, session.id)).state).toBe("closed");
  expect((await second.audit(owner, session.id)).map((f) => f.kind)).toEqual([
    "stdout",
    "stdin",
    "exit",
    "stdout",
  ]);
  await expect(first.audit(crypto.randomUUID(), session.id)).rejects.toMatchObject({
    statusCode: 404,
  });
});
