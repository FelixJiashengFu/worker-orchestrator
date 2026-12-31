"""Ship the CPU or Metal inference server, without its CLI, client or model weights."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import tarfile
import tempfile
import zipfile
from pathlib import Path

LOCK = json.loads(Path(__file__).with_name("inference-lock.json").read_text())


def fetch(cache, platform):
    info = LOCK["archives"][platform]
    path = cache / info["name"]
    if not path.exists():
        if not info["url"].startswith(
            (
                "https://github.com/ggml-org/llama.cpp/releases/download/",
                "https://codeload.github.com/ggml-org/llama.cpp/tar.gz/",
            )
        ):
            raise ValueError("Unexpected inference server origin")
        with tempfile.TemporaryDirectory(dir=cache) as scratch:
            part = Path(scratch) / "download"
            subprocess.run(
                ["curl", "-fLsS", "--retry", "3", "--proto", "=https", "-o", str(part), info["url"]],
                check=True,
            )
            part.replace(path)
    with path.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != info["sha256"]:
            raise ValueError("Inference archive checksum mismatch")
    return path


def build_intel(path, dest):
    # The upstream release only provides a macOS arm64 binary.
    with tempfile.TemporaryDirectory() as root:
        with tarfile.open(path) as src:
            src.extractall(root, filter="data")
        build = Path(root) / "build"
        flags = [
            "-G",
            "Ninja",
            "-DCMAKE_OSX_ARCHITECTURES=x86_64",
            "-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0",
            "-DCMAKE_SYSTEM_PROCESSOR=x86_64",
            "-DCMAKE_SYSTEM_NAME=Darwin",
            "-DCMAKE_BUILD_TYPE=Release",
            "-DBUILD_SHARED_LIBS=OFF",
            "-DLLAMA_BUILD_TESTS=OFF",
            "-DLLAMA_BUILD_EXAMPLES=OFF",
            "-DLLAMA_BUILD_UI=OFF",
            "-DLLAMA_OPENSSL=OFF",
            "-DGGML_METAL=OFF",
            "-DGGML_NATIVE=OFF",
            "-DGGML_OPENMP=OFF",
            "-DGGML_CPU_ALL_VARIANTS=OFF",
            "-DGGML_ACCELERATE=ON",
            "-DGGML_CCACHE=OFF",
            "-DGGML_AVX512=OFF",
            "-DGGML_AVX2=OFF",
            "-DGGML_AVX=OFF",
            "-DGGML_FMA=OFF",
            "-DGGML_F16C=OFF",
        ]
        subprocess.run(
            ["cmake", "-S", str(Path(root) / ("llama.cpp-" + LOCK["commit"])), "-B", str(build), *flags],
            check=True,
        )
        subprocess.run(
            ["cmake", "--build", str(build), "--target", "llama-server", "--parallel", "4"], check=True
        )
        shutil.copyfile(build / "bin/llama-server", dest / "llama-server")


def needed(name):
    return bool(
        re.fullmatch(
            r"llama-server(?:\.exe)?|LICENSE[-\w]*|(?:lib)?(?:ggml[\w.-]*|llama(?:-common|-server-impl)?|mtmd|libomp)"
            r"(?:\.dll|\.1\.dylib|\.so\.1)|libllama-server-impl\.(?:dylib|so)|libggml-(?:cpu-[\w.]+|rpc)\.so",
            name,
            re.ASCII,
        )
    )


def bundle_inference(platform, cache, dest):
    dest.mkdir(parents=True)
    path = fetch(cache, platform)
    if platform == "darwin-x64":
        build_intel(path, dest)
    elif path.suffix == ".zip":
        with zipfile.ZipFile(path) as win:
            for item in win.infolist():
                name = Path(item.filename).name
                if needed(name):
                    (dest / name).write_bytes(win.read(item))
    else:
        with tarfile.open(path) as tgz:
            for member in tgz.getmembers():
                name = Path(member.name).name
                if (
                    needed(name)
                    and not member.isdir()
                    and not (platform.startswith("darwin") and name.startswith("LICENSE"))
                ):
                    with tgz.extractfile(member) as f, (dest / name).open("wb") as out:
                        shutil.copyfileobj(f, out)
    binary = dest / ("llama-server.exe" if platform.startswith("win32") else "llama-server")
    binary.chmod(0o755)
    if platform.startswith("darwin"):
        for file in dest.iterdir():
            if not file.name.startswith("LICENSE"):
                subprocess.run(["codesign", "--force", "--sign", "-", str(file)], check=True)
