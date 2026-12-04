const { positiveInteger } = require("./gate.cjs");
const MARKER = "<!-- kq-k3s-preview -->";

async function notice({ github, context, core }, state, prValue, sha) {
  const pr = positiveInteger(prValue, "PR");
  const messages = {
    success: "HTTPS 与入口认证检查通过。",
    inspection: "部署完成，HTTPS 与入口认证待检查。",
    "inspection-failed": "部署未通过，等待人工检查。",
    inactive: "预览已清理。",
  };
  if (!Object.hasOwn(messages, state)) throw new Error("Invalid preview state");
  if (state !== "inactive" && !/^[a-f0-9]{40}$/.test(sha)) throw new Error("Invalid revision");
  const status = messages[state];
  const body = [MARKER, "### Kuintessence PR Preview", status];
  if (state !== "inactive") body.push(`提交 \`${sha}\``);
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...context.repo, issue_number: pr, per_page: 100,
  });
  const previous = comments.find((comment) =>
    comment.user?.login === "github-actions[bot]" && comment.body?.startsWith(MARKER));
  if (previous) {
    await github.rest.issues.updateComment({ ...context.repo, comment_id: previous.id, body: body.join("\n\n") });
  } else {
    await github.rest.issues.createComment({ ...context.repo, issue_number: pr, body: body.join("\n\n") });
  }
  if (state === "inactive") {
    const deployments = await github.paginate(github.rest.repos.listDeployments, {
      ...context.repo, environment: `pr-${pr}`, per_page: 100,
    });
    for (const deployment of deployments) {
      await github.rest.repos.createDeploymentStatus({
        ...context.repo, deployment_id: deployment.id, state: "inactive",
        description: "Preview namespace removed",
      });
    }
  }
  await core.summary.addHeading(`PR #${pr} preview`).addRaw(status).write();
}

module.exports = { notice };
