"""Resolves IGDB cover art for every title on the compatibility sheets.

IGDB is not usable from the browser: requests need a Twitch client ID and an
app access token in the headers, the API sends no CORS headers, and the client
secret must not ship in a static site. So this runs in GitHub Actions instead,
with the credentials in repository secrets, and commits a small lookup table:

    assets/data/covers_iip.json

    {
      "version": 4,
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
also compared against its alternative names: an exact alternative-name hit
beats a looser match on the game's title, while a match on the title itself
still wins ties. When the sheet's spelling finds nothing at all, the
alternative names are searched directly.

A row can also carry two more name columns, "Alternative title" and "Other
title" (single or plural heading, any case). Their values are searched beside
the row's own title and rank with it, so the owner can point a row at the
right game without renaming the card. Changing either column makes the next
run look that row up again instead of keeping the cached entry.

When IGDB itself holds the wrong record or the wrong art, add the row to
_data/cover_overrides.json instead. It is hand-edited, applied after the
lookup and survives --refresh:

    {
      "xbox": {
        "Advent Rising": "advent-rising",
        "Black": 1234,
        "Saints Row": "https://images.igdb.com/igdb/image/upload/t_cover_big/co1234.jpg"
      }
    }

The key is the platform bucket and then the sheet row's title. The value is
an IGDB slug, an IGDB game id, or a direct image URL. Nothing is guessed for
a title that is not on that sheet tab, and an unreadable file stops the run
instead of quietly rebuilding the index without its fixes.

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
# Hand-written fixes for the few rows IGDB gets wrong; see the module docstring.
OVERRIDES_PATH = "./_data/cover_overrides.json"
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
# The game fields every lookup asks for: the cover and the drawer's facts.
GAME_FIELDS = (
    "name,alternative_names.name,cover.image_id,platforms,"
    "first_release_date,genres.name,involved_companies.company.name,"
    "involved_companies.developer,involved_companies.publisher"
)
# Headings that name the row itself, and headings that name it another way.
TITLE_COLUMNS = ("game title", "game")
ALT_TITLE_COLUMNS = (
    "alternative title", "alternative titles", "alternate title",
    "alternate titles", "alt title", "alt titles", "other title",
    "other titles",
)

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


def parse_sheet(text):
    """Rows as (title, other names), from a tab's CSV.

    The first column headed "Game Title" or "Game" is the row's own title.
    Columns headed "Alternative title" / "Other title" (plural or singular,
    any case) are the other spellings the cover lookup may try. A title that
    appears on more than one of a platform's source tabs keeps every name it
    was given, in the order they first appeared.
    """
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        return []
    headers = [(cell or "").strip().lower() for cell in rows[0]]
    title_index = next(
        (index for index, heading in enumerate(headers)
         if heading in TITLE_COLUMNS), None
    )
    if title_index is None:
        return []
    alias_indexes = [
        index for index, heading in enumerate(headers)
        if heading in ALT_TITLE_COLUMNS
    ]

    def cell(row, index):
        return row[index].strip() if index < len(row) else ""

    order, aliases_by_title = [], {}
    for row in rows[1:]:
        title = cell(row, title_index)
        if not title:
            continue
        if title not in aliases_by_title:
            aliases_by_title[title] = []
            order.append(title)
        for index in alias_indexes:
            alias = cell(row, index)
            if alias and alias != title and alias not in aliases_by_title[title]:
                aliases_by_title[title].append(alias)
    return [(title, aliases_by_title[title]) for title in order]


def sheet_titles(sheet, gid):
    req = urllib.request.Request(
        "{}?gid={}&single=true&output=csv".format(sheet, gid),
        headers={"User-Agent": "Mozilla/5.0"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        text = resp.read().decode("utf-8-sig", errors="replace")
    return parse_sheet(text)


def _search(query, client_id, token, platform_ids=()):
    safe = query.replace('"', " ").replace("\\", " ")
    clauses = [
        'search "{}"'.format(safe),
        "fields " + GAME_FIELDS,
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


# Where a row's name came from. The sheet's Alternative title / Other title
# values are explicit pointers, so an exact hit on one of them wins an exact
# tie with the row's own title, even when it matches one of the game's IGDB
# alternative names. A looser hit on any name never beats a better one.
SHEET_ALIAS = 0
ROW_TITLE = 1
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
        "fields " + GAME_FIELDS,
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


def _candidate_rank(names, game):
    """Best rank between a row's (name, source) pairs and a game's names.

    A rank is (match quality, sheet-name side, game-name side, edition
    distance). Quality comes first, so an exact name outranks a loose match.
    At equal quality an explicit sheet alias beats the row's own title, and
    the row's title beats the game's IGDB alternative names when no alias is
    involved.
    """
    best = None
    for title, source in names:
        candidates = [(game.get("name", ""), 0)]
        for alias in game.get("alternative_names") or []:
            if not isinstance(alias, dict):
                continue
            name = alias.get("name")
            if name and name != game.get("name"):
                candidates.append((name, 1))
        for name, side in candidates:
            rank = match_rank(title, name)
            if rank is None:
                continue
            rank = (rank[0], source, side, rank[1])
            if best is None or rank < best:
                best = rank
    return best


def _ranked_matches(names, results, platform_ids):
    """IGDB results with the best fit first, as ((platform, cover) + rank, game)."""
    matching = []
    for game in results:
        if not isinstance(game, dict):
            continue
        rank = _candidate_rank(names, game)
        if rank is None:
            continue
        on_platform = bool(set(game.get("platforms") or []) & set(platform_ids))
        has_cover = bool((game.get("cover") or {}).get("image_id"))
        # The right platform first: an off-platform record is almost always the
        # wrong game when a same-named title exists on the sheet's platform.
        # Then art (a record with no cover leaves the card on the libretro
        # fallback), then name quality.
        matching.append(((0 if on_platform else 1, 0 if has_cover else 1) + rank, game))
    # The key keeps equal ranks in the order the searches found them (the
    # row's own title first), and never compares two game dicts.
    matching.sort(key=lambda pair: pair[0])
    return matching


def _queries_for(name):
    """The forms IGDB's search is asked for, whole title first."""
    queries = [name]
    for form in _subtitle_forms(name)[1:]:
        if form not in queries:
            queries.append(form)
    return queries


