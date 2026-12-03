import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runSqliteMigrations, softwareExecutions } from "@kuintessence/db";
import {
  SoftwareOperationAction as Action,
  SoftwareOperationStatus as Status,
} from "@kuintessence/proto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import {
  executionIdentity,
  INTERRUPTED,
  installWorkerExecution,
  RECOVERY_REQUIRED,
  softwareExecution,
} from "../spack/execution-identity";
import { SpackInstallStore } from "../spack/install-store";
import { JobRevocationTombstones } from "./job-cleanup-intents";
import { SoftwareOperationIntentConflict, SoftwareOperations } from "./software-operations";

let base: string;

let sqlite: Database;

let ledger: SoftwareOperations;

const input = () => ({ operationId: randomUUID(), action: Action.INSTALL, spec: "fixture@1" });

const results = async () => {
  const values = [];
  for await (const result of ledger.results()) values.push(result);
  return values;
};

beforeEach(async () => {
  base = await mkdtemp("/tmp/kq-operation-recovery-");
  sqlite = new Database(join(base, "agent.db"));
  runSqliteMigrations(sqlite);
  ledger = new SoftwareOperations(drizzle(sqlite));
});

afterEach(async () => {
  sqlite.close();
  await rm(base, { recursive: true, force: true });
});

test("receipt is durable before execution and duplicate receipt never runs again", async () => {
  const request = input();
  expect(await ledger.receive(request)).toBeDefined();
  expect(await ledger.receive(request)).toBeUndefined();
  sqlite.close();
  sqlite = new Database(join(base, "agent.db"));
  ledger = new SoftwareOperations(drizzle(sqlite));
  expect(await ledger.receive(request)).toBeUndefined();
  await ledger.recover();
  expect(await results()).toEqual([]); // Reconnecting a live owner is not a restart.
});

test("namespace fallback receipts survive reconnect and remain pending across unknown instances", async () => {
  const namespace = spyOn(fs, "readlink").mockResolvedValue("pid:[9999999999]");
  try {
    const request = input();
    const identity = await ledger.receive(request);
    expect(identity).toMatchObject({ host: null, boot: null, start: null });
    await ledger.start(request.operationId);
    await ledger.recover();
    expect(await results()).toEqual([]);
    expect(await ledger.receive(request)).toBeUndefined();
    await drizzle(sqlite)
      .update(softwareExecutions)
      .set({ identity: { ...identity, instance: randomUUID() } })
      .where(eq(softwareExecutions.operationId, request.operationId));
    await ledger.recover();
    expect(await results()).toEqual([]);
    const fresh = input();
    expect(await ledger.receive(fresh)).toBeDefined();
    await ledger.finish({ ...fresh, status: Status.SUCCEEDED });
    await ledger.recover();
    expect(await results()).toMatchObject([{ ...fresh, status: Status.SUCCEEDED }]);
  } finally {
    namespace.mockRestore();
  }
});

test("online saved success survives queue loss, reopen, replay and a late failure", async () => {
  const request = input();
  await ledger.receive(request);
  const success = { ...request, status: Status.SUCCEEDED, stdout: "verified", exitCode: 0 };
  await ledger.finish(success);
  sqlite.close();
  sqlite = new Database(join(base, "agent.db"));
  ledger = new SoftwareOperations(drizzle(sqlite));
  expect(await ledger.finish({ ...request, status: Status.FAILED, error: INTERRUPTED })).toEqual(
    success,
  );
  await ledger.recover();
  expect(await results()).toEqual([success]);
  expect(await results()).toEqual([success]);
});

test.each([false, true])(
  "stopped receipt without store: started=%s is explicit and idempotent",
  async (started) => {
    const request = input();
    await ledger.receive(request);
    const db = drizzle(sqlite);
    await db
      .update(softwareExecutions)
      .set({ started, identity: { ...(await executionIdentity()), start: "0" } })
      .where(eq(softwareExecutions.operationId, request.operationId));
    await ledger.recover();
    await ledger.recover();
    expect(await results()).toMatchObject([
      { ...request, status: Status.FAILED, error: started ? RECOVERY_REQUIRED : INTERRUPTED },
    ]);
  },
);

