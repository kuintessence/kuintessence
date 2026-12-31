const { describe, expect, test } = require("bun:test");
const { readFileSync, existsSync } = require("node:fs");
const { resolve } = require("node:path");
const { runInNewContext } = require("node:vm");
const { parse } = require("yaml");

const root = resolve(__dirname, "..");
const workflow = parse(readFileSync(resolve(root, ".github/workflows/build-images.yml"), "utf8"));
const job = workflow.jobs.images;
const resolver = job.steps.find((step) => step.id === "image");
const revision = "a".repeat(40);

test("AIO CI builds an opt-in offline artifact without publication or deployment", () => {
  const delivery = parse(
    readFileSync(resolve(root, ".github/workflows/federation-compose.yml"), "utf8"),
  );
  const bundle = delivery.jobs["offline-bundle"];
  expect(bundle.if).toBe(
    "github.event_name == 'workflow_dispatch' && inputs.build_offline_bundle == true",
  );
  expect(delivery.on.workflow_dispatch.inputs.build_offline_bundle.default).toBe(false);
  expect(delivery.permissions).toEqual({ contents: "read" });
  expect(bundle.needs).toBe("configuration");
  expect(JSON.stringify(bundle.env)).not.toContain("runner.temp");
  expect(delivery.jobs.images.if).toBe("inputs.build_offline_bundle != true");
  const commands = bundle.steps.map((step) => step.run || "").join("\n");
  for (const action of ["build", "export", "verify"]) {
    expect(commands).toContain(`python3 deploy/federation/offline.py ${action}`);
  }
  expect(commands).not.toMatch(/docker push|remote\.sh|offline\.py (up|admin|load)/);
  expect(
    bundle.steps.find((step) => step.uses === "actions/upload-artifact@v7").with[
      "if-no-files-found"
    ],
  ).toBe("error");
});

test("only a complete documentation diff from a successful main deployment can skip images", async () => {
  const script = workflow.jobs.plan.steps.find((step) => step.id === "scope").with.script;
  const baseline = "b".repeat(40);
  const docs = { filename: "packages/server/AGENTS.md" };
  async function publish(files, state = "success", eventName = "push") {
    const outputs = {};
    const repos = {
      listDeployments: () => ({ data: [{ id: 1, task: "deploy", sha: baseline }] }),
      listDeploymentStatuses: () => ({
        data: [{ state, log_url: "https://github.com/example/repo/actions/runs/1/job/2" }],
      }),
      compareCommitsWithBasehead: ({ basehead }) => {
        expect(basehead).toBe(`${baseline}...${revision}`);
        return { data: { status: "ahead", files } };
      },
    };
    const actions = {
      getJobForWorkflowRun: () => ({
        data: {
          name: "Deploy main via SSH",
          head_branch: "main",
          head_sha: baseline,
          workflow_name: workflow.name,
          conclusion: "success",
        },
      }),
    };
    await runInNewContext(`(async () => { ${script} })()`, {
      context: { eventName, workflow: workflow.name, sha: revision, repo: {} },
      github: { rest: { repos, actions } },
      core: {
        setOutput: (name, value) => {
          outputs[name] = value;
        },
        summary: { addRaw: () => ({ write() {} }) },
      },
    });
    return outputs.publish;
  }
  expect(job.needs).toBe("plan");
  expect(job.if).toBe("needs.plan.outputs.publish == 'true'");
  expect(await publish([docs, { filename: "docs/ui-components.md" }])).toBe("false");
  expect(await publish([docs, { filename: "packages/server/src/index.ts" }])).toBe("true");
  expect(await publish([{ ...docs, previous_filename: "bun.lock" }])).toBe("true");
  expect(await publish(Array(300).fill(docs))).toBe("true");
  expect(await publish([docs], "failure")).toBe("true");
  expect(await publish([docs], "success", "release")).toBe("true");
});

async function tags(eventName, ref, payload = {}, component = "server") {
  const outputs = {};
  await runInNewContext(`(async () => { ${resolver.with.script} })()`, {
    context: {
      eventName,
      ref,
      payload,
      sha: revision,
      repo: { owner: "Example", repo: "Kuintessence" },
    },
    process: { env: { COMPONENT: component } },
    core: {
      setOutput: (name, value) => {
        outputs[name] = value;
      },
    },
  });
  expect(outputs.cache).toBe(`ghcr.io/example/kuintessence-buildcache:production-${component}`);
  return outputs.tags.split("\n");
}

function release(tag, prerelease = false, draft = false) {
  return { action: "published", release: { tag_name: tag, prerelease, draft } };
}

