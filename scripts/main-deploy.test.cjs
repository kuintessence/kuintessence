const { describe, expect, test } = require("bun:test");
const { spawnSync } = require("node:child_process");
const {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { resolve, join } = require("node:path");
const { parse } = require("yaml");

const root = resolve(__dirname, "..");
const script = readFileSync(join(root, "deploy/main/remote.sh"), "utf8");
const revision = "a".repeat(40);

function deploy(options = {}) {
  const directory = mkdtempSync(join(tmpdir(), "kq-main-deploy-test-"));
  const remote = join(directory, "remote");
  const runner = join(directory, "runner");
  const source = join(directory, "source");
  const bin = join(directory, "bin");
  for (const path of [remote, runner, source, bin]) mkdirSync(path);
  writeFileSync(join(source, "remote.sh"), script);
  writeFileSync(join(source, "receive.sh"), readFileSync(join(root, "deploy/main/receive.sh")));
  writeFileSync(
    join(bin, "gh"),
    '#!/bin/sh\nif [ "$STALE_MAIN" = true ]; then echo stale; else echo "$GITHUB_SHA"; fi\n',
    { mode: 0o700 },
  );
  // Registry transfer is exercised end to end in relay-ci.sh.
  writeFileSync(
    join(source, "copy-image.sh"),
    `set -eu
if [ "$FAIL_RELAY_PUSH" = true ]; then exit 1; fi
digest=$(printf '%s' "$1" | sha256sum | cut -d' ' -f1)
repository=$(echo "$1" | sed -e 's@^ghcr.io/@@' -e 's/:main$//')
printf '%s linux/amd64 %s https://github.com/example/kuintessence ["sha256:%s"]\\n' "$1" "$GITHUB_SHA" "$digest" >> "$3/images.identities"
echo "$1 $repository@sha256:$digest" >> "$3/digests"
echo 1000000 >> "$3/expanded"
`,
  );
  if (!options.missingCompose) writeFileSync(join(source, "compose.yml"), "new compose");
  if (!options.noExample) writeFileSync(join(source, "env.example"), "new example");
  writeFileSync(join(remote, "compose.yml"), "old compose");
  writeFileSync(join(remote, "env.example"), "old example");
  writeFileSync(join(remote, ".env"), "existing secrets");
  const run = `#!/bin/sh\nif [ "$1" = prepare-space ]; then\n  printf '%s' "$*" > "$SPACE_FILE"\n  exit ${options.spaceExit ?? 0}\nfi\nprintf '%s' "$PWD" > deployed\nprintf '%s' "$*" > deployed-args\nexit ${options.runExit ?? 0}\n`;
  writeFileSync(join(remote, "run.sh"), run, { mode: options.missingExecutable ? 0o600 : 0o700 });
  writeFileSync(
    join(bin, "ssh"),
    `#!/usr/bin/env bun
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const key = args[args.indexOf("-i") + 1];
fs.writeFileSync(process.env.CALL_FILE, JSON.stringify({
  args, keyMode: fs.statSync(key).mode & 0o777,
  keyUnset: !Object.hasOwn(process.env, "MAIN_SSH_KEY"),
}));
if (args.includes("-M")) {
  if (process.env.FAIL_TUNNEL === "true") process.exit(255);
  if (process.env.RESET_ONCE === "true" && !fs.existsSync(process.env.RESET_FILE)) {
    fs.writeFileSync(process.env.RESET_FILE, "reset");
    console.error("Connection reset by peer");
    process.exit(255);
  }
  const socket = args[args.indexOf("-S") + 1];
  require("node:net").createServer().listen(socket, () => process.exit(0));
  return;
}
if (args.includes("-O")) {
  const mode = args[args.indexOf("-O") + 1];
  if (mode === "forward") process.stdout.write(process.env.BAD_RELAY_PORT === "true" ? "0" : "45234");
  if (mode === "exit") { fs.unlinkSync(args[args.indexOf("-S") + 1]); fs.writeFileSync(process.env.TUNNEL_CLOSED, "closed"); }
  process.exit(0);
}
const input = fs.readFileSync(0);
if (process.env.FAIL_SSH === "true") process.exit(255);
let command = args.at(-1).replaceAll("/opt/deploy", process.env.REMOTE_DIR);
if (process.env.CORRUPT_IMAGE === "true") command = command.replace("sha256sum --check images.sha256", "printf x >> images.tar.gz; sha256sum --check images.sha256");
const result = spawnSync("sh", ["-c", command], {
  input: process.env.CORRUPT_ARCHIVE === "true" ? Buffer.from("invalid archive") : input,
  env: process.env, encoding: "utf8",
});
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exit(result.status ?? 1);
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(bin, "docker"),
    `#!/usr/bin/env bun
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { gunzipSync } = require("node:zlib");
const args = process.argv.slice(2);
const remote = process.cwd() === process.env.REMOTE_DIR;
fs.appendFileSync(process.env.DOCKER_CALLS, JSON.stringify({ remote, args }) + "\\n");
if (args[0] === "run") { process.stdout.write("relay-registry"); process.exit(0); }
if (args[0] === "port") { process.stdout.write("127.0.0.1:51234"); process.exit(0); }
if (args[0] === "exec") { process.stdout.write("10000 /var/lib/registry"); process.exit(0); }
if (args[0] === "rm") { fs.writeFileSync(process.env.REGISTRY_REMOVED, "removed"); process.exit(0); }
if (args[0] === "tag" || (args[0] === "image" && args[1] === "rm")) process.exit(0);
if (remote && args[0] === "pull" && process.env.RESET_PULL === "true" && !fs.existsSync(process.env.RESET_FILE)) {
  fs.writeFileSync(process.env.RESET_FILE, "reset");
  console.error("Connection reset by peer");
  process.exit(1);
}
if (args[0] === "pull") process.exit((remote ? process.env.FAIL_REMOTE_PULL : process.env.FAIL_PULL) === "true" ? 1 : 0);
if (args[0] === "save") {
  if (process.env.FAIL_SAVE === "true") process.exit(1);
  process.stdout.write(JSON.stringify(args.slice(1)));
} else if (args[0] === "load") {
  if (!remote || process.env.FAIL_LOAD === "true") process.exit(1);
  const images = JSON.parse(gunzipSync(fs.readFileSync(args[2])));
  const expected = ["server", "registry", "web", "db-migrate"].map(name => "ghcr.io/example/kuintessence-" + name + ":main");
  if (JSON.stringify(images) !== JSON.stringify(expected)) process.exit(1);
  fs.writeFileSync(process.env.LOAD_FILE, "loaded");
} else if (args[0] === "image" && args[1] === "inspect") {
  if (!remote && process.env.FAIL_IMAGE_INSPECT === "true") process.exit(1);
  if (args[3] === "{{.Size}}") { process.stdout.write("1000000"); process.exit(0); }
  const image = args.at(-1).replace(new RegExp("^127[.]0[.]0[.]1:[0-9]+/(.+)@sha256:[a-f0-9]{64}$"), "ghcr.io/$1:main");
  const digest = createHash("sha256").update(image).digest("hex");
  const layers = JSON.stringify(["sha256:" + (remote && process.env.WRONG_IMAGE_LAYERS === "true" ? "b".repeat(64) : digest)]);
  if (args[3] === "{{.Id}}") {
    // Classic and containerd stores can report different IDs for identical content.
    process.stdout.write("sha256:" + (remote ? "b".repeat(64) : digest));
  } else if (args[3] === "{{json .RootFS.Layers}}") {
    process.stdout.write(layers);
  } else {
    const revision = process.env.WRONG_REVISION === "true" || (remote && process.env.WRONG_LOADED_REVISION === "true") ? "b".repeat(40) : process.env.GITHUB_SHA;
    process.stdout.write("linux/" + (process.env.WRONG_PLATFORM === "true" ? "arm64" : "amd64") + " " + revision + " https://github.com/example/kuintessence");
    if (args[3].includes(".RootFS.Layers")) process.stdout.write(" " + layers);
  }
} else { process.exit(1); }
`,
    { mode: 0o700 },
  );
  writeFileSync(join(bin, "curl"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(
    join(bin, "ss"),
    '#!/bin/sh\nif [ "$BAD_RELAY_BIND" = true ]; then printf "LISTEN 0 128 0.0.0.0:45234 0.0.0.0:*\\n"; else printf "LISTEN 0 128 127.0.0.1:45234 0.0.0.0:*\\n"; fi\n',
    { mode: 0o700 },
  );
  try {
    const result = spawnSync("bash", [join(source, "remote.sh")], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF: "refs/heads/main",
        GITHUB_SHA: revision,
        GITHUB_REPOSITORY: "example/kuintessence",
        RUNNER_TEMP: runner,
        MAIN_IMAGE_TRANSPORT: "archive",
        MAIN_SSH_HOST: "deploy.example.com",
        MAIN_SSH_PORT: "2222",
        MAIN_SSH_USER: "deploy",
        MAIN_SSH_KEY: "mock-private-key",
        CALL_FILE: join(directory, "call.json"),
        REMOTE_DIR: remote,
        FAIL_SSH: String(options.failSSH ?? false),
        CORRUPT_ARCHIVE: String(options.corruptArchive ?? false),
        LOAD_FILE: join(directory, "image-load"),
        DOCKER_CALLS: join(directory, "docker-calls"),
        REGISTRY_REMOVED: join(directory, "registry-removed"),
        TUNNEL_CLOSED: join(directory, "tunnel-closed"),
        FAIL_RELAY_PUSH: "false",
        RESET_FILE: join(directory, "reset"),
        SPACE_FILE: join(directory, "space-check"),
        ...options.env,
      },
    });
    const files = Object.fromEntries(
      readdirSync(remote).map((name) => [name, readFileSync(join(remote, name), "utf8")]),
    );
    const call = readdirSync(directory).includes("call.json")
      ? JSON.parse(readFileSync(join(directory, "call.json"), "utf8"))
      : undefined;
    return {
      ...result,
      files,
      call,
      remote,
      run,
      dockerCalls: readdirSync(directory).includes("docker-calls")
        ? readFileSync(join(directory, "docker-calls"), "utf8").trim().split("\n").map(JSON.parse)
        : [],
      registryRemoved: readdirSync(directory).includes("registry-removed"),
      tunnelClosed: readdirSync(directory).includes("tunnel-closed"),
      imagesLoaded: readdirSync(directory).includes("image-load"),
      spaceCheck: readdirSync(directory).includes("space-check")
        ? readFileSync(join(directory, "space-check"), "utf8")
        : undefined,
      temporaryFiles: readdirSync(runner),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("main SSH deployment", () => {
  test("relay pulls by layer over loopback, verifies content and cleans its tunnel", () => {
    const result = deploy({ env: { MAIN_IMAGE_TRANSPORT: "relay", FAIL_SAVE: "true" } });
    expect(result.status).toBe(0);
    expect(result.imagesLoaded).toBe(false);
    const pulls = result.dockerCalls.filter((call) => call.remote && call.args[0] === "pull");
    expect(pulls).toHaveLength(4);
    expect(pulls.every((call) => call.args.at(-1).startsWith("127.0.0.1:45234/"))).toBe(true);
    expect(result.dockerCalls.some((call) => call.args[0] === "save")).toBe(false);
    expect(result.registryRemoved).toBe(true);
    expect(result.tunnelClosed).toBe(true);
    expect(result.files["deployed-args"]).toBe(`deploy --expected-revision ${revision}`);
    expect(result.files[".env"]).toBe("existing secrets");
    expect(result.temporaryFiles).toEqual([]);
  });

  test("a transient initial reset can recover before preparing images", () => {
    const result = deploy({ env: { MAIN_IMAGE_TRANSPORT: "relay", RESET_ONCE: "true" } });
    expect(result.status).toBe(0);
    expect(result.files["deployed-args"]).toBe(`deploy --expected-revision ${revision}`);
    expect(result.dockerCalls.filter((call) => call.args[0] === "run")).toHaveLength(1);
  }, 15000);

  test("a reset during prefetch retries before activation and reuses the relay", () => {
    const result = deploy({ env: { MAIN_IMAGE_TRANSPORT: "relay", RESET_PULL: "true" } });
    expect(result.status).toBe(0);
    expect(result.dockerCalls.filter((call) => call.args[0] === "run")).toHaveLength(1);
    expect(result.dockerCalls.filter((call) => call.args[0] === "pull")).toHaveLength(5);
    expect(result.dockerCalls.filter((call) => call.args[0] === "tag")).toHaveLength(4);
    expect(result.files.deployed).toBe(result.remote);
  }, 15000);

  test("a stale revision stops before connecting or retagging", () => {
    const result = deploy({ env: { MAIN_IMAGE_TRANSPORT: "relay", STALE_MAIN: "true" } });
    expect(result.status).not.toBe(0);
    expect(result.call).toBeUndefined();
    expect(result.dockerCalls).toHaveLength(0);
  });

  test.each([
    "FAIL_TUNNEL",
    "FAIL_RELAY_PUSH",
    "FAIL_REMOTE_PULL",
    "BAD_RELAY_PORT",
    "BAD_RELAY_BIND",
    "WRONG_IMAGE_LAYERS",
  ])("relay failure %s preserves configuration and blocks deployment", (name) => {
    const result = deploy({ env: { MAIN_IMAGE_TRANSPORT: "relay", [name]: "true" } });
    expect(result.status).not.toBe(0);
    expect(result.files["compose.yml"]).toBe("old compose");
    expect(result.files.deployed).toBeUndefined();
    expect(result.registryRemoved).toBe(name !== "FAIL_TUNNEL");
    if (name === "FAIL_TUNNEL") expect(result.dockerCalls).toHaveLength(0);
    expect(result.temporaryFiles).toEqual([]);
  });

  test("replaces deployment files, preserves site state, then invokes the existing script", () => {
    const result = deploy();
    expect(result.status).toBe(0);
    expect(result.files).toEqual({
      "compose.yml": "new compose",
      "env.example": "new example",
      ".env": "existing secrets",
      "run.sh": result.run,
      deployed: result.remote,
      "deployed-args": `deploy --expected-revision ${revision}`,
    });
    expect(result.imagesLoaded).toBe(true);
    expect(result.spaceCheck).toMatch(
      new RegExp(
        `^prepare-space --expected-revision ${revision} --archive-bytes [1-9]\\d* --expanded-bytes [1-9]\\d*$`,
      ),
    );
    expect(result.call.keyMode).toBe(0o600);
    expect(result.call.keyUnset).toBe(true);
    expect(result.call.args).toContain("2222");
    expect(result.call.args).toContain("StrictHostKeyChecking=accept-new");
    expect(result.temporaryFiles).toEqual([]);
    expect(result.stdout + result.stderr).not.toContain("mock-private-key");
  });

  test("manual acceptance retry skips images and leaves configuration untouched", () => {
    const result = deploy({
      missingCompose: true,
      env: {
        GITHUB_EVENT_NAME: "workflow_dispatch",
        KQ_ACCEPTANCE_REVISION: "b".repeat(40),
        FAIL_PULL: "true",
      },
    });
    expect(result.status).toBe(0);
    expect(result.imagesLoaded).toBe(false);
    expect(result.spaceCheck).toBeUndefined();
    expect(result.files["compose.yml"]).toBe("old compose");
    expect(result.files["deployed-args"]).toBe(`acceptance --expected-revision ${"b".repeat(40)}`);
    expect(result.temporaryFiles).toEqual([]);
    expect(result.stdout + result.stderr).not.toContain("mock-private-key");
  });

  test("manual acceptance failures are returned without a deployment fallback", () => {
    const result = deploy({
      runExit: 42,
      env: { GITHUB_EVENT_NAME: "workflow_dispatch", KQ_ACCEPTANCE_REVISION: revision },
    });
    expect(result.status).toBe(42);
    expect(result.imagesLoaded).toBe(false);
    expect(result.files["compose.yml"]).toBe("old compose");
  });

  test("insufficient remote space stops before image transfer and configuration changes", () => {
    const result = deploy({ spaceExit: 42 });
    expect(result.status).toBe(42);
    expect(result.spaceCheck).toContain(`--expected-revision ${revision}`);
    expect(result.imagesLoaded).toBe(false);
    expect(result.files["compose.yml"]).toBe("old compose");
    expect(result.files.deployed).toBeUndefined();
    expect(result.temporaryFiles).toEqual([]);
  });

  test("an absent optional example leaves the existing example untouched", () => {
    const result = deploy({ noExample: true });
    expect(result.status).toBe(0);
    expect(result.files["env.example"]).toBe("old example");
    expect(result.files.deployed).toBe(result.remote);
  });

  test.each([{ failSSH: true }, { corruptArchive: true }, { missingExecutable: true }])(
    "connection, transfer and remote prerequisite errors prevent deployment: %j",
    (options) => {
      const result = deploy(options);
      expect(result.status).not.toBe(0);
      expect(result.files["compose.yml"]).toBe("old compose");
      expect(result.files.deployed).toBeUndefined();
      expect(result.temporaryFiles).toEqual([]);
    },
  );

  test("remote deployment failure propagates to the job", () => {
    const result = deploy({ runExit: 42 });
    expect(result.status).toBe(42);
    expect(result.files.deployed).toBe(result.remote);
    expect(result.temporaryFiles).toEqual([]);
  });

  test.each([
    { GITHUB_EVENT_NAME: "release" },
    { GITHUB_EVENT_NAME: "workflow_dispatch" },
    { GITHUB_EVENT_NAME: "workflow_dispatch", KQ_ACCEPTANCE_REVISION: "main;command" },
    { GITHUB_REF: "refs/heads/feature" },
    { MAIN_SSH_HOST: "host;command" },
    { MAIN_SSH_USER: "-root" },
    { MAIN_SSH_PORT: "0" },
    { MAIN_SSH_PORT: "65536" },
    { MAIN_SSH_PORT: "" },
    { MAIN_SSH_KEY: "" },
    { GITHUB_SHA: "main" },
    { GITHUB_REPOSITORY: "owner/repo;command" },
  ])("rejects invalid deployment context before SSH: %j", (env) => {
    const result = deploy({ env });
    expect(result.status).not.toBe(0);
    expect(result.call).toBeUndefined();
    expect(result.files.deployed).toBeUndefined();
  });

  test("missing Compose fails before connecting", () => {
    expect(deploy({ missingCompose: true }).call).toBeUndefined();
  });

  test.each(["FAIL_PULL", "FAIL_SAVE", "FAIL_IMAGE_INSPECT", "WRONG_REVISION", "WRONG_PLATFORM"])(
    "%s prevents transfer of an invalid or incomplete build",
    (name) => {
      const result = deploy({ env: { [name]: "true" } });
      expect(result.status).not.toBe(0);
      expect(result.call).toBeUndefined();
      expect(result.files.deployed).toBeUndefined();
      expect(result.temporaryFiles).toEqual([]);
    },
  );

  test.each(["CORRUPT_IMAGE", "FAIL_LOAD", "WRONG_IMAGE_LAYERS", "WRONG_LOADED_REVISION"])(
    "%s prevents configuration replacement and deployment",
    (name) => {
      const result = deploy({ env: { [name]: "true" } });
      expect(result.status).not.toBe(0);
      expect(result.files["compose.yml"]).toBe("old compose");
      expect(result.files.deployed).toBeUndefined();
      if (name === "CORRUPT_IMAGE") expect(result.imagesLoaded).toBe(false);
      expect(result.temporaryFiles).toEqual([]);
    },
  );
});

describe("main deployment wiring", () => {
  test("deploys the built commit only after all images succeed on a main push", () => {
    const workflow = parse(readFileSync(join(root, ".github/workflows/build-images.yml"), "utf8"));
    const job = workflow.jobs["deploy-main"];
    expect(job.environment).toBe("production");
    expect(workflow.jobs.images.environment).toBeUndefined();
    expect(job.needs).toBe("images");
    expect(job.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'");
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
    expect(job.steps[0].with.ref).toBe(`\${{ github.sha }}`);
    expect(job.permissions.packages).toBe("read");
    const network = job.steps.find(
      (entry) => entry.name === "Configure TCP for the deployment link",
    );
    expect(network.run).toContain("sudo modprobe tcp_bbr");
    expect(network.run).toContain("net.ipv4.tcp_congestion_control=bbr");
    expect(network.run).toContain("net.ipv4.tcp_mtu_probing=2");
    expect(network.run).toContain("net.ipv4.tcp_base_mss=1200");
    const login = job.steps.find((entry) => entry.uses === "docker/login-action@v4");
    expect(job.steps.indexOf(network)).toBeLessThan(job.steps.indexOf(login));
    expect(login.with.registry).toBe("ghcr.io");
    expect(login.with.password).toBe(`\${{ github.token }}`);
    const step = job.steps.find((entry) => entry.run === "bash deploy/main/remote.sh");
    for (const name of ["MAIN_SSH_HOST", "MAIN_SSH_PORT", "MAIN_SSH_USER", "MAIN_SSH_KEY"]) {
      expect(step.env[name]).toBe(`\${{ secrets.${name} }}`);
    }
  });

  test("manual retry shares the publication lock and does not publish images", () => {
    const workflow = parse(
      readFileSync(join(root, ".github/workflows/retry-main-acceptance.yml"), "utf8"),
    );
    expect(workflow.on.workflow_dispatch.inputs.revision.required).toBe(true);
    expect(workflow.concurrency).toEqual({
      group: "production-images",
      "cancel-in-progress": false,
    });
    expect(Object.keys(workflow.jobs)).toEqual(["acceptance"]);
    expect(workflow.jobs.acceptance.if).toBe("github.ref == 'refs/heads/main'");
    expect(workflow.jobs.acceptance.steps.at(-1).env.KQ_ACCEPTANCE_REVISION).toBe(
      `\${{ inputs.revision }}`,
    );
    expect(workflow.jobs.acceptance.steps.some((step) => step.uses?.startsWith("docker/"))).toBe(
      false,
    );
  });

  test("standalone Compose pulls all four main images and persists application state", () => {
    const compose = parse(readFileSync(join(root, "deploy/main/compose.yml"), "utf8"));
    for (const name of ["server", "registry", "web", "db-migrate"]) {
      expect(compose.services[name].image).toBe(
        `ghcr.io/\${KQ_IMAGE_OWNER:-kuintessence}/kuintessence-${name}:\${KQ_IMAGE_TAG:-main}`,
      );
      expect(compose.services[name].pull_policy).toBe("always");
    }
    for (const service of Object.values(compose.services)) {
      expect(service.build).toBeUndefined();
      expect(service.extends).toBeUndefined();
      expect(service.env_file).toBeUndefined();
      for (const volume of service.volumes ?? []) {
        if (typeof volume === "string") expect(volume).not.toMatch(/^[./]/);
      }
    }
    expect(compose.services.server.environment.NODE_ENV).toBe("production");
    expect(compose.services.server.environment.AUTHZ_MODE).toBe("enforce");
    expect(compose.services.server.depends_on["db-migrate"].condition).toBe(
      "service_completed_successfully",
    );
    expect(compose.services.registry.depends_on["db-migrate"].condition).toBe(
      "service_completed_successfully",
    );
    expect(Object.keys(compose.volumes)).toContain("server-ca");
  });

  test("site releases and material authentication use persistent public delivery settings", () => {
    const compose = parse(readFileSync(join(root, "deploy/main/compose.yml"), "utf8"));
    const server = compose.services.server;
    const registry = compose.services.registry;
    expect(server.environment.SITE_RELEASES_DIR).toBe("/opt/kq-site-releases");
    expect(server.volumes).toContainEqual({
      type: "bind",
      source: "${KQ_SITE_RELEASES_DIRECTORY:-/opt/deploy/site-releases}",
      target: "/opt/kq-site-releases",
      read_only: true,
      bind: { create_host_path: false },
    });
    expect(server.environment.SPACK_MATERIAL_DELIVERY_ENABLED).toBe(
      "${SPACK_MATERIAL_DELIVERY_ENABLED:-false}",
    );
    expect(server.environment.SPACK_REGISTRY_URL).toBe(
      "${SPACK_REGISTRY_URL:-http://registry:3100}",
    );
    expect(server.environment.SPACK_REGISTRY_ALLOW_INSECURE_HTTP).toBe(
      "${SPACK_REGISTRY_ALLOW_INSECURE_HTTP:-true}",
    );
    expect(server.environment.SPACK_MATERIAL_TICKET_SECRET).toBe(
      "${SPACK_MATERIAL_TICKET_SECRET:?Set an independent SPACK_MATERIAL_TICKET_SECRET}",
    );
    for (const suffix of ["SECRET", "ISSUER", "AUDIENCE"]) {
      expect(server.environment[`SPACK_REGISTRY_JWT_${suffix}`]).toBe(
        registry.environment[`REGISTRY_JWT_${suffix}`],
      );
      expect(server.environment[`SPACK_REGISTRY_JWT_${suffix}`]).not.toContain(":-}");
    }
    expect(registry.environment.REGISTRY_JWT_SECRET).toBe(
      "${REGISTRY_JWT_SECRET:?Set an independent REGISTRY_JWT_SECRET}",
    );
    expect(server.environment.REGISTRY_PUBLIC_ORIGIN).toBe(
      registry.environment.REGISTRY_PUBLIC_ORIGIN,
    );
    expect(server.environment.REGISTRY_PUBLIC_ORIGIN).toContain("${REGISTRY_PUBLIC_ORIGIN:?");
    expect(server.environment.ECOSYSTEM_RELEASE_TRUSTED_KEYS).toBe(
      registry.environment.ECOSYSTEM_RELEASE_TRUSTED_KEYS,
    );
  });

  test("the environment example documents every required Compose variable", () => {
    const source = readFileSync(join(root, "deploy/main/compose.yml"), "utf8");
    const example = readFileSync(join(root, "deploy/main/env.example"), "utf8");
    const keys = new Set([...example.matchAll(/^([A-Z_][A-Z0-9_]*)=/gm)].map((match) => match[1]));
    for (const match of source.matchAll(/\$\{([A-Z_][A-Z0-9_]*):\?/g)) {
      expect(keys.has(match[1])).toBe(true);
    }
    expect(example).toContain("JWT_SECRET=\n");
    expect(example).toContain("POSTGRES_PASSWORD=\n");
    expect(example).toContain("RUSTFS_SECRET_KEY=\n");
  });
});
