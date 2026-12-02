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
                    if path.is_file() and root in path.resolve().parents:
                        probes.append(subdir + "/" + entry.name)
        except PermissionError:
            continue
    result[prefix] = sorted(probes, key=lambda p: (len(p), p))[:12]
print(json.dumps(result))
