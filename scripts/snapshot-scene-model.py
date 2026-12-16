"""Keep a verified, independent Ollama model store on this Mac."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tempfile

os.umask(0o077)
store = Path.home() / ".ollama/models"
vault = Path.home() / "MFrank55055-scene-models"
manifest = Path("manifests/registry.ollama.ai/library/qwen3.6/35b-a3b")
content = (store / manifest).read_bytes()
version = hashlib.sha256(content).hexdigest()
spec = json.loads(content)
dest = vault / version
vault.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(dir=vault) as temp:
    target = dest if dest.exists() else Path(temp) / "snapshot"
    if target != dest:
        (target / manifest).parent.mkdir(parents=True)
        (target / manifest).write_bytes(content)
        (target / "blobs").mkdir()
    if (target / manifest).read_bytes() != content:
        raise ValueError("Manifest mismatch")
    blobs = {row["digest"]: row["size"] for row in [spec["config"], *spec["layers"]]}
    for digest, size in blobs.items():
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise ValueError("Invalid model digest")
        rel = Path("blobs") / digest.replace(":", "-")
        if target != dest:
            shutil.copyfile(store / rel, target / rel)
        sha = hashlib.sha256()
        with (target / rel).open("rb") as f:
            for chunk in iter(lambda: f.read(4*1024*1024), b""):
                sha.update(chunk)
        if sha.hexdigest() != digest[7:] or (target / rel).stat().st_size != size:
            raise ValueError(f"Weight verification failed for {rel}")
    report = dict(model="qwen3.6:35b-a3b", sha256=version, files=len(blobs), bytes=sum(blobs.values()), directory=str(dest))
    if target != dest:
        (target / "verified.json").write_text(json.dumps(report, indent=2))
        target.rename(dest)
    print(json.dumps(report))
