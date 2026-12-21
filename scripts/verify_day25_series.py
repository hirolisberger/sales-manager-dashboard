"""Check the Advent Calendar manuscripts and their Git links, without network I/O."""

import argparse
import json
import re
import subprocess
from pathlib import Path
from urllib.parse import unquote, urlsplit

from check_documents import LINK, markdown_parts

ROOT = Path(__file__).resolve().parents[1]
REPO = "https://github.com/hirolisberger/sales-manager-dashboard"
DAY_ONE = "3b4292f901f7e3553c5a19a9e286304348b4810b"
DAYS = range(1, 26)


def ref(day):
    return DAY_ONE if day == 1 else f"day{day:02}"


def index_row(day, filename, title):
    return (
        f"| {day:02} | 2026-12-{day:02} | [{title}](../qiita/{filename}) "
        f"| [{ref(day)[:7]}]({REPO}/tree/{ref(day)}) |"
    )


def check_series(root):
    directory = root / "qiita"
    index = (root / "docs/SERIES.md").read_text(encoding="utf-8")
    rows = [s for s in index.splitlines() if re.match(r"^\| \d{2} \|", s)]
    files = sorted(
        p for p in directory.glob("day*.md") if not p.name.startswith("day00-")
    )
    if len(files) != 25 or len(rows) != 25:
        raise ValueError("Expected exactly 25 main articles and 25 index rows")
    relative = {}
    no_intro = []
    for day, path, row in zip(DAYS, files, rows, strict=True):
        label = f"day{day:02}"
        if not path.name.startswith(label + "-") or path.is_symlink():
            raise ValueError(f"{label}: unexpected article file")
        prose, _, unclosed = markdown_parts(path.read_text(encoding="utf-8"))
        heading = re.match(rf"^# 【Day {day:02}】(.+)$", prose, re.MULTILINE)
        if unclosed or not heading or heading.start() != 0:
            raise ValueError(f"{label}: invalid title or fence")
        if f"2026年12月{day}日" not in "\n".join(prose.splitlines()[:6]):
            raise ValueError(f"{label}: check scheduled date")
        if index_row(day, path.name, heading[1]) != row:
            raise ValueError(f"{label}: index mismatch")
        if "## はじめに" not in prose.splitlines():
            no_intro.append(label)
        count = sum(not urlsplit(url.strip("<>")).scheme for url in LINK.findall(prose))
        if count:
            relative[label] = count
    return {
        "articles": len(files),
        "relative_links_to_review": relative,
        "without_intro_heading": no_intro,
    }


def check_git_links(root):
    """Verify paths within local Git snapshots. Never fall back to main."""
    paths = {}
    pending = False
    for day in DAYS:
        name = ref(day)
        rev = name if day == 1 else f"refs/tags/{name}"
        if (
            day == 25
            and subprocess.run(
                ["git", "show-ref", "--verify", "--quiet", rev], cwd=root
            ).returncode
            == 1
        ):
            pending = True
            command = ["git", "ls-files", "--cached", "-z"]
        else:
            command = ["git", "ls-tree", "-r", "-z", "--name-only", rev]
        paths[name] = set(
            subprocess.check_output(command, cwd=root, text=True).split("\0")
        )
        if not any(p.startswith(f"qiita/day{day:02}-") for p in paths[name]):
            raise ValueError(f"day{day:02}: manuscript missing from snapshot")
    checked = 0
    for path in [root / "docs/SERIES.md", *sorted((root / "qiita").glob("day*.md"))]:
        if path.name.startswith("day00-"):
            continue
        prose, _, _ = markdown_parts(path.read_text(encoding="utf-8"))
        for link in LINK.findall(prose):
            url = link.strip("<>")
            if not url.startswith((REPO + "/tree/", REPO + "/blob/")):
                continue
            kind, _, rest = urlsplit(url[len(REPO) + 1 :]).path.partition("/")
            name, _, target = rest.partition("/")
            target = unquote(target).rstrip("/")
            if name not in paths or not (
                (
                    kind == "tree"
                    and (
                        not target
                        or any(p.startswith(target + "/") for p in paths[name])
                    )
                )
                or (kind == "blob" and target and target in paths[name])
            ):
                raise ValueError(f"{path.name}: invalid snapshot link")
            checked += 1
    return {"snapshot_links": checked, "day25_uses_index": pending}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tags", action="store_true", help="Needs local Day 2–24 tags")
    args = parser.parse_args()
    result = check_series(ROOT)
    if args.tags:
        result.update(check_git_links(ROOT))
    print(json.dumps(result, indent=2))
