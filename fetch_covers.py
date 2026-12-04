"""
Resolves IGDB cover art for every title on the compatibility sheets.

IGDB is not usable from the browser: requests need a Twitch client ID and an
app access token in the headers, the API sends no CORS headers, and the client
secret must not ship in a static site. So this runs in GitHub Actions instead,
with the credentials in repository secrets, and commits a small lookup table:

    assets/data/covers_iip.json

    {
      "version": 2,
      "updated": "2026-12-03T12:00:00Z",
      "covers": {
        "xbox": {
          "Blinx 2": {
            "cover": "https://images.igdb.com/igdb/image/upload/t_cover_big/co1234.jpg",
            "year": 2004,
            "genres": ["Platform", "Adventure"],
            "developer": "Artoon",
            "publisher": "Microsoft Game Studios"
          }
        }
      }
    }

assets/js/compat-table.js reads that file, shows the IGDB cover first and
fills the drawer's facts from the same entry, falling back to the
libretro-thumbnails filename guesses when a title has no art on IGDB.

Each title is looked up on the platform its sheet covers, so a shared name
resolves to the game that platform actually had (the Xbox sheet's "Black" is
the 2006 shooter, not the 2018 puzzle game) and only falls back to the whole
of IGDB when nothing there matches.

IGDB keeps regional, Japanese and fan-translation spellings as a game's
alternative names, and a sheet row is often written the way a translation
patch names it rather than the way IGDB's title field does. So every result is
also compared against its alternative names (the title field still wins ties),
and when the sheet's spelling finds nothing at all, the alternative names are
searched directly.

There is one page per machine and one published sheet behind each, so a
platform is listed on more than one sheet (the 7950X and Series X sheets both
carry PS2, for instance). The index is keyed by platform slug, which the pages
share, so every source for a slug is merged into one bucket: whichever rig
first added a title supplies its entry.

Entries are kept between runs, so a scheduled run only asks about titles that
are new to a sheet; pass --refresh to re-resolve everything, and bump
INDEX_VERSION when a matching change can improve entries that are already
cached.

Credentials (repository secrets, free app at https://dev.twitch.tv/console/apps):

    TWITCH_CLIENT_ID
    TWITCH_CLIENT_SECRET
"""

import argparse
import concurrent.futures
import csv
import io
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

# The three published sheets, without the ?gid= part.
SHEET_7950X = (
    "https://docs.google.com/spreadsheets/d/e/"
    "2PACX-1vS8WCGQqGmcBqDZ1mIvuanPSjkFWIKeVK54FVefiNPSqu5q-IL4XrE8A2mYzrEoWH6CVpwvyEsDJ8EV/pub"
)
SHEET_MINI_PC = (
    "https://docs.google.com/spreadsheets/d/e/"
    "2PACX-1vT9MSYRbC9YX4oQleEzQ-SQBCawlYjQvb9G5LWSShCJ2pTG7kUR029fE0KmiOaLFykkyvVRmIZhl9Ut/pub"
)
SHEET_SERIES_X = (
    "https://docs.google.com/spreadsheets/d/e/"
    "2PACX-1vSOzAVkDD2kDy83CZ69NOAaiWxMxVHjDe6k4E1rBVZ2-f0IT-fwYFsGow1kLOKqN10o7nNGEoK-33Iz/pub"
)
OUTPUT_PATH = "./assets/data/covers_iip.json"
# Bumped when the matching rules change in a way that can improve an entry that
# was already cached, so the next scheduled run re-resolves the index once
# instead of waiting for --refresh.
INDEX_VERSION = 4
# Published-tab exports are latency bound: each one costs a few seconds
# however small the CSV is, and the tabs are independent of each other, so
# they are fetched side by side. Kept modest so a scheduled run does not
# look like a scrape to Google.
FETCH_WORKERS = 8
IGDB_GAMES_URL = "https://api.igdb.com/v4/games"
TWITCH_TOKEN_URL = "https://id.twitch.tv/oauth2/token"
IMAGE_BASE = "https://images.igdb.com/igdb/image/upload/t_cover_big/{}.jpg"

