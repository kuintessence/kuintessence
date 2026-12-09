"""Run one approved queue sample and preserve the observed and expected output."""
import ctypes
import json
import os
from pathlib import Path
import subprocess

sample = json.loads(os.environ["KQ_TRIAL_SAMPLE"])
root = Path(os.environ["KQ_TRIAL_PREFIX"]).resolve(strict=True)
kind = sample["kind"]
expected = sample["expected"]
command_ok = True
if kind == "openblas":
    lib = next((root / d / "libopenblas.so").resolve(strict=True) for d in ("lib", "lib64")
               if (root / d / "libopenblas.so").is_file())
    if root not in lib.parents:
        raise ValueError("OpenBLAS library outside verified prefix")
    blas = ctypes.CDLL(str(lib))
    blas.openblas_get_config.restype = ctypes.c_char_p
    if b"USE64BITINT" in blas.openblas_get_config().split():
        raise ValueError("This matrix sample requires LP64 OpenBLAS")
    matrix = ctypes.c_double * 4
    left, right, result = matrix(1, 2, 3, 4), matrix(5, 6, 7, 8), matrix()
    scalar, pointer = ctypes.c_double, ctypes.POINTER(ctypes.c_double)
    blas.cblas_dgemm.argtypes = [ctypes.c_int]*6 + [scalar,pointer,ctypes.c_int,pointer,ctypes.c_int,scalar,pointer,ctypes.c_int]
    blas.cblas_dgemm.restype = None
    blas.cblas_dgemm(101,111,111,2,2,2,1,left,2,right,2,0,result,2)
    actual = json.dumps(list(result),separators=(",",":"))
elif kind == "program":
    program = (root / sample["program"]).resolve(strict=True)
    if root not in program.parents:
        raise ValueError("Sample outside verified prefix")
    outcome = subprocess.run([str(program), *sample["args"]], stdout=subprocess.PIPE, text=True, timeout=30)
    actual = outcome.stdout.strip()[:2048]
    command_ok = outcome.returncode == 0 and len(outcome.stdout.strip()) <= 2048
elif kind == "activation":
    config = Path(os.environ["SPACK_USER_CONFIG_PATH"])
    actual = "loaded" if all((config / (n+".yaml")).is_file() for n in ("packages","upstreams")) else "missing"
else:
    raise ValueError("Unknown site sample")
passed = command_ok and actual == expected
Path("sample-result.json").write_text(json.dumps(dict(sample=sample["label"],expected=expected,actual=actual,passed=passed,jobId=os.environ["KQ_NATIVE_JOB_ID"]))+"\n")
