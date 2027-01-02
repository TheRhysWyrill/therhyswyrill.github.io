"""Keep the website in step with the local Playnite export.

The Playnite Auto Library Exporter writes a stripped CSV at
_data/completed_games.csv holding only entries tagged .Completed or .Revisited,
then runs this script. The script counts those tags, adds the 2 channel
completions that are no longer owned (Dummy Life and Battle for LA), and pushes only
_data/completed_games.csv and _data/stats.json when either differs from the
remote copy. It does not touch the rest of the working tree, so local edits and
untracked files are left alone.

Run by hand:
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
from datetime import datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent
STATS_REL = "_data/stats.json"
CSV_REL = "_data/completed_games.csv"
# Dummy Life and Battle for LA: channel completions no longer owned.
EXTRA_COMPLETIONS = 2
DEFAULT_CSV = REPO_ROOT / CSV_REL
LOG_PATH = Path(tempfile.gettempdir()) / "trw_completed_count_sync.log"
GIT = shutil.which("git") or "git"


def say(message, *, error=False):
    """Print when a console exists; pythonw has no stdout or stderr."""
    stream = sys.stderr if error else sys.stdout
    if stream is not None:
        print(message, file=stream)


def log(message):
    """Append a line to the temp log, keeping the file small."""
    try:
        if LOG_PATH.exists() and LOG_PATH.stat().st_size > 65536:
            lines = LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()[-200:]
            LOG_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(f"{datetime.now().isoformat(timespec='seconds')} {message}\n")
    except OSError:
        pass


def count_completed(csv_path):
    """Return total completions, unique games completed, and revisits.

    Each .Completed row is one game; the 2 extra channel completions count as
    games too. Every .Revisited row adds one more completion on top.
    """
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
    unique_games = completed + EXTRA_COMPLETIONS
    total = unique_games + revisited
    return total, unique_games, revisited


def git(args, *, input_data=None, env=None, check=True):
    command = [GIT, "-C", str(REPO_ROOT)] + args
    result = subprocess.run(command, input=input_data, capture_output=True, env=env)
    if check and result.returncode != 0:
        detail = result.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"git {' '.join(args)} failed: {detail}")
    return result


def push_files(unique_games, revisits, csv_bytes):
    """Create and push a commit with the stripped CSV and stats file if needed."""
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GCM_INTERACTIVE"] = "never"
    target = unique_games + revisits

    for attempt in range(1, 5):
        git(["fetch", "origin", "master"], env=env)
        parent = git(["rev-parse", "FETCH_HEAD"], env=env).stdout.decode().strip()

        raw = git(["show", f"{parent}:{STATS_REL}"], env=env).stdout
        stats = json.loads(raw.decode("utf-8"))
        wanted = {
            "games_completed": target,
            "games_completed_unique": unique_games,
            "revisits": revisits,
        }
        stats_changed = any(stats.get(key) != value for key, value in wanted.items())
        if stats_changed:
            stats.update(wanted)
            stats_data = (json.dumps(stats, indent=2, ensure_ascii=False) + "\n").encode("utf-8")

        remote_csv = git(["show", f"{parent}:{CSV_REL}"], env=env, check=False)
        csv_changed = remote_csv.returncode != 0 or remote_csv.stdout != csv_bytes

        if not stats_changed and not csv_changed:
            return None

        with tempfile.TemporaryDirectory() as tmp:
            index_env = env.copy()
            index_env["GIT_INDEX_FILE"] = str(Path(tmp) / "index")
            git(["read-tree", parent], env=index_env)

            if csv_changed:
                blob = git(["hash-object", "-w", "--stdin"], input_data=csv_bytes, env=env).stdout.decode().strip()
                git(["update-index", "--add", "--cacheinfo", f"100644,{blob},{CSV_REL}"], env=index_env)

            if stats_changed:
                blob = git(["hash-object", "-w", "--stdin"], input_data=stats_data, env=env).stdout.decode().strip()
                git(["update-index", "--add", "--cacheinfo", f"100644,{blob},{STATS_REL}"], env=index_env)

            tree = git(["write-tree"], env=index_env).stdout.decode().strip()

        commit = git(
            ["commit-tree", tree, "-p", parent, "-m",
             f"chore: update completed games count to {target} ({unique_games} unique games + {revisits} revisits)"],
            env=env,
        ).stdout.decode().strip()

        pushed = git(["push", "origin", f"{commit}:refs/heads/master"], env=env, check=False)
        if pushed.returncode == 0:
            return commit, stats_changed, csv_changed

        log(f"push attempt {attempt} rejected, retrying: {pushed.stderr.decode('utf-8', errors='replace').strip()}")
    raise RuntimeError("could not push the completed games data after 4 attempts")


def run_once():
    csv_path = Path(os.environ.get("PLAYNITE_CSV", str(DEFAULT_CSV)))
    try:
        total, unique_games, revisits = count_completed(csv_path)
        csv_bytes = csv_path.read_bytes()
        result = push_files(unique_games, revisits, csv_bytes)
        split = f"{unique_games} unique games + {revisits} revisits"
        if result:
            commit, stats_changed, csv_changed = result
            changed = []
            if csv_changed:
                changed.append("csv")
            if stats_changed:
                changed.append("count")
            message = f"updated {', '.join(changed)} to {total} completions ({split}) in {commit[:7]}"
            say(message)
            log(message)
        else:
            message = f"unchanged at {total} completions ({split})"
            if "--verbose" in sys.argv:
                say(message)
            log(message)
        return 0
    except Exception as e:
        log(f"ERROR: {e}")
        say(f"ERROR: {e}", error=True)
        return 1


def main():
    return run_once()


if __name__ == "__main__":
    raise SystemExit(main())