def _exact_title(name, results):
    """True when a result's own title is exactly this name."""
    for game in results:
        if not isinstance(game, dict):
            continue
        rank = match_rank(name, game.get("name", ""))
        if rank is not None and rank[0] == 0:
            return True
    return False


def resolve_game(title, aliases, platform_ids, client_id, token):
    """Look one sheet row up and return its index entry (possibly empty)."""
    names = [(title, ROW_TITLE)]
    for alias in aliases or ():
        alias = (alias or "").strip()
        if alias and all(alias != name for name, _ in names):
            names.append((alias, SHEET_ALIAS))

    # IGDB's search matches on the whole string, so a subtitle or an edition
    # suffix can bury the game. When a name finds nothing, its base title is
    # searched on its own. Every name the row carries is searched: the
    # alternative titles are explicit pointers, so they compete on the same
    # results instead of only being a fallback for a title that found nothing.
    #
    # Look on the sheet's platform first, and only widen to the whole of IGDB
    # when nothing there matches, so a row backed by a different platform's
    # game still gets its art and facts.
    for scope in (tuple(platform_ids), ()):
        results, ranked = [], []
        for index, (name, _) in enumerate(names):
            for query in _queries_for(name):
                found = _search(query, client_id, token, scope)
                results.extend(found)
                ranked = _ranked_matches(names, results, platform_ids)
                # The row's own title waits while its other names are tried.
                # An exact hit on an alias, or on the last name in the row,
                # cannot be improved by searching further.
                if _exact_title(name, found) and (index > 0 or index == len(names) - 1):
                    return build_entry(ranked[0][1], aliases)
        if ranked:
            return build_entry(ranked[0][1], aliases)

    # The sheet's spelling found nothing, which is what a fan translation or a
    # regional title looks like: the game exists on IGDB under its own name,
    # with the sheet's spelling kept as an alternative name. Every name the row
    # carries is tried, then the results are ranked together.
    for scope in (tuple(platform_ids), ()):
        results, ranked = [], []
        for name, _ in names:
            try:
                results.extend(_search_alternative(name, client_id, token, scope))
            except urllib.error.HTTPError as err:
                # A query the API will not run says nothing about the other
                # names; anything else is a real API problem worth raising.
                if err.code == 400:
                    continue
                raise
        ranked = _ranked_matches(names, results, platform_ids)
        if ranked:
            return build_entry(ranked[0][1], aliases)
    return {}


