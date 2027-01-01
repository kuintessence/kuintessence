import { createHash } from "node:crypto";
import { type NativeRequest, replayNativeRequest } from "../services/job-service";
import type { ModuleScanService } from "../services/module-scan";
// `/api/cp/*` REST surface for the Compute Center console.
//
// Every route here applies `cpRbac()` middleware, which sets `cpScope`
// on the Hono context. Handlers read `cpScope` and pass it to the
// CpConsoleService for tenant-scoped operations.

import { jobs, type NativeProfile, nativeAccessRequests, type PgDb } from "@kuintessence/db";
import {
  AppError,
  canonicalJson,
  decideSpackPolicy,
  EnvironmentModuleSchema,
  ErrorCode,
  hasRole,
  type JobSubmit,
  ModuleInventorySnapshotSchema,
  ModuleScanSettingsSchema,
  RecipeCommitSchema,
  RecipeRepositoryIdSchema,
  type RoleName,
  siteReleaseDigestSchema,
} from "@kuintessence/shared";
import { and, eq, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requirePlatformPermission } from "../authz/platform-guard";
import type { AuthzService } from "../authz/service";
import { CpRbacError, type CpScope, cpRbac, deriveCpScope } from "../middleware/cp-rbac";
import type { BoundPrincipal } from "../middleware/principal-binder";
import type { PreferenceService } from "../preferences/preference-service";
import type { AgentRegistrationService } from "../services/agent-registration";
import type { CpConsoleService } from "../services/cp-console";
import {
  isLegacyCpGovernanceWrite,
  rejectLegacyCpGovernanceWrite,
} from "../services/cp-governance-write-gate";
import {
  DataDisclosurePolicyInputSchema,
  type DataDisclosurePolicyService,
} from "../services/data-disclosure-policies";
import type {
  CpDataImportInput,
  DataAccessReviewInput,
  DataMarketService,
} from "../services/data-market";
import type { ModuleInventoryService } from "../services/module-inventory";
import {
  accessCatalog,
  accessScope,
  firstSitePlan,
  firstSiteRequest,
  grantPlan,
  NativeAccessInput,
} from "../services/native-access";
import { ExternalChecks, externalVerification } from "../services/native-externals";
import {
  applyNativeProfile,
  nativeBaseDag,
  nativeHistoryPage,
  nativeProfileHistory,
  requireProfileQueue,
  verifiedNativeReceipt,
} from "../services/native-profiles";
import {
  buildManifest,
  nativeBuildRevision,
  nativeBuilds,
  nativePullCommand,
  prepareNativeBuild,
  profileForBuild,
} from "../services/native-spack-builds";
import { currentNativePlan, nativeTrialHistory, trialJob } from "../services/native-trial";
import type { SoftwareAvailabilityService } from "../services/software-availability";
import type { SoftwareOperationService, SoftwareOperationView } from "../software-governance";
import type { SourceAuditProofs } from "../software-governance/source-audit-proofs";
import type { CertIssuanceService } from "./admin-agents";
import {
  CpDataImportInputSchema,
  DataMarketAssetInputSchema,
  DataMarketReplicaInputSchema,
} from "./data-market";

export interface CpRoutesDeps {
  nativeBuild?: {
    db: PgDb;
    directory?: string;
    pull: (agentId: string, command: string) => Promise<void>;
    submit: (
      c: Context,
      job: JobSubmit,
      profile?: NativeProfile,
      trial?: { agentId: string; orgId: string },
      request?: NativeRequest,
    ) => Promise<{ id: string }>;
  };
  moduleScan?: ModuleScanService;
  moduleInventory?: Pick<ModuleInventoryService, "snapshot">;
  preferences?: Pick<PreferenceService, "loadGlobal" | "resolveAgentCostRates">;
  consoleService: CpConsoleService;
  availability?: SoftwareAvailabilityService;
  softwareOperations?: SoftwareOperationService;
  sourceAuditProofs?: SourceAuditProofs;
  agentRegistration?: AgentRegistrationService;
  agentCerts?: Pick<CertIssuanceService, "listCerts" | "revokeCert">;
  authz?: AuthzService;
  dataMarket?: DataMarketService;
  dataPolicies?: DataDisclosurePolicyService;
}

const SoftwarePolicyEditSchema = z.object({
  cluster: z.string().min(1),
  list: z.enum(["whitelist", "blacklist"]),
  specs: z.array(z.string()).min(0).max(2000),
});

const InstallModeSchema = z.enum([
  "preinstalled-only",
  "trusted-public-auto-install",
  "explicit-install-grant",
]);

const MirrorSchema = z.object({
  name: z.string().min(1),
  url: z.string().min(1),
  priority: z.number().int().nonnegative().optional(),
});

const PolicyOverlayBaseSchema = z.object({
  providerOrgId: z.string().uuid().optional(),
  installMode: InstallModeSchema,
  allowList: z.array(z.string()).default([]),
  denyList: z.array(z.string()).default([]),
  lockEnabled: z.boolean(),
  trustedPublicAutoInstall: z.boolean().default(false),
  usecaseDefaultAllow: z.boolean().default(true),
  usecaseAllowList: z.array(z.string()).default([]),
  usecaseDenyList: z.array(z.string()).default([]),
  mirrors: z.array(MirrorSchema).default([]),
  preinstallList: z.array(z.string()).default([]),
});

const PolicyOverlaySchema = PolicyOverlayBaseSchema.superRefine(validatePolicyOverlayConflicts);
const AgentPolicyOverlaySchema = PolicyOverlayBaseSchema.omit({
  providerOrgId: true,
}).superRefine(validatePolicyOverlayConflicts);
const ClusterPolicyOverlaySchema = PolicyOverlayBaseSchema.omit({
  providerOrgId: true,
}).superRefine(validatePolicyOverlayConflicts);

const AvailabilityPreviewSchema = z.object({
  rawSpec: z.string().trim().min(1),
  usecaseRef: z
    .object({
      id: z.string().optional(),
      name: z.string().optional(),
      version: z.string().optional(),
    })
    .optional(),
  targetAgentIds: z.array(z.string()).optional(),
  installable: z.boolean().default(true),
});

const SoftwareOperationActionSchema = z.enum([
  "install",
  "uninstall",
  "load",
  "import_preinstalled",
]);
const MAX_SOFTWARE_OPERATION_BATCH_SPECS = 200;
const MAX_SOFTWARE_OPERATION_BATCH_RAW_LINES = 2000;

const SoftwareOperationRequestSchema = z.object({
  agentId: z.string().min(1),
  action: SoftwareOperationActionSchema,
  spec: z.string().trim().min(1),
});

const SoftwareOperationBatchRequestSchema = z.object({
  agentId: z.string().min(1),
  action: z.enum(["install", "import_preinstalled"]),
  specs: z.array(z.string()).min(1).max(MAX_SOFTWARE_OPERATION_BATCH_RAW_LINES),
});

const SoftwareOperationListQuerySchema = z
  .object({
    recipeRepositoryId: RecipeRepositoryIdSchema.optional(),
    recipeCommit: RecipeCommitSchema.optional(),
    agentId: z.string().optional(),
    action: SoftwareOperationActionSchema.optional(),
    status: z.enum(["queued", "running", "succeeded", "failed", "rejected"]).optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
  })
  .refine(
    (q) => Boolean(q.recipeCommit) === Boolean(q.recipeRepositoryId),
    "Recipe repository and commit must be specified together",
  );

