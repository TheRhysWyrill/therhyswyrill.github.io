#!/usr/bin/env python3
"""Snapshot the published compatibility sheets and the report queue.

There is one page per machine and a published sheet behind each tab, so the
site used to ask Google for a dozen CSVs on every visit: one per platform for
the table, then the same ones again for the "games tested" counter. Each of
those requests costs a few hundred milliseconds at best and can come back 400,
which made the first paint depend on how Google felt. The review queue had the
same problem from the other end: it is an Apps Script web app, and every visit
waited on it to show the community reports.

This writes those rows into assets/data/compat_sheets_<rig>.json, and the
queue's reports into assets/data/compat_reports.json, and the pages read those
instead. Sheets stay the place the data is edited; the scheduled workflow runs
this and commits the snapshots.

Which tabs exist, and their gids, come from _data/compat_tables.json. Jekyll
inlines that same file into the compatibility pages, so the snapshot and the
page cannot disagree about a tab: adding one to the file adds it to both,
instead of the page quietly falling back to the live CSV for it.

A tab can also read a second sheet tab of the same spreadsheet. One platform
tested on two builds of the same emulator (Dolphin and RetroArch's Dolphin core,
XBSX2 and LRPS2) lists the other tab under "sources" with the emulator its rows
were tested on. Those rows are merged into the one tab, with the emulator written
into an Emulator column, so the page keeps its emulator sub-filter instead of
growing a second tab for the same platform.

The script is standard library only and needs no credentials. A platform whose
fetch fails keeps the entry it already had, so one flaky tab does not blank out
a table, and a failed queue read keeps yesterday's reports on the site.
"""

import csv
import io
import json
import os
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.abspath(__file__))
TABLES_PATH = os.path.join(ROOT, "_data", "compat_tables.json")

# One file per rig, so a page downloads only the machine it shows.
OUTPUT_DIR = os.path.join(ROOT, "assets", "data")
OUTPUT_NAME = "compat_sheets_{}.json"
REPORTS_NAME = "compat_reports.json"

# The review queue. Approvals still post to it directly (they have to), but a
# page load reads the snapshot instead of waiting on Apps Script. Point
# REPORTS_URL elsewhere to snapshot a different deployment.
REPORTS_URL = os.environ.get(
    "REPORTS_URL",
    "https://script.google.com/macros/s/"
    "AKfycbzEo8jSBz_8NYwnKqFPJpexX95ag0_5tVgPsv8ib2Zpy4UXSHy5DHD4tn9QLRkQDkUu/exec",
)

TIMEOUT = 30
ATTEMPTS = 3


def load_tables():
    """rig -> slug -> name, sheet host and its (gid, emulator) sheets.

    A tab reads one sheet tab, plus any listed under "sources": the other tab
    the same platform was tested on with another build of its emulator. A slug
    with no gid anywhere is a tab that does not exist yet, so it is skipped and
    there is nothing to fetch and nothing to show.
    """
    with open(TABLES_PATH, encoding="utf-8") as handle:
        data = json.load(handle)

    hosts = data.get("hosts") or {}
    rigs = {}
    for rig, platforms in (data.get("platforms") or {}).items():
        host = hosts.get(rig)
        if not host:
            raise SystemExit("compat_tables.json has no sheet host for {}".format(rig))
        rigs[rig] = {}
        for slug, entry in platforms.items():
            sheets = []
            if entry.get("gid"):
                sheets.append((str(entry["gid"]), entry.get("emulator") or ""))
            for extra in entry.get("sources") or []:
                if extra.get("gid"):
                    sheets.append((str(extra["gid"]), extra.get("emulator") or ""))
            if not sheets:
                continue
            rigs[rig][slug] = {
                "name": entry.get("name") or slug.upper(),
                "host": host,
                "sheets": sheets,
            }
    if not rigs:
        raise SystemExit("compat_tables.json lists no platforms")
    return rigs


def csv_url(sheet, gid):
    return "{}?gid={}&single=true&output=csv".format(sheet, gid)


