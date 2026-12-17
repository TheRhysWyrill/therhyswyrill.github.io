import argparse
import json
import os
import re
import subprocess
import unicodedata
import urllib.request
import xml.etree.ElementTree as ET

# Define your channels here
CHANNELS = {
    "trw": "https://www.youtube.com/channel/UCKK7ydtKLQjnD9k5jal4XuQ/",
    "iip": "https://www.youtube.com/channel/UCKBIk4jH8Ow8BRcGwVKVMIA/",
    "tga": "https://www.youtube.com/channel/UCgVbOWuIhwWNpvHJ5AbIA2w/",
    "vods": "https://www.youtube.com/channel/UCYQlzu1EsF04EUOdNTZhCFg/"
}

OUTPUT_DIR = "./assets/data"

# Upload dates live in their own sidecar rather than only inside videos_*.json.
# `yt-dlp --flat-playlist` is the fast way to list a channel but it returns no
# dates at all (no `published`, no `upload_date`, `timestamp` is null), so dates
# can only come from a real extraction -- roughly a second per video, which is
# far too slow to redo for a 19,000 video channel on every run. The sidecar is
# therefore the date cache: a run harvests only the uploads that have no date
# yet and merges them in, so a date is paid for once and kept forever.
DATES_PATH = os.path.join(OUTPUT_DIR, "video_dates.json")

# The TRW tab shows one card per numbered Playthrough playlist plus the videos
# in the Complete Journey playlist. These snapshots are refreshed with the
# channel archive; VOD playlists are stored (and counted) but never displayed.
PLAYLISTS_PATH = os.path.join(OUTPUT_DIR, "playlists_trw.json")
COMPLETE_JOURNEYS_PATH = os.path.join(OUTPUT_DIR, "complete_journeys.json")
# Games finished in one stream sit in a playlist of their own. A single video
# can cover more than one game, listed in the title.
FULL_GAME_STREAMS_PATH = os.path.join(OUTPUT_DIR, "full_game_streams.json")
# Older stream VODs sit in the main Livestream VODs playlist. Most of those
# games already have a [Complete] playlist or a Complete Journey video, so
# this source only adds the few single streams that never got one.
LIVESTREAM_VODS_PATH = os.path.join(OUTPUT_DIR, "livestream_vods.json")
# Full game longplays on The Gaming Archive count as completions too: a few
# remasters and re-recorded runs only appear on that channel.
TGA_FULL_GAMES_PATH = os.path.join(OUTPUT_DIR, "tga_full_games.json")
# The homepage and stats page read 'games completed' from Jekyll's data folder;
# the playlist refresh rewrites it from the completed-game sources each sync.
STATS_PATH = os.path.join("_data", "stats.json")
# The VOD and TGA tabs fold a multi-part series into one card that links to
# its playlist, so each of those channels keeps its own playlist snapshot.
CHANNEL_PLAYLISTS = {
    "vods": os.path.join(OUTPUT_DIR, "playlists_vods.json"),
    "tga": os.path.join(OUTPUT_DIR, "playlists_tga.json"),
}

# How many of the newest uploads per channel to check for dates on each run.
# Only uploads that still have no date are actually extracted (see
# harvest_dates), so this is a ceiling on new work, not a fixed cost. A
# channel's /videos listing is newest-first, so the window moves forward as the
# schedule runs; raise it for a deliberate backfill, or set
# VAULT_DATE_HARVEST=0 to skip.
DATE_HARVEST = int(os.environ.get("VAULT_DATE_HARVEST", "300"))

# How many of a channel's newest uploads to re-list when an archive already
# exists. The full listing is ~190 pages for the largest channel and ~235 across
# all four, which is minutes of paging every single day just to discover a
# handful of new ids at the front. A scheduled run therefore lists the newest
# page and appends it to the archive it already has; `--full` re-lists every
# video, which also drops uploads that no longer exist on YouTube.
LIST_WINDOW = int(os.environ.get("VAULT_LIST_WINDOW", "100"))

RSS_NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "yt": "http://www.youtube.com/xml/schemas/2015",
}

# "#811" in a Complete Journey title. Not a reliable date, but a free sanity
# check that the harvested dates agree with the channel's own numbering.
JOURNEY_NUM = re.compile(r"#(\d+)\s*$")


def load_dates():
    """Known id -> ISO date, from the sidecar plus whatever the current
    archives already carry, so a corrupt sidecar can never lose data."""
    known = {}
    if os.path.exists(DATES_PATH):
        try:
            with open(DATES_PATH, encoding="utf-8") as f:
                known = {k: v for k, v in json.load(f).items() if v}
        except (OSError, ValueError) as e:
            print(f"WARNING: could not read {DATES_PATH} ({e}); starting fresh.")
    for key in CHANNELS:
        path = os.path.join(OUTPUT_DIR, f"videos_{key}.json")
        if not os.path.exists(path):
            continue
        try:
            with open(path, encoding="utf-8") as f:
                for v in json.load(f):
                    if v.get("id") and v.get("published"):
                        known.setdefault(v["id"], v["published"])
        except (OSError, ValueError):
            pass
    return known


