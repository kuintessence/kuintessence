import { type PgDb, nativeAccessRequests as requests } from "@kuintessence/db";
import { AppError, ErrorCode, siteReleaseDigestSchema } from "@kuintessence/shared";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  type NativeBuild,
  nativeBuildRevision,
  releasedRecipes,
  siteBindingSchema,
  sitePath,
} from "./native-spack-builds";

const signedRecipe = z
  .string()
  .max(300)
  .regex(/^[a-f0-9]{64}\/[a-z0-9][a-z0-9-]*@[a-zA-Z0-9_.-]+$/);
export const firstSiteRequest = z.strictObject({
  kind: z.literal("site"),
  target: signedRecipe,
  siteBinding: siteBindingSchema,
});

export async function firstSitePlan(
  directory: string,
  row: { target: string; siteBinding: unknown },
): Promise<NativeBuild> {
  const site = siteBindingSchema.parse(row.siteBinding);
  const [manifest, spec] = signedRecipe.parse(row.target).split("/");
  const digest = siteReleaseDigestSchema.parse(manifest);
  const recipe = (await releasedRecipes(directory, digest)).find((entry) => entry.spec === spec);
  if (!recipe) throw invalid("Select a recipe in the published release");
  return { ...site, ...recipe, manifest: digest };
}

export const NativeAccessInput = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("directory"), base: siteReleaseDigestSchema, target: sitePath }),
  z.strictObject({ kind: z.literal("upstream"), base: siteReleaseDigestSchema, target: sitePath }),
  z.strictObject({
    kind: z.literal("recipe"),
    base: siteReleaseDigestSchema,
    target: signedRecipe,
  }),
]);
type Grant = Pick<typeof requests.$inferSelect, "kind" | "base" | "target">;
const invalid = (message: string) => new AppError(ErrorCode.VALIDATION_ERROR, message, 409);
export async function grantPlan(
  plan: NativeBuild,
  g: Grant,
  directory: string,
): Promise<NativeBuild> {
  if (nativeBuildRevision(plan) !== g.base) throw invalid("Site plan changed");
  if (g.kind === "directory")
    return {
      ...plan,
      externalRoots: [...new Set([...(plan.externalRoots ?? []), sitePath.parse(g.target)])],
    };
  if (g.kind === "upstream") {
    if (!plan.profileTools || g.target === plan.store)
      throw invalid("Select a site plan with upstream support and a separate store");
    return {
      ...plan,
      profileTools: {
        ...plan.profileTools,
        trees: [...new Set([...plan.profileTools.trees, sitePath.parse(g.target)])],
      },
    };
  }
  if (!plan.siteEnv) throw invalid("A site release channel is required for signed recipes");
  const [digest, spec] = signedRecipe.parse(g.target).split("/");
  const recipe = (await releasedRecipes(directory, siteReleaseDigestSchema.parse(digest))).find(
    (x) => x.spec === spec,
  );
  if (!recipe || !digest) throw invalid("Recipe missing from the published release");
  return { ...plan, ...recipe, manifest: digest };
}
export function accessScope(org: string, agent: string) {
  return and(eq(requests.orgId, org), eq(requests.agentId, agent));
}
export async function accessCatalog(
  db: PgDb,
  org: string,
  agent: string,
  plans: NativeBuild[],
  directory: string,
) {
  const records = await db
    .select()
    .from(requests)
    .where(accessScope(org, agent))
    .orderBy(asc(requests.createdAt));
  const expanded = new Map(plans.map((p) => [nativeBuildRevision(p), p]));
  const targets = new Map<string, string>();
  for (const row of records) {
    if (row.kind === "site") continue;
    const p = plans.find((item) => nativeBuildRevision(item) === row.base);
    if (!p || row.state !== "approved") continue;
    const result = await grantPlan(p, row, directory);
    const revision = nativeBuildRevision(result);
    if (!expanded.has(revision)) {
      expanded.set(revision, result);
      targets.set(revision, row.target);
    }
  }
  return { plans: [...expanded.values()], records, targets };
}