def fetch_text(url):
    """The tab as text, retried a couple of times: Google 400s on cold reads."""
    last = None
    for attempt in range(ATTEMPTS):
        request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
                return response.read().decode("utf-8", "replace")
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError) as exc:
            last = exc
            if attempt + 1 < ATTEMPTS:
                time.sleep(2 * (attempt + 1))
    raise last


def parse_csv(text):
    """Columns and rows. A quoted note with a comma or newline stays one cell."""
    rows = [row for row in csv.reader(io.StringIO(text)) if any(cell.strip() for cell in row)]
    if not rows:
        return [], []
    columns = [cell.strip() for cell in rows[0]]
    # Pad every row to the header's width so a short row reads the same as it
    # does in the spreadsheet instead of dropping cells on the floor.
    body = []
    for row in rows[1:]:
        cells = [cell.strip() for cell in row][: len(columns)]
        cells += [""] * (len(columns) - len(cells))
        body.append(cells)
    return columns, body


def output_path(rig):
    return os.path.join(OUTPUT_DIR, OUTPUT_NAME.format(rig))


def read_previous(path, key):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle).get(key)
    except (OSError, ValueError):
        return None


def write_json(path, payload):
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
        handle.write("\n")


def write_snapshot(path, payload):
    """Write only when the content changed.

    The timestamp would otherwise differ on every run, so an hourly run that
    found nothing new would still commit and rebuild the site. Comparing the
    payload without it lets an unchanged run leave the file, and its stamp,
    alone.
    """
    previous = None
    try:
        with open(path, encoding="utf-8") as handle:
            previous = json.load(handle)
    except (OSError, ValueError):
        previous = None
    if previous:
        before = {key: value for key, value in previous.items() if key != "updated"}
        after = {key: value for key, value in payload.items() if key != "updated"}
        if before == after:
            return False
    write_json(path, payload)
    return True


# Sheets title the same column differently ("Game" and "Game Title" both name
# the game), so two sheets merged into one tab write those cells under one
# heading instead of splitting a column in two with half the rows blank.
COLUMN_GROUPS = (
    ("game", "game title"),
    ("emulation status", "status"),
    ("additional notes", "notes"),
)


def column_name(column, columns):
    """The heading a sheet's column takes in the merged tab.

    An exact heading first, then the spelling the first sheet used for the
    same column, so the tab keeps reading like its own sheet.
    """
    for existing in columns:
        if existing.lower() == column.lower():
            return existing
    group = next(
        (names for names in COLUMN_GROUPS if column.lower() in names), ()
    )
    for existing in columns:
        if existing.lower() in group:
            return existing
    return column


def merge_sheets(parts):
    """One tab's columns and rows, from the sheets it reads.

    Columns keep the order they first appear in, so a tab reads like its own
    sheet; a source with an emulator adds an Emulator column (or fills the one
    the sheet already has) so the page can tell the builds apart, and a row
    from a sheet without that column gets blanks rather than shifting a cell.
    A tab without an emulator source reads exactly as before.
    """
    columns = []
    for _, sheet_columns, _ in parts:
        for column in sheet_columns:
            name = column_name(column, columns)
            if name not in columns:
                columns.append(name)

    wanted_emulator = any(emulator for emulator, _, _ in parts)
    if wanted_emulator and not any(c.lower() == "emulator" for c in columns):
        columns.append("Emulator")

    rows = []
    for emulator, sheet_columns, sheet_rows in parts:
        has_emulator = any(c.lower() == "emulator" for c in sheet_columns)
        for row in sheet_rows:
            cells = {}
            for column, value in zip(sheet_columns, row):
                name = "Emulator" if column.lower() == "emulator" \
                    else column_name(column, columns)
                cells[name] = value
            if emulator and not has_emulator:
                cells["Emulator"] = emulator
            rows.append([cells.get(column, "") for column in columns])
    return columns, rows