def save_dates(known):
    with open(DATES_PATH, "w", encoding="utf-8") as f:
        json.dump(known, f, separators=(",", ":"), sort_keys=True, ensure_ascii=False)


def normalise_date(raw):
    """yt-dlp hands back YYYYMMDD (upload_date) or a unix timestamp, and the
    channel RSS feed hands back an ISO-8601 timestamp ("2026-10-15T17:00:35
    +00:00"). Normalise all of them to the YYYY-MM-DD the archive and the
    vault's string comparison expect."""
    if not raw:
        return None
    raw = str(raw).strip()
    if re.fullmatch(r"\d{8}", raw):
        return f"{raw[0:4]}-{raw[4:6]}-{raw[6:8]}"
    if re.fullmatch(r"\d{9,}", raw):
        import datetime

        return datetime.datetime.utcfromtimestamp(int(raw)).strftime("%Y-%m-%d")

    # atom:published from the RSS feed. Without this branch every RSS date came
    # back None, which silently disarmed the always-current fallback that
    # fetch_rss_latest exists to provide: the feed's uploads were merged in
    # undated, so the newest uploads could only ever be dated by the slow
    # yt-dlp harvest, and latest_videos.json (dated videos only) could never
    # move past whatever that harvest last reached.
    import datetime

    try:
        return datetime.datetime.fromisoformat(raw.replace("Z", "+00:00")).strftime("%Y-%m-%d")
    except ValueError:
        return None


def harvest_dates(known, candidates, limit):
    """Date the newest uploads that do not have a date yet.

    A real (non-flat) extraction costs ~1.4 s per video, and a scheduled run
    used to ask yt-dlp for the channel's newest `limit` uploads outright -- of
    which roughly 340 of every 400 already carried a date from an earlier run.
    That re-dated the same videos every day for no new information and was the
    bulk of the job's runtime. Only the ids that are actually undated are
    extracted now, passed as explicit watch URLs so the channel has to be paged
    only once.

    Returns (newly dated, extractions attempted).
    """
    if limit <= 0:
        return 0, 0
    todo, seen = [], set()
    for v in candidates:
        vid = v.get("id")
        if not vid or vid in seen or known.get(vid):
            continue
        seen.add(vid)
        todo.append(vid)
    todo = todo[:limit]
    if not todo:
        return 0, 0

    cmd = [
        "yt-dlp",
        "--skip-download",
        "--no-warnings",
        "--no-update",
        "--ignore-errors",
        "--print",
        "%(id)s|%(upload_date)s",
    ]
    cmd.extend(f"https://www.youtube.com/watch?v={vid}" for vid in todo)
    gained = 0
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
    except FileNotFoundError:
        print("WARNING: yt-dlp not on PATH; skipping date harvest.")
        return 0, len(todo)
    for line in result.stdout.splitlines():
        if "|" not in line:
            continue
        vid, _, raw = line.partition("|")
        vid, date = vid.strip(), normalise_date(raw)
        if not vid or not date:
            continue
        if vid not in known:
            gained += 1
        known[vid] = date
    return gained, len(todo)


def fetch_rss_latest(channel_id):
    """Pull the ~15 newest uploads from the channel's RSS feed.

    yt-dlp's flat-playlist extraction can occasionally serve stale results,
    which silently freezes the vault at old data while the workflow still
    "succeeds". The channel RSS feed is always current, so it is fetched
    separately and merged in as the source of truth for recent uploads. It also
    carries a publish date, which dates the newest uploads for free.
    """
    url = f"https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}"
    with urllib.request.urlopen(url, timeout=30) as resp:
        root = ET.fromstring(resp.read())
    videos = []
    for entry in root.findall("atom:entry", RSS_NS):
        vid = entry.find("yt:videoId", RSS_NS)
        title = entry.find("atom:title", RSS_NS)
        published = entry.find("atom:published", RSS_NS)
        if vid is not None and title is not None and vid.text:
            videos.append({
                "id": vid.text,
                "title": title.text if title.text else "",
                "published": normalise_date(published.text) if published is not None else None,
            })
    return videos


def list_channel(key, url, limit=None):
    """The channel listing: fast, ids and titles, no dates.

    `limit` caps how far into the channel yt-dlp pages. One page is 100 ids. This
    still costs a request per page, so on a channel with 19 000 uploads the
    difference between `limit=100` and no limit is ~190 requests.
    """
    cmd = ["yt-dlp", "--flat-playlist", "--no-warnings", "--no-update", "--dump-json"]
    if limit:
        cmd.append(f"--playlist-end={limit}")
    cmd.append(f"{url}/videos")
    result = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
    videos = []
    for line in result.stdout.splitlines():
        if line.strip():
            video_info = json.loads(line)
            videos.append({
                "id": video_info.get("id"),
                "title": video_info.get("title"),
                "published": None,  # filled in from the sidecar below
            })
    return videos


