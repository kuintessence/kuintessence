import { createHash, randomBytes } from "node:crypto";
import {
  agentCerts,
  agentRegistrationIntents,
  agents,
  computeCenters,
  computeClusterAgents,
  computeClusters,
  type PgDb,
} from "@kuintessence/db";
import { AppError, ErrorCode, type SchedulerType } from "@kuintessence/shared";
import { and, desc, eq, gt, inArray, isNull, lte } from "drizzle-orm";
import type { CaMaterial } from "../auth/ca";
import { issueAgentCert } from "../auth/cert-issuer";
import { agentPlatformTuple, agentProviderTuple } from "../authz/projection";
import type { AuthzService } from "../authz/service";
import { writeAudit } from "./audit-log-writer";

const TOKEN_PREFIX = "kqagt-";
const DEFAULT_TOKEN_BYTES = 32;

export interface AgentRegistrationTokenView {
  id: string;
  agentId: string;
  siteName: string;
  providerOrgId: string;
  resourceClusterId: string | null;
  token: string;
  expiresAt: Date;
}

export interface AgentRegistrationMetadata {
  resourceClusterId: string | null;
  id: string;
  agentId: string;
  siteName: string;
  providerOrgId: string;
  expiresAt: Date;
}

export interface AgentRegistrationIntentView extends AgentRegistrationMetadata {
  createdAt: Date;
}

export interface AgentRegistrationCompleteInput {
  token: string;
  csrPem: string;
  schedulerType: SchedulerType;
  schedulerVersion: string;
  siteId?: string;
  clusterId?: string;
  topology?: Record<string, unknown>;
}

export interface AgentRegistrationCompleteResult {
  agentId: string;
  siteName: string;
  providerOrgId: string;
  certPem: string;
  caCertPem: string;
  fingerprintSha256: string;
  expiresAt: Date;
}

export class AgentRegistrationService {
  constructor(
    private readonly db: PgDb,
    private readonly ca: CaMaterial,
    private readonly authz?: AuthzService,
  ) {}

  async targets(providerOrgIds: string[]) {
    if (!providerOrgIds.length) return [];
    return this.db
      .select({
        id: computeClusters.id,
        name: computeClusters.metadata,
        orgId: computeCenters.orgId,
        center: computeCenters.metadata,
      })
      .from(computeClusters)
      .innerJoin(computeCenters, eq(computeCenters.id, computeClusters.centerId))
      .where(inArray(computeCenters.orgId, providerOrgIds))
      .then((rows) =>
        rows.map((row) => ({
          id: row.id,
          name: row.name.name,
          center: row.center.name,
          orgId: row.orgId,
        })),
      );
  }

