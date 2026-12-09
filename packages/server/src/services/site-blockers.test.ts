import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SiteBlockersSchema } from "@kuintessence/shared";
import worker from "./site-blockers.py" with { type: "text" };

test("maintenance evidence correlates queue records by job comment and excludes queued payloads", async () => {
  const dir = await mkdtemp(join(tmpdir(), "site-blockers-"));
  try {
    const state = join(dir, "state");
    await mkdir(state);
    const dbfile = join(state, "agent.db"),
      id = crypto.randomUUID(),
      second = crypto.randomUUID();
    const db = new Database(dbfile);
    db.exec(await readFile(new URL("../../../db/src/sqlite/init.sql", import.meta.url), "utf8"));
    const insert = db.prepare("INSERT INTO active_remote_jobs VALUES(?,?,?,?,0,0)");
    insert.run(id, "123", "PRIVATE_PAYLOAD", "[]");
    insert.run(second, "__kq_submission_pending__", "PRIVATE_PAYLOAD", "[]");
    db.close();
    await writeFile(join(dir, "state-hostname"), "login.example\n");
    await writeFile(join(dir, "sacct"), `#!/bin/sh\necho '123|COMPLETED|KQ_JOB_ID=${second}'\n`, {
      mode: 0o700,
    });
    await writeFile(join(dir, "squeue"), `#!/bin/sh\necho '124|RUNNING|KQ_JOB_ID=${second}'\n`, {
      mode: 0o700,
    });
    const proc = Bun.spawn(["python3", "-I", "-c", worker], {
      env: { ...process.env, AGENT_DB_PATH: dbfile, PATH: `${dir}:${process.env.PATH}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const raw = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    expect(raw).not.toContain("PRIVATE_PAYLOAD");
    const result = SiteBlockersSchema.parse(JSON.parse(raw));
    expect(result.boundHost).toBe("login.example");
    expect(result.counts.active_remote_jobs).toBe(2);
    expect(result.records.find((row) => row.id === id)?.schedulerState).toBeNull();
    expect(result.records.find((row) => row.id === second)).toMatchObject({
      slurm: "124",
      schedulerState: "RUNNING",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