def decode_output(raw):
    """yt-dlp writes UTF-8 on the Linux runner but the Windows console can
    hand back cp1252 bytes. Decode with a UTF-8 first fallback so accented
    game names survive a local refresh instead of becoming U+FFFD."""
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("cp1252", errors="replace")


def list_playlists(url):
    """List a channel's playlists with a thumbnail video id for each one.

    The flat playlist listing is fast and already carries the playlist's
    thumbnail, which is the first video in the series. That id gives the Vault
    a real thumbnail without a second request per playlist.
    """
    cmd = [
        "yt-dlp",
        "--flat-playlist",
        "--no-warnings",
        "--no-update",
        "--print",
        "%(id)s|%(title)s|%(thumbnails)j",
        f"{url.rstrip('/')}/playlists",
    ]
    try:
        result = subprocess.run(cmd, capture_output=True)
    except FileNotFoundError:
        print("WARNING: yt-dlp not on PATH; skipping playlist refresh.")
        return []
    if result.returncode != 0:
        print(f"WARNING: playlist listing failed: {decode_output(result.stderr).strip()[-300:]}")
        return []

    playlists = []
    for line in decode_output(result.stdout).splitlines():
        if "|" not in line:
            continue
        pid, rest = line.split("|", 1)
        if "|" not in rest:
            continue
        title, thumbs = rest.rsplit("|", 1)
        thumb = re.search(r"/vi/([^/]+)/", thumbs or "")
        playlists.append({
            "id": pid.strip(),
            "title": title.strip(),
            "thumb": thumb.group(1) if thumb else None,
            "complete": "[complete]" in title.lower(),
        })
    return [p for p in playlists if p["id"] and p["title"]]


def fetch_complete_journey_playlist(playlists):
    """Return the videos in the channel's Complete Journeys playlist."""
    playlist = next((p for p in playlists
                     if "complete journey" in (p.get("title") or "").lower()), None)
    if not playlist:
        print("  WARNING: no Complete Journeys playlist found.")
        return None

    cmd = [
        "yt-dlp",
        "--flat-playlist",
        "--no-warnings",
        "--no-update",
        "--print",
        "%(id)s|%(title)s",
        f"https://www.youtube.com/playlist?list={playlist['id']}",
    ]
    try:
        result = subprocess.run(cmd, capture_output=True)
    except FileNotFoundError:
        print("WARNING: yt-dlp not on PATH; skipping Complete Journey refresh.")
        return None
    if result.returncode != 0:
        print(f"  WARNING: Complete Journey playlist failed: {decode_output(result.stderr).strip()[-300:]}")
        return None

    videos = []
    for line in decode_output(result.stdout).splitlines():
        if "|" not in line:
            continue
        vid, title = line.split("|", 1)
        # Deleted/private playlist entries come back as NA; they are not videos.
        if not re.search(r"complete journey\s*#\d+", title, re.I):
            continue
        if vid.strip() and title.strip():
            videos.append({"id": vid.strip(), "title": title.strip()})
    if not videos:
        return None
    return {
        "playlist_id": playlist["id"],
        "title": playlist["title"],
        "videos": videos,
    }


def fetch_full_game_playlist(playlists):
    """Return the videos in the channel's Full Game Livestream VODs playlist."""
    playlist = next((p for p in playlists
                     if "full game" in (p.get("title") or "").lower()), None)
    if not playlist:
        print("  WARNING: no Full Game Livestream VODs playlist found.")
        return None

    cmd = [
        "yt-dlp",
        "--flat-playlist",
        "--no-warnings",
        "--no-update",
        "--print",
        "%(id)s|%(title)s",
        f"https://www.youtube.com/playlist?list={playlist['id']}",
    ]
    try:
        result = subprocess.run(cmd, capture_output=True)
    except FileNotFoundError:
        print("WARNING: yt-dlp not on PATH; skipping Full Game Livestream VODs refresh.")
        return None
    if result.returncode != 0:
        print(f"  WARNING: Full Game Livestream VODs failed: {decode_output(result.stderr).strip()[-300:]}")
        return None

    videos = []
    for line in decode_output(result.stdout).splitlines():
        if "|" not in line:
            continue
        vid, title = line.split("|", 1)
        if vid.strip() and title.strip() and vid.strip() != "NA":
            videos.append({"id": vid.strip(), "title": title.strip()})
    if not videos:
        return None
    return {
        "playlist_id": playlist["id"],
        "title": playlist["title"],
        "videos": videos,
    }


