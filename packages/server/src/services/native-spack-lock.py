"""Compute a build approval digest, or verify its batch job result and local externals."""
import hashlib
import json
import os
from pathlib import Path
import sys


def approval_digest(lock):
    # Spack can emit independent roots in either order on repeated concretizations.
    roots = sorted(lock["roots"], key=lambda row: (row["hash"], row["spec"]))
    canonical = json.dumps({**lock, "roots": roots}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).hexdigest()


def verify(lock_path):
    raw = lock_path.read_bytes()
    lock = json.loads(raw)
    digest = approval_digest(lock)
    if len(sys.argv) == 2:
        print(digest)
        return
    if digest != os.environ["KQ_NATIVE_LOCK"]:
        raise ValueError("Spack dependency lock differs from site approval")
    result = json.loads(Path("result.json").read_bytes())
    if (result["lockSha256"] != hashlib.sha256(raw).hexdigest() or
            str(result["jobId"]) != os.environ["KQ_NATIVE_JOB_ID"]):
        raise ValueError("Native build receipt does not match lock or allocation")
    name, version = os.environ["KQ_NATIVE_SPEC"].split("@")
    nodes = lock["concrete_specs"]
    if not any(nodes[r["hash"]]["name"] == name and nodes[r["hash"]]["version"] == version
               and not nodes[r["hash"]].get("external") for r in lock["roots"]):
        raise ValueError("Expected installed root absent from lock")
    packages = json.loads(Path(os.environ["KQ_NATIVE_PACKAGES"]).read_bytes())["packages"]
    for package, config in packages.items():
        for expected in config["externals"]:
            if not any(n["name"] == package and
                       (n.get("external") or {}).get("module") == expected["modules"] and
                       (n.get("external") or {}).get("path") == expected["prefix"]
                       for n in nodes.values()):
                raise ValueError("Approved module external absent from lock")


if __name__ == "__main__":
    verify(Path(sys.argv[1] if len(sys.argv) == 2 else "spack.lock"))
