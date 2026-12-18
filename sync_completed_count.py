"""Keep _data/stats.json in step with the local Playnite export.

Counts every .Completed and .Revisited tag in the Playnite games.csv, adds the
3 channel completions that are no longer owned, and pushes only
_data/stats.json when the remote file has a different number. It does not read
or change the rest of the working tree, so local edits and untracked files are
left alone.

Run from Task Scheduler or by hand:
    python sync_completed_count.py

The CSV path can be overridden with the PLAYNITE_CSV environment variable.
"""

import csv
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent
STATS_REL = "_data/stats.json"
EXTRA_COMPLETIONS = 3
DEFAULT_CSV = REPO_ROOT.parent / "review-pipeline" / ".agents" / "skills" / "game-picker" / "games.csv"
LOG_PATH = Path(tempfile.gettempdir()) / "trw_completed_count_sync.log"
GIT = shutil.which("git") or "git"


def log(message):
    """Append a line to the temp log, keeping the file small."""
    try:
        if LOG_PATH.exists() and LOG_PATH.stat().st_size > 65536:
            lines = LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()[-200:]
            LOG_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            from datetime import datetime
            f.write(f"{datetime.now().isoformat(timespec='seconds')} {message}\n")
    except OSError:
        pass


def count_completed(csv_path):
    """Count .Completed and .Revisited tags, then add the 3 extra completions."""
    total = EXTRA_COMPLETIONS
    completed = revisited = 0
    with open(csv_path, encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        if not reader.fieldnames or "Categories" not in reader.fieldnames:
            raise ValueError("CSV has no Categories column")
        for row in reader:
            tags = {part.strip().lower() for part in (row.get("Categories") or "").split(";")}
            if ".completed" in tags:
                completed += 1
            if ".revisited" in tags:
                revisited += 1
    total += completed + revisited
    return total, completed, revisited


def git(args, *, input_data=None, env=None, check=True):
    command = [GIT, "-C", str(REPO_ROOT)] + args
    result = subprocess.run(command, input=input_data, capture_output=True, env=env)
    if check and result.returncode != 0:
        detail = result.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"git {' '.join(args)} failed: {detail}")
    return result


def push_count(target):
    """Create and push a one-file commit on top of the latest origin/master."""
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GCM_INTERACTIVE"] = "never"

    for attempt in range(1, 5):
        git(["fetch", "origin", "master"], env=env)
        parent = git(["rev-parse", "FETCH_HEAD"], env=env).stdout.decode().strip()

        raw = git(["show", f"{parent}:{STATS_REL}"], env=env).stdout
        stats = json.loads(raw.decode("utf-8"))
        if stats.get("games_completed") == target:
            return None

        stats["games_completed"] = target
        data = (json.dumps(stats, indent=2, ensure_ascii=False) + "\n").encode("utf-8")

        blob = git(["hash-object", "-w", "--stdin"], input_data=data, env=env).stdout.decode().strip()
        with tempfile.TemporaryDirectory() as tmp:
            index_env = env.copy()
            index_env["GIT_INDEX_FILE"] = str(Path(tmp) / "index")
            git(["read-tree", parent], env=index_env)
            git(["update-index", "--add", "--cacheinfo", f"100644,{blob},{STATS_REL}"], env=index_env)
            tree = git(["write-tree"], env=index_env).stdout.decode().strip()
        commit = git(
            ["commit-tree", tree, "-p", parent, "-m", f"chore: update completed games count to {target}"],
            env=env,
        ).stdout.decode().strip()

        pushed = git(["push", "origin", f"{commit}:refs/heads/master"], env=env, check=False)
        if pushed.returncode == 0:
            return commit

        log(f"push attempt {attempt} rejected, retrying: {pushed.stderr.decode('utf-8', errors='replace').strip()}")
    raise RuntimeError("could not push the completed games count after 4 attempts")


def main():
    csv_path = Path(os.environ.get("PLAYNITE_CSV", str(DEFAULT_CSV)))
    try:
        total, completed, revisited = count_completed(csv_path)
        commit = push_count(total)
        if commit:
            message = f"updated games_completed to {total} ({completed} completed + {revisited} revisited + {EXTRA_COMPLETIONS}) in {commit[:7]}"
            print(message)
            log(message)
        else:
            message = f"unchanged at {total} ({completed} completed + {revisited} revisited + {EXTRA_COMPLETIONS})"
            if "--verbose" in sys.argv:
                print(message)
            log(message)
        return 0
    except Exception as e:
        log(f"ERROR: {e}")
        print(f"ERROR: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
