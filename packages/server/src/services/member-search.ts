import { users } from "@kuintessence/db";
import { eq, ilike, or, sql } from "drizzle-orm";

export function memberSearchFilter(query: string) {
  const term = query.trim();
  if (!term) return undefined;
  const pattern = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
  return or(
    ilike(users.email, pattern),
    ilike(users.displayName, pattern),
    eq(sql`${users.id}::text`, term.toLowerCase()),
  );
}
