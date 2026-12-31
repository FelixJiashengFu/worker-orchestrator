"""Build the native phone readers from the offline, CSP-protected client."""

import argparse
import json
import os
import platform
import plistlib
import secrets
import shutil
import subprocess
import tempfile
import time
import zipfile
from pathlib import Path

from bundle import APP_ID, SOURCE, VERSION, html

ROOT = Path(__file__).resolve().parent
IOS_PRIVACY = {
    "NSLocalNetworkUsageDescription": "与您在电脑端确认过的设备建立点对点连接。",
    "NSPhotoLibraryUsageDescription": "选择一张要发送给助手的照片。",
    "NSCameraUsageDescription": "仅在选择拍照作为对话附件时使用相机。",
}


def run(*args, **opts):
    subprocess.run([str(a) for a in args], check=True, **opts)


def output(*args):
    return subprocess.check_output([str(a) for a in args], text=True).strip()


def ios_package(out):
    prefix = "Orchestrator.swiftpm/"
    path = out / ("worker-orchestrator-ios-source-" + VERSION + ".zip")
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(
            prefix + "Package.swift",
            (ROOT / "ios/Package.swift.in").read_text().replace("@VERSION@", VERSION.split("-")[0]),
        )
        z.writestr(prefix + "Privacy.plist", plistlib.dumps(IOS_PRIVACY))
        z.writestr(prefix + "index.html", html())
        z.write(ROOT / "ios/Orchestrator.swift", prefix + "Orchestrator.swift")
        z.write(ROOT.parent / "LICENSE", "LICENSE")
    print(path.name)


def ios(out, root, test):
    sdk = output("xcrun", "--sdk", "iphonesimulator", "--show-sdk-path")
    arch = platform.machine()
    app = root / "Orchestrator.app"
    app.mkdir()
    info = {
        "CFBundleExecutable": "Orchestrator",
        "CFBundleName": "Orchestrator",
        "CFBundleIdentifier": APP_ID,
        "CFBundlePackageType": "APPL",
        "CFBundleVersion": "1",
        "CFBundleShortVersionString": VERSION.split("-")[0],
        "LSRequiresIPhoneOS": True,
        "MinimumOSVersion": "17.0",
        "UIDeviceFamily": [1, 2],
        "UILaunchScreen": {},
        "CFBundleSupportedPlatforms": ["iPhoneSimulator"],
        "DTPlatformName": "iphonesimulator",
        "UISupportedInterfaceOrientations": [
            "UIInterfaceOrientationPortrait",
            "UIInterfaceOrientationLandscapeLeft",
            "UIInterfaceOrientationLandscapeRight",
            "UIInterfaceOrientationPortraitUpsideDown",
        ],
        **IOS_PRIVACY,
    }
    (app / "Info.plist").write_bytes(plistlib.dumps(info))
    (app / "index.html").write_text(html())
    run(
        "xcrun",
        "--sdk",
        "iphonesimulator",
        "swiftc",
        "-parse-as-library",
        "-swift-version",
        "5",
        "-sdk",
        sdk,
        "-target",
        arch + "-apple-ios17.0-simulator",
        "-O",
        ROOT / "ios/Orchestrator.swift",
        "-o",
        app / "Orchestrator",
    )
    run("codesign", "--force", "--sign", "-", app)
    run("codesign", "--verify", "--strict", app)
    if test:
        sim = ["xcrun", "simctl"]
        runtimes = json.loads(output(*sim, "list", "runtimes", "-j"))["runtimes"]
        ios_versions = [
            r
            for r in runtimes
            if r.get("isAvailable") and r["identifier"].startswith("com.apple.CoreSimulator.SimRuntime.iOS-")
        ]
        runtime = max(ios_versions, key=lambda r: tuple(map(int, r["version"].split("."))))
        device = output(
            *sim,
            "create",
            "Orchestrator CI",
            "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
            runtime["identifier"],
        )
        try:
            run(*sim, "bootstatus", device, "-b", timeout=240)
            run(*sim, "install", device, app)
            run(*sim, "launch", device, APP_ID, "--verify-ui")
            status = Path(output(*sim, "get_app_container", device, APP_ID, "data")) / "Documents/ready.txt"
            for _ in range(60):
                if status.exists():
                    break
                time.sleep(1)
            if status.read_text() != "ready":
                raise ValueError("WebRTC or offline pairing did not initialize in WKWebView")
            print("iOS simulator booted Orchestrator with WebRTC", flush=True)
        finally:
            subprocess.run([*sim, "shutdown", device], check=False)
            run(*sim, "delete", device)
    with zipfile.ZipFile(
        out / ("worker-orchestrator-ios-simulator-" + arch + "-" + VERSION + ".zip"),
        "w",
        zipfile.ZIP_DEFLATED,
    ) as z:
        for path in app.rglob("*"):
            if path.is_file():
                z.write(path, path.relative_to(root))