# platform key in compat-table.js -> (IGDB platform ids, [(sheet, gid), ...])
# A slug is only unique within a rig, and two rigs can test the same platform
# from their own sheet, so every source for a slug goes in one bucket.
# GameCube/Wii share one sheet, so both platforms are accepted for its rows.
PLATFORMS = {
    "3ds":             ((37,),       [(SHEET_7950X, 989513195), (SHEET_MINI_PC, 989513195)]),
    "dreamcast":       ((23,),       [(SHEET_SERIES_X, 1337528433)]),
    "gamecube_wii":    ((21, 5),     [(SHEET_7950X, 722868656), (SHEET_MINI_PC, 722868656),
                                      (SHEET_SERIES_X, 224710146),
                                      (SHEET_SERIES_X, 2104473444)]),
    "n64":             ((4,),        [(SHEET_SERIES_X, 1762924517)]),
    "nds":             ((20,),       [(SHEET_SERIES_X, 1817409901)]),
    "nintendo_3ds":    ((37,),       [(SHEET_SERIES_X, 143059071)]),
    "nintendo_switch": ((130,),      [(SHEET_7950X, 412405791), (SHEET_MINI_PC, 412405791),
                                      (SHEET_SERIES_X, 169579040)]),
    "playstation_3":   ((9,),        [(SHEET_SERIES_X, 361805056)]),
    "playstation_5":   ((167,),      [(SHEET_SERIES_X, 325849879)]),
    "ps1":             ((7,),        [(SHEET_SERIES_X, 443338662)]),
    "ps2":             ((8,),        [(SHEET_7950X, 2142455474), (SHEET_MINI_PC, 2142455474),
                                      (SHEET_SERIES_X, 583585920),
                                      (SHEET_SERIES_X, 308749099)]),
    "ps3":             ((9,),        [(SHEET_7950X, 223480540), (SHEET_MINI_PC, 223480540)]),
    "ps4":             ((48,),       [(SHEET_7950X, 1869087751), (SHEET_MINI_PC, 1869087751)]),
    "ps5":             ((167,),      [(SHEET_7950X, 83107815)]),
    "psp":             ((38,),       [(SHEET_SERIES_X, 116405897)]),
    "psvita":          ((46,),       [(SHEET_7950X, 1379946484), (SHEET_MINI_PC, 1379946484)]),
    "saturn":          ((32,),       [(SHEET_SERIES_X, 455973023)]),
    "steamos":         ((6,),        [(SHEET_7950X, 441094204), (SHEET_MINI_PC, 441094204)]),
    "wii_u":           ((41,),       [(SHEET_7950X, 84424098), (SHEET_MINI_PC, 84424098),
                                      (SHEET_SERIES_X, 892219461)]),
    "xbox":            ((11,),       [(SHEET_7950X, 91761340), (SHEET_MINI_PC, 91761340),
                                      (SHEET_SERIES_X, 823143455)]),
    "xbox_360":        ((12,),       [(SHEET_7950X, 1207700995), (SHEET_MINI_PC, 1207700995),
                                      (SHEET_SERIES_X, 1315464648)]),
}

ROMAN = {
    "i": "1", "ii": "2", "iii": "3", "iv": "4", "v": "5",
    "vi": "6", "vii": "7", "viii": "8", "ix": "9", "x": "10",
}
ARTICLES = {"the", "a", "an"}


def _http(url, data=None, headers=None, method=None):
    payload = data.encode("utf-8") if isinstance(data, str) else data
    req = urllib.request.Request(
        url, data=payload, headers=headers or {}, method=method
    )
    req.add_header("User-Agent", "theplayabilityreport-cover-index/1.0")
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.load(resp)


def _igdb_request(body, client_id, token, attempts=4):
    headers = {
        "Client-ID": client_id,
        "Authorization": "Bearer " + token,
        "Accept": "application/json",
    }
    for attempt in range(attempts):
        try:
            return _http(IGDB_GAMES_URL, body, headers, method="POST")
        except urllib.error.HTTPError as err:
            # 429 is the documented rate limit, 5xx is worth retrying; the rest
            # (401 bad token, 400 bad query) will not fix themselves.
            if err.code not in (429, 500, 502, 503, 504):
                raise
            time.sleep(1.5 * (attempt + 1))
        except urllib.error.URLError:
            time.sleep(1.5 * (attempt + 1))
    return []


