import { describe, expect, test } from "bun:test";
import {
  NetDriveMultipartCompleteRequestSchema,
  NetDriveMultipartInitRequestSchema,
  NetDrivePartUrlsRequestSchema,
} from "./netdrive-types";

describe("NetDrive multipart schemas", () => {
  test("init request accepts a valid body", () => {
    const parsed = NetDriveMultipartInitRequestSchema.parse({
      path: "outputs/实验 1/结果 (1).dat",
      size: 5_000_000_000,
      contentType: "application/octet-stream",
    });
    expect(parsed.size).toBe(5_000_000_000);
  });

  test("preserves Chinese parentheses in personal folder and file names", () => {
    const path = "users/me/观察（春）/样品（复核） (1).csv";
    expect(NetDriveMultipartInitRequestSchema.parse({ path, size: 2 }).path).toBe(path);
  });

  test("init request rejects unsafe components and overlong UTF-8 paths", () => {
    for (const path of [
      "../etc/passwd",
      "实验/./1",
      "实验//1",
      "实验/ 1",
      "实验\n1",
      "甲".repeat(683),
    ]) {
      expect(() => NetDriveMultipartInitRequestSchema.parse({ path, size: 1 })).toThrow();
    }
  });

  test("part-urls request requires at least one positive part number", () => {
    expect(() =>
      NetDrivePartUrlsRequestSchema.parse({
        storageKey: "netdrive/o/u",
        uploadId: "up",
        commitToken: "t",
        partNumbers: [],
      }),
    ).toThrow();
    expect(() =>
      NetDrivePartUrlsRequestSchema.parse({
        storageKey: "netdrive/o/u",
        uploadId: "up",
        commitToken: "t",
        partNumbers: [0],
      }),
    ).toThrow();
    const ok = NetDrivePartUrlsRequestSchema.parse({
      storageKey: "netdrive/o/u",
      uploadId: "up",
      commitToken: "t",
      partNumbers: [1, 2, 3],
    });
    expect(ok.partNumbers).toEqual([1, 2, 3]);
  });

  test("complete request requires ordered part refs + sha256", () => {
    const ok = NetDriveMultipartCompleteRequestSchema.parse({
      path: "outputs/run1/big.dat",
      size: 10,
      sha256: "a".repeat(64),
      storageKey: "netdrive/o/u",
      uploadId: "up",
      commitToken: "t",
      parts: [
        { partNumber: 1, etag: "e1" },
        { partNumber: 2, etag: "e2" },
      ],
    });
    expect(ok.parts).toHaveLength(2);
    expect(() =>
      NetDriveMultipartCompleteRequestSchema.parse({
        path: "outputs/run1/big.dat",
        size: 10,
        sha256: "nothex",
        storageKey: "netdrive/o/u",
        uploadId: "up",
        commitToken: "t",
        parts: [{ partNumber: 1, etag: "e1" }],
      }),
    ).toThrow();
  });
});
