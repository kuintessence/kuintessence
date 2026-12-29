import { dataAssets } from "@kuintessence/db";
import { eq, sql } from "drizzle-orm";

export function assetReferenceFilter(term: string) {
  const reference = term.trim().toLowerCase();
  if (/^[0-9a-f]{8}$/.test(reference)) {
    return eq(sql`right(${dataAssets.id}::text, 8)`, reference);
  }
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(reference)
    ? eq(dataAssets.id, reference)
    : undefined;
}
