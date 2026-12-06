#!/usr/bin/env python3
"""PR standard v1: one checker and one README helper, shared by CI, ship_pr.py and the sync.

Canonical copy: ~/agent-queue/tools/pr_standard.py. Every repo carries an identical copy at
.github/scripts/pr_standard.py (rolled out by tools/pr_standard_rollout.py). `--version` prints the version
so drift is easy to see. Rules: rules/PR_STANDARD_RULE.md.

Modes:
  CI:      python3 pr_standard.py check            (reads GITHUB_EVENT_PATH and GITHUB_TOKEN)
  Local:   python3 pr_standard.py check --repo owner/name --pr 12
  Offline: python3 pr_standard.py lint --title "feat(x): y" --body-file body.md [--files a b]
Stdlib only. Never prints tokens.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request

VERSION = "1.1.0"
TYPES = ("feat", "fix", "docs", "chore", "refactor", "test", "ci", "perf", "build", "style", "revert")
TITLE_RE = re.compile(r"^(%s)\(([a-z0-9][a-z0-9._/-]*)\)(!)?: (\S.*)$" % "|".join(TYPES))
BRANCH_RE = re.compile(r"^(%s)/[a-z0-9][a-z0-9._-]*$" % "|".join(TYPES))
SECTIONS = ("Purpose", "Alignment", "Problem", "Before", "Now", "Reasoning")
EXTRA_SECTIONS_OK = ("Changelog", "Testing", "Screenshots", "Recordings")
STAMP_RE = re.compile(r"Reasoning as of \d{4}-\d{2}-\d{2} \d{2}:\d{2} ET")
MAX_SENTENCES = 2
MAX_TITLE = 120
EXEMPT_AUTHORS = ("dependabot[bot]", "renovate[bot]", "github-actions[bot]")
NO_README_LABEL = "no-readme"

WN_START = "<!-- WHATS-NEW:START -->"
WN_END = "<!-- WHATS-NEW:END -->"
ST_START = "<!-- STATUS:START -->"
ST_END = "<!-- STATUS:END -->"

DOC_RE = re.compile(
    r"(?i)(\.(md|mdx|txt|rst)$|^docs/|^LICENSE|^CODEOWNERS$|^\.gitignore$|^\.github/(pull_request_template\.md|ISSUE_TEMPLATE/))"
)
UI_RE = re.compile(r"(?i)\.(tsx|jsx|css|scss|html|vue|svelte|swift|storyboard|xib)$")
# v1.1.0 (Dec 4 2026, zombie-loop fix): test files are not UI and not user-visible. A test-only PR such as
# SafeDose #874 (components/X.test.tsx) was failing for missing Screenshots/Recordings and README What's new.
TEST_RE = re.compile(r"(?i)(\.(test|spec)\.[a-z0-9]+$|(^|/)__tests__/|(^|/)__mocks__/|(^|/)(tests?|e2e|evals?)/|(^|/)test_[^/]+\.py$|_test\.(go|py)$|\.snap$)")


def is_test(path: str) -> bool:
    return bool(TEST_RE.search(path or ""))


def is_ui(path: str) -> bool:
    return bool(UI_RE.search(path or "")) and not is_test(path)
LINE_FIELD_RE = re.compile(r"(?i)^(Proof|README|Screenshots|Recordings):")
PLACEHOLDERS = {"", "...", "todo", "tbd", "n/a", "na", "none", "-", "wip", "fill me in"}
ABBREV = re.compile(r"\b(e\.g|i\.e|vs|etc|approx|no|st|dr|mr|mrs|inc|v\d+)\.", re.I)


def strip_comments(text: str) -> str:
    return re.sub(r"<!--.*?(?:-->|\Z)", "", text or "", flags=re.S)


def count_sentences(text: str) -> int:
    t = re.sub(r"```.*?```", " ", text, flags=re.S)
    t = re.sub(r"`[^`]*`", "X", t)
    t = STAMP_RE.sub("", t)
    t = ABBREV.sub(lambda m: m.group(0).replace(".", "_"), t)
    t = re.sub(r"(?m)^\s*[-*]\s+", "", t)
    t = re.sub(r"\s+", " ", t).strip()
    if not t:
        return 0
    parts = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(\[])", t)
    return len([p for p in parts if re.search(r"[A-Za-z0-9]", p)])


def check_title(title: str) -> list[str]:
    errs = []
    title = title or ""
    m = TITLE_RE.match(title)
    if not m:
        errs.append(
            "Title must be `type(scope): summary` with type in %s and a lowercase scope, got: %r" % ("/".join(TYPES), title)
        )
        return errs
    summary = m.group(4)
    if len(title) > MAX_TITLE:
        errs.append("Title is %d characters, max %d." % (len(title), MAX_TITLE))
    if len(summary.strip()) < 8:
        errs.append("Title summary is too short to be specific.")
    if summary.rstrip().endswith("."):
        errs.append("Title summary must not end with a period.")
    if "\u2014" in title or "\u2013" in title:
        errs.append("Title must not contain em or en dashes.")
    if summary.strip().lower() in ("update", "fix", "sync", "changes", "misc", "wip", "stuff", "updates"):
        errs.append("Title summary is generic. Name the concrete change.")
    return errs


def branch_warnings(ref: str) -> list[str]:
    if not ref or ref.startswith(("dependabot/", "renovate/")):
        return []
    if BRANCH_RE.match(ref):
        return []
    return ["Branch `%s` does not follow `type/short-slug` (lowercase). ship_pr.py creates a compliant branch." % ref]


def parse_sections(body: str) -> list[tuple[str, str]]:
    """[(heading, content)] in order, comments stripped."""
    text = strip_comments(body)
    out, cur, buf = [], None, []
    for line in text.splitlines():
        m = re.match(r"^##[ \t]+(.+?)[ \t]*$", line)
        if m and not line.startswith("###"):
            if cur is not None:
                out.append((cur, "\n".join(buf).strip()))
            cur, buf = m.group(1).strip(), []
        elif cur is not None and not LINE_FIELD_RE.match(line):
            buf.append(line)
    if cur is not None:
        out.append((cur, "\n".join(buf).strip()))
    return out


def check_body(body: str, files: list[str] | None = None) -> list[str]:
    errs = []
    files = files or []
    secs = parse_sections(body)
    names = [n for n, _ in secs]
    content = {}
    for n, c in secs:
        content.setdefault(n.lower(), c)
    for need in SECTIONS:
        if need.lower() not in content:
            errs.append("Missing section `## %s`." % need)
    present = [n for n in names if n.lower() in [s.lower() for s in SECTIONS]]
    expected = [s for s in SECTIONS if s.lower() in [p.lower() for p in present]]
    if [p.lower() for p in present] != [e.lower() for e in expected]:
        errs.append("Sections must be in this order: %s." % ", ".join(SECTIONS))
    for need in SECTIONS:
        c = content.get(need.lower())
        if c is None:
            continue
        flat = re.sub(r"\s+", " ", c).strip()
        if flat.lower().strip(".") in PLACEHOLDERS:
            errs.append("Section `%s` is empty or a placeholder." % need)
            continue
        n = count_sentences(c)
        if n > MAX_SENTENCES:
            errs.append("Section `%s` has %d sentences, max %d." % (need, n, MAX_SENTENCES))
    r = content.get("reasoning")
    if r is not None and not STAMP_RE.search(r):
        errs.append("Reasoning must carry a stamp like `Reasoning as of 2026-12-04 20:30 ET`.")
    clean = strip_comments(body)
    pm = re.search(r"(?mi)^Proof:[ \t]*(.*)$", clean)
    if not pm:
        errs.append("Missing `Proof:` line (how this was verified).")
    elif len(pm.group(1).strip()) < 10 or pm.group(1).strip().lower().strip(".") in PLACEHOLDERS:
        errs.append("`Proof:` line is empty or too short. Say what you ran or checked.")
    rm = re.search(r"(?mi)^README:[ \t]*(.*)$", clean)
    if not rm:
        errs.append("Missing `README:` line (`README: updated` or `README: not needed, <reason>`).")
    else:
        v = rm.group(1).strip()
        if not (v.lower().startswith("updated") or re.match(r"(?i)not needed,\s*\S.{6,}", v)):
            errs.append("`README:` must be `updated` or `not needed, <reason of 8+ characters>`.")
    if any(is_ui(f) for f in files):
        for key in ("Screenshots", "Recordings"):
            if not re.search(r"(?mi)^(##[ \t]*)?%s:?" % key, clean):
                errs.append("UI files changed: add a `%s` line or section (`Not applicable: <reason>` is fine)." % key)
    return errs


def is_doc(path: str) -> bool:
    return bool(DOC_RE.search(path))


def block(text: str, start: str, end: str) -> str | None:
    i, j = text.find(start), text.find(end)
    if i < 0 or j < 0 or j < i:
        return None
    return text[i + len(start):j].strip()


def check_readme(base_text: str, head_text: str, files: list[str], body: str, labels: list[str]) -> list[str]:
    nondoc = [f for f in files if not is_doc(f)]
    if not nondoc:
        return []
    rm_nn = re.search(r"(?mi)^README:[ \t]*not needed,[ \t]*(\S.{6,})$", strip_comments(body))
    if rm_nn and all(is_test(f) for f in nondoc):
        return []  # test-only change: nothing user-visible, the body's README line is the record
    head_block = block(head_text or "", WN_START, WN_END)
    base_block = block(base_text or "", WN_START, WN_END)
    changed = head_block is not None and head_block != base_block and re.search(r"(?m)^- \d{4}-\d{2}-\d{2}", head_block or "")
    if changed:
        return []
    rm = re.search(r"(?mi)^README:[ \t]*not needed,[ \t]*(\S.{6,})$", strip_comments(body))
    if NO_README_LABEL in labels and rm:
        return []
    why = "Non-doc files changed (%s%s) but README's What's new block did not." % (
        ", ".join(nondoc[:3]), ", ..." if len(nondoc) > 3 else "")
    if head_block is None:
        why += " README.md has no `%s` ... `%s` markers." % (WN_START, WN_END)
    why += (" Add a dated entry at the top of the block (ship_pr.py does this), or add the `%s` label and write"
            " `README: not needed, <reason>` in the body." % NO_README_LABEL)
    return [why]


# ---------- README helpers (ship_pr.py, rollout, sync) ----------

def readme_skeleton(repo_name: str) -> str:
    return "# %s\n" % repo_name


def ensure_readme_blocks(text: str, status_line: str | None = None) -> str:
    """Append the Status and What's new blocks if missing. Never touches existing text."""
    out = text if text.endswith("\n") or not text else text + "\n"
    if ST_START not in out or ST_END not in out:
        heading = "## Status" if not re.search(r"(?m)^## Status\s*$", out) else "## PR status"
        out += "\n%s\n\n%s\n%s\n%s\n" % (
            heading, ST_START,
            status_line or "Pull requests follow the PR standard (rules/PR_STANDARD_RULE.md in agent-queue).",
            ST_END)
    if WN_START not in out or WN_END not in out:
        heading = "## What's new" if not re.search(r"(?m)^## What's new\s*$", out) else "## What's new (log)"
        out += "\n%s\n\n%s\n%s\n" % (heading, WN_START, WN_END)
    return out


