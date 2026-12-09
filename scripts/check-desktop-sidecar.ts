import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const binary = process.argv[2];
if (!binary) throw new Error("Pass the path to the packaged kq binary");
const directory = await mkdtemp(join(tmpdir(), "kq-desktop-"));
const token = crypto.randomUUID();
const sidecar = Bun.spawn(
  [
    resolve(binary),
    "gui",
    "serve",
    "--host",
    "127.0.0.1",
    "--port",
    "auto",
    "--print-port",
    "--scheduler",
    "kubernetes",
    "--no-db",
  ],
  {
    cwd: directory,
    env: { ...process.env, KUINTESSENCE_HOME: directory, KQ_GUI_TOKEN: token },
    stdout: "pipe",
    stderr: "inherit",
  },
);
const deadline = setTimeout(() => sidecar.kill(), 30_000);

try {
  let output = "";
  let origin: string | undefined;
  for await (const chunk of sidecar.stdout) {
    output += Buffer.from(chunk).toString();
    const port = /^KQ_GUI_PORT=(\d+)\r?\n/m.exec(output)?.[1];
    if (port) {
      origin = `http://127.0.0.1:${port}`;
      break;
    }
  }
  assert(origin, "Sidecar exited before opening a port");
  const shell = await fetch(origin);
  assert.equal(shell.status, 200);
  const html = await shell.text();
  assert(html.includes(token) && html.includes("window.__KQ_LOCAL__"), "Missing local session");
  const asset = html.match(/<script\b[^>]*src="([^"]+\.js)"/)?.[1];
  assert(asset, "Missing embedded JavaScript");
  const script = await fetch(new URL(asset, origin));
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type") ?? "", /javascript/);
  assert.equal((await fetch(`${origin}/api/capabilities`)).status, 401);
  const response = await fetch(`${origin}/api/capabilities`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  const capabilities = await response.json();
  assert(capabilities && typeof capabilities === "object" && "jobs" in capabilities);
  assert.equal(capabilities.jobs, true);
  console.log("Desktop sidecar served its UI, scripts and authenticated API on the same origin.");
} finally {
  clearTimeout(deadline);
  sidecar.kill();
  await sidecar.exited;
  await rm(directory, { recursive: true, force: true });
}