def _merge_names(existing, extra):
    """Names from an index entry plus extra ones, deduped, order kept, capped."""
    if isinstance(existing, str):
        names = [existing]
    elif isinstance(existing, (list, tuple)):
        names = [str(name) for name in existing if name]
    else:
        names = []
    for name in extra or ():
        name = (name or "").strip()
        if name and name not in names:
            names.append(name)
    return names[:ALT_NAME_LIMIT]


def build_entry(game, sheet_aliases=()):
    """The facts the drawer shows, from one IGDB record."""
    entry = {}

    # The other names the game goes by: romanised, regional and fan-translated
    # spellings, plus the sheet's own Alternative title / Other title values.
    # The page matches these in its search box, so a sheet row is found by the
    # title it was released under rather than only the one the sheet uses.
    names = []
    for alias in game.get("alternative_names") or []:
        if not isinstance(alias, dict):
            continue
        name = (alias.get("name") or "").strip()
        if not name or name == game.get("name") or name in names:
            continue
        names.append(name)
    names = [name for name in _merge_names(names, sheet_aliases)
             if name != game.get("name")]
    if names:
        entry["alt"] = names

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


def load_overrides():
    """The hand-written cover fixes, if the file exists.

    A broken file stops the run: continuing would rebuild every overridden
    row from the lookup and commit that regression in place of the fixes.
    """
    try:
        with open(OVERRIDES_PATH, encoding="utf-8") as handle:
            data = json.load(handle)
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as err:
        raise SystemExit(
            "Could not read {}: {}. Fix or remove the file; the index was not "
            "rewritten.".format(OVERRIDES_PATH, err)
        )
    if not isinstance(data, dict):
        raise SystemExit(
            "{} must be a JSON object of platform -> title -> fix.".format(
                OVERRIDES_PATH)
        )
    return data


def _igdb_game(reference, client_id, token):
    """One IGDB record, by numeric id or by the slug its igdb.com URL uses."""
    reference = str(reference or "").strip()
    if not reference:
        return None
    if reference.isdigit():
        where = "id = {}".format(int(reference))
    else:
        safe = reference.lower().replace('"', " ").replace("\\", " ")
        where = 'slug = "{}"'.format(safe)
    body = "fields {}; where {}; limit 1;".format(GAME_FIELDS, where)
    results = _igdb_request(body, client_id, token)
    return results[0] if results else None


def _override_entry(value, client_id, token):
    """Turn one override value into an index entry (possibly empty).

    A bare URL is the cover only. A slug or id fetches the record, so the art
    and the drawer facts stay together.
    """
    text = str(value or "").strip()
    if not text:
        return {}
    if text.lower().startswith(("http://", "https://")):
        return {"cover": text}
    game = _igdb_game(text, client_id, token)
    return build_entry(game) if game else {}