test("a reboot reconciles the linked store and reports interrupted, never succeeded", async () => {
  const request = input();
  const identity = await ledger.receive(request);
  if (!identity) throw new Error("receipt missing");
  const root = join(base, "store");
  const store = new SpackInstallStore(root);
  await store.initialize();
  await softwareExecution.run(
    {
      identity,
      operationId: request.operationId,
      bindStore: (root) => ledger.bindStore(request.operationId, root),
    },
    () =>
      store.withLock(async () => {
        await store.create({
          manifestDigest: `sha256:${"a".repeat(64)}`,
          manifestSize: 1,
          siteProfileDigest: `sha256:${"b".repeat(64)}`,
          spec: request.spec,
          rootHash: "a".repeat(32),
        });
      }),
  );
  const old = { ...identity, boot: randomUUID() };
  const generation = join(root, ".writer-lock/generations/0000000000000000");
  await rm(join(generation, "released.json"));
  await writeFile(
    join(generation, "owner.json"),
    JSON.stringify({ version: 1, identity: old, operationId: request.operationId }),
  );
  await drizzle(sqlite)
    .update(softwareExecutions)
    .set({ identity: old, started: true })
    .where(eq(softwareExecutions.operationId, request.operationId));
  const [record] = await store.list();
  expect(record?.operationId).toBe(request.operationId);
  expect(record?.executionIdentity?.token).toBe(identity.token);
  await Promise.all([ledger.recover(), new SoftwareOperations(drizzle(sqlite)).recover()]);
  expect((await store.list())[0]?.state).toBe("failed");
  // A losing concurrent recovery may report recovery-required; neither invents success.
  expect((await results())[0]?.status).toBe(Status.FAILED);
  expect([INTERRUPTED, RECOVERY_REQUIRED]).toContain((await results())[0]?.error ?? "");
});

test("foreign-host identity stays pending even with a different boot", async () => {
  const request = input();
  await ledger.receive(request);
  await drizzle(sqlite)
    .update(softwareExecutions)
    .set({ identity: { ...(await executionIdentity()), host: "0".repeat(64), boot: randomUUID() } })
    .where(eq(softwareExecutions.operationId, request.operationId));
  await ledger.recover();
  expect(await results()).toEqual([]);
});

test("terminal replay crosses page boundaries without dropping or duplicating results", async () => {
  const identity = await executionIdentity();
  const rows = Array.from({ length: 205 }, () => {
    const request = input();
    return {
      ...request,
      identity,
      result: { ...request, status: Status.FAILED, error: INTERRUPTED },
    };
  });
  await drizzle(sqlite).insert(softwareExecutions).values(rows);
  const replayed = await results();
  expect(replayed).toHaveLength(205);
  expect(new Set(replayed.map((result) => result.operationId)).size).toBe(205);
});

test("a terminal refusal without a runnable identity is still durable", async () => {
  const request = input();
  await ledger.finish({ ...request, status: Status.FAILED, error: RECOVERY_REQUIRED });
  await ledger.recover();
  expect(await results()).toMatchObject([
    { ...request, status: Status.FAILED, error: RECOVERY_REQUIRED },
  ]);
});

const durable = () => ({
  ...input(),
  requestedBy: "requester",
  manifestDigest: `sha256:${"a".repeat(64)}`,
  durableReplay: true,
});

