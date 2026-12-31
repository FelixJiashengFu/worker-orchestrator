"""Package the shared phone UI as a single network-independent page for WebView or a browser."""

import base64
import hashlib
import json
import re
import sys
import zipfile
from html import escape
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "server/mobile"
VERSION = json.loads((ROOT / "package.json").read_text())["version"]
APP_ID = "io.github.felixjiashengfu.orchestrator"


def csp_hash(content):
    encoded = base64.b64encode(hashlib.sha256(content.encode()).digest()).decode()
    return "'sha256-" + encoded + "'"


def html():
    page = (SOURCE / "index.html").read_text()
    parts = ["../panel-assets/rich-text.js", "../inbox/format.js", "rtc.js", "mobile.js"]
    script = "\n;\n".join((SOURCE / name).read_text() for name in parts)
    script = script.replace("</script", "<\\/script").replace("<!--", "<\\!--")
    notices = [ROOT / "LICENSE", ROOT / "server/ocr-data/LICENSE"]
    notices.extend(
        ROOT / "server/panel-assets" / n
        for n in ("katex-LICENSE.txt", "mhchem-NOTICE.txt", "highlight-LICENSE.txt")
    )
    licenses = escape("\n\n".join(p.read_text() for p in notices))
    page = page.replace(
        "</main>",
        '<details class="notices"><summary>开放源代码许可</summary><pre>'
        + licenses
        + "</pre></details></main>",
    )
    if "</script" in script.lower():
        raise ValueError("Invalid mobile script")
    css = (SOURCE / "mobile.css").read_text()
    csp = (
        "default-src 'none'; script-src "
        + csp_hash(script)
        + "; style-src "
        + csp_hash(css)
        + "; connect-src 'none'; img-src data:; media-src blob:; base-uri 'none'; form-action 'none'"
    )
    page = page.replace("<head>", '<head>\n<meta http-equiv="Content-Security-Policy" content="' + csp + '">')
    page = re.sub('<link rel="(?:manifest|icon|apple-touch-icon)"[^>]*>', "", page)
    page = page.replace('<link rel="stylesheet" href="/mobile.css">', "<style>" + css + "</style>")
    page = page.replace(
        '<script src="/rich-text.js"></script><script src="/format.js"></script><script src="/rtc.js"></script><script src="/mobile.js"></script>',
        "<script>" + script + "</script>",
    )
    page = page.replace("或本服务的邀请链接", "并把应答送回电脑")
    page = page.replace(
        'src="/icon.svg"',
        'src="data:image/svg+xml;base64,'
        + base64.b64encode((SOURCE / "icon.svg").read_bytes()).decode()
        + '"',
    )
    if "<script src=" in page or 'href="/' in page or 'src="/' in page:
        raise ValueError("Unbundled resource in phone UI")
    return page


def bundle(dest):
    dest.mkdir(parents=True, exist_ok=True)
    path = dest / ("worker-orchestrator-mobile-web-" + VERSION + ".zip")
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("Orchestrator.html", html())
        archive.write(ROOT / "LICENSE", "LICENSE")
    print(path.name)


if __name__ == "__main__":
    bundle(Path(sys.argv[1]))
