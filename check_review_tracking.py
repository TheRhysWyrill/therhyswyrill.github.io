#!/usr/bin/env python3
"""Fail when a file under reviews/ is ignored by Git or not tracked.

A review only reaches the live site if Git tracks it. One review went missing
before because a .gitignore rule matched it, so it was never committed and the
build silently left it out.

This script lists every file under reviews/ that Git ignores or does not
track, and exits 1 when it finds any. It uses the git command line and the
Python standard library only.

    python check_review_tracking.py    # exit 1 if any review is ignored or untracked

The check runs in two places: the local Jekyll build (through
_plugins/check_review_tracking.rb) and the GitHub workflow
.github/workflows/check_review_tracking.yml.
"""

from __future__ import annotations

import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
REVIEWS = "reviews"


def git_files(*args: str) -> list[str]:
    """Run git ls-files and return the relative paths it prints."""
    result = subprocess.run(
        ["git", "ls-files", *args, "--", REVIEWS],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if result.returncode != 0:
        sys.exit(f"git ls-files failed: {result.stderr.strip()}")
    return [line.strip() for line in result.stdout.splitlines() if line.strip()]


def main() -> None:
    if not os.path.isdir(os.path.join(ROOT, REVIEWS)):
        sys.exit(f"no {REVIEWS} directory at {ROOT}")

    ignored = git_files("--others", "--ignored", "--exclude-standard")
    untracked = git_files("--others", "--exclude-standard")

    if not ignored and not untracked:
        tracked = len(git_files("--cached"))
        print(f"all {tracked} files under {REVIEWS}/ are tracked by Git")
        return

    for path in ignored:
        print(f"ignored by Git:   {path}")
    for path in untracked:
        print(f"not tracked:      {path}")
    print()
    print("A review must be tracked by Git, or it will not reach the live site.")
    print("Check .gitignore, or run `git add` on the files above.")
    sys.exit(1)


if __name__ == "__main__":
    main()