describe("production image publication", () => {
  test("main publishes main and pinned revision tags for each production component", async () => {
    expect(job.strategy.matrix.include.map((entry) => entry.component)).toEqual([
      "server",
      "registry",
      "web",
      "db-migrate",
      "federation-gateway",
      "fabric-adapter",
      "fabric-chaincode",
      "fabric-tools",
    ]);
    for (const entry of job.strategy.matrix.include) {
      expect(existsSync(resolve(root, entry.dockerfile))).toBe(true);
      expect(await tags("push", "refs/heads/main", {}, entry.component)).toEqual([
        `ghcr.io/example/kuintessence-${entry.component}:main`,
        `ghcr.io/example/kuintessence-${entry.component}:sha-${revision}`,
      ]);
    }
  });

  test("only main updates production cache refs and PR image checks only import them", () => {
    const build = job.steps.find((step) => step.id === "build").with;
    expect(build["cache-from"]).toContain(`type=registry,ref=\${{ steps.image.outputs.cache }}`);
    expect(build["cache-to"]).toContain("github.event_name == 'push' &&");
    expect(build["cache-to"]).toContain("steps.image.outputs.cache) || ''");
    for (const [file, id] of [
      ["federation-compose", "images"],
      ["server-agent-bundle", "bundle"],
    ]) {
      const source = readFileSync(resolve(root, `.github/workflows/${file}.yml`), "utf8");
      const pr = parse(source).jobs[id];
      expect(pr.permissions.packages).toBe("read");
      const image = pr.steps.find((step) => step.uses === "docker/build-push-action@v7").with;
      expect(image["cache-from"]).toContain(":production-");
      expect(image["cache-to"]).toBeUndefined();
    }
  });

  test("shared Fabric Dockerfile selects the correct runtime targets", () => {
    for (const [component, target] of [
      ["fabric-adapter", "adapter"],
      ["fabric-chaincode", "chaincode"],
    ]) {
      expect(job.strategy.matrix.include.find((entry) => entry.component === component)).toEqual({
        component,
        dockerfile: "deploy/federation/runtime.Dockerfile",
        target,
      });
    }
    const build = job.steps.find((step) => step.uses === "docker/build-push-action@v7").with;
    expect(build.target).toBe(`\${{ matrix.target || '' }}`);
    expect(build.labels).toContain(`org.opencontainers.image.revision=\${{ github.sha }}`);
  });

  test.each(["v1.2.3", "1.2.3", "release-2026.10"])(
    "stable release preserves Git tag %s and moves latest to the same build",
    async (tag) => {
      expect(await tags("release", `refs/tags/${tag}`, release(tag))).toEqual([
        `ghcr.io/example/kuintessence-server:${tag}`,
        "ghcr.io/example/kuintessence-server:latest",
      ]);
    },
  );

  test("prereleases do not move latest", async () => {
    expect(await tags("release", "refs/tags/v2.0.0-rc.1", release("v2.0.0-rc.1", true))).toEqual([
      "ghcr.io/example/kuintessence-server:v2.0.0-rc.1",
    ]);
  });

  test.each(["main", "latest", "release/v1.0.0", "v1+build", "", "a".repeat(129)])(
    "rejects reserved or incompatible Git tag %s instead of silently renaming it",
    async (tag) => {
      await expect(tags("release", `refs/tags/${tag}`, release(tag))).rejects.toThrow();
    },
  );

  test("rejects other branches, tag pushes and unpublished releases", async () => {
    await expect(tags("push", "refs/heads/feature")).rejects.toThrow();
    await expect(tags("push", "refs/tags/v1.0.0")).rejects.toThrow();
    await expect(tags("pull_request", "refs/pull/1/merge")).rejects.toThrow();
    await expect(
      tags("release", "refs/tags/v1.0.0", release("v1.0.0", false, true)),
    ).rejects.toThrow();
    await expect(
      tags("release", "refs/tags/v1.0.0", {
        ...release("v1.0.0"),
        action: "created",
      }),
    ).rejects.toThrow();
  });

  test("publication uses the event commit and disables preview login", () => {
    expect(workflow.on).toEqual({
      push: { branches: ["main"] },
      release: { types: ["published"] },
    });
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
    expect(job.steps.find((step) => step.uses === "actions/checkout@v7").with).toEqual({
      ref: `\${{ github.sha }}`,
      "persist-credentials": false,
    });
    const build = job.steps.find((step) => step.uses === "docker/build-push-action@v7").with;
    expect(build.push).toBe(true);
    expect(build.tags).toBe(`\${{ steps.image.outputs.tags }}`);
    expect(build["build-args"].trim().split("\n")).toEqual([
      "VITE_PREVIEW_LOGIN=false",
      `KQ_BUILD_REVISION=\${{ github.sha }}`,
    ]);
    expect(build.platforms).toBe("linux/amd64");
  });
});
