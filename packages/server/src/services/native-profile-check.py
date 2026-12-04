"""Record the installed Spack DAG and the configuration used by a queue validation job."""
import hashlib
import json
import os
from pathlib import Path
import subprocess


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    root = Path(os.environ["KQ_NATIVE_TREE"]).resolve(strict=True)
    upstream = os.environ.get("KQ_NATIVE_UPSTREAM")
    if upstream:
        dag = os.environ["KQ_NATIVE_DAG"]
        cli = [os.environ["KQ_NATIVE_SPACK"], "-C", str(Path("profile").resolve())]
        specs = json.loads(subprocess.check_output([*cli, "find", "--json", "/" + dag]))
        if len(specs) != 1 or specs[0]["hash"] != dag:
            raise ValueError("Upstream DAG not found by Spack")
        prefix = Path(subprocess.check_output([*cli, "location", "-i", "/" + dag], text=True).strip())
    else:
        lock = json.loads(Path("spack.lock").read_bytes())
        name, version = os.environ["KQ_NATIVE_SPEC"].split("@")
        dag, = [r["hash"] for r in lock["roots"] if
                lock["concrete_specs"][r["hash"]]["name"] == name and
                lock["concrete_specs"][r["hash"]]["version"] == version and
                not lock["concrete_specs"][r["hash"]].get("external")]
        prefix = None
    entry = json.loads((root / ".spack-db/index.json").read_bytes())["database"]["installs"][dag]
    installed = (root / entry["path"]).resolve(strict=True)
    if (not entry["installed"] or root not in installed.parents or
            (prefix is not None and prefix.resolve(strict=True) != installed)):
        raise ValueError("Queue cannot resolve an installed prefix in the selected tree")
    for configs in json.loads(Path("profile/packages.yaml").read_bytes())["packages"].values():
        for external in configs["externals"]:
            if not Path(external["prefix"]).is_dir() or not set(external["modules"]).issubset(
                    os.environ.get("LOADEDMODULES", "").split(":")):
                raise ValueError("External unavailable in the allocation")
    if upstream:
        probe = json.loads(os.environ["KQ_NATIVE_PROBE"])
        program = (installed / probe[0]).resolve(strict=True)
        if installed not in program.parents:
            raise ValueError("Probe outside installed prefix")
        subprocess.run([str(program), *probe[1:]], check=True)
    receipt = {"jobId": os.environ["KQ_NATIVE_JOB_ID"], "revision": os.environ["KQ_NATIVE_REVISION"],
               "dag": dag, "prefix": str(installed), "packages": digest(Path("profile/packages.yaml")),
               "upstreams": digest(Path("profile/upstreams.yaml"))}
    Path("profile-result.json").write_text(json.dumps(receipt) + "\n")


if __name__ == "__main__":
    main()