  private async checkTarget(tx: Pick<PgDb, "select">, orgId: string, clusterId: string | null) {
    if (!clusterId)
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Choose a resource cluster for the registration token",
        409,
      );
    const [target] = await tx
      .select({ id: computeClusters.id })
      .from(computeClusters)
      .innerJoin(computeCenters, eq(computeCenters.id, computeClusters.centerId))
      .where(and(eq(computeClusters.id, clusterId), eq(computeCenters.orgId, orgId)))
      .for("share");
    if (!target)
      throw new AppError(ErrorCode.FORBIDDEN, "Cluster outside registration provider", 403);
    return target.id;
  }

  async bindExisting(agentId: string, orgId: string, resourceClusterId: string, actor: string) {
    await this.db.transaction(async (tx) => {
      await this.checkTarget(tx, orgId, resourceClusterId);
      const [agent] = await tx
        .select({ id: agents.agentId })
        .from(agents)
        .where(and(eq(agents.agentId, agentId), eq(agents.providerOrgId, orgId)))
        .for("update");
      if (!agent) throw new AppError(ErrorCode.FORBIDDEN, "Agent outside provider", 403);
      const [old] = await tx
        .select({ id: computeClusterAgents.clusterId, org: computeCenters.orgId })
        .from(computeClusterAgents)
        .innerJoin(computeClusters, eq(computeClusters.id, computeClusterAgents.clusterId))
        .innerJoin(computeCenters, eq(computeCenters.id, computeClusters.centerId))
        .where(eq(computeClusterAgents.agentId, agentId));
      if (old?.id === resourceClusterId) return;
      if (old?.org === orgId)
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Agent already bound; reload the cluster",
          409,
        );
      if (old)
        await tx.delete(computeClusterAgents).where(eq(computeClusterAgents.agentId, agentId));
      await tx.insert(computeClusterAgents).values({ agentId, clusterId: resourceClusterId });
    });
    await writeAudit(this.db, {
      actor,
      action: "agent.cluster.bind",
      target: agentId,
      diff: { after: { resourceClusterId, orgId } },
    });
  }

  async bindTarget(input: {
    id: string;
    providerOrgId: string;
    resourceClusterId: string;
    actor: string;
  }) {
    await this.db.transaction(async (tx) => {
      await this.checkTarget(tx, input.providerOrgId, input.resourceClusterId);
      const [updated] = await tx
        .update(agentRegistrationIntents)
        .set({ resourceClusterId: input.resourceClusterId })
        .where(
          and(
            eq(agentRegistrationIntents.id, input.id),
            eq(agentRegistrationIntents.providerOrgId, input.providerOrgId),
            isNull(agentRegistrationIntents.resourceClusterId),
            isNull(agentRegistrationIntents.usedAt),
            isNull(agentRegistrationIntents.revokedAt),
            gt(agentRegistrationIntents.expiresAt, new Date()),
          ),
        )
        .returning({ id: agentRegistrationIntents.id });
      if (!updated)
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Token is no longer awaiting a cluster",
          409,
        );
    });
    await writeAudit(this.db, {
      actor: input.actor,
      action: "agent.registration_token.bind",
      target: input.id,
      diff: { after: { resourceClusterId: input.resourceClusterId } },
    });
  }

  async createToken(input: {
    resourceClusterId: string;
    agentId: string;
    siteName: string;
    providerOrgId: string;
    expiresInSec: number;
    createdBy: string;
  }): Promise<AgentRegistrationTokenView> {
    const token = mintToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + input.expiresInSec * 1000);
    const row = await this.db.transaction(async (tx) => {
      await this.checkTarget(tx, input.providerOrgId, input.resourceClusterId);
      const [existingAgent] = await tx
        .select({ agentId: agents.agentId })
        .from(agents)
        .where(eq(agents.agentId, input.agentId))
        .limit(1);
      if (existingAgent) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "Agent id is already registered", 400);
      }

      await tx
        .update(agentRegistrationIntents)
        .set({ revokedAt: now })
        .where(
          and(
            eq(agentRegistrationIntents.agentId, input.agentId),
            isNull(agentRegistrationIntents.usedAt),
            isNull(agentRegistrationIntents.revokedAt),
            lte(agentRegistrationIntents.expiresAt, now),
          ),
        );

      const [activeIntent] = await tx
        .select({ id: agentRegistrationIntents.id })
        .from(agentRegistrationIntents)
        .where(
          and(
            eq(agentRegistrationIntents.agentId, input.agentId),
            isNull(agentRegistrationIntents.usedAt),
            isNull(agentRegistrationIntents.revokedAt),
            gt(agentRegistrationIntents.expiresAt, now),
          ),
        )
        .limit(1);
      if (activeIntent) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Agent id already has an active registration token",
          400,
        );
      }

      const [created] = await tx
        .insert(agentRegistrationIntents)
        .values({
          agentId: input.agentId,
          siteName: input.siteName,
          providerOrgId: input.providerOrgId,
          resourceClusterId: input.resourceClusterId,
          tokenHash: hashToken(token),
          expiresAt,
          createdBy: input.createdBy,
        })
        .onConflictDoNothing()
        .returning();
      return created;
    });
    if (!row) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Agent id already has an active registration token",
        409,
      );
    }
    await writeAudit(this.db, {
      actor: input.createdBy,
      action: "agent.registration_token.create",
      target: input.agentId,
      diff: {
        after: {
          providerOrgId: input.providerOrgId,
          siteName: input.siteName,
          resourceClusterId: input.resourceClusterId,
          expiresAt: expiresAt.toISOString(),
        },
      },
    });
    return {
      resourceClusterId: row.resourceClusterId,
      id: row.id,
      agentId: row.agentId,
      siteName: row.siteName,
      providerOrgId: row.providerOrgId,
      token,
      expiresAt: row.expiresAt,
    };
  }

  async metadata(token: string): Promise<AgentRegistrationMetadata> {
    const row = await this.requireActiveIntent(token);
    return {
      resourceClusterId: row.resourceClusterId,
      id: row.id,
      agentId: row.agentId,
      siteName: row.siteName,
      providerOrgId: row.providerOrgId,
      expiresAt: row.expiresAt,
    };
  }

  async listActive(input: {
    providerOrgIds: string[];
    isPlatformWide: boolean;
  }): Promise<AgentRegistrationIntentView[]> {
    if (!input.isPlatformWide && input.providerOrgIds.length === 0) return [];
    const now = new Date();
    const rows = await this.db
      .select({
        resourceClusterId: agentRegistrationIntents.resourceClusterId,
        id: agentRegistrationIntents.id,
        agentId: agentRegistrationIntents.agentId,
        siteName: agentRegistrationIntents.siteName,
        providerOrgId: agentRegistrationIntents.providerOrgId,
        expiresAt: agentRegistrationIntents.expiresAt,
        createdAt: agentRegistrationIntents.createdAt,
      })
      .from(agentRegistrationIntents)
      .where(
        and(
          isNull(agentRegistrationIntents.usedAt),
          isNull(agentRegistrationIntents.revokedAt),
          gt(agentRegistrationIntents.expiresAt, now),
          input.isPlatformWide
            ? undefined
            : inArray(agentRegistrationIntents.providerOrgId, input.providerOrgIds),
        ),
      )
      .orderBy(desc(agentRegistrationIntents.createdAt));
    return rows;
  }

  async complete(input: AgentRegistrationCompleteInput): Promise<AgentRegistrationCompleteResult> {
    const intent = await this.requireActiveIntent(input.token);
    const issued = issueAgentCert({
      ca: this.ca,
      csrPem: input.csrPem,
      agentId: intent.agentId,
    });

    const now = new Date();
    const result = await this.db.transaction(async (tx) => {
      const resourceClusterId = await this.checkTarget(
        tx,
        intent.providerOrgId,
        intent.resourceClusterId,
      );
      const [claimed] = await tx
        .update(agentRegistrationIntents)
        .set({ usedAt: now })
        .where(
          and(
            eq(agentRegistrationIntents.id, intent.id),
            isNull(agentRegistrationIntents.usedAt),
            isNull(agentRegistrationIntents.revokedAt),
          ),
        )
        .returning();
      if (!claimed || claimed.expiresAt.getTime() <= now.getTime()) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          "Agent registration token is no longer active",
          403,
        );
      }

      const [agent] = await tx
        .insert(agents)
        .values({
          agentId: intent.agentId,
          siteName: intent.siteName,
          providerOrgId: intent.providerOrgId,
          siteId: input.siteId ?? intent.siteName,
          clusterId: input.clusterId ?? intent.agentId,
          topology: input.topology ?? {},
          schedulerType: input.schedulerType,
          schedulerVersion: input.schedulerVersion,
          status: "offline",
        })
        .onConflictDoNothing()
        .returning();
      if (!agent) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "Agent id is already registered", 409);
      }

      await tx
        .insert(computeClusterAgents)
        .values({ agentId: intent.agentId, clusterId: resourceClusterId });
      await tx.insert(agentCerts).values({
        agentId: intent.agentId,
        fingerprintSha256: issued.fingerprintSha256,
        subjectCn: issued.subjectCn,
        certPem: issued.certPem,
        expiresAt: issued.expiresAt,
        revokedAt: null,
        issuedBy: intent.createdBy,
      });
      return { resourceClusterId };
    });

    await this.authz?.enqueueMany([
      agentPlatformTuple(intent.agentId),
      agentProviderTuple({ agentId: intent.agentId, providerOrgId: intent.providerOrgId }),
    ]);
    await writeAudit(this.db, {
      actor: intent.createdBy ?? intent.providerOrgId,
      action: "agent.registration.complete",
      target: intent.agentId,
      diff: {
        after: {
          providerOrgId: intent.providerOrgId,
          resourceClusterId: result.resourceClusterId,
          fingerprint: issued.fingerprintSha256,
          schedulerType: input.schedulerType,
          schedulerVersion: input.schedulerVersion,
        },
      },
    });
    await writeAudit(this.db, {
      actor: intent.createdBy ?? intent.providerOrgId,
      action: "agent_cert_issued",
      target: intent.agentId,
      diff: {
        after: {
          fingerprint: issued.fingerprintSha256,
          expiresAt: issued.expiresAt.toISOString(),
        },
      },
    });

    return {
      agentId: intent.agentId,
      siteName: intent.siteName,
      providerOrgId: intent.providerOrgId,
      certPem: issued.certPem,
      caCertPem: this.ca.certPem,
      fingerprintSha256: issued.fingerprintSha256,
      expiresAt: issued.expiresAt,
    };
  }

  async revoke(input: {
    id: string;
    providerOrgIds: string[];
    isPlatformWide: boolean;
    revokedBy: string;
  }): Promise<void> {
    const [row] = await this.db
      .select()
      .from(agentRegistrationIntents)
      .where(eq(agentRegistrationIntents.id, input.id))
      .limit(1);
    if (!row) {
      throw new AppError(ErrorCode.NOT_FOUND, "Agent registration token not found", 404);
    }
    if (!input.isPlatformWide && !input.providerOrgIds.includes(row.providerOrgId)) {
      throw new AppError(ErrorCode.FORBIDDEN, "Not authorized to revoke this token", 403);
    }
    if (row.usedAt) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Used registration tokens cannot be revoked",
        400,
      );
    }
    if (row.revokedAt) return;
    const [revoked] = await this.db
      .update(agentRegistrationIntents)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(agentRegistrationIntents.id, input.id), isNull(agentRegistrationIntents.usedAt)),
      )
      .returning({ id: agentRegistrationIntents.id });
    if (!revoked)
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Used registration tokens cannot be revoked",
        409,
      );
    await writeAudit(this.db, {
      actor: input.revokedBy,
      action: "agent.registration_token.revoke",
      target: row.agentId,
      diff: { after: { providerOrgId: row.providerOrgId } },
    });
  }

  private async requireActiveIntent(token: string) {
    const [row] = await this.db
      .select()
      .from(agentRegistrationIntents)
      .where(eq(agentRegistrationIntents.tokenHash, hashToken(token)))
      .limit(1);
    if (!row) {
      throw new AppError(ErrorCode.FORBIDDEN, "Invalid agent registration token", 403);
    }
    if (row.usedAt) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        "Agent registration token has already been used",
        403,
      );
    }
    if (row.revokedAt) {
      throw new AppError(ErrorCode.FORBIDDEN, "Agent registration token has been revoked", 403);
    }
    if (row.expiresAt.getTime() <= Date.now()) {
      throw new AppError(ErrorCode.FORBIDDEN, "Agent registration token has expired", 403);
    }
    return row;
  }
}

function mintToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(DEFAULT_TOKEN_BYTES).toString("base64url")}`;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
