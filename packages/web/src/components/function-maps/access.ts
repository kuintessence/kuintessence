import type { PlatformCapability } from "@kuintessence/shared/browser";
import type { LocalCapabilities } from "../../lib/local-mode";
import { canCreateWorkflow } from "../../lib/workflow-access";
import {
  canUseWorkspaceIdentity,
  canUseWorkspaceNavItem,
  WORKSPACE_IDENTITIES,
} from "../workspace-navigation";
import type { FunctionMap, MapNode } from "./model";

export interface MapAccess {
  role: string | null;
  local: boolean;
  localCapabilities: LocalCapabilities | null;
  platform: ReadonlySet<PlatformCapability>;
  federation: ReadonlySet<string>;
  ready: boolean;
}
const FEDERATION_READ: Record<string, string> = {
  tasks: "delegation.read",
  market: "market.read",
  agreements: "agreement.read",
  assets: "asset.read",
  commercial: "agreement.read",
  delivery: "asset.read",
  cases: "disclosure.receive",
  logistics: "media.logistics",
};
export function mapNavigationPath(path: string) {
  if (path === "/jobs/new") return "/jobs";
  if (path === "/workflows/new") return "/workflows";
  return path;
}

export function canSeeMapRoute(route: string, access: MapAccess): boolean {
  if (!access.ready) return false;
  const [path = "", hash = ""] = route.split("#");
  if (path === "/federation") {
    return !access.local && access.federation.has(FEDERATION_READ[hash] ?? "agreement.read");
  }
  if (path === "/settings" && /^(security|infrastructure)(\/|$)/.test(hash)) {
    return (
      !access.local &&
      access.platform.has("workspace.platform.manage") &&
      (access.role === "platform_admin" || access.role === "super_admin") &&
      (hash !== "infrastructure/cost-rates" || access.role === "super_admin")
    );
  }
  if (path === "/operations") {
    if (hash === "audit") return access.platform.has("audit.view");
    if (hash === "metering") return access.platform.has("metering.report.view");
    if (hash === "governance") return access.platform.has("workspace.platform.manage");
  }
  if (path === "/workflows/new" && !canCreateWorkflow(access.local, access.platform)) return false;
  return WORKSPACE_IDENTITIES.some(
    (identity) =>
      canUseWorkspaceIdentity(
        identity,
        access.role,
        access.local,
        access.localCapabilities,
        access.platform,
      ) &&
      identity.sections.some((section) =>
        section.items.some(
          (item) =>
            item.to === mapNavigationPath(path) &&
            (!hash || !item.hash || hash === item.hash) &&
            canUseWorkspaceNavItem(
              item,
              access.role,
              access.local,
              access.localCapabilities,
              access.platform,
            ),
        ),
      ),
  );
}
export function visibleMap(model: FunctionMap, access: MapAccess): FunctionMap {
  // A link to another workspace cannot grant access to the current federation panel.
  if (model.host.startsWith("/federation#") && !canSeeMapRoute(model.host, access)) {
    return { ...model, nodes: [], edges: [] };
  }
  const canReviewSoftware = access.role === "platform_admin" || access.role === "super_admin";
  const nodes: MapNode[] = [];
  for (const node of model.nodes) {
    if (node.capability && !access.federation.has(node.capability)) continue;
    if (canSeeMapRoute(node.route, access)) {
      if (access.local && node.localInstructions) {
        nodes.push({ ...node, ...node.localInstructions });
      } else if (node.applicantSection && !canReviewSoftware) {
        nodes.push({
          ...node,
          section: node.applicantSection,
          summary: node.applicantSummary ?? node.summary,
          purpose: node.applicantSummary ?? node.purpose,
        });
      } else {
        nodes.push(node);
      }
    } else if (node.reviewStatus && canSeeMapRoute(node.reviewStatus.route, access)) {
      // Applicants follow the same approval step in their own request history.
      nodes.push({ ...node, ...node.reviewStatus });
    }
  }
  const ids = new Set(nodes.map((node) => node.id));
  return {
    ...model,
    nodes,
    edges: model.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
  };
}
// Preserve scope parameters, never login tokens, paging, or IDs from an unrelated object.
export function mapDestination(node: MapNode, search: Record<string, unknown>) {
  const [to = "/", hash = ""] = node.route.split("#");
  const scope: Record<string, unknown> = {};
  for (const key of ["tenantId", "projectId", "region", "providerOrgId", "orgId"]) {
    if (typeof search[key] === "string") scope[key] = search[key];
  }
  if (to === "/interconnect" && typeof search.organizationId === "string") {
    scope.organizationId = search.organizationId;
  }
  if (node.id === "g04.n4") scope.picker = true;
  return { to, hash, search: scope };
}