def fetch_named_playlist(playlists, match, label):
    """Return id/title pairs for the first playlist that `match` picks."""
    playlist = next((p for p in playlists if match((p.get("title") or "").strip().lower())), None)
    if not playlist:
        print(f"  WARNING: no {label} playlist found.")
        return None

    cmd = [
        "yt-dlp",
        "--flat-playlist",
        "--no-warnings",
        "--no-update",
        "--print",
        "%(id)s|%(title)s",
        f"https://www.youtube.com/playlist?list={playlist['id']}",
    ]
    try:
        result = subprocess.run(cmd, capture_output=True)
    except FileNotFoundError:
        print(f"WARNING: yt-dlp not on PATH; skipping {label} refresh.")
        return None
    if result.returncode != 0:
        print(f"  WARNING: {label} failed: {decode_output(result.stderr).strip()[-300:]}")
        return None

    videos = []
    for line in decode_output(result.stdout).splitlines():
        if "|" not in line:
            continue
        vid, title = line.split("|", 1)
        if vid.strip() and title.strip() and vid.strip() != "NA":
            videos.append({"id": vid.strip(), "title": title.strip()})
    if not videos:
        return None
    return {
        "playlist_id": playlist["id"],
        "title": playlist["title"],
        "videos": videos,
    }


def fetch_trw_vod_playlist(playlists):
    """The main Livestream VODs playlist, which holds older streams too."""
    return fetch_named_playlist(playlists, lambda t: t == "livestream vods",
                                "Livestream VODs")


def fetch_tga_full_games_playlist(playlists):
    """The Full Games longplay playlist on The Gaming Archive."""
    return fetch_named_playlist(playlists, lambda t: t == "full games",
                                "TGA Full Games")


def write_json(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, separators=(",", ":"), ensure_ascii=False)


def completed_key(title, journey=False):
    """One comparable key per finished game, plus whether it is a revisit.

    Three sources describe the same completions in different words: numbered
    playthroughs ("Playthrough #12: Game [Complete]"), livestream series ("Game
    Livestream VODs [Complete]") and Complete Journey videos ("Game | Complete
    Journey #883"). Folding them to the bare game name stops a game with both a
    playthrough and a livestream from counting twice. A revisit is its own
    completion, so the revisit flag is part of the key.
    """
    t = title
    revisit = bool(re.search(r"\brevisit\b", t, re.I))
    if journey:
        t = re.sub(r"\s*\|\s*Complete Journey\s*#\d+.*$", "", t, flags=re.I)
    # Newer Complete Journey titles add "| Full Playthrough" before the number.
    t = re.sub(r"\s*\|\s*Full Playthrough\s*$", "", t, flags=re.I)
    t = re.sub(r"\s*\[Complete\]\s*$", "", t, flags=re.I)
    t = re.sub(r"^Playthrough #\d+:\s*", "", t)
    t = re.sub(r"\s*\|\s*Revisit\s*$", "", t, flags=re.I)
    t = re.sub(r"\s+-\s+(?:MCC\s+)?Revisit\s*$", "", t, flags=re.I)
    # Older livestream series are named "... Streams [Complete]" rather than
    # "... Livestreams [Complete]"; both name the game first, then the format.
    t = re.sub(r"\s*(?:Livestream VODs|Livestreams|Streams)\s*$", "", t, flags=re.I)
    return (_fold_completed_name(t), revisit)


def _fold_completed_name(t):
    """Fold a bare game name and apply the manual aliases.

    "Game w/JoshBeGaming" marks a shared stream and "Game - MCC" marks the
    Master Chief Collection version; both name the same game as the plain
    title, so the tags are dropped before folding.
    """
    t = re.sub(r"\s+w/\S+.*$", "", t, flags=re.I)
    t = re.sub(r"\s+-\s+MCC\s*$", "", t, flags=re.I)
    name = fold_name(t)
    return NAME_ALIASES.get(name, name)

def is_numbered_playthrough(title):
    return bool(re.match(r"Playthrough #\d+:", title))


# Different entries for one game that folding alone cannot pair up. Keep this
# short and only add a pair after seeing both titles: it is a manual call, not
# a rule. Key is the shorter folded name, value the fuller one.
NAME_ALIASES = {
    "champions of norrath": "champions of norrath realms of everquest",
    "spyro reignited": "spyro reignited trilogy",
    "final fantasy type 0": "final fantasy type 0 hd",
    # Shorter names used on some channel uploads for a game already counted.
    "lord of the rings war in the north": "the lord of the rings war in the north",
    "the chronicles of riddick butcher bay": "the chronicles of riddick escape from butcher bay",
    "the chronicles of riddick dark athena": "the chronicles of riddick assault on dark athena",
    "dead space remake": "dead space 2023",
    "breath of death vii the beginning reimagined": "breath of death vii the beginning reanimated",
    "king s quest": "king s quest adventures of graham",
    "smt synchronicity prologue": "shin megami tensei synchronicity prologue",
    "soul reaver 2": "legacy of kain soul reaver 2",
    # The SNES game Sparkster carries its full subtitle in the archive.
    "sparkster": "sparkster rocket knight adventures 2",
    # Release variants and parts of one playthrough already counted by name.
    "anomal agent": "anomaly agent",
    "call of duty united offensive": "call of duty",
    "distraint deluxe edition": "distraint",
    "dark messiah of might and magic elements": "dark messiah of might and magic",
}