test("durable request identity survives reopen and rejects changed intent without losing its result", async () => {
  const request = durable();
  expect(await ledger.receive(request)).toBeDefined();
  const success = {
    operationId: request.operationId,
    action: request.action,
    spec: request.spec,
    status: Status.SUCCEEDED,
  };
  await ledger.finish(success);
  sqlite.close();
  sqlite = new Database(join(base, "agent.db"));
  ledger = new SoftwareOperations(drizzle(sqlite));
  expect(await ledger.receive(request)).toBeUndefined();
  for (const change of [
    { action: Action.UNINSTALL },
    { spec: "fixture@2" },
    { requestedBy: "other" },
    { manifestDigest: `sha256:${"b".repeat(64)}` },
  ])
    await expect(ledger.receive({ ...request, ...change })).rejects.toBeInstanceOf(
      SoftwareOperationIntentConflict,
    );
  expect(await results()).toEqual([success]);
});

test("durable replay rejects incomplete identity and legacy receipts without backfilling them", async () => {
  const request = durable();
  for (const change of [{ requestedBy: "" }, { manifestDigest: "invalid" }])
    await expect(ledger.receive({ ...request, ...change })).rejects.toBeInstanceOf(
      SoftwareOperationIntentConflict,
    );
  expect(sqlite.query("SELECT count(*) AS count FROM software_executions").get()).toEqual({
    count: 0,
  });
  await drizzle(sqlite)
    .insert(softwareExecutions)
    .values({
      operationId: request.operationId,
      action: request.action,
      spec: request.spec,
      identity: await executionIdentity(),
    });
  await expect(ledger.receive(request)).rejects.toBeInstanceOf(SoftwareOperationIntentConflict);
  expect(sqlite.query("SELECT request_digest FROM software_executions").get()).toEqual({
    request_digest: null,
  });
});

test("SQLite migration adds nullable identity to old receipts and can run twice", () => {
  const old = new Database(":memory:");
  try {
    old.exec(
      "CREATE TABLE software_executions (operation_id TEXT PRIMARY KEY, action INTEGER NOT NULL, spec TEXT NOT NULL, identity TEXT NOT NULL, store_root TEXT, started INTEGER NOT NULL DEFAULT 0, result TEXT)",
    );
    old.exec(
      "INSERT INTO software_executions (operation_id, action, spec, identity) VALUES ('old', 1, 'fixture@1', '{}')",
    );
    runSqliteMigrations(old);
    runSqliteMigrations(old);
    expect(
      old
        .query(
          "SELECT operation_id, request_digest, job_scope, stopped_at, authorization_waiting FROM software_executions",
        )
        .get(),
    ).toEqual({
      operation_id: "old",
      request_digest: null,
      job_scope: null,
      stopped_at: null,
      authorization_waiting: 0,
    });
  } finally {
    old.close();
  }
});

test("federation install receipts cannot be reassigned or downgraded on replay", async () => {
  const request = {
    ...input(),
    requestedBy: "owner",
    manifestDigest: `sha256:${"a".repeat(64)}`,
    durableReplay: true,
    federationJobId: randomUUID(),
  };
  expect(await ledger.receive(request)).toBeDefined();
  expect(await ledger.receive(request)).toBeUndefined();
  await expect(ledger.receive({ ...request, federationJobId: randomUUID() })).rejects.toThrow(
    SoftwareOperationIntentConflict,
  );
  await expect(ledger.receive({ ...request, federationJobId: undefined })).rejects.toThrow(
    SoftwareOperationIntentConflict,
  );
});

