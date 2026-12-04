const { describe, expect, test } = require("bun:test");
const { notice } = require("./notice.cjs");

const MARKER = "<!-- kq-k3s-preview -->";
const sha = "a".repeat(40);
const url = "https://preview.example.invalid";

function fixture(comments = []) {
  const calls = [];
  const summary = [];
  const context = { repo: { owner: "example", repo: "project" } };
  const github = {
    rest: {
      issues: {
        listComments: "comments",
        createComment: async (options) => { calls.push(["create", options]); },
        updateComment: async (options) => { calls.push(["update", options]); },
      },
      repos: {
        listDeployments: "deployments",
        createDeploymentStatus: async (options) => { calls.push(["status", options]); },
      },
    },
    paginate: async (method, options) => {
      calls.push([method, options]);
      if (method === "comments") return comments;
      if (method === "deployments") return [{ id: 101 }, { id: 102 }];
      throw new Error(`Unexpected pagination method: ${method}`);
    },
  };
  const core = { summary: {
    addHeading(value) { summary.push(["heading", value]); return this; },
    addRaw(value) { summary.push(["raw", value]); return this; },
    async write() { summary.push(["write"]); },
  } };
  return { github, context, core, calls, summary };
}

describe("preview notices", () => {
  test.each([
    ["success", "HTTPS 与入口认证检查通过。"],
    ["inspection", "部署完成，HTTPS 与入口认证待检查。"],
    ["inspection-failed", "部署未通过，等待人工检查。"],
  ])("%s publishes only the status and revision", async (state, status) => {
    const f = fixture();
    await notice(f, state, "17", sha);
    expect(f.calls.map(([kind]) => kind)).toEqual(["comments", "create"]);
    expect(f.calls[1][1]).toEqual({
      ...f.context.repo, issue_number: 17,
      body: [MARKER, "### Kuintessence PR Preview", status, `提交 \`${sha}\``].join("\n\n"),
    });
    expect(f.summary).toEqual([["heading", "PR #17 preview"], ["raw", status], ["write"]]);
  });

  test("rejects an unverified revision before publishing", async () => {
    const f = fixture();
    await expect(notice(f, "success", 17, url)).rejects.toThrow("Invalid revision");
    expect(f.calls).toEqual([]);
  });

  test("explicit cleanup replaces inspection copy and marks every PR deployment inactive", async () => {
    const f = fixture([
      { id: 1, user: { login: "member" }, body: MARKER },
      { id: 2, user: { login: "github-actions[bot]" }, body: "unrelated" },
      { id: 3, user: { login: "github-actions[bot]" }, body: `${MARKER}\n${url}` },
    ]);
    await notice(f, "inactive", "17");
    expect(f.calls.map(([kind]) => kind)).toEqual([
      "comments", "update", "deployments", "status", "status",
    ]);
    expect(f.calls[1][1]).toMatchObject({ ...f.context.repo, comment_id: 3 });
    expect(f.calls[1][1].body).toBe([MARKER, "### Kuintessence PR Preview", "预览已清理。"].join("\n\n"));
    expect(f.calls[2][1]).toEqual({
      ...f.context.repo, environment: "pr-17", per_page: 100,
    });
    expect(f.calls.slice(3)).toEqual([101, 102].map((id) => ["status", {
      ...f.context.repo, deployment_id: id, state: "inactive",
      description: "Preview namespace removed",
    }]));
    expect(f.summary).toEqual([
      ["heading", "PR #17 preview"], ["raw", "预览已清理。"], ["write"],
    ]);
  });

  test.each(["0", "-1", "../17", "17\n18", "00017", "17;exit"])(
    "rejects invalid PR %s before touching comments, deployments or the summary",
    async (pr) => {
      const f = fixture();
      await expect(notice(f, "inspection", pr, sha)).rejects.toThrow("Invalid PR");
      expect(f.calls).toEqual([]);
      expect(f.summary).toEqual([]);
    },
  );
});
