"""Rebuild the embedded mathematics engine from a local Git object, without running it.

Usage: python scripts/build-math.py PATH_TO_MATH_CHECKOUT [--check]
The digest covers canonical UTF-8 content, independent of gzip version.
"""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import subprocess
import tarfile

SOURCE = "https://github.com/FelixJiashengFu/Vibe-Mathematics-DSH"
REVISION = "70493c63ead6176249bde8e678ed6e327d2e9804"
OUT = Path(__file__).resolve().parents[1] / "server" / "math-engine"


def collect(root):
    presets = ["vibe-math-" + seat for seat in ("v2", "v3", "v4", "v5", "vmu")]
    data = subprocess.check_output([
        "git", "-C", str(root), "archive", "--format=tar", REVISION, "--",
        "LICENSE", "classic-activation.js", "codex", *presets
    ])
    files = {"package.json": '{"type":"module","private":true}\n'}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as archive:
        for entry in archive:
            path = PurePosixPath(entry.name)
            if not entry.isfile() or path.is_absolute() or ".." in path.parts:
                continue
            if path.parts[0] == "codex":
                if len(path.parts) != 2 or path.suffix != ".mjs":
                    continue
            elif path.name != "LICENSE" and path.name != "agent.cordis.yml" and path.suffix not in (".json", ".js"):
                continue
            files[entry.name] = archive.extractfile(entry).read().decode("utf-8")
    for name in ["LICENSE", "codex/server.mjs", *[f"{p}/{p}.js" for p in presets]]:
        if name not in files:
            raise SystemExit(f"Missing runtime file: {name}")
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    files = collect(args.checkout)
    content = json.dumps(files, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    info = {
        "source": SOURCE, "revision": REVISION,
        "sha256": hashlib.sha256(content).hexdigest(), "files": len(files),
        "uncompressedBytes": len(content),
    }
    dest = OUT / "runtime.json.gz"
    license_file = OUT / "LICENSE.txt"
    manifest = OUT / "manifest.json"
    if args.check:
        if (json.loads(manifest.read_text("utf-8")) != info or
                gzip.decompress(dest.read_bytes()) != content or
                license_file.read_text("utf-8") != files["LICENSE"]):
            raise SystemExit("Bundled sources differ from pinned Git objects")
    else:
        OUT.mkdir(exist_ok=True)
        # No clock, host paths, credentials, package manager or install scripts.
        dest.write_bytes(gzip.compress(content, compresslevel=9, mtime=0))
        manifest.write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8", newline="\n")
        license_file.write_text(files["LICENSE"], encoding="utf-8", newline="\n")
    print(info)


if __name__ == "__main__":
    main()