test.each([false, true])(
  "installation cancellation requires store stop proof across reopen: confirmed=%s",
  async (confirmed) => {
    const request = { ...durable(), federationJobId: randomUUID() };
    const identity = await ledger.receive(request);
    if (!identity) throw new Error("Missing receipt");
    await ledger.start(request.operationId);
    const store = new SpackInstallStore(join(base, "store"));
    await store.initialize();
    await softwareExecution.run(
      {
        identity,
        operationId: request.operationId,
        bindStore: (root) => ledger.bindStore(request.operationId, root),
      },
      () =>
        store.withLock(async () => {
          const worker = installWorkerExecution.getStore();
          if (!worker) throw new Error("Missing worker fence");
          await worker.start(randomUUID());
          if (confirmed) await worker.finish();
        }),
    );
    await ledger.finish({ ...request, status: Status.FAILED, error: RECOVERY_REQUIRED });
    await new JobRevocationTombstones(drizzle(sqlite)).record(request.federationJobId, 1);
    sqlite.close();
    sqlite = new Database(join(base, "agent.db"));
    ledger = new SoftwareOperations(drizzle(sqlite));
    expect(await ledger.revokedJobs()).toEqual([
      { jobId: request.federationJobId, revokedEpoch: 1 },
    ]);
    if (confirmed) {
      await ledger.assertJobStopped(request.federationJobId);
      expect(await ledger.revokedJobs()).toEqual([]);
      const first = sqlite.query("SELECT stopped_at FROM software_executions").get();
      await ledger.assertJobStopped(request.federationJobId);
      expect(sqlite.query("SELECT stopped_at FROM software_executions").get()).toEqual(first);
    } else {
      await expect(ledger.assertJobStopped(request.federationJobId)).rejects.toThrow(
        RECOVERY_REQUIRED,
      );
      expect(sqlite.query("SELECT stopped_at FROM software_executions").get()).toEqual({
        stopped_at: null,
      });
    }
  },
);

test("pending and failed started installation receipts cannot be mistaken for a stopped unknown job", async () => {
  const request = { ...durable(), federationJobId: randomUUID() };
  await ledger.receive(request);
  await expect(ledger.assertJobStopped(request.federationJobId)).rejects.toThrow(RECOVERY_REQUIRED);
  await ledger.start(request.operationId);
  await ledger.finish({ ...request, status: Status.FAILED, error: RECOVERY_REQUIRED });
  await expect(ledger.assertJobStopped(request.federationJobId)).rejects.toThrow(RECOVERY_REQUIRED);
  await ledger.assertJobStopped(randomUUID());
});

test("queued cancellation proves no worker started and ordinary installations do not block another job", async () => {
  const ordinary = durable();
  await ledger.receive(ordinary);
  await ledger.start(ordinary.operationId);
  const request = { ...durable(), federationJobId: randomUUID() };
  await ledger.receive(request);
  await ledger.finish({ ...request, status: Status.FAILED });
  await ledger.assertJobStopped(request.federationJobId);
  expect(
    sqlite
      .query("SELECT job_scope FROM software_executions WHERE operation_id = ?")
      .get(ordinary.operationId),
  ).toEqual({ job_scope: "local" });
});

test("historical unknown owners remain fenced until the original fingerprint identifies their scope", async () => {
  const request = { ...durable(), federationJobId: randomUUID() };
  await ledger.receive(request);
  await ledger.start(request.operationId);
  await ledger.finish({ ...request, status: Status.FAILED, error: RECOVERY_REQUIRED });
  sqlite.run("UPDATE software_executions SET job_scope = NULL");
  await expect(ledger.assertJobStopped(randomUUID())).rejects.toThrow(RECOVERY_REQUIRED);
  await expect(ledger.receive({ ...request, federationJobId: randomUUID() })).rejects.toThrow(
    SoftwareOperationIntentConflict,
  );
  expect(await ledger.receive(request)).toBeUndefined();
  await ledger.assertJobStopped(randomUUID());
  await expect(ledger.assertJobStopped(request.federationJobId)).rejects.toThrow(RECOVERY_REQUIRED);
});

const federationRequest = () => ({
  ...input(),
  federationJobId: randomUUID(),
  durableReplay: true,
  requestedBy: "owner",
  manifestDigest: `sha256:${"a".repeat(64)}`,
});