const SoftwareOperationMaintenanceSchema = z
  .object({
    expectedUpdatedAt: z.string().datetime(),
    workersStopped: z.literal(true),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

const PreinstalledMappingReviewSchema = z.object({
  agentId: z.string().min(1),
  expectedStatus: z.literal("pending").optional(),
  decision: z.enum(["approve", "reject"]),
});

const UsersListQuerySchema = z.object({
  search: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const UserSuspendSchema = z.object({ suspended: z.boolean() });
const UserQuotaSchema = z.object({ quota: z.number().int().min(0) });

const AuditSearchSchema = z.object({
  from: z.string(),
  to: z.string(),
  text: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const AgentRegistrationTokenCreateSchema = z.object({
  resourceClusterId: z.string().uuid(),
  providerOrgId: z.string().uuid().optional(),
  agentId: z.string().min(1).max(255),
  siteName: z.string().min(1).max(255),
  expiresInSec: z
    .number()
    .int()
    .min(60)
    .max(30 * 24 * 60 * 60)
    .default(24 * 60 * 60),
});

const AgentCertRevokeSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
});

// A platform administrator can also submit through the provider review queue.
// The caller cannot choose a published lifecycle or place a non-public asset in that queue.
const CpDataAssetInputSchema = DataMarketAssetInputSchema.extend({
  lifecycle: z.literal("reviewing").optional(),
}).refine((asset) => !asset.lifecycle || asset.visibility === "public");

const CpDataPageQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).default(0),
    query: z.string().trim().min(1).max(200).optional(),
    tag: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

const CpDataAccessRequestQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).default(0),
    status: z.enum(["pending", "approved", "rejected", "canceled", "expired"]).optional(),
  })
  .strict();

const CpDataAccessReviewSchema = z.discriminatedUnion("decision", [
  z
    .object({
      decision: z.literal("approve"),
      reason: z.string().trim().min(1).max(2000).optional(),
      expiresAt: z
        .string()
        .datetime()
        .transform((value) => new Date(value))
        .optional(),
    })
    .strict(),
  z
    .object({
      decision: z.literal("reject"),
      reason: z.string().trim().min(1).max(2000).optional(),
    })
    .strict(),
]);

const AGENT_REGISTRATION_SCHEDULERS = ["slurm", "pbs-pro", "torque", "kubernetes"] as const;

