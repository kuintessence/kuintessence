// Keep the fields used for the displayed subject and for search in the same order.
// Paths are relative to diff. Do not search arbitrary fields in the change payload.
export const auditSubjectGroups = [
  {
    actions: ["software.asset.submit", "software.asset.review", "software.asset.lifecycle"],
    paths: ["after.name", "before.name"],
  },
  {
    actions: ["software.asset.fork_official"],
    paths: ["after.source.name", "before.name"],
  },
  {
    actions: ["software.access_request.review"],
    paths: ["after.asset.name", "before.asset.name"],
  },
  {
    actions: ["cluster_file_root.create", "cluster_file_root.update", "cluster_file_root.delete"],
    paths: ["after.label", "before.label"],
  },
  {
    actions: [
      "compute-provider",
      "interconnect.center",
      "interconnect.cluster",
      "interconnect.link",
    ].flatMap((resource) =>
      ["create", "update", "delete", "delete.update"].map((verb) => `${resource}.${verb}`),
    ),
    paths: ["after.name", "before.name", "after.metadata.name", "before.metadata.name"],
  },
  {
    actions: [
      "sandbox.execution-account.create",
      "sandbox.execution-account.allowed-queues.update",
    ],
    paths: ["after.displayName", "before.displayName"],
  },
  {
    actions: ["netdrive.file.move"],
    paths: ["before.path", "after.path"],
    separator: " → ",
  },
  {
    actions: [
      "netdrive.upload-url.mint",
      "netdrive.multipart.init",
      "netdrive.multipart.complete",
      "netdrive.multipart.abort",
      "netdrive.file.commit",
      "netdrive.file.delete",
      "job.create",
      "job.submit",
      "job.cancel",
      "ssh.session_open",
      "ssh.session_close",
      "automation.credential.create",
      "automation.credential.revoke",
      "sso.config.update",
    ],
    paths: ["after.path", "before.path"],
  },
];

export const auditActionCodes = [
  "ssh.credential.update",
  "ssh.credential.delete",
  "ssh.recording.access",
  "ssh.recording.delete",
  "ssh.session.force_close",
  "queue.registry.create",
  "queue.registry.update",
  "queue.registry.delete",
  "sandbox.execution-account.status",
  "data.disclosure_policy.update",
  "authz.audit_capability.grant",
  "authz.audit_capability.revoke",
  "sandbox.runtime.create",
  "sandbox.script.create",
  "sandbox.script.revision.create",
  "agent.registration_token.create",
  "agent.registration.complete",
  "agent.heartbeat.timeout",
  "agent_cert_issued",
  "agent_cert_revoked",
  "federation.capability.set",
  "software.access_request.create",
  "software.asset.grants.replace",
  "software.asset.grants.complete_downstream",
  "software.policy.upsert",
  "software.spec.distribute",
  "software.operation.close-interrupted",
  "sandbox.account-mapping.request",
  "sandbox.account-mapping.withdraw",
  "sandbox.account-mapping.approved",
  "sandbox.account-mapping.rejected",
  "sandbox.account-mapping.revoked",
  "sandbox.account-mapping.default",

  "platform.user.create",
  "platform.user.update",
  "platform.user.status",
  "platform.user.delete",
  ...auditSubjectGroups.flatMap((group) => group.actions),
  "job.logs.read",
  "storage.quota.request.create",
  "storage.quota.request.approved",
  "storage.quota.request.rejected",
  "storage.quota.request.cancelled",
  "preferences.cluster_cost_rates.update",
];

export interface AuditSearchFields {
  action: boolean;
  actor: boolean;
  target: boolean;
  subject: boolean;
  createdAt: boolean;
}