def insert_whats_new(text: str, entry: str) -> str:
    """Put one dated line at the top of the block (newest first). Idempotent for the same line."""
    i, j = text.find(WN_START), text.find(WN_END)
    if i < 0 or j < i:
        raise ValueError("README is missing the What's new markers")
    inner = text[i + len(WN_START):j].strip("\n")
    lines = [l for l in inner.splitlines() if l.strip()]
    if entry in lines:
        return text
    lines.insert(0, entry)
    return text[:i + len(WN_START)] + "\n" + "\n".join(lines) + "\n" + text[j:]


def replace_block(text: str, start: str, end: str, new_inner: str) -> str:
    i, j = text.find(start), text.find(end)
    if i < 0 or j < i:
        raise ValueError("markers missing: %s" % start)
    return text[:i + len(start)] + "\n" + new_inner.strip("\n") + "\n" + text[j:]


# ---------- GitHub access ----------

def token() -> str:
    t = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if t:
        return t
    try:
        return subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, timeout=20).stdout.strip()
    except Exception:
        return ""


def api(path: str, raw: bool = False):
    url = path if path.startswith("http") else "https://api.github.com" + path
    req = urllib.request.Request(url)
    tk = token()
    if tk:
        req.add_header("Authorization", "Bearer " + tk)
    req.add_header("Accept", "application/vnd.github.raw" if raw else "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    with urllib.request.urlopen(req, timeout=30) as r:
        data = r.read().decode("utf-8", "replace")
    return data if raw else json.loads(data)


def api_or_none(path: str, raw: bool = False):
    try:
        return api(path, raw)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def changed_files(repo: str, number: int) -> list[str]:
    out, page = [], 1
    while True:
        chunk = api("/repos/%s/pulls/%d/files?per_page=100&page=%d" % (repo, number, page))
        out += [c["filename"] for c in chunk]
        if len(chunk) < 100:
            return out
        page += 1


def check_pr(repo: str, number: int) -> int:
    pr = api("/repos/%s/pulls/%d" % (repo, number))  # fresh read: a re-run must see edited title, body and labels
    author = (pr.get("user") or {}).get("login", "")
    title, body = pr.get("title") or "", pr.get("body") or ""
    labels = [l["name"] for l in pr.get("labels", [])]
    if author in EXEMPT_AUTHORS:
        print("PR standard v%s: exempt automation author %s." % (VERSION, author))
        return 0
    files = changed_files(repo, number)
    errs = check_title(title) + check_body(body, files)
    base_sha, head_sha = pr["base"]["sha"], pr["head"]["sha"]
    base_readme = api_or_none("/repos/%s/contents/README.md?ref=%s" % (repo, base_sha), raw=True) or ""
    head_readme = api_or_none("/repos/%s/contents/README.md?ref=%s" % (repo, head_sha), raw=True) or ""
    errs += check_readme(base_readme, head_readme, files, body, labels)
    warns = branch_warnings(pr["head"]["ref"])
    return report(errs, warns, title)


def report(errs: list[str], warns: list[str], title: str) -> int:
    lines = ["PR standard v%s" % VERSION]
    for w in warns:
        lines.append("WARN: " + w)
        if os.environ.get("GITHUB_ACTIONS"):
            print("::warning title=PR standard::%s" % w)
    for e in errs:
        lines.append("FAIL: " + e)
        if os.environ.get("GITHUB_ACTIONS"):
            print("::error title=PR standard::%s" % e)
    if not errs:
        lines.append("PASS")
    text = "\n".join(lines)
    print(text)
    summ = os.environ.get("GITHUB_STEP_SUMMARY")
    if summ:
        with open(summ, "a") as f:
            f.write("### PR standard v%s: %s\n\n%s\n\nRules: rules/PR_STANDARD_RULE.md (agent-queue). "
                    "Fix the title or body and the check re-runs.\n" % (
                        VERSION, "FAIL" if errs else "PASS", "\n".join("- " + x for x in (errs + warns)) or "- all good"))
    return 1 if errs else 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--version", action="store_true")
    sub = ap.add_subparsers(dest="cmd")
    c = sub.add_parser("check")
    c.add_argument("--repo")
    c.add_argument("--pr", type=int)
    l = sub.add_parser("lint")
    l.add_argument("--title", required=True)
    l.add_argument("--body-file", required=True)
    l.add_argument("--files", nargs="*", default=[])
    a = ap.parse_args(argv)
    if a.version:
        print(VERSION)
        return 0
    if a.cmd == "check":
        repo, number = a.repo, a.pr
        if not repo:
            ev = json.load(open(os.environ["GITHUB_EVENT_PATH"]))
            repo = ev["repository"]["full_name"]
            number = ev["pull_request"]["number"]
        return check_pr(repo, number)
    if a.cmd == "lint":
        body = open(a.body_file).read()
        return report(check_title(a.title) + check_body(body, a.files), [], a.title)
    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
