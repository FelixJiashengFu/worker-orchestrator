"""Build redistributable desktop bundles from a clean source snapshot and verified Deno packages."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

from inference import bundle_inference

ROOT = Path(__file__).resolve().parent.parent
LOCK = json.loads((ROOT / "desktop/runtime-lock.json").read_text())
VERSION = json.loads((ROOT / "package.json").read_text())["version"]
ASSETS = (
    "LICENSE",
    "icon.svg",
    "deno.json",
    "package.json",
    "server",
    "skills",
    "desktop/LLAMA-LICENSES.txt",
    "scripts/panel.ts",
    "scripts/desktop.ts",
    "scripts/host.ts",
    "scripts/schedule-lab.ts",
    "scripts/schedule-lab.html",
    "scripts/schedule-lab.js",
    "examples/weighted-plan.json",
    "desktop/DENO-LICENSE.md",
)
APP = "Worker Orchestrator"


def bundle_reader(dest, cache):
    info = json.loads((ROOT / "test/browser/package-lock.json").read_text())["packages"][
        "node_modules/playwright-core"
    ]
    archive = cache / ("playwright-core-" + info["version"] + ".tgz")
    if not archive.exists():
        if not info["resolved"].startswith("https://registry.npmjs.org/playwright-core/-/"):
            raise ValueError("Unexpected driver source")
        subprocess.run(
            ["curl", "--proto", "=https", "-fsSL", "--retry", "3", "-o", archive, info["resolved"]],
            check=True,
        )
    with archive.open("rb") as f:
        integrity = "sha512-" + base64.b64encode(hashlib.file_digest(f, "sha512").digest()).decode()
    if integrity != info["integrity"]:
        raise ValueError("Playwright package checksum mismatch")
    driver = dest / "desktop/reader"
    with tarfile.open(archive) as pkg:
        for member in pkg.getmembers():
            if not member.isfile():
                continue
            path = Path(member.name).relative_to("package")
            if path.is_absolute() or ".." in path.parts or "\\" in member.name:
                raise ValueError("Invalid driver path")
            if path.suffix in [".exe", ".dll", ".ps1", ".bat", ".cmd", ".sh"]:
                continue
            output = driver / path
            output.parent.mkdir(parents=True, exist_ok=True)
            with pkg.extractfile(member) as src, output.open("wb") as out:
                shutil.copyfileobj(src, out)
    if not (driver / "LICENSE").is_file() or not (driver / "index.mjs").is_file():
        raise ValueError("Incomplete driver package")


def copy_workspace(dest):
    for name in ASSETS:
        src = ROOT / name
        target = dest / name
        target.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(
                src,
                target,
                ignore=shutil.ignore_patterns(
                    "._*", ".DS_Store", "node_modules", "__pycache__", "*.pyc", ".env"
                ),
            )
        else:
            shutil.copyfile(src, target)
    # Cross builds cannot execute the target Deno binary. Inline the same
    # template, sample and Wasm as schedule-lab.ts using the build host.
    sample = json.loads((dest / "examples/weighted-plan.json").read_text(encoding="utf-8"))
    page = (dest / "scripts/schedule-lab.html").read_text(encoding="utf-8")
    script = (dest / "scripts/schedule-lab.js").read_text(encoding="utf-8")
    wasm = base64.b64encode((dest / "server/worker_orchestrator.wasm").read_bytes()).decode("ascii")
    page = page.replace("/* LAB */", script).replace("__WASM__", wasm).replace(
        "__SOURCE__", json.dumps(sample, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    )
    (dest / "Schedule-Lab.html").write_text(page, encoding="utf-8", newline="\n")
    for f in dest.rglob("*"):
        if f.is_file():
            f.chmod(0o644)


def get_runtime(platform, cache, output):
    info = LOCK["packages"][platform]
    archive = cache / info["name"]
    if not archive.exists():
        if not info["url"].startswith("https://registry.npmjs.org/@deno/"):
            raise ValueError("Unexpected binary source")
        subprocess.run(["curl", "-fSL", "--retry", "2", "-o", str(archive), info["url"]], check=True)
    with archive.open("rb") as f:
        digest = hashlib.file_digest(f, "sha512").digest()
    if "sha512-" + base64.b64encode(digest).decode() != info["integrity"]:
        raise ValueError("Unexpected Deno package hash")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive) as tgz:
        manifest = json.load(tgz.extractfile("package/package.json"))
        if manifest["name"] != "@deno/" + platform or manifest["version"] != LOCK["version"]:
            raise ValueError("Unexpected runtime version or architecture")
        member = tgz.getmember("package/" + output.name)
        if not member.isfile():
            raise ValueError("Missing Deno executable")
        with tgz.extractfile(member) as f, output.open("wb") as out:
            shutil.copyfileobj(f, out)
    output.chmod(0o755)


def mac_bundle(staging, platform, cache):
    arch = platform.split("-")[1]
    cpu = "x86_64" if arch == "x64" else "arm64"
    dest = staging / (APP + ".app") / "Contents"
    res = dest / "Resources"
    copy_workspace(res / "workspace")
    bundle_reader(res / "workspace", cache)
    runtime = dest / "Helpers/deno"
    get_runtime(platform, cache, runtime)
    bundle_inference(platform, cache, runtime.parent / "inference")
    executable = dest / "MacOS/Orchestrator"
    executable.parent.mkdir(parents=True)
    source = ROOT / "desktop/macos"
    swift = ["swiftc", "-swift-version", "5", "-module-cache-path", str(cache / "swift-cache")]
    subprocess.run(
        [
            *swift,
            "-O",
            "-parse-as-library",
            "-target",
            cpu + "-apple-macosx13.0",
            str(source / "Main.swift"),
            "-o",
            str(executable),
        ],
        check=True,
    )
    documents = runtime.parent / "OrchestratorDocuments"
    subprocess.run(
        [
            *swift,
            "-O",
            "-target",
            cpu + "-apple-macosx13.0",
            str(source / "Document.swift"),
            "-o",
            str(documents),
        ],
        check=True,
    )
    subprocess.run(["codesign", "--force", "--sign", "-", str(documents)], check=True)
    icon = cache / "Orchestrator.iconset"
    icon.mkdir(exist_ok=True)
    renderer = cache / "draw-icon"
    subprocess.run([*swift, str(source / "Icon.swift"), "-o", str(renderer)], check=True)
    subprocess.run([str(renderer), str(icon)], check=True)
    subprocess.run(["iconutil", "-c", "icns", str(icon), "-o", str(res / "AppIcon.icns")], check=True)
    info = {
        "CFBundleExecutable": "Orchestrator",
        "CFBundleIdentifier": "io.github.felixjiashengfu.worker-orchestrator",
        "CFBundlePackageType": "APPL",
        "CFBundleName": APP,
        "CFBundleDisplayName": APP,
        "CFBundleIconFile": "AppIcon",
        "CFBundleVersion": VERSION.split("-")[0],
        "CFBundleShortVersionString": VERSION.split("-")[0],
        "LSMinimumSystemVersion": "13.3" if cpu == "arm64" else "13.0",
        "NSHighResolutionCapable": True,
        "NSPrincipalClass": "NSApplication",
        "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
        "NSMicrophoneUsageDescription": "需要你主动同意后，将语音转换为消息草稿。",
        "NSSpeechRecognitionUsageDescription": "把听写内容填入对话草稿。",
    }
    (dest / "Info.plist").write_bytes(plistlib.dumps(info))
    if subprocess.run(["codesign", "--verify", str(runtime)], capture_output=True, check=False).returncode:
        subprocess.run(["codesign", "--force", "--sign", "-", str(runtime)], check=True)
    subprocess.run(["codesign", "--force", "--sign", "-", str(dest.parent)], check=True)
    subprocess.run(["codesign", "--verify", "--strict", "--deep", str(dest.parent)], check=True)
    return dest.parent


def portable(staging, platform, cache):
    root = staging / "Worker-Orchestrator"
    copy_workspace(root)
    bundle_reader(root, cache)
    windows = platform.startswith("win32-")
    get_runtime(platform, cache, root / ("runtime/deno.exe" if windows else "runtime/deno"))
    bundle_inference(platform, cache, root / "runtime/inference")
    if windows:
        script = root / "Open Worker Orchestrator.cmd"
        script.write_bytes(
            (
                '@echo off\r\nsetlocal\r\ncd /d "%~dp0"\r\nset "PATH=%~dp0runtime;%PATH%"\r\n'
                '"%~dp0runtime\\deno.exe" run --no-config -A scripts\\panel.ts --assistant --herdr-control\r\n'
                "if errorlevel 1 pause\r\n"
            ).encode("ascii")
        )
    else:
        script = root / "open-orchestrator"
        script.write_text(
            '#!/bin/sh\nset -eu\ncd "$(dirname "$0")"\nexport PATH="$PWD/runtime:$PATH"\n'
            'exec ./runtime/deno run --no-config -A scripts/panel.ts --assistant --herdr-control "$@"\n'
        )
        script.chmod(0o755)
    return root


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("platforms", nargs="*", choices=list(LOCK["packages"]))
    opts = parser.parse_args()
    opts.cache.mkdir(parents=True, exist_ok=True)
    opts.output.mkdir(parents=True, exist_ok=True)
    os.environ["COPYFILE_DISABLE"] = "1"
    for platform in opts.platforms:
        if platform.startswith("darwin-") and sys.platform != "darwin":
            raise RuntimeError("Build macOS apps using Xcode command line tools on macOS")
        suffix = platform.replace("darwin-", "macos-").replace("win32-", "windows-").replace("-glibc", "")
        path = opts.output / ("worker-orchestrator-" + suffix + "-" + VERSION + ".zip")
        with tempfile.TemporaryDirectory(prefix="wo-desktop-") as temp:
            staging = Path(temp)
            root = (mac_bundle if platform.startswith("darwin-") else portable)(staging, platform, opts.cache)
            with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as target:
                for child in sorted(root.rglob("*")):
                    if child.is_file() and not child.name.startswith("._"):
                        target.write(child, child.relative_to(staging))
        print(path.name, path.stat().st_size, flush=True)


if __name__ == "__main__":
    main()