test("authorization wait survives SQLite reopen and only one immutable replay can resume", async () => {
  const request = federationRequest();
  const identity = await ledger.receive(request);
  if (!identity) throw new Error("Missing identity");
  expect(await ledger.deferAuthorization(request.operationId, identity.token)).toBe(true);
  sqlite.close();
  sqlite = new Database(join(base, "agent.db"));
  ledger = new SoftwareOperations(drizzle(sqlite));
  await ledger.recover();
  expect(await results()).toEqual([]);
  for (const changed of [
    { spec: "other@1" },
    { federationJobId: randomUUID() },
    { requestedBy: "other" },
    { manifestDigest: `sha256:${"b".repeat(64)}` },
  ]) {
    await expect(ledger.receive({ ...request, ...changed })).rejects.toBeInstanceOf(
      SoftwareOperationIntentConflict,
    );
  }
  const attempts = await Promise.all([
    ledger.receive(request),
    new SoftwareOperations(drizzle(sqlite)).receive(request),
  ]);
  expect(attempts.filter(Boolean)).toHaveLength(1);
  expect(await ledger.receive(request)).toBeUndefined();
  expect(await ledger.deferAuthorization(request.operationId, identity.token)).toBe(false);
  await ledger.finish({ ...request, status: Status.FAILED }, identity.token);
  expect(await results()).toEqual([]);
  await ledger.finish({ ...request, status: Status.SUCCEEDED });
  expect(await ledger.deferAuthorization(request.operationId, identity.token)).toBe(false);
  expect(await ledger.receive(request)).toBeUndefined();
});

test("cancelling persisted waits settles only the original Job and prevents resumption", async () => {
  const request = federationRequest();
  const other = federationRequest();
  for (const r of [request, other]) {
    const identity = await ledger.receive(r);
    if (!identity) throw new Error("Missing identity");
    await ledger.deferAuthorization(r.operationId, identity.token);
  }
  await ledger.cancelAuthorizationWaits(request.federationJobId);
  expect(await results()).toMatchObject([
    { operationId: request.operationId, status: Status.FAILED },
  ]);
  expect(await ledger.receive(request)).toBeUndefined();
  expect(await ledger.receive(other)).toBeDefined();
});

test.each([false, true])(
  "dead Agent retains federation authorization wait after restart (store checkpoint=%s)",
  async (checkpoint) => {
    const request = federationRequest();
    const identity = await ledger.receive(request);
    if (!identity) throw new Error("Missing identity");
    if (checkpoint) {
      const store = new SpackInstallStore(join(base, "waiting-store"));
      await store.initialize();
      await ledger.start(request.operationId);
      await softwareExecution.run(
        {
          identity,
          operationId: request.operationId,
          bindStore: (root) => ledger.bindStore(request.operationId, root),
        },
        () =>
          store.withLock(async () => {
            const record = await store.create({
              manifestDigest: request.manifestDigest,
              manifestSize: 1,
              siteProfileDigest: `sha256:${"b".repeat(64)}`,
              spec: request.spec,
              rootHash: "a".repeat(32),
            });
            await store.save({ ...record, state: "waiting_install" });
          }),
      );
    }
    // Crash after the store checkpoint but before SQLite marks the authorization wait.
    await drizzle(sqlite)
      .update(softwareExecutions)
      .set({ identity: { ...identity, start: "0" } })
      .where(eq(softwareExecutions.operationId, request.operationId));
    await ledger.recover();
    expect(await results()).toEqual([]);
    expect(await ledger.receive(request)).toBeDefined();
  },
);

test("bounded site summary never invents healthy latest status from historical UUID order", async () => {
  expect(await ledger.siteSummary()).toEqual({ state: "idle", active: 0 });
  const request = input();
  await ledger.receive(request);
  expect(await ledger.siteSummary()).toEqual({ state: "unknown", active: 1 });
  await ledger.finish({ ...request, status: Status.FAILED, error: RECOVERY_REQUIRED });
  expect(await ledger.siteSummary()).toEqual({ state: "unknown", active: 0 });
});