def fold_name(name):
    """A name folded so punctuation and spelling variants compare equal.

    "Alien: Isolation" and "Alien Isolation", "Pier Solar & The Great
    Architects" and "Pier Solar And The Great Architects", and "Chicken Police:
    Into the Hive!" and "Chicken Police: Into the Hive" are the same game: the
    archive spells them differently between playlists and journeys. Fold
    accents, ampersands, apostrophes and all punctuation to plain lower-case
    words. A name with no Latin letters or digits is kept as it was, so two
    such titles cannot collapse to one empty key.
    """
    t = unicodedata.normalize("NFKD", name)
    t = "".join(c for c in t if not unicodedata.combining(c))
    t = t.lower().replace("&", " and ")
    t = re.sub(r"[^a-z0-9]+", " ", t).strip()
    return t or re.sub(r"\s+", " ", name).strip().lower()


STREAM_FORMAT_LABELS = {
    "livestream vod", "livestream vods", "stream", "livestream",
    "first/blind playthrough", "full playthrough", "first playthrough",
    "blind playthrough", "vod",
}

# Older Livestream VODs titles mark the format and parts with a pipe section
# such as "Livestream VOD 1/8", "[01]" or "First Playthrough".
STREAM_PART_LABEL = re.compile(
    r"^(?:livestream vods?|livestreams?|streams?|vod|first/blind playthrough|"
    r"blind/full playthrough|full playthrough|first playthrough|"
    r"blind playthrough|part|final)\b", re.I)
STREAM_PART_TAG = re.compile(r"^\[.*\]$")
# Streams that are tests or previews, not completions.
STREAM_NOT_COMPLETION = re.compile(
    r"\b(?:preview|first look|test stream|testing|benchmark\w*|"
    r"back from the dead|mini pc)\b", re.I)

# Completed playlists the owner does not count as games completed, as folded names.
NOT_COUNTED = {
    "battle los angeles",
    "dummy life",
    "muse dash",
    "the legend of zelda ocarina of time randomizer",
}

# Comma-separated titles that are one game, not two.
ONE_TITLE_COMMAS = {
    "if on a winter s night four travelers",
    "king s quest vi heir today gone tomorrow",
    "below rusted gods",
    "999 nine hours nine persons nine doors",
    "dark messiah of might and magic",
    "pokemon let s go eevee",
}


def split_game_list(part):
    """Split one title part into the game names it lists.

    "Pepsiman, Chameleon Twist and Wild 9" is three games. A comma inside a
    number ("Warhammer 40,000") has no space after it, so it is left alone, and
    only lower-case " and " splits, so "ToeJam And Earl" stays whole. A series
    list that shares a heading ("Metal Slug: 2nd Mission, 5, 6, Advance and XX"
    or "Metal Slug 1, X, 3, 4 and 1st Mission") gives every item the heading.
    """
    part = part.strip()
    if not part:
        return []
    parts = [p.strip() for p in re.split(r",\s+|\s+and\s+", part) if p.strip()]
    if len(parts) == 1:
        return parts
    if fold_name(part) in ONE_TITLE_COMMAS:
        return [part]
    m = re.match(r"^([^:]+):\s*(.+)$", part)
    if m and not any(":" in p for p in parts[1:]):
        prefix, first = m.group(1).strip(), m.group(2).strip()
        inner = [p.strip() for p in re.split(r",\s+|\s+and\s+", first) if p.strip()]
        return [f"{prefix}: {inner[0]}"] + [f"{prefix} {p}" for p in inner[1:]]
    m = re.match(r"^(.+?)\s+(?:\d+|[IVX]+)$", parts[0])
    if m:
        prefix = m.group(1)
        return [parts[0]] + [f"{prefix} {p}" for p in parts[1:]]
    return parts


def split_stream_names(title):
    """Every game a Full Game Livestream VOD video covers.

    The title is pipe-separated: game names, then format labels such as
    "Livestream VOD" or "First/Blind Playthrough | Stream", and sometimes a
    part number ("2/2") or another game after the label.
    """
    names = []
    for part in title.split("|"):
        part = part.strip()
        if not part:
            continue
        if part.lower() in STREAM_FORMAT_LABELS or re.fullmatch(r"\d+\s*/\s*\d+", part):
            continue
        # Some titles put "Stream" after the game name ("Minit Stream").
        part = re.sub(r"\s+Stream\s*-.*$", "", part, flags=re.I)
        part = re.sub(r"\s+Stream$", "", part, flags=re.I)
        names.extend(split_game_list(part))
    return names


