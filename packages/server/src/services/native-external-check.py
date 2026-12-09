"""Validate each selected module and its binary or shared library inside the allocation."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import subprocess

cfg = Path("profile")
cfg.mkdir(mode=0o700)
for name in ("packages", "upstreams"):
    (cfg/(name+".yaml")).write_text(os.environ["KQ_"+name.upper()+"_JSON"]+"\n")
loaded = os.environ["LOADEDMODULES"].split(":")
for row in json.loads(os.environ["KQ_EXTERNAL_CHECKS"]):
    root = Path(row["prefix"]).resolve(strict=True)
    if not any(root.is_relative_to(Path(p).resolve(strict=True)) for p in row["roots"]):
        raise ValueError("External prefix outside approved roots")
    if any(name not in loaded for name in [*row.get("scope", []),row["name"]]):
        raise ValueError("Module not loaded")
    probe = (root/row["probe"]).resolve(strict=True)
    if root not in probe.parents or not probe.is_file():
        raise ValueError("Probe outside external installation")
    if row["probe"].startswith("bin/"):
        subprocess.run([str(probe), "--version"], check=True, timeout=15)
    else:
        ctypes.CDLL(str(probe))
def sha(name):
    return hashlib.sha256((cfg/(name+".yaml")).read_bytes()).hexdigest()
Path("profile-result.json").write_text(json.dumps(dict(jobId=os.environ["KQ_NATIVE_JOB_ID"],
    revision=os.environ["KQ_NATIVE_REVISION"], prefix=os.environ["KQ_EXTERNAL_PREFIX"],
    packages=sha("packages"), upstreams=sha("upstreams")))+"\n")
