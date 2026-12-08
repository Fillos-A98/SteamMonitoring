"""Sync only presentation CSS from the explicitly published deploy-ui ref."""
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time
from urllib.request import Request, urlopen

FILES = ("style.css", "deck.css")
MAX_CSS = 131072
BUNDLE = Path("/theme/current.json")
REPO = "Fillos-A98/SteamMonitoring"
REF_URL = f"https://api.github.com/repos/{REPO}/git/ref/heads/deploy-ui"
RAW_URL = f"https://raw.githubusercontent.com/{REPO}"
SHA = re.compile(r"[a-f0-9]{40}")


def load_bundle(path=BUNDLE):
    try:
        with path.open("rb") as source:
            raw = source.read(MAX_CSS * 14 + 1)
        if len(raw) > MAX_CSS * 14:
            return None
        data = json.loads(raw)
        if not SHA.fullmatch(data["revision"]):
            return None
        if any(not isinstance(data["styles"][name], str)
               or not 0 < len(data["styles"][name].encode("utf-8")) <= MAX_CSS for name in FILES):
            return None
        return data
    except (OSError, ValueError, KeyError, TypeError):
        return None


def download(url, limit):
    request = Request(url, headers={"User-Agent": "SteamMonitoring-Theme/1.0"})
    with urlopen(request, timeout=12) as response:
        data = response.read(limit + 1)
    if not 0 < len(data) <= limit:
        raise ValueError("Unexpected response size")
    return data


def update(path=BUNDLE, get=download):
    revision = json.loads(get(REF_URL, 16384))["object"]["sha"]
    if not SHA.fullmatch(revision):
        raise ValueError("Invalid GitHub revision")
    current = load_bundle(path)
    if current and current["revision"] == revision:
        return revision, False
    styles = {}
    for name in FILES:
        sheet = get(f"{RAW_URL}/{revision}/static/{name}", MAX_CSS).decode("utf-8")
        if not sheet.strip() or "{" not in sheet or "\x00" in sheet or sheet.lstrip().startswith("<"):
            raise ValueError("Invalid stylesheet")
        styles[name] = sheet
    packet = {"revision": revision, "styles": styles}
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                     prefix=".theme-", delete=False) as out:
        staged = Path(out.name)
        try:
            json.dump(packet, out, ensure_ascii=False)
            out.flush()
            os.fsync(out.fileno())
            out.close()
            staged.replace(path)
        finally:
            staged.unlink(missing_ok=True)
    return revision, True


def main():
    once = "--once" in sys.argv[1:]
    while True:
        try:
            revision, changed = update()
            if once or changed:
                print("Theme ready:", revision, flush=True)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            print("Theme sync kept the previous version:", type(exc).__name__, flush=True)
            if once:
                return 1
        if once:
            return 0
        time.sleep(120)


if __name__ == "__main__":
    sys.exit(main())