def get_token(client_id, client_secret):
    query = urllib.parse.urlencode({
        "client_id": client_id,
        "client_secret": client_secret,
        "grant_type": "client_credentials",
    })
    data = _http(TWITCH_TOKEN_URL + "?" + query, data=b"", method="POST")
    token = data.get("access_token")
    if not token:
        raise SystemExit("Twitch did not return an access token; check the client ID/secret.")
    return token


def normalise(title):
    """Case/accent/punctuation-insensitive key used to decide a result is the right game."""
    # Accents are folded rather than stripped to a separator: the sheets write
    # "Pokemon" and "Viva Pinata", IGDB writes "Pokémon" and "Viva Piñata".
    text = unicodedata.normalize("NFKD", title or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).lower()
    text = text.replace("&", " and ")
    # Apostrophes join words ("Clancy's", "Nam '67") rather than splitting them.
    text = re.sub(r"['\u2019`]", "", text)
    text = re.sub(r"[^a-z0-9]+", " ", text)
    words = []
    for word in text.split():
        word = ROMAN.get(word, word)
        if word in ARTICLES:
            continue
        words.append(word)
    return " ".join(words)


# Suffixes that name a re-release of the same game. Only stripped from the end,
# and only ever as a fallback, so "Enhanced Edition" still matches the plain
# game while "Final Fantasy VII Remake" is not merged into "Final Fantasy VII".
EDITION_PHRASES = (
    ("game", "year", "edition"),
    ("game", "year"),
    ("definitive", "edition"),
    ("deluxe", "edition"),
    ("enhanced", "edition"),
    ("complete", "edition"),
    ("special", "edition"),
    ("anniversary", "edition"),
    ("collectors", "edition"),
    ("collector", "edition"),
    ("ultimate", "edition"),
    ("gold", "edition"),
    ("premium", "edition"),
    ("directors", "cut"),
    ("remastered",),
    ("remaster",),
    ("redux",),
    ("reloaded",),
    ("edition",),
    ("hd",),
    ("goty",),
)


def strip_editions(words):
    """Drop trailing edition markers, never emptying the title."""
    words = list(words)
    changed = True
    while changed and words:
        changed = False
        for phrase in EDITION_PHRASES:
            size = len(phrase)
            if len(words) > size and tuple(words[-size:]) == phrase:
                words = words[:-size]
                changed = True
                break
    return words


def _subtitle_forms(title):
    """The whole title first, then the base title before any subtitle separator."""
    whole = (title or "").strip()
    if not whole:
        return []
    base = re.split(r"\s*[:\u2013\u2014]\s*|\s+-\s+", whole, maxsplit=1)[0].strip()
    return [whole] if not base or base == whole else [whole, base]


def variants(title):
    """Comparison keys for a title, best first: whole, no edition, base, both."""
    out = []
    for form in _subtitle_forms(title):
        words = normalise(form).split()
        for candidate in (words, strip_editions(words)):
            if candidate and candidate not in out:
                out.append(candidate)
    return out


def _edits_at_most_one(a, b):
    """True when a and b are one insert/delete/substitute apart."""
    if a == b:
        return True
    if abs(len(a) - len(b)) > 1:
        return False
    if len(a) > len(b):
        a, b = b, a
    i = j = 0
    edits = 0
    while i < len(a) and j < len(b):
        if a[i] == b[j]:
            i += 1
            j += 1
            continue
        edits += 1
        if edits > 1:
            return False
        if len(a) == len(b):
            i += 1
        j += 1
    return edits + (len(b) - j) + (len(a) - i) <= 1


def _one_swap(a, b):
    """True when a and b differ only by two neighbouring letters swapped."""
    if len(a) != len(b):
        return False
    diff = [i for i in range(len(a)) if a[i] != b[i]]
    return (len(diff) == 2 and diff[1] == diff[0] + 1
            and a[diff[0]] == b[diff[1]] and a[diff[1]] == b[diff[0]])


def _token_same(a, b):
    if a == b:
        return True
    # Numerals have to match exactly, or "Pikmin" would take Pikmin 2's art.
    if a.isdigit() or b.isdigit():
        return False
    # "hammers" vs "hammer", "kindom" vs "kingdom", "pheonix" vs "phoenix".
    if len(a) < 4 or len(b) < 4:
        return False
    return _edits_at_most_one(a, b) or _one_swap(a, b)


def _numerals(words):
    """Digits a title actually carries, so a sequel is never merged into its base."""
    return tuple(sorted(word for word in words if word.isdigit()))