def stream_vod_names(title):
    """Every game named in a main Livestream VODs playlist title.

    Older VOD titles put "Stream" after the game name, keep part markers as
    extra pipe sections ("1/5", "[01]", "Livestream VOD 1/8") and sometimes
    list more than one game.
    """
    names = []
    for part in title.split("|"):
        part = part.strip()
        if not part:
            continue
        low = part.lower()
        if low in STREAM_FORMAT_LABELS or re.fullmatch(r"\d+\s*/\s*\d+", part):
            continue
        if STREAM_PART_LABEL.match(low) or STREAM_PART_TAG.match(part) or re.fullmatch(r"\d+", part):
            continue
        part = re.sub(r"\s+\d+\s*/\s*\d+\s*$", "", part)
        part = re.sub(r"\s+Stream\s*-.*$", "", part, flags=re.I)
        part = re.sub(r"\s+Stream$", "", part, flags=re.I)
        names.extend(split_game_list(part))
    return names


def tga_full_game_name(title):
    """The game name in a Full Games longplay title on The Gaming Archive."""
    head = title.split("|")[0].strip()
    head = re.sub(r"\s+Full Gameplay\s*$", "", head, flags=re.I)
    head = re.sub(r"\s+Full Game\s*$", "", head, flags=re.I)
    head = re.sub(r"\s+Full\s*$", "", head, flags=re.I)
    return head


def count_completed(playlists, journeys, full_games=None, stream_vods=None, tga_full_games=None):
    """How many games were finished, revisits included.

    A livestream series and a numbered playthrough of the same game are one
    completion, and so are a Complete Journey video, a Full Game Livestream VOD
    and its livestream series. A revisit counts once more, and each numbered
    playthrough counts on its own, because a second numbered run is another
    playthrough (a replay, or a different game that happens to share the name,
    such as DOOM or Prey).
    """
    plain = {}       # folded name -> [numbered playthroughs, has other entry]
    revisit_names = set()

    def add(title, journey=False):
        name, revisit = completed_key(title, journey=journey)
        if name in NOT_COUNTED:
            return
        if revisit:
            revisit_names.add(name)
            return
        entry = plain.setdefault(name, [0, False])
        if not journey and is_numbered_playthrough(title):
            entry[0] += 1
        else:
            entry[1] = True

    def add_name(game):
        key = _fold_completed_name(game)
        if key in NOT_COUNTED:
            return
        entry = plain.setdefault(key, [0, False])
        entry[1] = True

    for p in playlists:
        if p.get("complete"):
            add(p["title"])
    for v in (journeys or {}).get("videos", []):
        add(v["title"], journey=True)
    for v in (full_games or {}).get("videos", []):
        for game in split_stream_names(v["title"]):
            add_name(game)
    for v in (stream_vods or {}).get("videos", []):
        if STREAM_NOT_COMPLETION.search(v["title"]):
            continue
        for game in stream_vod_names(v["title"]):
            add_name(game)
    for v in (tga_full_games or {}).get("videos", []):
        name = tga_full_game_name(v["title"])
        if not name or name.strip().upper() == "NA":
            continue
        add_name(name)

    return sum(max(runs, 1 if other else 0) for runs, other in plain.values()) + len(revisit_names)


def _load_or_none(path):
    if not os.path.exists(path):
        return None
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write_stats(playlists, journeys, full_games, stream_vods=None, tga_full_games=None):
    """Write the homepage and stats page 'games completed' count.

    Counted as unique games across the [Complete] TRW playlists, the Complete
    Journey videos, the Full Game Livestream VODs, the older Livestream VODs
    playlist and the TGA Full Games longplays, with a revisit counted once more
    and a video that names several games counting each one. When a playlist
    refresh failed, the copy on disk is read instead so the count does not drop.
    Other keys already in the file are kept.
    """
    if journeys is None:
        journeys = _load_or_none(COMPLETE_JOURNEYS_PATH)
    if full_games is None:
        full_games = _load_or_none(FULL_GAME_STREAMS_PATH)
    if stream_vods is None:
        stream_vods = _load_or_none(LIVESTREAM_VODS_PATH)
    if tga_full_games is None:
        tga_full_games = _load_or_none(TGA_FULL_GAMES_PATH)
    completed = count_completed(playlists, journeys, full_games, stream_vods, tga_full_games)
    stats = {}
    if os.path.exists(STATS_PATH):
        try:
            with open(STATS_PATH, encoding="utf-8") as f:
                loaded = json.load(f)
            if isinstance(loaded, dict):
                stats = loaded
        except (OSError, ValueError):
            pass
    stats["games_completed"] = completed
    with open(STATS_PATH, "w", encoding="utf-8") as f:
        json.dump(stats, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"  Games completed: {completed}")


