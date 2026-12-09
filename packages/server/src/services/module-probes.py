"""List possible probes without executing module programs on the login host."""
import itertools
import json
import os
from pathlib import Path
import re
import sys

result = {}
for prefix in sys.argv[1:]:
    root = Path(prefix).resolve()
    probes = []
    for subdir in ("lib", "lib64", "bin"):
        directory = root / subdir
        if not directory.is_dir() or root not in directory.resolve().parents:
            continue
        try:
            with os.scandir(directory) as entries:
                for entry in itertools.islice(entries, 256):
                    pattern = r"[a-zA-Z0-9_+-][\w.+-]*" if subdir == "bin" else r"lib[\w.+-]+\.so(?:\.[\w.-]+)?"
                    if not re.fullmatch(pattern, entry.name, re.ASCII):
                        continue
                    path = Path(entry.path)
                    probe = subdir + "/" + entry.name
                    if len(probe) > 200 or not path.is_file() or root not in path.resolve().parents:
                        continue
                    if os.access(path, os.X_OK if subdir == "bin" else os.R_OK):
                        probes.append(probe)
        except PermissionError:
            continue
    result[prefix] = sorted(probes, key=lambda p: (len(p), p))[:12]
print(json.dumps(result))
