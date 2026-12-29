// Keep the fields used for the displayed subject and for search in the same order.
// Paths are relative to diff. Do not search arbitrary fields in the change payload.
export const auditSubjectGroups = [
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
  "platform.user.create",
  "platform.user.update",
  "platform.user.status",
  "platform.user.delete",
  ...auditSubjectGroups.flatMap((group) => group.actions),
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