def refresh_playlists():
    """Refresh the playlist snapshots the TRW Vault tab reads."""
    print("Refreshing TRW playlists...")
    playlists = list_playlists(CHANNELS["trw"])
    if not playlists:
        print("  WARNING: no playlists extracted; keeping existing files unchanged.")
        return
    write_json(PLAYLISTS_PATH, playlists)
    print(f"  Playlists: {len(playlists)} "
          f"({sum(1 for p in playlists if p['complete'])} complete)")

    journeys = fetch_complete_journey_playlist(playlists)
    if journeys:
        write_json(COMPLETE_JOURNEYS_PATH, journeys)
        print(f"  Complete Journey playlist: {len(journeys['videos'])} videos")
    else:
        print("  WARNING: no Complete Journey videos extracted; keeping existing file unchanged.")

    full_games = fetch_full_game_playlist(playlists)
    if full_games:
        write_json(FULL_GAME_STREAMS_PATH, full_games)
        print(f"  Full Game Livestream VODs playlist: {len(full_games['videos'])} videos")
    else:
        print("  WARNING: no Full Game Livestream VODs extracted; keeping existing file unchanged.")

    stream_vods = fetch_trw_vod_playlist(playlists)
    if stream_vods:
        write_json(LIVESTREAM_VODS_PATH, stream_vods)
        print(f"  Livestream VODs playlist: {len(stream_vods['videos'])} videos")
    else:
        print("  WARNING: no Livestream VODs extracted; keeping existing file unchanged.")

    # The VOD and TGA tabs group a multi-part series into one playlist card.
    # A failed listing keeps the previous snapshot, so those tabs keep working.
    tga_playlists = None
    for key, path in CHANNEL_PLAYLISTS.items():
        print(f"Refreshing {key.upper()} playlists...")
        found = list_playlists(CHANNELS[key])
        if not found:
            print("  WARNING: no playlists extracted; keeping existing file unchanged.")
            continue
        write_json(path, found)
        if key == "tga":
            tga_playlists = found
        print(f"  Playlists: {len(found)}")

    if tga_playlists is None:
        tga_playlists = _load_or_none(CHANNEL_PLAYLISTS["tga"]) or []
    tga_full_games = fetch_tga_full_games_playlist(tga_playlists)
    if tga_full_games:
        write_json(TGA_FULL_GAMES_PATH, tga_full_games)
        print(f"  TGA Full Games playlist: {len(tga_full_games['videos'])} videos")
    else:
        print("  WARNING: no TGA Full Games extracted; keeping existing file unchanged.")

    write_stats(playlists, journeys, full_games, stream_vods, tga_full_games)


def apply_dates(videos, known):
    for v in videos:
        if v.get("id") and known.get(v["id"]):
            v["published"] = known[v["id"]]
    return videos


def write_latest(latest_all):
    """Homepage bundle, rewritten after every channel so a run that dies part
    way through still leaves the site's newest uploads visible."""
    latest_path = os.path.join(OUTPUT_DIR, "latest_videos.json")
    with open(latest_path, "w", encoding="utf-8") as f:
        json.dump(latest_all, f, separators=(",", ":"), ensure_ascii=False)
    return latest_path, sum(len(v) for v in latest_all.values())


def write_archives(merged_by_key, latest_all):
    for key, merged in merged_by_key.items():
        output_path = os.path.join(OUTPUT_DIR, f"videos_{key}.json")
        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(merged, f, indent=2, ensure_ascii=False)

        # Slim companion file with just the "Complete Journey" videos (~2 KB).
        # Review pages match against this instead of the full vault archive,
        # which keeps a multi-megabyte payload off every review page load.
        journeys = [v for v in merged if "complete journey" in (v.get("title") or "").lower()]
        journeys_path = os.path.join(OUTPUT_DIR, f"journeys_{key}.json")
        # Only the channels that actually publish "Complete Journey" videos
        # have a review page reading this file, so an empty list is not worth
        # writing: three of the four channels used to leave a 2-byte `[]`
        # behind that nothing fetched. A file left over from a channel that
        # had journeys and no longer does is cleared instead of kept stale.
        if journeys:
            with open(journeys_path, "w", encoding="utf-8") as f:
                json.dump(journeys, f, separators=(",", ":"), ensure_ascii=False)
        elif os.path.exists(journeys_path):
            os.remove(journeys_path)

        dated = [v for v in merged if v.get("published")]
        latest_all[key] = sorted(dated, key=lambda v: v["published"], reverse=True)[:8]

        # The newest uploads should carry the newest dates. If they do not, the
        # harvest has silently stopped advancing and every sort on the site is
        # about to look broken -- so say so loudly instead of shipping it.
        undated = [v for v in merged[:20] if not v.get("published")]
        print(f"Done! {len(merged)} videos ({len(journeys)} complete journeys), "
              f"{len(dated)} dated, {len(undated)} of the newest 20 undated.")
        if undated:
            print(f"  WARNING: newest uploads missing dates for {key} "
                  f"(e.g. {undated[0]['id']}); date sort will look inert.")
        journeys_nums = [int(m.group(1)) for v in merged[:200]
                         if (m := JOURNEY_NUM.search(v.get("title") or ""))]
        if journeys_nums:
            print(f"  Journey numbering runs {min(journeys_nums)}–{max(journeys_nums)} in the newest 200.")


