import { describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import {
  canonicalJson,
  type SandboxSignedManifest,
  type SandboxUnsignedManifest,
} from "@kuintessence/shared";
import { SandboxManifestVerifier, type SandboxRuntimeCacheFact } from "./manifest-verifier";

const NOW = 1_720_915_200_000;

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function unsigned(): SandboxUnsignedManifest {
  const content = Buffer.from("print('ok')\n");
  const script = {
    language: "python" as const,
    entrypoint: "main.py",
    contentBase64: content.toString("base64"),
    sha256: sha256(content),
    bundleSha256: "",
  };
  script.bundleSha256 = sha256(
    canonicalJson({
      language: script.language,
      entrypoint: script.entrypoint,
      sha256: script.sha256,
    }),
  );
  return {
    jobId: "00000000-0000-0000-0000-000000000111",
    script,
    runtime: {
      profileId: "00000000-0000-0000-0000-000000000222",
      kind: "SIF",
      digest: `sha256:${"1".repeat(64)}`,
    },
    executionMode: "RootImpersonation",
    runtimeAttestationId: "a".repeat(64),
    identity: {
      mode: "MappedAccount",
      accountId: "00000000-0000-0000-0000-000000000333",
      backend: "Unix",
      username: "scientist",
      uid: 1001,
      gid: 1001,
      schedulerAccount: "science",
      allowedQueues: ["compute"],
    },
    mounts: [],
    resources: { cpus: 1, memoryMb: 128 },
    limits: { pids: 32, outputBytes: 1_000_000, logBytes: 100_000 },
    networkDisabled: true,
  };
}

function signed(
  privateKey: KeyObject,
  value: SandboxUnsignedManifest = unsigned(),
): SandboxSignedManifest {
  const json = canonicalJson(value);
  return {
    ...value,
    envelope: {
      keyId: "platform-key",
      nonce: "nonce-1234567890123456",
      issuedAtUnixMs: NOW,
      expiresAtUnixMs: NOW + 60_000,
      manifestSha256: sha256(json),
      signatureBase64: sign(null, Buffer.from(json), privateKey).toString("base64"),
    },
  };
}

describe("SandboxManifestVerifier", () => {
  test("verifies signature, runtime, account and consumes the nonce once", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const consumed = new Set<string>();
    const verifier = new SandboxManifestVerifier({
      publicKeys: {
        "platform-key": publicKey.export({ type: "spki", format: "pem" }).toString(),
      },
      runtimeCache: {
        [`sha256:${"1".repeat(64)}`]: {
          kind: "SIF",
          localPath: "/managed/runtime.sif",
          signatureVerified: true,
          runtimeAttestationId: "a".repeat(64),
          apptainerPath: "/usr/bin/apptainer",
          seccompProfilePath: "/etc/kuintessence/seccomp.json",
          cgroupCheck: {
            path: "/usr/libexec/kuintessence/kq-sandbox-cgroup-check",
            sha256: "c".repeat(64),
          },
          attestedQueue: "compute",
          attestedNodes: ["node-1"],
          expiresAtUnixMs: NOW + 60_000,
        },
      },
      nonceConsumer: {
        consume: async (nonce) => {
          if (consumed.has(nonce)) return false;
          consumed.add(nonce);
          return true;
        },
      },
      accountVerifier: { verify: async () => true },
      adapterType: "slurm",
      localExecutionMode: "RootImpersonation",
      processIdentity: { username: "root", uid: 0, gid: 0 },
      rootImpersonationEnabled: true,
      sharedServiceAllowed: false,
      now: () => NOW + 1,
    });
    const manifest = signed(privateKey);
    const result = await verifier.verify(manifest.jobId, manifest);
    expect(result.runtimePath).toBe("/managed/runtime.sif");
    expect(Buffer.from(result.scriptContent).toString()).toBe("print('ok')\n");
    await expect(verifier.verify(manifest.jobId, manifest)).rejects.toThrow("nonce replay");
  });

  test.each(["missing", "replaced", "expired", "checker", "nodes"] as const)(
    "root HPC rejects %s runtime evidence before consuming a nonce",
    async (change) => {
      const { privateKey, publicKey } = generateKeyPairSync("ed25519");
      const value = unsigned();
      const runtime: SandboxRuntimeCacheFact = {
        kind: "SIF",
        localPath: "/managed/runtime.sif",
        signatureVerified: true,
        runtimeAttestationId: "a".repeat(64),
        apptainerPath: "/usr/bin/apptainer",
        seccompProfilePath: "/etc/kuintessence/seccomp.json",
        cgroupCheck: { path: "/usr/libexec/kq-check", sha256: "c".repeat(64) },
        attestedQueue: "compute",
        attestedNodes: ["node-1"],
        expiresAtUnixMs: NOW + 60_000,
      };
      if (change === "missing") delete value.runtimeAttestationId;
      if (change === "replaced") runtime.runtimeAttestationId = "b".repeat(64);
      if (change === "expired") runtime.expiresAtUnixMs = NOW;
      if (change === "checker") delete runtime.cgroupCheck;
      if (change === "nodes") runtime.attestedNodes = [];
      let consumed = false;
      const verifier = new SandboxManifestVerifier({
        publicKeys: {
          "platform-key": publicKey.export({ type: "spki", format: "pem" }).toString(),
        },
        runtimeCache: { [value.runtime.digest]: runtime },
        nonceConsumer: {
          consume: async () => {
            consumed = true;
            return true;
          },
        },
        accountVerifier: { verify: async () => true },
        adapterType: "pbs-pro",
        localExecutionMode: "RootImpersonation",
        processIdentity: { username: "root", uid: 0, gid: 0 },
        rootImpersonationEnabled: true,
        sharedServiceAllowed: false,
        now: () => NOW,
      });
      await expect(verifier.verify(value.jobId, signed(privateKey, value))).rejects.toThrow(
        "runtime attestation",
      );
      expect(consumed).toBe(false);
    },
  );

  test("rejects expiry, unsigned runtime cache, uid0 and root-mode downgrade", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const options = {
      publicKeys: {
        "platform-key": publicKey.export({ type: "spki", format: "pem" }).toString(),
      },
      runtimeCache: {
        [`sha256:${"1".repeat(64)}`]: {
          kind: "SIF" as const,
          localPath: "/managed/runtime.sif",
          signatureVerified: true,
          runtimeAttestationId: "a".repeat(64),
          apptainerPath: "/usr/bin/apptainer",
          seccompProfilePath: "/etc/kuintessence/seccomp.json",
          cgroupCheck: {
            path: "/usr/libexec/kuintessence/kq-sandbox-cgroup-check",
            sha256: "c".repeat(64),
          },
          attestedQueue: "compute",
          attestedNodes: ["node-1"],
          expiresAtUnixMs: NOW + 60_000,
        },
      },
      nonceConsumer: { consume: async () => true },
      accountVerifier: { verify: async () => true },
      adapterType: "slurm" as const,
      localExecutionMode: "RootImpersonation" as const,
      processIdentity: { username: "root", uid: 0, gid: 0 },
      rootImpersonationEnabled: true,
      sharedServiceAllowed: false,
      now: () => NOW + 60_001,
    };
    await expect(
      new SandboxManifestVerifier(options).verify(unsigned().jobId, signed(privateKey)),
    ).rejects.toThrow("expired");

    const noRoot = new SandboxManifestVerifier({
      ...options,
      now: () => NOW + 1,
      rootImpersonationEnabled: false,
    });
    await expect(noRoot.verify(unsigned().jobId, signed(privateKey))).rejects.toThrow("root Agent");

    const uid0 = unsigned();
    if (uid0.identity.backend !== "Unix") throw new Error("expected Unix fixture");
    uid0.identity.uid = 0;
    await expect(noRoot.verify(uid0.jobId, signed(privateKey, uid0))).rejects.toThrow();
  });

  test("rejects a signed execution profile whose path or binary hash is replaced", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const value = unsigned();
    value.executionProfile = {
      profileId: "00000000-0000-4000-8000-000000000444",
      apptainerCanonicalPath: "/opt/kq/bin/apptainer",
      apptainerSha256: "a".repeat(64),
      sifCanonicalPath: "/managed/runtime.sif",
      sifSha256: "1".repeat(64),
      trustedWrapperCanonicalPath: "/usr/libexec/kuintessence/kq-sandbox-wrapper",
      trustedWrapperSha256: "b".repeat(64),
    };
    const profile = value.executionProfile;
    const verifier = new SandboxManifestVerifier({
      publicKeys: {
        "platform-key": publicKey.export({ type: "spki", format: "pem" }).toString(),
      },
      runtimeCache: {
        [`sha256:${"1".repeat(64)}`]: {
          kind: "SIF",
          localPath: profile.sifCanonicalPath,
          signatureVerified: true,
          runtimeAttestationId: "a".repeat(64),
          apptainerPath: "/usr/bin/apptainer",
          seccompProfilePath: "/etc/kuintessence/seccomp.json",
          cgroupCheck: {
            path: "/usr/libexec/kuintessence/kq-sandbox-cgroup-check",
            sha256: "c".repeat(64),
          },
          attestedQueue: "compute",
          attestedNodes: ["node-1"],
          expiresAtUnixMs: NOW + 60_000,
        },
      },
      nonceConsumer: { consume: async () => true },
      accountVerifier: { verify: async () => true },
      adapterType: "slurm",
      localExecutionMode: "RootImpersonation",
      processIdentity: { username: "root", uid: 0, gid: 0 },
      rootImpersonationEnabled: true,
      sharedServiceAllowed: false,
      restrictedExecutionProfile: profile,
      now: () => NOW + 1,
    });
    const manifest = signed(privateKey, value);
    await expect(verifier.verify(value.jobId, manifest)).resolves.toBeDefined();
    const changedPath = structuredClone(manifest);
    if (!changedPath.executionProfile) throw new Error("execution profile fixture missing");
    changedPath.executionProfile.apptainerCanonicalPath = "/tmp/apptainer";
    await expect(verifier.verify(value.jobId, changedPath)).rejects.toThrow(
      "manifest hash mismatch",
    );
    const changedHash = structuredClone(manifest);
    if (!changedHash.executionProfile) throw new Error("execution profile fixture missing");
    changedHash.executionProfile.apptainerSha256 = "f".repeat(64);
    await expect(verifier.verify(value.jobId, changedHash)).rejects.toThrow(
      "manifest hash mismatch",
    );
  });

  test.each(["slurm", "pbs-pro"] as const)(
    "%s requires a current non-root account and matching runtime proof",
    async (scheduler) => {
      const { privateKey, publicKey } = generateKeyPairSync("ed25519");
      const processIdentity = { username: "kqagent", uid: 2001, gid: 2001 };
      const value = unsigned();
      value.executionMode = "SelfAccount";
      value.runtimeAttestationId = "a".repeat(64);
      if (value.identity.backend !== "Unix") throw new Error("expected Unix fixture");
      value.identity = {
        ...value.identity,
        username: processIdentity.username,
        uid: processIdentity.uid,
        gid: processIdentity.gid,
      };
      const runtime: SandboxRuntimeCacheFact = {
        kind: "SIF",
        localPath: "/managed/runtime.sif",
        signatureVerified: true,
        runtimeAttestationId: value.runtimeAttestationId,
        apptainerPath: "/usr/bin/apptainer",
        seccompProfilePath: "/etc/kuintessence/seccomp.json",
        cgroupCheck: {
          path: "/usr/libexec/kuintessence/kq-sandbox-cgroup-check",
          sha256: "c".repeat(64),
        },
        attestedQueue: "compute",
        attestedNodes: ["slurm-2"],
        expiresAtUnixMs: NOW + 60_000,
      };
      let consumed = 0;
      const verifier = new SandboxManifestVerifier({
        publicKeys: {
          "platform-key": publicKey.export({ type: "spki", format: "pem" }).toString(),
        },
        runtimeCache: { [`sha256:${"1".repeat(64)}`]: runtime },
        nonceConsumer: {
          consume: async () => {
            consumed++;
            return true;
          },
        },
        accountVerifier: { verify: async () => true },
        adapterType: scheduler,
        localExecutionMode: "SelfAccount",
        processIdentity,
        rootImpersonationEnabled: false,
        sharedServiceAllowed: false,
        now: () => NOW + 1,
      });

      await expect(verifier.verify(value.jobId, signed(privateKey, value))).resolves.toMatchObject({
        runtimeAttestationId: value.runtimeAttestationId,
        apptainerPath: "/usr/bin/apptainer",
        seccompProfilePath: "/etc/kuintessence/seccomp.json",
        cgroupCheck: {
          path: "/usr/libexec/kuintessence/kq-sandbox-cgroup-check",
          sha256: "c".repeat(64),
        },
        attestedQueue: "compute",
      });

      const originalCheck = runtime.cgroupCheck;
      runtime.cgroupCheck = undefined;
      await expect(verifier.verify(value.jobId, signed(privateKey, value))).rejects.toThrow(
        "attestation is missing",
      );
      expect(consumed).toBe(1);
      runtime.cgroupCheck = originalCheck;
      runtime.attestedQueue = undefined;
      await expect(verifier.verify(value.jobId, signed(privateKey, value))).rejects.toThrow(
        "attestation is missing",
      );
      expect(consumed).toBe(1);
      runtime.attestedQueue = "compute";

      const wrongAdapter = new SandboxManifestVerifier({
        publicKeys: {
          "platform-key": publicKey.export({ type: "spki", format: "pem" }).toString(),
        },
        runtimeCache: {
          [`sha256:${"1".repeat(64)}`]: {
            kind: "SIF",
            localPath: "/managed/runtime.sif",
            signatureVerified: true,
            runtimeAttestationId: value.runtimeAttestationId,
            apptainerPath: "/usr/bin/apptainer",
            seccompProfilePath: "/etc/kuintessence/seccomp.json",
            cgroupCheck: {
              path: "/usr/libexec/kuintessence/kq-sandbox-cgroup-check",
              sha256: "c".repeat(64),
            },
            attestedQueue: "compute",
            attestedNodes: ["slurm-2"],
            expiresAtUnixMs: NOW + 60_000,
          },
        },
        nonceConsumer: { consume: async () => true },
        accountVerifier: { verify: async () => true },
        adapterType: "torque",
        localExecutionMode: "SelfAccount",
        processIdentity,
        rootImpersonationEnabled: false,
        sharedServiceAllowed: false,
        now: () => NOW + 1,
      });
      await expect(wrongAdapter.verify(value.jobId, signed(privateKey, value))).rejects.toThrow(
        "supported only by Slurm and PBS Pro adapters",
      );

      const differentAccount = structuredClone(value);
      if (differentAccount.identity.backend !== "Unix") throw new Error("expected Unix fixture");
      differentAccount.identity.uid = 2002;
      await expect(
        verifier.verify(value.jobId, signed(privateKey, differentAccount)),
      ).rejects.toThrow("does not match the current Agent process account");

      const staleRuntime = new SandboxManifestVerifier({
        ...{
          publicKeys: {
            "platform-key": publicKey.export({ type: "spki", format: "pem" }).toString(),
          },
          runtimeCache: {
            [`sha256:${"1".repeat(64)}`]: {
              kind: "SIF" as const,
              localPath: "/managed/runtime.sif",
              signatureVerified: true,
              runtimeAttestationId: value.runtimeAttestationId,
              apptainerPath: "/usr/bin/apptainer",
              seccompProfilePath: "/etc/kuintessence/seccomp.json",
              cgroupCheck: {
                path: "/usr/libexec/kuintessence/kq-sandbox-cgroup-check",
                sha256: "c".repeat(64),
              },
              attestedQueue: "compute",
              attestedNodes: ["slurm-2"],
              expiresAtUnixMs: NOW,
            },
          },
          nonceConsumer: { consume: async () => true },
          accountVerifier: { verify: async () => true },
          adapterType: "slurm" as const,
          localExecutionMode: "SelfAccount" as const,
          processIdentity,
          rootImpersonationEnabled: false,
          sharedServiceAllowed: false,
          now: () => NOW + 1,
        },
      });
      await expect(staleRuntime.verify(value.jobId, signed(privateKey, value))).rejects.toThrow(
        "runtime attestation",
      );
    },
  );
});
