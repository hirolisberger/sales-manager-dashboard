"""Check publishable Markdown/data without reading private files or running examples."""

import argparse
import json
import re
import subprocess
from pathlib import Path
from urllib.parse import unquote, urlsplit

import yaml

PRIVATE_FILES = {"docs/PROGRESS.md", "docs/GITHUB_SETUP.md"}
SHELLS = {"sh", "bash", "shell", "zsh"}
SECRET_PATTERNS = [
    r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b",
    r"\bgithub_pat_[A-Za-z0-9_]{30,}",
    r"\bgh[pousr]_[A-Za-z0-9]{30,}",
    r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----",
]
LOCAL_PATH = re.compile(
    r"/" r"Users/(?!YOUR_|your|example|<)[^\s`/]+/|file\+\.vscode-resource"
)
EMAIL = re.compile(r"[\w.+%-]+@([\w.-]+\.[A-Za-z]{2,})")
EXAMPLE_DOMAINS = {
    "example.com",
    "example.org",
    "example.net",
    "users.noreply.github.com",
}
LINK = re.compile(r'\[[^\]\n]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+"[^"\n]*")?\s*\)')


def public_files(root):
    output = subprocess.check_output(
        ["git", "ls-files", "-z", "-c", "-o", "--exclude-standard"], cwd=root
    )
    return sorted({Path(p.decode()) for p in output.split(b"\0") if p})


def markdown_parts(text):
    """Handle backtick/tilde fences; return prose and shell blocks for bash -n only."""
    prose, blocks, body = [], [], []
    fence = None
    language = ""
    for line in text.splitlines():
        match = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line)
        if fence is None:
            if match:
                fence = match[1]
                language = match[2].strip().split(" ", 1)[0]
                body = []
            else:
                prose.append(line)
        elif (
            match
            and match[1][0] == fence[0]
            and len(match[1]) >= len(fence)
            and not match[2].strip()
        ):
            blocks.append((language, "\n".join(body) + "\n"))
            fence = None
        else:
            body.append(line)
    return "\n".join(prose), blocks, fence is not None


def check(root, paths):
    root = root.resolve()
    candidates = {Path(p) for p in paths}
    errors = []
    counts = {
        "public_files": len(candidates),
        "markdown_files": 0,
        "relative_links": 0,
        "shell_blocks": 0,
        "workflow_shell_blocks": 0,
        "data_files": 0,
    }

    def error(path, code):
        # Never include offending contents, credentials, absolute paths or URLs.
        errors.append({"file": path.as_posix(), "code": code})

    for rel in sorted(candidates):
        file = root / rel
        if (
            rel.is_absolute()
            or ".." in rel.parts
            or file.is_symlink()
            or not file.resolve().is_relative_to(root)
        ):
            error(rel, "NON_PORTABLE_FILE")
            continue
        if rel.as_posix() in PRIVATE_FILES or (
            rel.name.startswith(".env")
            and not re.search(r"\.(example|sample)$", rel.name)
        ):
            error(rel, "PRIVATE_FILE_TRACKED")
            continue
        if not file.is_file():
            continue
        try:
            text = file.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        if LOCAL_PATH.search(text):
            error(rel, "LOCAL_PERSONAL_PATH")
        if any(re.search(pattern, text) for pattern in SECRET_PATTERNS):
            error(rel, "POSSIBLE_SECRET")
        if any(
            m[1].lower() not in EXAMPLE_DOMAINS
            and not m[1].lower().endswith((".invalid", ".example"))
            for m in EMAIL.finditer(text)
        ):
            error(rel, "NON_EXAMPLE_EMAIL")
        if rel.suffix in {".yaml", ".yml", ".json"}:
            counts["data_files"] += 1
            try:
                if rel.suffix == ".json":
                    json.loads(text)
                else:
                    data = yaml.safe_load(text)
                    if (
                        rel.parts[:2] == (".github", "workflows")
                        and isinstance(data, dict)
                        and isinstance(data.get("jobs"), dict)
                    ):
                        for job in data["jobs"].values():
                            for step in (
                                job.get("steps", []) if isinstance(job, dict) else []
                            ):
                                if isinstance(step, dict) and isinstance(
                                    step.get("run"), str
                                ):
                                    counts["workflow_shell_blocks"] += 1
                                    result = subprocess.run(
                                        ["bash", "-n"],
                                        input=step["run"],
                                        text=True,
                                        capture_output=True,
                                        check=False,
                                    )
                                    if result.returncode:
                                        error(rel, "INVALID_WORKFLOW_SHELL_SYNTAX")
            except (ValueError, yaml.YAMLError):
                error(rel, "INVALID_DATA_SYNTAX")
        if rel.suffix != ".md":
            continue
        counts["markdown_files"] += 1
        prose, blocks, unclosed = markdown_parts(text)
        if unclosed:
            error(rel, "UNCLOSED_FENCE")
        for language, script in blocks:
            if language in SHELLS:
                counts["shell_blocks"] += 1
                result = subprocess.run(
                    ["bash", "-n"],
                    input=script,
                    text=True,
                    capture_output=True,
                    check=False,
                )
                if result.returncode:
                    error(rel, "INVALID_SHELL_SYNTAX")
        for match in LINK.finditer(prose):
            target = match[1].strip("<>")
            if target.startswith("#"):
                continue
            try:
                parsed = urlsplit(target)
            except ValueError:
                error(rel, "MALFORMED_LINK")
                continue
            if parsed.scheme in {"https", "http", "mailto"}:
                continue
            counts["relative_links"] += 1
            link = (file.parent / unquote(parsed.path)).resolve()
            if parsed.scheme or target.startswith("/") or not link.is_relative_to(root):
                error(rel, "NON_PORTABLE_LINK")
                continue
            relative = link.relative_to(root)
            # Existence alone would accept private ignored notes or generated files.
            if not link.exists() or not (
                relative in candidates
                or (
                    link.is_dir()
                    and any(p.is_relative_to(relative) for p in candidates)
                )
            ):
                error(rel, "MISSING_PUBLIC_LINK_TARGET")
        lines = prose.splitlines()
        for i, line in enumerate(lines):
            if (
                line.startswith("|")
                and i + 1 < len(lines)
                and re.fullmatch(r"\|[-:| ]+\|", lines[i + 1])
                and i
                and lines[i - 1].strip()
            ):
                error(rel, "TABLE_NEEDS_BLANK_LINE")
        if rel.parts[0] == "qiita" and text.startswith("---\n"):
            error(rel, "UNEXPECTED_ARTICLE_METADATA")
    return {**counts, "status": "failed" if errors else "passed", "errors": errors}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--output", type=Path, default=Path(".cache/day21-documents.json")
    )
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    output = (root / args.output).resolve()
    if not output.is_relative_to(root / ".cache"):
        parser.error("Output must be within project .cache")
    result = check(root, public_files(root))
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    raise SystemExit(0 if result["status"] == "passed" else 1)


if __name__ == "__main__":
    main()
