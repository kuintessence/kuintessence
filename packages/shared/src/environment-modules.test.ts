import { expect, test } from "bun:test";
import { ModuleInventorySchema, parseModuleList, spackModulePackages } from "./environment-modules";

test("all visible module variants survive import; only explicit bindings become externals", () => {
  const rows = parseModuleList(
    "/site/modules:\r\nfoo/1_gcc (default)\r\nfoo/1_mpi\nfoo/1_gcc\tfoo@1\t/site/foo\nfoo/1_gcc\n",
  );
  expect(rows.map((r) => r.name)).toEqual(["foo/1_gcc", "foo/1_mpi"]);
  expect(spackModulePackages(rows)).toEqual({
    packages: {
      foo: {
        buildable: false,
        externals: [{ modules: ["foo/1_gcc"], prefix: "/site/foo", spec: "foo@1" }],
      },
    },
  });
});
test("invalid or conflicting rows do not silently replace existing configuration", () => {
  for (const row of [
    "--bad",
    "../bad",
    "foo/1\tfoo@1\t",
    "foo/1\tfoo@1\t/site/../tmp",
    "foo/1;true",
    "foo/1\tfoo@1\t/a\nfoo/1\tfoo@1\t/b",
  ])
    expect(() => parseModuleList(row)).toThrow();
  expect(ModuleInventorySchema.safeParse([{ name: "foo" }, { name: "foo" }]).success).toBe(false);
});