def override_signature(value):
    """A stable string for one override value, so the cache can tell it changed."""
    return json.dumps(value, sort_keys=True, ensure_ascii=False, default=str)


def apply_overrides(slug, bucket, titles, aliases_by_title, overrides,
                    client_id, token):
    """Hand-written fixes win over the lookup, and survive --refresh."""
    wanted = overrides.get(slug)
    if wanted is None:
        return
    if not isinstance(wanted, dict):
        print("  ! {}: cover overrides must be an object of titles".format(slug))
        return
    known = set(titles)
    for title, value in wanted.items():
        if title not in known:
            print("  ! {}/{}: cover override names no row on the sheet".format(
                slug, title))
            continue
        signature = override_signature(value)
        held = bucket.get(title)
        if isinstance(held, dict) and held.get("ov") == signature:
            continue  # already in the cached entry, so do not fetch it again
        try:
            entry = _override_entry(value, client_id, token)
        except Exception as err:  # noqa: BLE001 - one bad override must not lose the run
            print("  ! {}/{}: cover override failed ({})".format(slug, title, err))
            continue
        if not entry:
            print("  ! {}/{}: cover override found no IGDB record".format(slug, title))
            continue
        if not entry.get("cover"):
            print("  ! {}/{}: cover override has no cover; keeping the lookup".format(
                slug, title))
            continue
        entry["ov"] = signature
        aliases = aliases_by_title.get(title) or []
        if aliases:
            entry["src"] = aliases
            # Keep the row searchable by the names the sheet gave it, even
            # when the override replaced everything the lookup found.
            entry["alt"] = _merge_names(entry.get("alt"), aliases)
        bucket[title] = entry


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refresh", action="store_true", help="re-resolve every title")
    args = parser.parse_args()

    client_id = os.environ.get("TWITCH_CLIENT_ID", "").strip()
    client_secret = os.environ.get("TWITCH_CLIENT_SECRET", "").strip()
    if not client_id or not client_secret:
        print("::warning::TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET are not set; skipping the cover index.")
        return 0

    overrides = load_overrides()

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
        aliases_by_title = {}
        for sheet, gid in sources:
            for title, aliases in fetched_by_pair.get((sheet, gid), []):
                if title not in aliases_by_title:
                    aliases_by_title[title] = []
                    titles.append(title)
                for alias in aliases:
                    if alias not in aliases_by_title[title]:
                        aliases_by_title[title].append(alias)
        if not titles:
            print("  {}: no titles found in the sheet".format(slug))
            continue
        cached = previous.get(slug, {})
        wanted = overrides.get(slug)
        if not isinstance(wanted, dict):
            wanted = {}
        bucket = {}
        for title in titles:
            aliases = aliases_by_title[title]
            held = cached.get(title)
            expected = override_signature(wanted[title]) if title in wanted else None
            # Entries written before the index carried facts are bare cover
            # URLs, so they are looked up once more to fill the drawer. An
            # entry is looked up again when the row's Alternative title / Other
            # title columns changed, because those names are what a lookup
            # searches (src is the list used to build it). An override in the
            # entry also has to match the current file, so removing a fix
            # restores the lookup instead of keeping the old art forever.
            if (not refresh and isinstance(held, dict)
                    and (held.get("src") or []) == aliases
                    and held.get("ov") == expected):
                bucket[title] = held
                continue
            looked_up += 1
            try:
                entry = resolve_game(title, aliases, platform_ids, client_id, token)
            except Exception as err:  # one bad title must not lose the whole run
                print("  ! {} :: {} ({})".format(slug, title, err))
                entry = {}
            if entry:
                if aliases:
                    entry["src"] = aliases
                bucket[title] = entry
            else:
                print("  ? {} :: {} (no IGDB match)".format(slug, title))
            time.sleep(0.26)  # IGDB allows 4 requests/second
        apply_overrides(slug, bucket, titles, aliases_by_title, overrides,
                        client_id, token)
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
