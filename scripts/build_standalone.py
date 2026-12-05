"""Inline web/*.js and the bundled fonts into one self-contained HTML file you can email or double-click.

Usage: python scripts/build_standalone.py [output path]   (default: dist/shift-scheduler.html)
"""

import base64
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"


def build(out: Path) -> Path:
    html = (WEB / "index.html").read_text(encoding="utf-8")
    block = re.search(r"<!-- build:inline -->(.*?)<!-- /build:inline -->", html, re.S)
    if not block:
        raise SystemExit("index.html is missing the build:inline markers")
    scripts = []
    for src in re.findall(r'<script src="([^"]+)"></script>', block.group(1)):
        code = (WEB / src).read_text(encoding="utf-8").replace("</script", "<\\/script")
        scripts.append(f"<script>\n/* {src} */\n{code}\n</script>")
    html = html[: block.start()] + "\n".join(scripts) + html[block.end():]

    # Embed the bundled fonts so the single file needs no fonts/ folder and no network.
    def font_uri(m):
        data = (WEB / m.group(1)).read_bytes()
        return 'url("data:font/woff2;base64,' + base64.b64encode(data).decode("ascii") + '")'

    html = re.sub(r'url\("(fonts/[^"]+\.woff2)"\)', font_uri, html)
    if re.search(r'url\("fonts/', html):
        raise SystemExit("a font reference was not embedded")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")
    return out


if __name__ == "__main__":
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "dist" / "shift-scheduler.html"
    print(f"wrote {build(target)}")
