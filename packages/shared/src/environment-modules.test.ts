import { expect, test } from "bun:test";
import {
  ModuleInventorySchema,
  parseModuleList,
  reconcileModuleInventory,
  spackModulePackages,
} from "./environment-modules";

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

test("scoped inventory keeps both compiler bindings across import, scan, prune and Spack export", () => {
  const bindings = parseModuleList(
    "gcc/12 > x/1\tx@1\t/site/gcc/x\nintel/1 > x/1\tx@1\t/site/intel/x",
  );
  const merged = reconcileModuleInventory(bindings, parseModuleList("intel/1 > x/1"));
  expect(merged.modules).toEqual(bindings);
  expect(merged.missing).toEqual(["gcc/12 > x/1"]);
  expect(spackModulePackages(merged.modules).packages.x?.externals.map((e) => e.modules)).toEqual([
    ["gcc/12", "x/1"],
    ["intel/1", "x/1"],
  ]);
  expect(reconcileModuleInventory(bindings, bindings.slice(1), true).modules).toEqual(
    bindings.slice(1),
  );
});