def main():
    parser = argparse.ArgumentParser(description="Rebuild the video vault archive database.")
    parser.add_argument("--dates-only", action="store_true",
                        help="Harvest upload dates and patch the existing archives, "
                             "skipping the (slow) full channel listing refresh.")
    parser.add_argument("--full", action="store_true",
                        help="Re-list every video on each channel instead of only the "
                             "newest uploads. Slower, but it repairs a gap in the archive "
                             "and drops uploads that no longer exist on YouTube.")
    args = parser.parse_args()

    os.makedirs(OUTPUT_DIR, exist_ok=True)
    known = load_dates()
    print(f"Known upload dates on arrival: {len(known)}")
    latest_all = {}

    for key, url in CHANNELS.items():
        channel_id = url.rstrip("/").split("/")[-1]
        output_path = os.path.join(OUTPUT_DIR, f"videos_{key}.json")

        if args.dates_only:
            if not os.path.exists(output_path):
                print(f"Skipping {key}: no existing archive to patch.")
                continue
            with open(output_path, encoding="utf-8") as f:
                merged = json.load(f)
            print(f"Patching existing {key} archive ({len(merged)} videos)...")
        else:
            # The archive already holds most of the channel, and new uploads only
            # ever appear at the front, so a scheduled run lists the newest page
            # and appends it rather than paging through every video again.
            existing = []
            if not args.full and os.path.exists(output_path):
                try:
                    with open(output_path, encoding="utf-8") as f:
                        existing = json.load(f)
                except (OSError, ValueError) as e:
                    print(f"  WARNING: could not read {output_path} ({e}); re-listing in full.")

            if existing:
                print(f"Refreshing newest {LIST_WINDOW} uploads for {key} "
                      f"({len(existing)} videos already archived)...")
                channel_videos = list_channel(key, url, limit=LIST_WINDOW)
            else:
                print(f"Fetching full archive for {key}...")
                channel_videos = list_channel(key, url)

            # Always-fresh recent uploads from the RSS feed (see docstring above)
            try:
                rss_videos = fetch_rss_latest(channel_id)
                print(f"  RSS feed: {len(rss_videos)} recent uploads")
            except Exception as e:
                print(f"  WARNING: RSS fetch failed for {key} ({e}); using yt-dlp results only.")
                rss_videos = []

            # Guard against writing an empty/partial archive (e.g. YouTube hiccup):
            # keep the previous file untouched rather than wiping the vault. With
            # an archive on disk every new-video source can still come back empty,
            # so the check has to look at what was fetched, not at `merged`.
            if not channel_videos and not rss_videos:
                print(f"  WARNING: no videos extracted for {key}; keeping existing file unchanged.")
                continue

            # Merge: RSS newest-first, then the newest page, then whatever is
            # already archived, deduplicated by id so the newest metadata wins.
            seen = set()
            merged = []
            for v in rss_videos + channel_videos + existing:
                vid = v.get("id")
                if vid and vid not in seen:
                    seen.add(vid)
                    merged.append(v)

        for v in merged:
            if v.get("id") and v.get("published"):
                known.setdefault(v["id"], v["published"])  # keep RSS dates too
            if v.get("id") and known.get(v["id"]):
                v["published"] = known[v["id"]]

        gained, attempted = harvest_dates(known, merged[:DATE_HARVEST], DATE_HARVEST)
        save_dates(known)  # persist per channel: a later failure keeps this progress
        apply_dates(merged, known)
        print(f"  Date harvest: {attempted} undated of the newest {DATE_HARVEST} extracted, "
              f"{gained} newly dated ({len(known)} known overall).", flush=True)

        # Both paths must write the per-channel archive. The scheduled (full)
        # run used to skip it entirely, so the daily job refreshed only
        # latest_videos.json and left videos_*.json / journeys_*.json frozen at
        # whenever that split landed -- the vault kept serving month-old
        # uploads while the workflow stayed green.
        write_archives({key: merged}, latest_all)
        write_latest(latest_all)  # rewritten per channel: a late crash keeps progress

        if args.dates_only:
            undated = sum(1 for v in merged[:20] if not v.get("published"))
            print(f"Patched {key}: {len(merged)} videos, {sum(1 for v in merged if v.get('published'))} dated, "
                  f"{undated} of newest 20 undated.")

    if not args.dates_only:
        refresh_playlists()

    save_dates(known)
    print(f"\nUpload dates known: {len(known)}")

    latest_path, total_latest = write_latest(latest_all)
    print(f"Latest uploads bundle written to {latest_path} ({total_latest} videos).")


if __name__ == "__main__":
    main()