export function buildCpRouter(deps: CpRoutesDeps) {
  const r = new Hono<{ Variables: { principal?: unknown; cpScope?: CpScope } }>();
  r.use(
    "*",
    cpRbac({
      allowEmptyScope: deps.authz?.mode === "enforce" ? isDeferredCpAgentAuthorizationRoute : false,
    }),
  );
  r.use("*", async (c, next) => {
    const scope = c.get("cpScope") as CpScope;
    if (scope.principal.role === "operator") {
      // Dataset access still requires provider membership, even for a global operator.
      if (/\/data(?:\/|$)/.test(c.req.path)) {
        const principal = c.get("principal") as BoundPrincipal;
        try {
          c.set(
            "cpScope",
            deriveCpScope(
              { ...principal, role: "user" },
              {
                activeOrganizationId: c.req.header("x-kq-active-organization"),
              },
            ),
          );
        } catch (error) {
          if (error instanceof CpRbacError)
            throw new AppError(ErrorCode.FORBIDDEN, error.message, error.status);
          throw error;
        }
      }
      await requirePlatformPermission(
        c,
        deps.authz,
        c.req.method === "GET" ? "view" : "operate",
        "cp-platform-operations",
      );
    }
    if (isCpMutation(c.req.method, c.req.path)) {
      const scope = c.get("cpScope") as CpScope;
      const resourceAuthorization = cpResourceMutationAuthorization(c.req.method, c.req.path);
      const requiresLocalManage =
        resourceAuthorization === null ||
        (resourceAuthorization === "manage" && deps.authz?.mode !== "enforce");
      if (requiresLocalManage) requireCpManage(scope);
      if (isLegacyCpGovernanceWrite(c.req.method, c.req.path)) {
        rejectLegacyCpGovernanceWrite();
      }
      requireActiveOrganizationForCpMutation(scope);
    }
    await next();
  });

  r.get("/dashboard", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const kpis = await deps.consoleService.getDashboardKpis(scope);
    return c.json({ kpis });
  });

  r.post("/data/assets", async (c) => {
    const service = requireDataMarket(deps);
    const scope = c.get("cpScope") as CpScope;
    const body = CpDataAssetInputSchema.parse(await c.req.json());
    const providerOrgId = requireCpDataMutationOrganization(scope);
    if (body.providerOrgId && body.providerOrgId !== providerOrgId) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        "Provider data assets must belong to the active organization",
        403,
      );
    }
    const asset = await service.createProviderAsset(
      cpDataActor(c, scope),
      {
        ...body,
        providerOrgId,
      },
      requireCpIdempotencyKey(c),
    );
    return c.json({ success: true, data: asset }, 201);
  });

  r.get("/data/assets", async (c) => {
    const service = requireDataMarket(deps);
    const scope = c.get("cpScope") as CpScope;
    const data = await service.listProviderAssets(cpDataActor(c, scope), parseCpDataPageQuery(c));
    return c.json({ success: true, data });
  });

  r.get("/data/assets/:assetId/versions", async (c) => {
    const service = requireDataMarket(deps);
    const scope = c.get("cpScope") as CpScope;
    const data = await service.listProviderVersions(
      cpDataActor(c, scope),
      c.req.param("assetId"),
      parseCpDataPageQuery(c),
    );
    return c.json({ success: true, data });
  });

  r.get("/data/versions/:versionId/replicas", async (c) => {
    const service = requireDataMarket(deps);
    const scope = c.get("cpScope") as CpScope;
    const data = await service.listProviderReplicas(
      cpDataActor(c, scope),
      c.req.param("versionId"),
      parseCpDataPageQuery(c),
    );
    return c.json({ success: true, data });
  });

  r.on(["GET", "POST"], "/data/versions/:versionId/disclosure-policy", async (c) => {
    if (!deps.dataPolicies)
      throw new AppError(ErrorCode.INTERNAL_ERROR, "DATA_POLICY_UNAVAILABLE", 503);
    if (c.get("automation" as never))
      throw new AppError(ErrorCode.FORBIDDEN, "A human session is required", 403);
    const scope = c.get("cpScope") as CpScope;
    const actor = cpDataActor(c, scope);
    const versionId = z.uuid().parse(c.req.param("versionId"));
    c.header("cache-control", "no-store");
    const data =
      c.req.method === "GET"
        ? await deps.dataPolicies.read(actor, versionId)
        : await deps.dataPolicies.write(
            actor,
            versionId,
            DataDisclosurePolicyInputSchema.parse(await c.req.json()),
          );
    return c.json({ success: true, data });
  });

  r.post("/data/versions/:versionId/replicas", async (c) => {
    const service = requireDataMarket(deps);
    const scope = c.get("cpScope") as CpScope;
    requireCpDataMutationOrganization(scope);
    const body = DataMarketReplicaInputSchema.parse(await c.req.json());
    const data = await service.createReplica(
      cpDataActor(c, scope),
      { versionId: c.req.param("versionId"), ...body },
      requireCpIdempotencyKey(c),
    );
    return c.json({ success: true, data }, 201);
  });

  r.post("/data/versions/:versionId/replicas/:replicaId/cancel", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    requireCpDataMutationOrganization(scope);
    await requireDataMarket(deps).cancelReplica(
      cpDataActor(c, scope),
      z.uuid().parse(c.req.param("versionId")),
      z.uuid().parse(c.req.param("replicaId")),
    );
    return c.json({ success: true, data: null });
  });

  r.get("/data/imports", async (c) => {
    const service = requireDataMarket(deps);
    const scope = c.get("cpScope") as CpScope;
    const data = await service.listProviderImports(cpDataActor(c, scope), parseCpDataPageQuery(c));
    return c.json({ success: true, data });
  });

  r.post("/data/assets/:assetId/imports/:importId/cancel", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    requireCpDataMutationOrganization(scope);
    await requireDataMarket(deps).cancelProviderImport(
      cpDataActor(c, scope),
      z.uuid().parse(c.req.param("assetId")),
      z.uuid().parse(c.req.param("importId")),
    );
    return c.json({ success: true, data: { status: "canceled" } });
  });

  r.post("/data/imports", async (c) => {
    const service = requireDataMarket(deps);
    const scope = c.get("cpScope") as CpScope;
    requireCpDataMutationOrganization(scope);
    const body = CpDataImportInputSchema.parse(await c.req.json());
    const data = await service.startProviderImport(
      cpDataActor(c, scope),
      body as CpDataImportInput,
      requireCpIdempotencyKey(c),
    );
    return c.json({ success: true, data }, 201);
  });

  r.get("/data/access-requests", async (c) => {
    const service = requireDataMarket(deps);
    const scope = c.get("cpScope") as CpScope;
    const data = await service.listProviderAccessRequests(
      cpDataActor(c, scope),
      parseCpDataAccessRequestQuery(c),
    );
    return c.json({ success: true, data });
  });

  r.get("/data/access-requests/:requestId", async (c) => {
    const service = requireDataMarket(deps);
    const scope = c.get("cpScope") as CpScope;
    const data = await service.getProviderAccessRequest(
      cpDataActor(c, scope),
      c.req.param("requestId"),
    );
    return c.json({ success: true, data });
  });

  r.post("/data/access-requests/:requestId/review", async (c) => {
    const service = requireDataMarket(deps);
    const scope = c.get("cpScope") as CpScope;
    requireCpDataMutationOrganization(scope);
    const body = CpDataAccessReviewSchema.parse(await c.req.json());
    const data = await service.reviewProviderAccessRequest(
      cpDataActor(c, scope),
      c.req.param("requestId"),
      body as DataAccessReviewInput,
    );
    return c.json({ success: true, data });
  });

  r.post("/data/access-requests/:requestId/revoke", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    requireCpDataMutationOrganization(scope);
    const { reason } = z
      .strictObject({ reason: z.string().trim().min(1).max(2000) })
      .parse(await c.req.json());
    await requireDataMarket(deps).revokeProviderAccess(
      cpDataActor(c, scope),
      z.uuid().parse(c.req.param("requestId")),
      reason,
    );
    return c.json({ success: true, data: null });
  });

  r.get("/software/policies", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const items = await deps.consoleService.listSoftwarePolicies(scope);
    return c.json({ items });
  });

  r.get("/software/overview", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const overview = await deps.consoleService.getSoftwareOverview(scope);
    return c.json(overview);
  });

  r.post("/software/policies", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const body = SoftwarePolicyEditSchema.parse(await c.req.json());
    await deps.consoleService.editSoftwarePolicy(scope, body);
    return c.json({ ok: true });
  });

  r.put("/software/policies/provider", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const body = PolicyOverlaySchema.parse(await c.req.json());
    const overview = await deps.consoleService.saveProviderSoftwarePolicy(scope, body);
    return c.json(overview);
  });

  r.put("/software/policies/clusters/:clusterId", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const body = ClusterPolicyOverlaySchema.parse(await c.req.json());
    const overview = await deps.consoleService.saveClusterSoftwarePolicy(
      scope,
      c.req.param("clusterId"),
      body,
    );
    return c.json(overview);
  });

  r.put("/software/policies/agents/:agentId", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const body = AgentPolicyOverlaySchema.parse(await c.req.json());
    const overview = await deps.consoleService.saveAgentSoftwarePolicy(
      scope,
      c.req.param("agentId"),
      body,
    );
    return c.json(overview);
  });

  const buildsPath = "/agents/:agentId/native-builds";
  r.use(buildsPath, bodyLimit({ maxSize: 512_000 }));
  r.on(["GET", "POST", "PUT"], buildsPath, async (c) => {
    const agentId = c.req.param("agentId");
    const scope = c.get("cpScope") as CpScope;
    const write = c.req.method !== "GET";
    await verifyCpAgentAccess(
      deps,
      scope,
      c,
      agentId,
      write ? "manage" : "operate",
      "cp-native-builds",
    );
    const view = (await deps.consoleService.getSoftwareOverview(scope)).agents.find(
      (a) => a.agentId === agentId,
    );
    if (!view?.providerOrgId)
      throw new AppError(ErrorCode.FORBIDDEN, "Agent outside provider scope", 403);
    const backend = deps.nativeBuild;
    if (c.req.method === "POST" && c.req.query("access") === "review")
      await requirePlatformPermission(c, deps.authz, "manage", "native-site-access-review");
    const buildPost = c.req.method === "POST" && !c.req.query("access") && !c.req.query("trial");
    const body = buildPost
      ? z
          .strictObject({
            spec: z.string().max(200),
            revision: siteReleaseDigestSchema,
            upstream: z.string().max(1024).optional(),
            baseJobId: z.uuid().optional(),
            externals: ExternalChecks.optional(),
          })
          .parse(await c.req.json())
      : undefined;
    const trial =
      c.req.method === "POST" && c.req.query("trial") === "1" && !c.req.query("access")
        ? z
            .strictObject({ jobId: z.uuid(), sample: z.string().min(1).max(100) })
            .parse(await c.req.json())
        : undefined;
    const intent = body ?? trial;
    const key = intent && c.req.header("Idempotency-Key");
    const request = key
      ? {
          id: z.uuid().parse(key),
          digest: createHash("sha256")
            .update(JSON.stringify([view.providerOrgId, agentId, intent]))
            .digest("hex"),
        }
      : undefined;
    if (request && backend) {
      const previous = await replayNativeRequest(backend.db, requireCanonicalCpActor(c), request);
      if (previous) return c.json({ id: previous.id }, 200);
    }
    const org = view.providerOrgId;
    if (!write && c.req.query("trialHistory") !== undefined) {
      const profile = z.uuid().parse(c.req.query("trialHistory"));
      const offset = z.coerce
        .number()
        .int()
        .min(0)
        .max(2147483647)
        .parse(c.req.query("offset") ?? 0);
      return c.json(
        backend
          ? await nativeTrialHistory(backend.db, org, agentId, profile, offset)
          : { items: [], more: false },
      );
    }
    const basePlans = await nativeBuilds(backend?.directory, org, agentId);
    if (backend?.directory) {
      const sites = await backend.db
        .select()
        .from(nativeAccessRequests)
        .where(
          and(
            accessScope(org, agentId),
            eq(nativeAccessRequests.kind, "site"),
            eq(nativeAccessRequests.state, "approved"),
          ),
        );
      for (const row of sites) basePlans.push(await firstSitePlan(backend.directory, row));
    }
    if (c.req.method === "POST" && c.req.query("access")) {
      if (!backend?.directory)
        throw new AppError(ErrorCode.INTERNAL_ERROR, "Native build service unavailable");
      const actor = requireCanonicalCpActor(c);
      if (c.req.query("access") === "request") {
        const raw = await c.req.json();
        if (raw?.kind === "site") {
          const input = firstSiteRequest.parse(raw);
          await requireProfileQueue(backend.db, {
            orgId: org,
            agentId,
            queueId: input.siteBinding.queueId,
          });
          if (basePlans.some((p) => p.queueId === input.siteBinding.queueId))
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              "This queue already has a site plan",
              409,
            );
          const base = createHash("sha256").update(canonicalJson(input)).digest("hex");
          await backend.db
            .insert(nativeAccessRequests)
            .values({ ...input, base, orgId: org, agentId, requestedBy: actor })
            .onConflictDoNothing();
          return c.json({ ok: true });
        }
        const input = NativeAccessInput.parse(raw);
        if (!basePlans.some((p) => nativeBuildRevision(p) === input.base))
          throw new AppError(ErrorCode.VALIDATION_ERROR, "Select a current site plan", 409);
        await backend.db
          .insert(nativeAccessRequests)
          .values({ ...input, orgId: view.providerOrgId, agentId, requestedBy: actor })
          .onConflictDoNothing();
      } else if (c.req.query("access") === "review") {
        const { id, decision } = z
          .strictObject({ id: z.uuid(), decision: z.enum(["approved", "rejected"]) })
          .parse(await c.req.json());
        const condition = and(
          accessScope(view.providerOrgId, agentId),
          eq(nativeAccessRequests.id, id),
          eq(nativeAccessRequests.state, "pending"),
        );
        const directory = backend.directory;
        await backend.db.transaction(async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`native-site:${org}:${agentId}`}, 0))`,
          );
          const [row] = await tx.select().from(nativeAccessRequests).where(condition);
          if (!row)
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              "Request already reviewed or unavailable",
              409,
            );
          if (decision === "approved") {
            if (row.kind === "site") {
              const initial = await firstSitePlan(directory, row);
              await requireProfileQueue(tx, { orgId: org, agentId, queueId: initial.queueId });
              const existing = await tx
                .select()
                .from(nativeAccessRequests)
                .where(
                  and(
                    accessScope(org, agentId),
                    eq(nativeAccessRequests.kind, "site"),
                    eq(nativeAccessRequests.state, "approved"),
                  ),
                );
              if (
                basePlans.some((p) => p.queueId === initial.queueId) ||
                existing.some(
                  (r) =>
                    firstSiteRequest.shape.siteBinding.parse(r.siteBinding).queueId ===
                    initial.queueId,
                )
              )
                throw new AppError(
                  ErrorCode.VALIDATION_ERROR,
                  "This queue already has a site plan",
                  409,
                );
            } else {
              const plan = basePlans.find((p) => nativeBuildRevision(p) === row.base);
              if (!plan) throw new AppError(ErrorCode.VALIDATION_ERROR, "Site plan changed", 409);
              await grantPlan(plan, row, directory);
            }
          }
          const saved = await tx
            .update(nativeAccessRequests)
            .set({ state: decision, reviewedBy: actor, reviewedAt: new Date() })
            .where(condition)
            .returning({ id: nativeAccessRequests.id });
          if (!saved.length)
            throw new AppError(ErrorCode.VALIDATION_ERROR, "Request already reviewed", 409);
        });
      } else throw new AppError(ErrorCode.VALIDATION_ERROR, "Unknown access action", 400);
      return c.json({ ok: true });
    }
    const { plans, records, targets } = backend?.directory
      ? await accessCatalog(backend.db, view.providerOrgId, agentId, basePlans, backend.directory)
      : { plans: basePlans, records: [], targets: new Map<string, string>() };
    if (c.req.method === "PUT") {
      const body = z
        .strictObject({ jobId: z.uuid(), queueRevision: z.number().int().nonnegative() })
        .parse(await c.req.json());
      if (!backend)
        throw new AppError(ErrorCode.INTERNAL_ERROR, "Native build service unavailable");
      const [row] = await backend.db
        .select({ profile: jobs.nativeProfile })
        .from(jobs)
        .where(eq(jobs.id, body.jobId));
      if (
        !row?.profile ||
        row.profile.orgId !== view.providerOrgId ||
        row.profile.agentId !== agentId ||
        row.profile.modules.some(
          (m) => m.external && decideSpackPolicy(m.external.spec, view.effectivePolicy) !== "allow",
        ) ||
        decideSpackPolicy(row.profile.spec, view.effectivePolicy) !== "allow"
      )
        throw new AppError(
          ErrorCode.FORBIDDEN,
          "Software profile is outside the current policy",
          403,
        );
      await applyNativeProfile(
        backend.db,
        view.providerOrgId,
        agentId,
        body.jobId,
        body.queueRevision,
        requireCanonicalCpActor(c),
        plans,
      );
      return c.json({ ok: true });
    }
    if (!write && c.req.query("history") === "1" && backend) {
      const offset = z.coerce
        .number()
        .int()
        .min(0)
        .max(2147483647)
        .parse(c.req.query("offset") ?? 0);
      const queue = z.string().min(1).max(255).optional().parse(c.req.query("queue"));
      return c.json(
        await nativeHistoryPage(backend.db, view.providerOrgId, agentId, plans, {
          offset,
          queue,
          verified: c.req.query("verified") === "1",
        }),
      );
    }
    if (trial && backend && deps.moduleInventory) {
      const { jobId, sample } = trial;
      const [j] = await backend.db
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.id, jobId),
            eq(jobs.agentId, agentId),
            eq(jobs.providerOrgId, view.providerOrgId),
          ),
        );
      const p = j?.nativeProfile;
      const evidence = j && verifiedNativeReceipt(j, view.providerOrgId, agentId);
      if (!p || !evidence)
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Reverify candidate under a current site plan",
          409,
        );
      const inv = await deps.moduleInventory.snapshot(scope, agentId);
      const plan = currentNativePlan(p, plans, inv.modules, j?.envVars?.KQ_EXTERNAL_CHECKS);
      if (
        [p.spec, ...p.modules.flatMap((m) => (m.external ? [m.external.spec] : []))].some(
          (spec) => decideSpackPolicy(spec, view.effectivePolicy) !== "allow",
        )
      )
        throw new AppError(ErrorCode.FORBIDDEN, "Software policy blocks trial", 403);
      const submitted = await backend.submit(
        c,
        trialJob(jobId, p, plan, evidence.prefix, sample),
        undefined,
        { orgId: view.providerOrgId, agentId },
        request,
      );
      return c.json({ id: submitted.id }, 201);
    }
    if (!write) {
      const items = await Promise.all(
        plans.map(async (plan) => {
          const { manifest } = await buildManifest(backend?.directory ?? "", plan);
          return {
            spec: plan.spec,
            revision: nativeBuildRevision(plan),
            grantTarget: targets.get(nativeBuildRevision(plan)),
            acceptsRequests: basePlans.includes(plan),
            queueId: plan.queueId,
            manifest: plan.manifest,
            lockDigest: plan.lockDigest,
            modules: plan.modules,
            externalRoots: plan.externalRoots ?? [],
            trees: plan.profileTools?.trees.filter((tree) => tree !== plan.store) ?? [],
            files: manifest.files
              .filter((f) => plan.files.includes(f.name))
              .map((f) => ({ name: f.name, sha256: f.sha256, size: f.size })),
          };
        }),
      );
      const trials = backend ? (await nativeTrialHistory(backend.db, org, agentId)).items : [];
      return c.json({
        items,
        trials,
        accessRequests: records.map(({ id, kind, state, target, base, siteBinding }) => ({
          ...(kind === "site" ? { siteBinding } : {}),
          id,
          kind,
          state,
          target,
          base,
        })),
        history: backend
          ? await nativeProfileHistory(backend.db, view.providerOrgId, agentId, plans)
          : [],
      });
    }
    if (!body) throw new AppError(ErrorCode.VALIDATION_ERROR, "Expected native build request", 400);
    const plan = plans.find(
      (p) => p.spec === body.spec && nativeBuildRevision(p) === body.revision,
    );
    if (!plan || !backend?.directory || !deps.moduleInventory)
      throw new AppError(ErrorCode.VALIDATION_ERROR, "No matching approved native build", 409);
    if (body.externals) {
      if (body.upstream || body.baseJobId)
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Submit external and upstream checks separately",
          400,
        );
      const inventory = await deps.moduleInventory.snapshot(scope, agentId);
      const { job, profile } = externalVerification(
        plan,
        view.providerOrgId,
        agentId,
        inventory.modules,
        body.externals,
      );
      if (
        profile.modules.some(
          (m) => m.external && decideSpackPolicy(m.external.spec, view.effectivePolicy) !== "allow",
        )
      )
        throw new AppError(ErrorCode.FORBIDDEN, "Software policy blocks this external", 403);
      const submitted = await backend.submit(c, job, profile, undefined, request);
      return c.json({ id: submitted.id }, 201);
    }
    if (
      view.effectivePolicy.installMode === "preinstalled-only" ||
      decideSpackPolicy(plan.spec, view.effectivePolicy) !== "allow"
    )
      throw new AppError(ErrorCode.FORBIDDEN, "Software policy blocks native installation", 403);
    const inventory = await deps.moduleInventory.snapshot(scope, agentId);
    const profile = profileForBuild(plan, view.providerOrgId, agentId, body.upstream ?? null);
    await requireProfileQueue(backend.db, profile);
    const dag = body.upstream
      ? await nativeBaseDag(
          backend.db,
          profileForBuild(plan, view.providerOrgId, agentId, null),
          z.uuid().parse(body.baseJobId),
        )
      : undefined;
    const job = await prepareNativeBuild(
      backend.db,
      backend.directory,
      plan,
      view.providerOrgId,
      agentId,
      inventory.modules,
      { profile, dag },
    );
    const pull = nativePullCommand(plan);
    if (pull && !body.upstream) await backend.pull(agentId, pull);
    const submitted = await backend.submit(c, job, profile, undefined, request);
    return c.json({ id: submitted.id }, 201);
  });

  r.on(
    ["GET", "PUT", "POST"],
    "/agents/:agentId/module-scan",
    bodyLimit({ maxSize: 32768 }),
    async (c) => {
      const scope = c.get("cpScope") as CpScope;
      const id = c.req.param("agentId");
      const method = c.req.method;
      await verifyCpAgentAccess(
        deps,
        scope,
        c,
        id,
        method === "GET" ? "operate" : "manage",
        "cp-module-scan",
      );
      if (!deps.moduleScan)
        throw new AppError(ErrorCode.INTERNAL_ERROR, "Module scanning unavailable");
      if (method === "POST" && c.req.query("layers") === "1") {
        const input = z
          .strictObject({
            scope: z.array(EnvironmentModuleSchema.shape.name).max(3),
            offset: z.number().int().min(0).max(20000),
            observedAt: z.iso.datetime(),
          })
          .parse(await c.req.json());
        return c.json(
          await deps.moduleScan.layers(scope, id, input.scope, input.offset, input.observedAt),
        );
      }
      if (method === "POST" && c.req.query("inspect") !== undefined) {
        const { scope: loadScope } = z
          .strictObject({ scope: z.array(EnvironmentModuleSchema.shape.name).max(4).optional() })
          .parse(c.req.raw.body ? await c.req.json() : {});
        return c.json(
          await deps.moduleScan.inspect(scope, id, c.req.query("inspect") ?? "", loadScope),
        );
      }
      const settings =
        method === "PUT"
          ? ModuleScanSettingsSchema.extend({ revision: z.number().int().nonnegative() }).parse(
              await c.req.json(),
            )
          : undefined;
      return c.json(
        await deps.moduleScan.control(
          scope,
          id,
          method === "PUT" ? "schedule" : method === "POST" ? "request" : undefined,
          method === "GET" ? undefined : requireCanonicalCpActor(c),
          settings,
        ),
      );
    },
  );

  const inventoryPath = "/agents/:agentId/module-inventory";
  r.on(["GET", "PUT"], inventoryPath, bodyLimit({ maxSize: 4_000_000 }), async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const agentId = c.req.param("agentId");
    const write = c.req.method === "PUT";
    await verifyCpAgentAccess(
      deps,
      scope,
      c,
      agentId,
      write ? "manage" : "operate",
      "cp-module-inventory",
    );
    if (!deps.moduleInventory)
      throw new AppError(ErrorCode.INTERNAL_ERROR, "Module inventory unavailable");
    const update = write
      ? {
          ...ModuleInventorySnapshotSchema.extend({
            scanAttempt: z.iso.datetime().optional(),
          }).parse(await c.req.json()),
          actor: requireCanonicalCpActor(c),
        }
      : undefined;
    return c.json(await deps.moduleInventory.snapshot(scope, agentId, update));
  });

  r.post("/software/preinstalled-mappings/:mappingId/review", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const body = PreinstalledMappingReviewSchema.parse(await c.req.json());
    await verifyCpAgentAccess(
      deps,
      scope,
      c,
      body.agentId,
      "manage",
      "cp-software-preinstalled-mapping",
    );
    const overview = await deps.consoleService.reviewPreinstalledMapping(scope, {
      agentId: body.agentId,
      mappingId: c.req.param("mappingId"),
      expectedStatus: body.expectedStatus,
      decision: body.decision,
      reviewedBy: requireCanonicalCpActor(c),
    });
    return c.json(overview);
  });

  r.post("/software/availability-preview", async (c) => {
    const availability = deps.availability;
    if (!availability) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "software availability resolver is not wired");
    }
    const scope = c.get("cpScope") as CpScope;
    const principal = c.get("principal") as BoundPrincipal;
    const body = AvailabilityPreviewSchema.parse(await c.req.json());
    const providerOrgIds = scope.orgIds.length > 0 ? scope.orgIds : undefined;
    const result = await availability.resolve(
      {
        rawSpec: body.rawSpec,
        ...(body.usecaseRef ? { usecaseRef: body.usecaseRef } : {}),
        installable: body.installable,
        ...(body.targetAgentIds ? { targetAgentIds: body.targetAgentIds } : {}),
        ...(providerOrgIds ? { providerOrgIds } : {}),
      },
      principal,
    );
    return c.json(result);
  });

  r.get("/software/install-estimate", async (c) => {
    const q = z
      .strictObject({
        agentId: z.string().min(1).max(255),
        spec: z.string().trim().min(1).max(500),
        cpus: z.coerce.number().int().min(1).max(65536),
        minutes: z.coerce.number().positive().max(525600).optional(),
      })
      .parse(c.req.query());
    const service = deps.softwareOperations;
    if (!service)
      throw new AppError(ErrorCode.INTERNAL_ERROR, "Software operation service is unavailable");
    await verifyCpAgentScope(
      service,
      c.get("cpScope") as CpScope,
      deps.authz,
      c,
      q.agentId,
      "operate",
    );
    const global = await deps.preferences?.loadGlobal();
    const rates = await deps.preferences?.resolveAgentCostRates([q.agentId], global?.costRates);
    const rate = rates && Object.hasOwn(rates, q.agentId) ? (rates[q.agentId] ?? null) : null;
    return c.json(await service.estimateInstallation({ ...q, rate }));
  });

  r.get("/software/operations", async (c) => {
    const service = deps.softwareOperations;
    if (!service) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "software operation service is not wired");
    }
    const scope = c.get("cpScope") as CpScope;
    const q = SoftwareOperationListQuerySchema.parse(
      Object.fromEntries(new URL(c.req.url).searchParams),
    );
    if (q.agentId) {
      await verifyCpAgentScope(service, scope, deps.authz, c, q.agentId, "operate");
    }
    const items = await service.listOperations({
      scope,
      ...(q.agentId ? { agentId: q.agentId } : {}),
      ...(q.action ? { action: q.action } : {}),
      ...(q.status ? { status: q.status } : {}),
      limit: q.limit,
      agentScopeVerified: Boolean(q.agentId),
      ...(q.recipeRepositoryId && q.recipeCommit
        ? { recipe: { repositoryId: q.recipeRepositoryId, commit: q.recipeCommit } }
        : {}),
    });
    return c.json({ items });
  });

  r.post("/software/operations", async (c) => {
    const service = deps.softwareOperations;
    if (!service) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "software operation service is not wired");
    }
    const scope = c.get("cpScope") as CpScope;
    const body = SoftwareOperationRequestSchema.parse(await c.req.json());
    const idempotencyKey = requireCpIdempotencyKey(c);
    await verifyCpAgentScope(service, scope, deps.authz, c, body.agentId, "operate");
    const requestedBy = requireCanonicalCpActor(c);
    const item = await service.requestOperation({
      scope,
      agentId: body.agentId,
      action: body.action,
      spec: body.spec,
      requestedBy,
      idempotencyKey,
      agentScopeVerified: true,
    });
    return c.json(item, 202);
  });

  r.post("/software/operations/source-audit", async (c) => {
    const service = deps.softwareOperations;
    if (!service) return c.notFound();
    const body = z
      .strictObject({ agentId: z.string().min(1), spec: z.string().trim().min(1).max(500) })
      .parse(await c.req.json());
    const scope = c.get("cpScope") as CpScope;
    await verifyCpAgentScope(service, scope, deps.authz, c, body.agentId, "operate");
    const item = await service.requestSourceAudit({
      ...body,
      scope,
      requestedBy: requireCanonicalCpActor(c),
      idempotencyKey: requireCpIdempotencyKey(c),
      agentScopeVerified: true,
    });
    return c.json(item, 202);
  });

  r.get("/software/operations/:operationId/source-audit-proof", async (c) => {
    const service = deps.softwareOperations;
    if (!service || !deps.sourceAuditProofs) return c.notFound();
    const operationId = z.string().uuid().parse(c.req.param("operationId"));
    const operation = await service.getOperation(operationId);
    if (!operation) return c.notFound();
    await verifyCpAgentScope(
      service,
      c.get("cpScope") as CpScope,
      deps.authz,
      c,
      operation.agentId,
      "operate",
    );
    const proof = await deps.sourceAuditProofs.get(operationId);
    return proof ? c.json(proof) : c.notFound();
  });

  r.post("/software/operations/:operationId/source-audit-proof/revoke", async (c) => {
    const service = deps.softwareOperations;
    if (!service || !deps.sourceAuditProofs) return c.notFound();
    const operationId = z.string().uuid().parse(c.req.param("operationId"));
    const operation = await service.getOperation(operationId);
    if (!operation) return c.notFound();
    await verifyCpAgentScope(
      service,
      c.get("cpScope") as CpScope,
      deps.authz,
      c,
      operation.agentId,
      "manage",
    );
    const { reason } = z
      .strictObject({ reason: z.string().trim().min(1).max(500) })
      .parse(await c.req.json());
    await deps.sourceAuditProofs.revoke(operationId, requireCanonicalCpActor(c), reason);
    return c.json({ revoked: true });
  });

  r.post("/software/operations/:operationId/close-interrupted", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    if (!scope.isPlatformWide) {
      throw new AppError(ErrorCode.FORBIDDEN, "Platform administrator required", 403);
    }
    const service = deps.softwareOperations;
    if (!service)
      throw new AppError(ErrorCode.INTERNAL_ERROR, "software operation service is not wired");
    const body = SoftwareOperationMaintenanceSchema.parse(await c.req.json());
    const item = await service.closeInterruptedOperation({
      scope,
      ...body,
      operationId: z.string().uuid().parse(c.req.param("operationId")),
      actor: requireCanonicalCpActor(c),
    });
    return c.json(item);
  });

  r.post("/software/operations/batch", async (c) => {
    const service = deps.softwareOperations;
    if (!service) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "software operation service is not wired");
    }
    const scope = c.get("cpScope") as CpScope;
    const body = SoftwareOperationBatchRequestSchema.parse(await c.req.json());
    const batch = summarizeBatchSpecs(body.specs);
    if (batch.specs.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "At least one non-empty spec is required",
        400,
      );
    }
    if (batch.specs.length > MAX_SOFTWARE_OPERATION_BATCH_SPECS) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `At most ${MAX_SOFTWARE_OPERATION_BATCH_SPECS} unique specs can be submitted at once`,
        400,
      );
    }
    const idempotencyKey = requireCpIdempotencyKey(c);
    await verifyCpAgentScope(service, scope, deps.authz, c, body.agentId, "operate");
    const requestedBy = requireCanonicalCpActor(c);
    const items: SoftwareOperationView[] = [];
    for (const spec of batch.specs) {
      const item = await service.requestOperation({
        scope,
        agentId: body.agentId,
        action: body.action,
        spec,
        requestedBy,
        idempotencyKey,
        idempotencyItemIndex: items.length,
        idempotencyItemCount: batch.specs.length,
        agentScopeVerified: true,
      });
      items.push(item);
    }
    return c.json({ items, summary: batch.summary }, 202);
  });

  r.get("/users", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const q = UsersListQuerySchema.parse(Object.fromEntries(new URL(c.req.url).searchParams));
    const r = await deps.consoleService.listUsers(scope, q);
    return c.json(r);
  });

  r.post("/users/:userId/suspend", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const body = UserSuspendSchema.parse(await c.req.json());
    const userId = c.req.param("userId");
    await deps.consoleService.setUserSuspended(scope, userId, body.suspended, {
      actor: requireCanonicalCpActor(c),
      orgId: requireCpMutationOrgId(scope),
    });
    return c.json({ ok: true });
  });

  r.post("/users/:userId/quota", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const body = UserQuotaSchema.parse(await c.req.json());
    const userId = c.req.param("userId");
    await deps.consoleService.setUserQuota(scope, userId, body.quota, {
      actor: requireCanonicalCpActor(c),
      orgId: requireCpMutationOrgId(scope),
    });
    return c.json({ ok: true });
  });

  r.post("/audit/search", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const body = AuditSearchSchema.parse(await c.req.json());
    const r = await deps.consoleService.searchAudit(scope, body);
    return c.json(r);
  });

  r.get("/agents", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const items =
      deps.authz?.mode === "enforce"
        ? await listAgentsThroughSpice(deps, c, scope)
        : await deps.consoleService.listAgents(scope);
    return c.json({ items });
  });

  r.get("/agents/:agentId/certs", async (c) => {
    if (!deps.agentCerts) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "agent cert service is not wired");
    }
    const scope = c.get("cpScope") as CpScope;
    const agentId = c.req.param("agentId");
    await verifyCpAgentAccess(deps, scope, c, agentId, "operate");
    const certs = await deps.agentCerts.listCerts(agentId);
    return c.json({
      certs: certs.map((cert) => ({
        id: cert.id,
        fingerprintSha256: cert.fingerprintSha256,
        subjectCn: cert.subjectCn,
        issuedAt: cert.issuedAt.toISOString(),
        expiresAt: cert.expiresAt.toISOString(),
        revokedAt: cert.revokedAt?.toISOString() ?? null,
        issuedBy: cert.issuedBy,
      })),
    });
  });

  r.delete("/agents/:agentId/certs/:fingerprint", async (c) => {
    if (!deps.agentCerts) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "agent cert service is not wired");
    }
    const scope = c.get("cpScope") as CpScope;
    const agentId = c.req.param("agentId");
    const fingerprintSha256 = c.req.param("fingerprint");
    await verifyCpAgentAccess(deps, scope, c, agentId, "manage");
    await deps.agentCerts.revokeCert({
      agentId,
      fingerprintSha256,
      revokedBy: requireCanonicalCpActor(c),
    });
    return c.body(null, 204);
  });

  r.post("/agents/:agentId/certs/:fingerprint/revoke", async (c) => {
    if (!deps.agentCerts) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "agent cert service is not wired");
    }
    const scope = c.get("cpScope") as CpScope;
    const agentId = c.req.param("agentId");
    const fingerprintSha256 = c.req.param("fingerprint");
    await verifyCpAgentAccess(deps, scope, c, agentId, "manage");
    const parsed = AgentCertRevokeSchema.safeParse(await readOptionalJson(c));
    if (!parsed.success) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        400,
      );
    }
    await deps.agentCerts.revokeCert({
      agentId,
      fingerprintSha256,
      revokedBy: requireCanonicalCpActor(c),
      reason: parsed.data.reason,
    });
    return c.json({ success: true });
  });

  r.get("/queue-context", async (context) => {
    const scope = context.get("cpScope") as CpScope;
    const providerOrgs = await deps.consoleService.listRegistrationProviderOrgs(scope);
    return context.json({ providerOrgs, isPlatformWide: scope.isPlatformWide });
  });

  r.get("/agent-registration-context", async (c) => {
    const scope = c.get("cpScope") as CpScope;
    const providerOrgs = await deps.consoleService.listRegistrationProviderOrgs(scope);
    return c.json({
      clusters: (await deps.agentRegistration?.targets(providerOrgs.map((org) => org.id))) ?? [],
      providerOrgs,
      isPlatformWide: scope.isPlatformWide,
      schedulers: AGENT_REGISTRATION_SCHEDULERS,
    });
  });

  r.get("/agent-registration-tokens", async (c) => {
    if (!deps.agentRegistration) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "agent registration service is not wired");
    }
    const scope = c.get("cpScope") as CpScope;
    const tokens = await deps.agentRegistration.listActive({
      providerOrgIds: scope.orgIds,
      isPlatformWide: scope.isPlatformWide,
    });
    return c.json({
      items: tokens.map((token) => ({
        resourceClusterId: token.resourceClusterId,
        id: token.id,
        agentId: token.agentId,
        siteName: token.siteName,
        providerOrgId: token.providerOrgId,
        expiresAt: token.expiresAt.toISOString(),
        createdAt: token.createdAt.toISOString(),
      })),
    });
  });

  r.post("/agent-registration-tokens", async (c) => {
    if (!deps.agentRegistration) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "agent registration service is not wired");
    }
    const scope = c.get("cpScope") as CpScope;
    const body = AgentRegistrationTokenCreateSchema.parse(await c.req.json());
    const providerOrgId = resolveRegistrationProviderOrg(scope, body.providerOrgId);
    const actor = requireCanonicalCpActor(c);
    const token = await deps.agentRegistration.createToken({
      resourceClusterId: body.resourceClusterId,
      agentId: body.agentId,
      siteName: body.siteName,
      providerOrgId,
      expiresInSec: body.expiresInSec,
      createdBy: actor,
    });
    return c.json(
      {
        resourceClusterId: token.resourceClusterId,
        id: token.id,
        agentId: token.agentId,
        siteName: token.siteName,
        providerOrgId: token.providerOrgId,
        token: token.token,
        expiresAt: token.expiresAt.toISOString(),
      },
      201,
    );
  });

  r.put("/agents/:agentId/resource-cluster", async (c) => {
    if (!deps.agentRegistration)
      throw new AppError(ErrorCode.INTERNAL_ERROR, "Agent registration unavailable");
    const scope = c.get("cpScope") as CpScope;
    const id = c.req.param("agentId");
    await verifyCpAgentAccess(deps, scope, c, id, "manage", "cp-agent-cluster");
    const body = z
      .strictObject({ providerOrgId: z.uuid(), resourceClusterId: z.uuid() })
      .parse(await c.req.json());
    await deps.agentRegistration.bindExisting(
      id,
      resolveRegistrationProviderOrg(scope, body.providerOrgId),
      body.resourceClusterId,
      requireCanonicalCpActor(c),
    );
    return c.json({ saved: true });
  });

  r.put("/agent-registration-tokens/:id/target", async (c) => {
    if (!deps.agentRegistration)
      throw new AppError(ErrorCode.INTERNAL_ERROR, "Agent registration unavailable");
    const scope = c.get("cpScope") as CpScope;
    const body = z
      .strictObject({ providerOrgId: z.uuid(), resourceClusterId: z.uuid() })
      .parse(await c.req.json());
    await deps.agentRegistration.bindTarget({
      id: z.uuid().parse(c.req.param("id")),
      providerOrgId: resolveRegistrationProviderOrg(scope, body.providerOrgId),
      resourceClusterId: body.resourceClusterId,
      actor: requireCanonicalCpActor(c),
    });
    return c.json({ saved: true });
  });

  r.delete("/agent-registration-tokens/:id", async (c) => {
    if (!deps.agentRegistration) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "agent registration service is not wired");
    }
    const scope = c.get("cpScope") as CpScope;
    await deps.agentRegistration.revoke({
      id: c.req.param("id"),
      providerOrgIds: scope.orgIds,
      isPlatformWide: scope.isPlatformWide,
      revokedBy: requireCanonicalCpActor(c),
    });
    return c.body(null, 204);
  });

  return r;
}

function isCpMutation(method: string, path: string): boolean {
  if (method === "GET") return false;
  return path !== "/software/availability-preview" && path !== "/audit/search";
}

function cpResourceMutationAuthorization(
  method: string,
  requestPath: string,
): "operate" | "manage" | null {
  const path = requestPath.replace(/^\/api\/cp(?=\/|$)/, "");
  if (
    method === "POST" &&
    (path === "/software/operations" ||
      path === "/software/operations/batch" ||
      path === "/software/operations/source-audit")
  ) {
    return "operate";
  }
  if (
    method === "POST" &&
    /^\/software\/operations\/[^/]+\/source-audit-proof\/revoke$/.test(path)
  ) {
    return "manage";
  }
  if (["PUT", "POST"].includes(method) && /^\/agents\/[^/]+\/native-builds$/.test(path))
    return "manage";
  if (["PUT", "POST"].includes(method) && /^\/agents\/[^/]+\/module-scan$/.test(path))
    return "manage";
  if (method === "PUT" && /^\/agents\/[^/]+\/module-inventory$/.test(path)) return "manage";
  if (method === "POST" && /^\/software\/preinstalled-mappings\/[^/]+\/review$/.test(path)) {
    return "manage";
  }
  if (
    (method === "DELETE" && /^\/agents\/[^/]+\/certs\/[^/]+$/.test(path)) ||
    (method === "POST" && /^\/agents\/[^/]+\/certs\/[^/]+\/revoke$/.test(path))
  ) {
    return "manage";
  }
  return null;
}

function requireCpMutationOrgId(scope: CpScope): string | null {
  if (scope.isPlatformWide) return null;
  const orgId = scope.activeOrganizationId ?? (scope.orgIds.length === 1 ? scope.orgIds[0] : null);
  if (!orgId) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "Select an active provider organization before changing a user",
      409,
    );
  }
  return orgId;
}

function requireActiveOrganizationForCpMutation(scope: CpScope): void {
  if (scope.isPlatformWide || scope.activeOrganizationId || scope.orgIds.length <= 1) return;
  throw new AppError(
    ErrorCode.VALIDATION_ERROR,
    "Select an active provider organization before changing compute-provider settings",
    409,
  );
}

function requireCpDataMutationOrganization(scope: CpScope): string {
  if (scope.isPlatformWide) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "Select an active provider organization before changing provider data",
      409,
    );
  }
  const orgId = scope.activeOrganizationId ?? (scope.orgIds.length === 1 ? scope.orgIds[0] : null);
  if (!orgId) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "Select an active provider organization before changing provider data",
      409,
    );
  }
  return orgId;
}

function requireCpManage(scope: CpScope): void {
  if (scope.canManage === true) return;
  throw new AppError(
    ErrorCode.FORBIDDEN,
    "Provider owner or administrator membership is required for this operation",
    403,
  );
}

async function readOptionalJson(c: Context): Promise<unknown> {
  const text = await c.req.text();
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Invalid JSON body", 400);
  }
}

function resolveRegistrationProviderOrg(scope: CpScope, requested: string | undefined): string {
  if (scope.isPlatformWide) {
    if (!requested) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "providerOrgId is required for platform-wide token creation",
        400,
      );
    }
    return requested;
  }
  if (requested) {
    if (!scope.orgIds.includes(requested)) {
      throw new AppError(ErrorCode.FORBIDDEN, "Not authorized for this provider org", 403);
    }
    return requested;
  }
  if (scope.orgIds.length === 1) {
    const providerOrgId = scope.orgIds[0];
    if (providerOrgId) return providerOrgId;
  }
  throw new AppError(
    ErrorCode.VALIDATION_ERROR,
    "providerOrgId is required when the CP scope has multiple provider orgs",
    400,
  );
}

function summarizeBatchSpecs(specs: string[]): {
  specs: string[];
  summary: {
    inputCount: number;
    nonEmptyCount: number;
    uniqueSpecCount: number;
    ignoredEmptyCount: number;
    ignoredDuplicateCount: number;
  };
} {
  const seen = new Set<string>();
  const normalized: string[] = [];
  let nonEmptyCount = 0;
  for (const value of specs) {
    const spec = value.trim();
    if (spec.length === 0) continue;
    nonEmptyCount += 1;
    if (seen.has(spec)) continue;
    seen.add(spec);
    normalized.push(spec);
  }
  return {
    specs: normalized,
    summary: {
      inputCount: specs.length,
      nonEmptyCount,
      uniqueSpecCount: normalized.length,
      ignoredEmptyCount: specs.length - nonEmptyCount,
      ignoredDuplicateCount: nonEmptyCount - normalized.length,
    },
  };
}

function requireCanonicalCpActor(c: Context): string {
  const principal = c.get("principal") as BoundPrincipal | undefined;
  if (!principal?.userId) {
    throw new AppError(ErrorCode.FORBIDDEN, "Authorization principal is not bound", 403);
  }
  return principal.userId;
}

async function requireCpAgentPermission(
  authz: AuthzService | undefined,
  c: Context,
  agentId: string,
  permission: "view" | "operate" | "manage",
  localAllowed: boolean,
  source = "cp-software",
): Promise<void> {
  if (!authz || authz.mode === "off") return;
  const principal = c.get("principal") as BoundPrincipal | undefined;
  const scope = c.get("cpScope") as CpScope;
  const subjectId = principal?.userId;
  if (!subjectId) {
    throw new AppError(ErrorCode.FORBIDDEN, "Authorization principal is not bound", 403);
  }
  const check = {
    actorUserId: principal?.userId ?? null,
    actorEmail: principal?.email ?? null,
    resource: { type: "agent", id: agentId },
    permission,
    subject: { type: "user", id: subjectId },
    context: { localAllowed, source },
    localAllowed,
  };
  if (authz.mode === "shadow") {
    await authz.shadowCheck(check);
    return;
  }
  await authz.requirePermission(check, hasRole(scope.principal.role as RoleName, "platform_admin"));
}

async function verifyCpAgentScope(
  service: Pick<SoftwareOperationService, "assertAgentInScope">,
  scope: CpScope,
  authz: AuthzService | undefined,
  c: Context,
  agentId: string,
  permission: "view" | "operate" | "manage",
): Promise<void> {
  if (authz?.mode === "enforce") {
    const localAllowed = await cpAgentLocalAllowed(service, scope, agentId);
    await requireCpAgentPermission(authz, c, agentId, permission, localAllowed);
    return;
  }
  await service.assertAgentInScope(scope, agentId);
  await requireCpAgentPermission(authz, c, agentId, permission, true);
}

async function cpAgentLocalAllowed(
  service: Pick<SoftwareOperationService, "assertAgentInScope">,
  scope: CpScope,
  agentId: string,
): Promise<boolean> {
  if (scope.localAllowed === false) return false;
  try {
    await service.assertAgentInScope(scope, agentId);
    return true;
  } catch (err) {
    if (err instanceof AppError && (err.statusCode === 403 || err.statusCode === 404)) {
      return false;
    }
    throw err;
  }
}

async function verifyCpAgentAccess(
  deps: Pick<CpRoutesDeps, "authz" | "consoleService">,
  scope: CpScope,
  c: Context,
  agentId: string,
  permission: "operate" | "manage",
  source = "cp-agent-certs",
): Promise<void> {
  if (deps.authz?.mode === "enforce") {
    const localAllowed = await cpAgentListedLocally(deps.consoleService, scope, agentId);
    await requireCpAgentPermission(deps.authz, c, agentId, permission, localAllowed, source);
    return;
  }
  const localAllowed = await cpAgentListedLocally(deps.consoleService, scope, agentId);
  if (!localAllowed) {
    throw new AppError(ErrorCode.FORBIDDEN, "Agent is outside CP scope", 403);
  }
  await requireCpAgentPermission(deps.authz, c, agentId, permission, true, source);
}

async function cpAgentListedLocally(
  service: Pick<CpConsoleService, "listAgents">,
  scope: CpScope,
  agentId: string,
): Promise<boolean> {
  if (scope.localAllowed === false) return false;
  const agents = await service.listAgents(scope);
  return agents.some((agent) => agent.id === agentId);
}

async function listAgentsThroughSpice(
  deps: CpRoutesDeps,
  c: Context,
  scope: CpScope,
): Promise<Awaited<ReturnType<CpConsoleService["listAgents"]>>> {
  const authz = deps.authz;
  if (!authz || authz.mode !== "enforce") return deps.consoleService.listAgents(scope);
  const principal = c.get("principal") as BoundPrincipal | undefined;
  if (!principal?.userId) {
    throw new AppError(ErrorCode.FORBIDDEN, "Authorization principal is not bound", 403);
  }
  let visibleIds: string[];
  try {
    visibleIds = await authz.lookupResources({
      resourceType: "agent",
      permission: "operate",
      subject: { type: "user", id: principal.userId },
    });
  } catch (err) {
    throw new AppError(
      ErrorCode.FORBIDDEN,
      `Authorization unavailable: ${err instanceof Error ? err.message : String(err)}`,
      403,
    );
  }
  if (visibleIds.length === 0) {
    if (scope.localAllowed === false) {
      throw new AppError(ErrorCode.FORBIDDEN, "No delegated compute-provider access", 403);
    }
    return [];
  }
  const visible = new Set(visibleIds);
  const agents = await deps.consoleService.listAgentsByIds([...visible]);
  return scope.activeOrganizationId
    ? agents.filter((agent) => agent.providerOrgId === scope.activeOrganizationId)
    : agents;
}

function isDeferredCpAgentAuthorizationRoute(request: {
  method: string;
  path: string;
  url: string;
}): boolean {
  const path = request.path.replace(/^\/api\/cp(?=\/|$)/, "");
  if (
    ["GET", "PUT", "POST"].includes(request.method) &&
    /^\/agents\/[^/]+\/module-scan$/.test(path)
  )
    return true;
  if (["GET", "PUT"].includes(request.method) && /^\/agents\/[^/]+\/module-inventory$/.test(path))
    return true;
  if (request.method === "GET" && path === "/agents") return true;
  if (/^\/software\/operations\/[^/]+\/source-audit-proof(?:\/revoke)?$/.test(path)) return true;
  if (/^\/agents\/[^/]+\/certs(?:\/[^/]+(?:\/revoke)?)?$/.test(path)) return true;
  if (request.method === "POST" && path === "/software/operations") return true;
  if (request.method === "POST" && path === "/software/operations/batch") return true;
  if (request.method === "POST" && path === "/software/operations/source-audit") return true;
  if (request.method === "GET" && path === "/software/operations") {
    return Boolean(new URL(request.url).searchParams.get("agentId")?.trim());
  }
  return (
    request.method === "POST" && /^\/software\/preinstalled-mappings\/[^/]+\/review$/.test(path)
  );
}

function validatePolicyOverlayConflicts(
  value: {
    allowList?: string[];
    denyList?: string[];
    usecaseAllowList?: string[];
    usecaseDenyList?: string[];
  },
  ctx: z.RefinementCtx,
) {
  const specConflicts = findTrimmedConflicts(value.allowList ?? [], value.denyList ?? []);
  if (specConflicts.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["denyList"],
      message: `Spack specs cannot be both allowed and denied: ${specConflicts.slice(0, 3).join(", ")}`,
    });
  }
  const usecaseConflicts = findTrimmedConflicts(
    value.usecaseAllowList ?? [],
    value.usecaseDenyList ?? [],
  );
  if (usecaseConflicts.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["usecaseDenyList"],
      message: `Software usecases cannot be both granted and denied: ${usecaseConflicts.slice(0, 3).join(", ")}`,
    });
  }
}

function findTrimmedConflicts(left: string[], right: string[]): string[] {
  const rightSet = new Set(right.map((item) => item.trim()).filter((item) => item.length > 0));
  const conflicts: string[] = [];
  const seen = new Set<string>();
  for (const raw of left) {
    const item = raw.trim();
    if (item.length === 0 || seen.has(item) || !rightSet.has(item)) continue;
    seen.add(item);
    conflicts.push(item);
  }
  return conflicts;
}

function requireDataMarket(deps: CpRoutesDeps): DataMarketService {
  if (!deps.dataMarket) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, "Data Market service is not wired", 503);
  }
  return deps.dataMarket;
}

function parseCpDataPageQuery(c: Context) {
  const result = CpDataPageQuerySchema.safeParse({
    limit: c.req.query("limit"),
    offset: c.req.query("offset"),
    query: c.req.query("query"),
    tag: c.req.query("tag"),
  });
  if (!result.success) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Invalid CP data pagination query", 400);
  }
  return result.data;
}

function parseCpDataAccessRequestQuery(c: Context) {
  const result = CpDataAccessRequestQuerySchema.safeParse({
    limit: c.req.query("limit"),
    offset: c.req.query("offset"),
    status: c.req.query("status"),
  });
  if (!result.success) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Invalid CP data access request query", 400);
  }
  return result.data;
}

function cpDataActor(c: Context, scope: CpScope) {
  const principal = c.get("principal") as BoundPrincipal | undefined;
  if (!principal?.userId) {
    throw new AppError(ErrorCode.FORBIDDEN, "Authorization principal is not bound", 403);
  }
  // A multi-organization scope may include operator-only memberships.
  const role = principal.role as RoleName;
  const managerOrgIds = hasRole(role, "org_admin")
    ? scope.orgIds
    : scope.orgIds.filter((orgId) =>
        principal.memberships?.some(
          (membership) =>
            membership.orgId === orgId &&
            (membership.role === "admin" || membership.role === "owner"),
        ),
      );
  return {
    userId: principal.userId,
    role,
    orgId:
      scope.activeOrganizationId ?? (scope.orgIds.length === 1 ? (scope.orgIds[0] ?? null) : null),
    orgIds: managerOrgIds,
    providerManagerOrgIds: managerOrgIds,
  };
}

function requireCpIdempotencyKey(c: Context): string {
  const key = c.req.header("Idempotency-Key")?.trim();
  if (!key || key.length > 255) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Idempotency-Key header is required", 400);
  }
  return key;
}
