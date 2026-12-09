"""Stage only the approved tools of a KQ site release; the login node owns transport and trust."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def main():
    root, digest, *names = sys.argv[1:]
    url = os.environ["SERVER_HTTP_URL"].rstrip("/") + "/api/site-releases/releases/" + digest
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment:
        raise ValueError("Invalid site platform URL")
    args = ["curl", "--fail", "--silent", "--proto", "=https", "--connect-timeout", "10", "--max-time", "180"]
    mode = os.environ.get("KQ_TRANSPORT_MODE", "ssh-forward")
    if mode == "ssh-forward":
        port = int(os.environ["KQ_GATEWAY_FORWARD"].split(":")[0])
        args += ["--noproxy", "*", "--connect-to", f"{parts.hostname}:{parts.port or 443}:127.0.0.1:{port}"]
    elif mode == "http-proxy":
        port = int(os.environ["KQ_PROXY_FORWARD"].split(":")[0])
        args += ["--noproxy", "", "--proxy", f"http://127.0.0.1:{port}"]
    else:
        raise ValueError("Unsupported site transport")
    if os.environ.get("KQ_TLS_CA_FILE"):
        args += ["--cacert", os.environ["KQ_TLS_CA_FILE"]]
    root = Path(root)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    dest = root / digest
    if root.resolve() != root or dest.is_symlink():
        raise ValueError("Invalid release cache path")
    os.umask(0o077)
    with (root / (digest + ".lock")).open("a") as lock, tempfile.TemporaryDirectory(dir=root) as temp:
        fcntl.flock(lock, fcntl.LOCK_EX)
        work = Path(temp)
        def fetch(name, path, size):
            subprocess.run([*args, "--max-filesize", str(size), "--output", str(path), url + "/" + name], check=True)
        fetch("manifest.json", work / "manifest.json", 131072)
        if sha(work / "manifest.json") != digest:
            raise ValueError("Manifest digest changed")
        fetch("manifest.sig", work / "manifest.sig", 64)
        key = work / "release-key.pem"
        key.write_text(os.environ["KQ_RELEASE_PUBLIC_KEY_PEM"])
        subprocess.run(["openssl", "pkeyutl", "-verify", "-pubin", "-inkey", str(key), "-rawin",
                        "-in", str(work/"manifest.json"), "-sigfile", str(work/"manifest.sig")],check=True)
        key.unlink()
        manifest = json.loads((work/"manifest.json").read_bytes())
        dest.mkdir(mode=0o700, exist_ok=True)
        for name in names:
            item, = [f for f in manifest["files"] if f["name"] == name and f["role"] == "tool"]
            target = dest / name
            if target.is_symlink():
                raise ValueError("Invalid cached artifact")
            if target.is_file() and target.stat().st_size == item["size"] and sha(target) == item["sha256"]:
                continue
            fetch(name, work/name, item["size"])
            if (work/name).stat().st_size != item["size"] or sha(work/name) != item["sha256"]:
                raise ValueError("Artifact digest mismatch")
            (work/name).chmod(0o400)
            (work/name).replace(target)


if __name__ == "__main__":
    main()