def android(out, root):
    sdk = Path(os.environ["ANDROID_HOME"])
    tools = sdk / "build-tools/35.0.1"
    jar = sdk / "platforms/android-35/android.jar"
    src = ROOT / "android"
    classes, dex, assets, res = [root / name for name in ["classes", "dex", "assets", "res/drawable-nodpi"]]
    for d in [classes, dex, assets, res]:
        d.mkdir(parents=True)
    (assets / "index.html").write_text(html())
    shutil.copyfile(SOURCE / "icon-192.png", res / "icon.png")
    aapt = tools / "aapt2"
    unsigned, aligned = root / "app.zip", root / "aligned.apk"
    version = VERSION.split("-")[0].split(".")
    code = str(int(version[0]) * 1_000_000 + int(version[1]) * 1_000 + int(version[2]))
    run(aapt, "compile", "--dir", res.parent, "-o", root / "res.zip")
    run(
        aapt,
        "link",
        "-I",
        jar,
        "--manifest",
        src / "AndroidManifest.xml",
        "-A",
        assets,
        "-o",
        unsigned,
        "--version-code",
        code,
        "--version-name",
        VERSION,
        root / "res.zip",
    )
    run("javac", "--release", "11", "-encoding", "UTF-8", "-cp", jar, "-d", classes, *src.rglob("*.java"))
    run(
        tools / "d8", "--lib", jar, "--min-api", "26", "--release", "--output", dex, *classes.rglob("*.class")
    )
    with zipfile.ZipFile(unsigned, "a", zipfile.ZIP_DEFLATED) as apk:
        apk.write(dex / "classes.dex", "classes.dex")
    run(tools / "zipalign", "-f", "-p", "4", unsigned, aligned)
    # CI's preview certificate is intentionally short-lived. Production distributors supply their own signing.
    keyfile = root / "preview.p12"
    env = dict(os.environ, WO_PREVIEW_PASSWORD=secrets.token_urlsafe(28))
    run(
        "keytool",
        "-genkeypair",
        "-storetype",
        "PKCS12",
        "-alias",
        "preview",
        "-keystore",
        keyfile,
        "-storepass:env",
        "WO_PREVIEW_PASSWORD",
        "-keyalg",
        "RSA",
        "-keysize",
        "3072",
        "-validity",
        "3650",
        "-dname",
        "CN=Worker Orchestrator Preview",
        env=env,
    )
    path = out / ("worker-orchestrator-android-preview-" + VERSION + ".apk")
    run(
        tools / "apksigner",
        "sign",
        "--ks",
        keyfile,
        "--ks-pass",
        "env:WO_PREVIEW_PASSWORD",
        "--out",
        path,
        "--v4-signing-enabled",
        "false",
        aligned,
        env=env,
    )
    run(tools / "apksigner", "verify", "--verbose", path)
    run(tools / "zipalign", "-c", "4", path)
    print(path.name)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("platform", choices=("android", "ios", "ios-source"))
    p.add_argument("output", type=Path)
    p.add_argument("--test", action="store_true")
    args = p.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory() as tmp:
        if args.platform == "ios-source":
            ios_package(args.output)
        elif args.platform == "android":
            android(args.output, Path(tmp))
        else:
            ios(args.output, Path(tmp), args.test)
