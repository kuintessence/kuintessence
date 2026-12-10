export const unitDatabasePattern = /^kuintessence_unit_[a-z0-9_]+$/;

export function testDatabaseUrl(value = process.env.KQ_PG_URL ?? process.env.DATABASE_URL): string {
  if (value && URL.canParse(value)) {
    const url = new URL(value);
    const isPostgres = url.protocol === "postgres:" || url.protocol === "postgresql:";
    if (
      isPostgres &&
      url.hostname &&
      unitDatabasePattern.test(url.pathname.slice(1)) &&
      !url.searchParams.has("database") &&
      !url.searchParams.has("dbname")
    ) {
      return value;
    }
  }
  throw new Error("Run bun run test:unit or supply a disposable kuintessence_unit_* database URL");
}