def _squashed(words):
    """Tokens run together, so "Soul Calibur" matches IGDB's "Soulcalibur"."""
    return "".join(words)


def _covers(wanted, offered):
    """True when every word of `wanted` appears in `offered`."""
    return all(any(_token_same(token, other) for other in offered) for token in wanted)


def match_rank(title, candidate):
    """How well an IGDB result fits a sheet title: lower is better, None is no.

    Both sides are compared whole, without edition suffixes, and without the
    subtitle in turn, so "Icewind Dale II: Enhanced Edition" finds "Icewind
    Dale II" and a sheet title that has dropped its subtitle finds the full
    IGDB name. Digits must agree on every comparison, so a base title never
    picks up its sequel's cover.
    """
    if not candidate:
        return None
    wanted_forms = variants(title)
    offered_forms = variants(candidate)
    if not wanted_forms or not offered_forms:
        return None

    best = None

    def keep(rank):
        nonlocal best
        if best is None or rank < best:
            best = rank

    for a_index, a in enumerate(wanted_forms):
        for b_index, b in enumerate(offered_forms):
            if _numerals(a) != _numerals(b):
                continue
            stage = a_index + b_index
            if a == b:
                keep((stage, 0))
                continue
            if _squashed(a) == _squashed(b):
                keep((stage + 1, 0))
                continue
            if _covers(a, b):
                keep((stage + 2, len(b) - len(a)))
            elif _covers(b, a):
                keep((stage + 3, len(a) - len(b)))
    return best