def snapshot_sheets(platforms_by_rig, stamp):
    jobs = [
        (rig, slug, index, csv_url(tab["host"], gid))
        for rig, platforms in platforms_by_rig.items()
        for slug, tab in platforms.items()
        for index, (gid, _) in enumerate(tab["sheets"])
    ]

    def run(job):
        rig, slug, index, url = job
        try:
            columns, rows = parse_csv(fetch_text(url))
        except Exception as exc:  # noqa: BLE001 - any failure means "keep the old copy"
            return rig, slug, index, None, None, str(exc)
        return rig, slug, index, columns, rows, None

    fetched = {}
    failures = []
    # Four at a time: enough to finish in well under a minute, polite to Google.
    with ThreadPoolExecutor(max_workers=4) as pool:
        for rig, slug, index, columns, rows, error in pool.map(run, jobs):
            if error or not columns:
                failures.append((rig, slug, error or "empty tab"))
                continue
            emulator = platforms_by_rig[rig][slug]["sheets"][index][1]
            fetched.setdefault(rig, {}).setdefault(slug, {})[index] = (
                emulator, columns, rows,
            )

    failed = set((rig, slug) for rig, slug, _ in failures)

    for rig, platforms in platforms_by_rig.items():
        path = output_path(rig)
        previous = read_previous(path, "platforms") or {}
        current = {}
        for slug, tab in platforms.items():
            # One sheet of a tab failing keeps the copy the tab already had,
            # rather than showing half a platform's rows.
            if (rig, slug) in failed:
                continue
            parts = fetched.get(rig, {}).get(slug)
            if not parts:
                continue
            columns, rows = merge_sheets([parts[index] for index in sorted(parts)])
            current[slug] = {
                "name": tab["name"],
                "columns": columns,
                "rows": rows,
            }
        # A tab that failed keeps the copy it already had, so one flaky sheet
        # does not blank out a whole platform, and a tab that no longer exists
        # drops out of the file.
        for slug in platforms:
            if slug not in current and slug in previous:
                current[slug] = previous[slug]
        ordered = {slug: current[slug] for slug in platforms if slug in current}

        changed = write_snapshot(path, {"updated": stamp, "rig": rig, "platforms": ordered})

        missing = [slug for slug in platforms if slug not in ordered]
        print("{}: {} platforms, {} rows -> {}{}{}".format(
            rig,
            len(ordered),
            sum(len(entry["rows"]) for entry in ordered.values()),
            os.path.relpath(path, ROOT),
            "" if changed else " (unchanged)",
            " (no snapshot yet for: {})".format(", ".join(missing)) if missing else "",
        ))

    return failures


def snapshot_reports(stamp):
    """The review queue's reports, so a page load never waits on Apps Script."""
    path = os.path.join(OUTPUT_DIR, REPORTS_NAME)
    try:
        payload = json.loads(fetch_text(REPORTS_URL))
        reports = payload.get("reports") if isinstance(payload, dict) else payload
        if not isinstance(reports, list):
            raise ValueError("the queue answered without a reports list")
    except Exception as exc:  # noqa: BLE001 - the site keeps the reports it has
        previous = read_previous(path, "reports") or []
        write_snapshot(path, {"updated": stamp, "reports": previous})
        print("Report queue unavailable ({}); kept {} report(s).".format(exc, len(previous)))
        return

    changed = write_snapshot(path, {"updated": stamp, "reports": reports})
    print("reports: {} -> {}{}".format(
        len(reports), os.path.relpath(path, ROOT), "" if changed else " (unchanged)"))


def main():
    platforms_by_rig = load_tables()
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    os.makedirs(OUTPUT_DIR, exist_ok=True)
    failures = snapshot_sheets(platforms_by_rig, stamp)
    snapshot_reports(stamp)

    if failures:
        print("Kept the previous copy for {} tab(s):".format(len(failures)))
        for rig, slug, error in failures:
            print("  {}/{}: {}".format(rig, slug, error))


if __name__ == "__main__":
    main()