def sheet_titles(sheet, gid):
    req = urllib.request.Request(
        "{}?gid={}&single=true&output=csv".format(sheet, gid),
        headers={"User-Agent": "Mozilla/5.0"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        text = resp.read().decode("utf-8-sig", errors="replace")
    rows = csv.DictReader(io.StringIO(text))
    key = next((k for k in (rows.fieldnames or []) if k in ("Game Title", "Game")), None)
    if not key:
        return []
    seen, titles = set(), []
    for row in rows:
        title = (row.get(key) or "").strip()
        if title and title not in seen:
            seen.add(title)
            titles.append(title)
    return titles


def _search(query, client_id, token, platform_ids=()):
    safe = query.replace('"', " ").replace("\\", " ")
    clauses = [
        'search "{}"'.format(safe),
        'fields name,alternative_names.name,cover.image_id,platforms,'
        'first_release_date,genres.name,involved_companies.company.name,'
        'involved_companies.developer,involved_companies.publisher',
    ]
    # Editions ("Collector's Edition", re-releases) are separate records on
    # IGDB; the base game is the one whose cover and facts belong on a row.
    filters = ["version_parent = null"]
    if platform_ids:
        # IGDB holds several games under one name, and search ranks by name
        # similarity only. "Black" on the Xbox sheet is the 2006 shooter, not
        # the 2018 puzzle game with the identical name, so the sheet's platform
        # is applied as a filter rather than as a tie-break after the fact.
        filters.append("platforms = ({})".format(
            ",".join(str(pid) for pid in platform_ids)))
    clauses.append("where " + " & ".join(filters))
    clauses.append("limit 12")
    body = "; ".join(clauses) + ";"
    results = _igdb_request(body, client_id, token)
    return results if isinstance(results, list) else []


# A match on an alternative name is worth less than the same match on the
# game's own title, but it still has to beat "no match": the stage numbers in
# match_rank stay in single digits, so this only reorders equal-quality hits.
ALT_NAME_PENALTY = 20
# Alternative names are kept in the index so the site's search box can find a
# row by a regional or fan-translated title. A long-running series can carry
# dozens of localisations, and every one of them would be committed daily, so
# a title keeps the first few and the search keeps working.
ALT_NAME_LIMIT = 16


def _search_alternative(query, client_id, token, platform_ids=()):
    """Look a title up through IGDB's alternative names, not its title field."""
    # This one compares names for equality, so the gaps left by dropped quotes
    # are collapsed rather than sent to IGDB as part of the name.
    safe = re.sub(r"\s+", " ",
                  query.replace('"', " ").replace("\\", " ")).strip()
    clauses = [
        'fields name,alternative_names.name,cover.image_id,platforms,'
        'first_release_date,genres.name,involved_companies.company.name,'
        'involved_companies.developer,involved_companies.publisher',
    ]
    filters = ["version_parent = null",
               'alternative_names.name = "{}"'.format(safe)]
    if platform_ids:
        filters.append("platforms = ({})".format(
            ",".join(str(pid) for pid in platform_ids)))
    clauses.append("where " + " & ".join(filters))
    clauses.append("limit 12")
    body = "; ".join(clauses) + ";"
    results = _igdb_request(body, client_id, token)
    return results if isinstance(results, list) else []


def _candidate_rank(title, game):
    """Best match_rank between a sheet title and any of a game's names."""
    rank = match_rank(title, game.get("name", ""))
    for alias in game.get("alternative_names") or []:
        if not isinstance(alias, dict):
            continue
        name = alias.get("name")
        if not name or name == game.get("name"):
            continue
        alias_rank = match_rank(title, name)
        if alias_rank is None:
            continue
        alias_rank = (alias_rank[0] + ALT_NAME_PENALTY, alias_rank[1])
        if rank is None or alias_rank < rank:
            rank = alias_rank
    return rank


def _best_match(title, results, platform_ids):
    matching = []
    for game in results:
        if not isinstance(game, dict):
            continue
        rank = _candidate_rank(title, game)
        if rank is None:
            continue
        on_platform = bool(set(game.get("platforms") or []) & set(platform_ids))
        has_cover = bool((game.get("cover") or {}).get("image_id"))
        # The right platform first: an off-platform record is almost always the
        # wrong game when a same-named title exists on the sheet's platform.
        # Then art (a record with no cover leaves the card on the libretro
        # fallback), then name quality.
        matching.append(((0 if on_platform else 1, 0 if has_cover else 1) + rank, game))
    if not matching:
        return None
    matching.sort(key=lambda pair: pair[0])
    return matching[0][1]


def resolve_game(title, platform_ids, client_id, token):
    """Look one sheet title up and return its index entry (possibly empty)."""
    # IGDB's search matches on the whole string, so a subtitle or an edition
    # suffix can bury the game. When the full title finds nothing, the base
    # title is searched on its own.
    queries = [title]
    for form in _subtitle_forms(title)[1:]:
        if form not in queries:
            queries.append(form)
    # Look on the sheet's platform first, and only widen to the whole of IGDB
    # when nothing there matches, so a row backed by a different platform's
    # game still gets its art and facts.
    for scope in (tuple(platform_ids), ()):
        for query in queries:
            results = _search(query, client_id, token, scope)
            best = _best_match(title, results, platform_ids)
            if best:
                return build_entry(best)
    # The sheet's spelling found nothing, which is what a fan translation or a
    # regional title looks like: the game exists on IGDB under its own name,
    # with the sheet's spelling kept as an alternative name.
    for scope in (tuple(platform_ids), ()):
        try:
            results = _search_alternative(title, client_id, token, scope)
        except urllib.error.HTTPError as err:
            # A query the API will not run will not run on the wider scope
            # either; anything else is a real API problem worth raising.
            if err.code == 400:
                break
            raise
        best = _best_match(title, results, platform_ids)
        if best:
            return build_entry(best)
    return {}


def build_entry(game):
    """The facts the drawer shows, from one IGDB record."""
    entry = {}

    # The other names the game goes by: romanised, regional and fan-translated
    # spellings. The page matches these in its search box, so a sheet row is
    # found by the title it was released under rather than only the one the
    # sheet happens to use.
    names = []
    for alias in game.get("alternative_names") or []:
        if not isinstance(alias, dict):
            continue
        name = (alias.get("name") or "").strip()
        if not name or name == game.get("name") or name in names:
            continue
        names.append(name)
    if names:
        entry["alt"] = names[:ALT_NAME_LIMIT]

    image_id = (game.get("cover") or {}).get("image_id")
    if image_id:
        entry["cover"] = IMAGE_BASE.format(image_id)

    released = game.get("first_release_date")
    if released:
        try:
            entry["year"] = datetime.fromtimestamp(int(released), timezone.utc).year
        except (TypeError, ValueError, OSError, OverflowError):
            pass

    genres = []
    for genre in game.get("genres") or []:
        if isinstance(genre, dict) and genre.get("name"):
            genres.append(genre["name"])
    if genres:
        entry["genres"] = list(dict.fromkeys(genres))

    developer, publisher = [], []
    for company in game.get("involved_companies") or []:
        if not isinstance(company, dict):
            continue
        name = (company.get("company") or {}).get("name")
        if not name:
            continue
        if company.get("developer"):
            developer.append(name)
        if company.get("publisher"):
            publisher.append(name)
    if developer:
        entry["developer"] = ", ".join(dict.fromkeys(developer))
    if publisher:
        entry["publisher"] = ", ".join(dict.fromkeys(publisher))

    return entry


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refresh", action="store_true", help="re-resolve every title")
    args = parser.parse_args()

    client_id = os.environ.get("TWITCH_CLIENT_ID", "").strip()
    client_secret = os.environ.get("TWITCH_CLIENT_SECRET", "").strip()
    if not client_id or not client_secret:
        print("::warning::TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET are not set; skipping the cover index.")
        return 0

    previous, previous_version = {}, 0
    if os.path.exists(OUTPUT_PATH):
        try:
            with open(OUTPUT_PATH, encoding="utf-8") as handle:
                payload = json.load(handle)
            previous = payload.get("covers", {})
            previous_version = int(payload.get("version") or 0)
        except (ValueError, OSError, TypeError):
            previous, previous_version = {}, 0
    # An older index was built with older matching rules, so its entries are
    # re-resolved once rather than kept until someone passes --refresh.
    refresh = args.refresh or previous_version < INDEX_VERSION

    token = get_token(client_id, client_secret)
    covers = {}
    resolved = skipped = looked_up = 0

    # Every tab the platforms need, once each: a slug can be fed by more
    # than one sheet, and one tab can feed more than one slug.
    pairs = []
    seen_pairs = set()
    for _, sources in PLATFORMS.values():
        for pair in sources:
            if pair not in seen_pairs:
                seen_pairs.add(pair)
                pairs.append(pair)

    # Fetched side by side, then read back in submission order so the index
    # and its log lines stay deterministic. The lookups below stay serial:
    # IGDB allows four requests a second and time.sleep paces them.
    fetched_by_pair = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=FETCH_WORKERS) as pool:
        pending = [pool.submit(sheet_titles, sheet, gid) for sheet, gid in pairs]
        for (sheet, gid), future in zip(pairs, pending):
            try:
                fetched_by_pair[(sheet, gid)] = future.result()
            except Exception as err:  # one unreachable tab must not lose the run
                print("  ! sheet {} ({})".format(gid, err))
                fetched_by_pair[(sheet, gid)] = []

    for slug, (platform_ids, sources) in PLATFORMS.items():
        titles = []
        seen = set()
        for sheet, gid in sources:
            for title in fetched_by_pair.get((sheet, gid), []):
                if title not in seen:
                    seen.add(title)
                    titles.append(title)
        if not titles:
            print("  {}: no titles found in the sheet".format(slug))
            continue
        cached = previous.get(slug, {})
        bucket = {}
        for title in titles:
            held = cached.get(title)
            # Entries written before the index carried facts are bare cover
            # URLs, so they are looked up once more to fill the drawer.
            if not refresh and isinstance(held, dict):
                bucket[title] = held
                continue
            looked_up += 1
            try:
                entry = resolve_game(title, platform_ids, client_id, token)
            except Exception as err:  # one bad title must not lose the whole run
                print("  ! {} :: {} ({})".format(slug, title, err))
                entry = {}
            if entry:
                bucket[title] = entry
            else:
                print("  ? {} :: {} (no IGDB match)".format(slug, title))
            time.sleep(0.26)  # IGDB allows 4 requests/second
        covers[slug] = bucket
        resolved += len(bucket)
        skipped += len(titles) - len(bucket)
        print("  {:<16} {:>3}/{:<3} entries ({} looked up)".format(
            slug, len(bucket), len(titles), len(titles) if refresh else len(titles) - len(cached)
        ))

    payload = {
        "version": INDEX_VERSION,
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "covers": covers,
    }
    os.makedirs(os.path.dirname(OUTPUT_PATH), exist_ok=True)
    with open(OUTPUT_PATH, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=1, sort_keys=True, ensure_ascii=False)
        handle.write("\n")

    print("Resolved {} entries, no match for {} titles ({} looked up this run).".format(
        resolved, skipped, looked_up
    ))
    return 0


if __name__ == "__main__":
    sys.exit(main())
