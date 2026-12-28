/*
 * Is It Playable? table: platform tabs, the per-platform CSV table, search,
 * sort, filtering and pagination.
 *
 * Moved out of pages/compatibility.md (it was a 29 KB inline block) so the
 * browser can cache it between visits, and loaded with `defer` alongside the
 * jQuery and PapaParse tags it needs, so none of the three block the first
 * paint. It is self-contained: it reads everything it needs from the DOM, and
 * the sheet list it drives lives in the platformRegistry below.
 *
 * The sheet URLs point at the published CSVs of the compatibility
 * spreadsheet; assets/js/tested-counter.js reads the same sheets for the
 * "games tested" bar.
 */
	let externalVideoCache = [];
	let sortedPlatformKeys  = [];
	let currentData         = [];
	let currentConfig       = null;
	let currentSearchTerm   = '';
	let currentSort         = { col: 0, dir: 'asc' };
	let currentPage         = 1;
	let currentEmulator     = 'All';
	let currentStatusFilter = 'All';
	let currentView         = 'grid';
	let currentPlatformSlug = '';
	let coverIndex          = null;
	// The folded cards of the current render, indexed by each card's data-group.
	let currentGroups       = [];
	const getPageSize       = () => window.innerWidth <= 768 ? 24 : 48;

	$(document).ready(function () {

	// The external-video index only decorates rows with a "watch" link, so it is
	// fetched on idle rather than during the table's own start-up: it is ~66 KB
	// of JSON (~2,900 videos) and the table can paint without it. Re-linking
	// once it arrives is already handled below.
	(function loadExternalVideos() {
		function apply(data) {
			if (!data || !data.length) return;
			externalVideoCache = data;
			// Re-link videos if a platform tab already finished rendering before this resolved
			if (currentConfig) {
				autoLinkCardVideos();
			}
		}

		function run() {
			fetch("/assets/data/videos_iip.json")
				.then(function (r) { return r.json(); })
				.then(apply)
				.catch(function () {
					console.warn("Could not load videos_iip.json. Video cross-referencing falls back to inactive.");
				});
		}

		if (window.requestIdleCallback) window.requestIdleCallback(run, { timeout: 3000 });
		else setTimeout(run, 300);
	})();

	// The IGDB cover index is bigger than the compatibility sheets (~3,300
	// entries over 21 platform buckets, well over a megabyte) but it is where
	// the art comes from, so it is fetched as soon as this script runs, at low
	// priority so it never takes bandwidth from the platform CSV. The first
	// cards wait for it, so the table is drawn with IGDB art instead of libretro
	// art that would then be swapped out, but only for COVER_WAIT_MS: a slow or
	// broken index falls back to the libretro filename guesses, and is upgraded
	// in place if it lands after the table has already rendered.
	const COVER_WAIT_MS = 1500;
	let coverIndexSettled = false;
	let coverWaiters = [];
	let coverRenderPending = false;

	function settleCoverIndex() {
		if (coverIndexSettled) return;
		coverIndexSettled = true;
		const waiters = coverWaiters;
		coverWaiters = [];
		waiters.forEach(function (fn) { fn(); });
	}

	function whenCoverIndexSettled(fn) {
		if (coverIndexSettled) fn();
		else coverWaiters.push(fn);
	}

	(function loadCoverIndex() {
		// The deadline runs from script load, not from the first card, so a slow
		// index never adds its own hold-up on top of a slow CSV.
		setTimeout(settleCoverIndex, COVER_WAIT_MS);
		fetch("/assets/data/covers_iip.json", { priority: "low" })
			.then(function (r) { return r.ok ? r.json() : null; })
			.then(function (data) {
				if (data && data.covers) coverIndex = data.covers;
				settleCoverIndex();
				// Cards drawn before the index landed keep their libretro art until
				// now; anything already showing an IGDB cover is left alone.
				refreshCoverArt();
			})
			.catch(function () {
				// Optional: without the index the page keeps using libretro thumbnails.
				settleCoverIndex();
			});
	})();

		// ── Box art ───────────────────────────────────────────────────────
		// The xbased compatibility page does not host its covers either: it
		// hotlinks libretro-thumbnails, a per-platform GitHub repo of box art.
		// We do the same through jsDelivr, so adding a game never means adding
		// an image here. A title becomes a few candidate filenames (region
		// variants); the <img> walks the list on error and finally falls back to
		// an initials tile, so a missing cover never leaves a hole.
		const ART_BASE    = "https://cdn.jsdelivr.net/gh/libretro-thumbnails";
		const ART_REGIONS = ["USA", "Europe", "Japan", "World"];
		const PLATFORM_ART = {
			"3ds":          ["Nintendo_-_Nintendo_3DS"],
			"gamecube_wii": ["Nintendo_-_GameCube", "Nintendo_-_Wii"],
			"ps2":          ["Sony_-_PlayStation_2"],
			"ps3":          ["Sony_-_PlayStation_3"],
			"ps4":          ["Sony_-_PlayStation_4"],
			"psvita":       ["Sony_-_PlayStation_Vita"],
			"wii_u":        ["Nintendo_-_Wii_U"],
			"xbox":         ["Microsoft_-_Xbox"],
			"xbox_360":     ["Microsoft_-_Xbox_360"],
			"dreamcast":    ["Sega_-_Dreamcast"],
			"n64":          ["Nintendo_-_Nintendo_64"],
			"nds":          ["Nintendo_-_Nintendo_DS"],
			"ps1":          ["Sony_-_PlayStation"],
			"psp":          ["Sony_-_PlayStation_Portable"],
			"saturn":       ["Sega_-_Saturn"]
		};

		// Sheet status text -> rank, used by the sort order and the status chips.
		const STATUS_WEIGHTS = {
			"playable": 1,
			"perfect": 1,
			"gameplay": 1,
			"playable with issues": 2,
			"playable-with-issues": 2,
			"title/menus": 2,
			"menus": 2,
			"unplayable": 3,
			"not playable": 3,
			"doesn't boot": 4,
			"doesnt boot": 4,
			"to be tested": 5,
			"untested": 5
		};

		// The sheets still record the backlog as "To be tested"; the site calls it
		// "Untested", so every read of a status cell goes through this map.
		const STATUS_TEXT = {
			"to be tested": "Untested",
			"to-be-tested": "Untested",
			"untested": "Untested"
		};

		function statusOf(row) {
			const raw = (row["Status"] || row["Emulation Status"] || "").trim();
			return STATUS_TEXT[raw.toLowerCase()] || raw;
		}

		// The Series X/S sheets record which console a test ran on, because a
		// result can come from either machine. The cell is the sheet's own
		// wording, so the card shortens it and the drawer keeps it whole.
		function consoleOf(row) {
			return String((row && row["Tested On"]) || "").trim();
		}

		// "Xbox Series X" is "Series X" on a card: the console is already
		// the page's subject, so repeating "Xbox" spends space saying nothing.
		function consoleLabel(value) {
			return String(value || "").replace(/^xbox\s+/i, "").trim();
		}

		function statusSlug(status) {
			return (status || "").toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9\-]/g, '');
		}

		function statusRank(row) {
			return STATUS_WEIGHTS[statusOf(row).toLowerCase().trim()] || 50;
		}

		// One colour vocabulary for cards, drawer pills and test rows, so a
		// result cannot be green on the card and amber in the drawer.
		function statusToneClass(status) {
			const weight = STATUS_WEIGHTS[(status || "").toLowerCase().trim()];
			if (weight === 1) return 'tone-good';
			if (weight === 2) return 'tone-warn';
			if (weight === 3 || weight === 4) return 'tone-bad';
			return 'tone-muted';
		}

		// Sheet status text -> the spelling the site uses. Anything that is not a
		// known status (a stray note left in a Status cell) is dropped, so it can
		// never end up in the report form's dropdown.
		const STATUS_LABELS = {
			"playable": "Playable",
			"playable with issues": "Playable with Issues",
			"not playable": "Not Playable",
			"unplayable": "Unplayable",
			"title/menus": "Title/Menus",
			"doesn't boot": "Doesn't boot",
			"to be tested": "Untested",
			"untested": "Untested"
		};

		function canonicalStatus(value) {
			const key = (value || "").trim().toLowerCase();
			if (!STATUS_WEIGHTS[key]) return "";
			return STATUS_LABELS[key] || (value || "").trim();
		}

		function gameKeyOf(row) {
			return (row["Game"] || row["Game Title"] || "").trim().toLowerCase();
		}

		// Reports are typed by hand, so their words are brought in line with the
		// spelling the site already uses. Mixed case is left alone, because that
		// is deliberate (PlayStation, McDonald's); shouty words are not.
		const SMALL_WORDS = ["a", "an", "and", "as", "at", "but", "by", "for",
			"from", "in", "into", "of", "on", "or", "the", "to", "vs", "with"];

		function normaliseWords(value) {
			return String(value || "")
				.replace(/\s+/g, " ")
				.trim()
				.split(" ")
				.map(function (word, index) {
					if (!word) return word;
					const upper = /[A-Z]/.test(word);
					const lower = /[a-z]/.test(word);
					if (upper && lower) return word;              // deliberate casing
					if (upper && word.length <= 3) return word;    // GTA, NFS, III, PS2
					const plain = word.toLowerCase();
					if (index > 0 && SMALL_WORDS.indexOf(plain) !== -1) return plain;
					return plain.replace(/(^|-)([a-z])/g, function (all, lead, ch) {
						return lead + ch.toUpperCase();
					});
				})
				.join(" ");
		}

		// ── Report text ─────────────────────────────────────────────────
		// A report is typed by hand and filed straight into a sheet, so its
		// words are tidied before it is sent: the title in Title Case, the
		// write-up in sentence case, the name with its initials up. All of it
		// runs in the browser, so it costs the send no time.
		const TITLE_SMALL = ["a", "an", "and", "as", "at", "but", "by", "for",
			"from", "in", "into", "of", "on", "or", "the", "to", "vs", "via",
			"with"];

		function shouty(word) {
			const letters = String(word || "").replace(/[^A-Za-z]/g, "");
			return letters.length > 1 && letters === letters.toUpperCase() && !/[a-z]/.test(word);
		}

		// The first letter of every word, and of anything after a hyphen or a
		// slash (Spider-Man, Red/Blue). "the" stays down inside a title.
		function titleWord(word, index) {
			const lower = word.toLowerCase();
			if (index > 0 && TITLE_SMALL.indexOf(lower) !== -1) return lower;
			return lower.replace(/(^|[-\/])([a-z])/g, function (all, lead, ch) {
				return lead + ch.toUpperCase();
			});
		}

		function titleCaseGame(value) {
			const clean = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
			if (!clean) return "";
			return clean.split(" ").map(function (word, index) {
				if (!word) return word;
				// A deliberate spelling survives: McDonald's, PCSX2, iOS, GTA.
				if (/[a-z]/.test(word) && /[A-Z]/.test(word)) return word;
				if (shouty(word) && word.replace(/[^A-Za-z]/g, "").length <= 4) return word;
				return titleWord(word, index);
			}).join(" ");
		}

		// Names are typed at least as carelessly as titles, and only the first
		// letter is certain: "rhys wyrill" -> "Rhys Wyrill", "RHYS" -> "Rhys".
		function properName(value) {
			const clean = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
			if (!clean) return "";
			return clean.split(" ").map(function (word) {
				return word.split("-").map(function (part) {
					if (!part) return part;
					if (/[a-z]/.test(part) && /[A-Z]/.test(part)) return part;
					const lower = part.toLowerCase();
					return lower.replace(/(^|[-'\u2019])([a-z])/g, function (all, lead, ch) {
						return lead + ch.toUpperCase();
					});
				}).join("-");
			}).join(" ");
		}

		// A note is a sentence, not a shout: a write-up typed in capitals is
		// lowered and its sentences given a capital, while acronyms and the
		// names the site already spells (PS2, PCSX2, Steam Deck) stay put.
		// All-caps words that are acronyms, not shouting: the emulator names the
		// site already uses, plus the usual hardware shorthand. Anything else in
		// capitals is a sentence typed loudly.
		const KEPT_CAPS = ["pc", "gpu", "cpu", "fps", "ram", "vram", "ssd", "hdd",
			"os", "usb", "tv", "crt", "lcd", "hdr", "vrr", "dlss", "fsr", "dlc",
			"npc", "ai", "vr", "ui", "ok"];
		let keptCaps = null;

		function keepsCaps(word) {
			if (!keptCaps) {
				keptCaps = new Set(KEPT_CAPS);
				Object.keys(EMULATOR_NAMES).forEach(function (key) {
					keptCaps.add(key.replace(/\s+/g, ""));
					keptCaps.add(String(EMULATOR_NAMES[key]).replace(/\s+/g, "").toLowerCase());
				});
			}
			return keptCaps.has(String(word).replace(/[^A-Za-z0-9]/g, "").toLowerCase());
		}

		function sentenceCaseLine(line) {
			const tidied = String(line || "").split(/\s+/).map(function (word) {
				if (!shouty(word) || /\d/.test(word) || keepsCaps(word)) return word;
				return word.replace(/[A-Za-z]+/g, function (letters) {
					return letters.toLowerCase();
				});
			}).join(" ").trim();
			return tidied
				.replace(/(^|[.!?]\s+)([a-z])/g, function (all, lead, ch) {
					return lead + ch.toUpperCase();
				})
				.replace(/\bi\b/g, "I");
		}

		function sentenceCase(value) {
			return String(value == null ? "" : value)
				.split(/\r?\n/)
				.map(sentenceCaseLine)
				.filter(Boolean)
				.join("\n");
		}

		// The spelling already in use for this value, if there is one.
		function matchKnown(value, options) {
			const key = String(value || "").trim().toLowerCase();
			if (!key) return "";
			const found = (options || []).find(function (option) {
				return String(option).trim().toLowerCase() === key;
			});
			return found ? String(found).trim() : "";
		}

		// The titles one platform already lists, folded the way the cover index
		// folds them, so "GTA: San Andreas" and "Grand Theft Auto: San Andreas"
		// are the same game. This reads the snapshot already in memory, so
		// checking a submitted title costs the send nothing.
		const platformTitleCache = {};

		function platformTitles(slug) {
			if (Object.prototype.hasOwnProperty.call(platformTitleCache, slug)) {
				return platformTitleCache[slug];
			}
			const rows = snapshotRows(slug);
			let titles = null;
			if (rows) {
				titles = new Map();
				rows.forEach(function (row) {
					const title = String(row["Game"] || row["Game Title"] || "").trim();
					const key   = foldTitle(title);
					if (key && !titles.has(key)) titles.set(key, title);
				});
			}
			platformTitleCache[slug] = titles;
			return titles;
		}

		function knownTitleFor(slug, value) {
			const titles = platformTitles(slug);
			return (titles && titles.get(foldTitle(value))) || "";
		}

		// Close enough to be a typo of something the tab already lists: a
		// missing or extra word, or most of the words in common.
		function titleSuggestions(slug, value, limit) {
			const titles = platformTitles(slug);
			const key    = foldTitle(value);
			if (!titles || !key || titles.has(key)) return [];
			const scored = [];
			titles.forEach(function (title, knownKey) {
				const score = titleScore(key, knownKey);
				if (score >= 0.5) scored.push({ title: title, score: score });
			});
			scored.sort(function (a, b) {
				return b.score - a.score || a.title.localeCompare(b.title);
			});
			return scored.slice(0, limit || 3).map(function (hit) { return hit.title; });
		}

		// How close one folded title is to another: most of the words in common,
		// and a bonus when one runs straight into the other. Shared by the
		// platform's own list and the catalogue lookup below.
		function titleScore(typedKey, knownKey) {
			const words  = typedKey.split(" ");
			const wanted = new Set(words);
			const known  = knownKey.split(" ");
			let shared = 0;
			known.forEach(function (word) { if (wanted.has(word)) shared += 1; });
			if (!shared) return 0;
			const overlap = shared / Math.max(words.length, known.length);
			const nested  = knownKey.indexOf(typedKey) === 0 || typedKey.indexOf(knownKey) === 0 ? 0.5 : 0;
			return overlap + nested;
		}

		// "Blinx 2: Masters of Time and Space" is still "Blinx 2" to a sheet, so
		// the part before a subtitle separator is compared too.
		function baseTitle(name) {
			return String(name || "").split(/\s*[:\u2013\u2014]\s*|\s+-\s+/)[0];
		}

		// ── Is it a game at all? ─────────────────────────────────────────
		// The sheets only know the games being tested, so a report for anything
		// else has nothing to check against. Wikipedia does, keylessly and with
		// CORS: it names games as "Black (video game)" and describes them as
		// "2006 video game". The check runs after typing stops and again, if it
		// has not landed yet, on submit; a game the sheet already lists never
		// reaches it, and a lookup that fails is treated as "it exists", so a
		// third party being down can never hold up a report.
		const CATALOGUE_URL = 'https://en.wikipedia.org/w/rest.php/v1/search/page?q=';
		const catalogueCache = {};

		function catalogueTitle(name) {
			return String(name || '').replace(/\s*\(video game\)\s*$/i, '').trim();
		}

		function catalogueLookup(title) {
			const key = foldTitle(title);
			if (catalogueCache[key]) return Promise.resolve(catalogueCache[key]);
			const controller = typeof AbortController === 'function' ? new AbortController() : null;
			const timeout = controller
				? window.setTimeout(function () { controller.abort(); }, 2500)
				: null;
			return fetch(CATALOGUE_URL + encodeURIComponent(title + ' video game') + '&limit=8', {
				headers: { 'Accept': 'application/json' },
				signal: controller ? controller.signal : undefined
			})
				.then(function (r) {
					if (timeout) window.clearTimeout(timeout);
					if (!r.ok) throw new Error('HTTP ' + r.status);
					return r.json();
				})
				.then(function (data) {
					const verdict = catalogueVerdict(title, (data && data.pages) || []);
					catalogueCache[key] = verdict;
					return verdict;
				})
				.catch(function () {
					if (timeout) window.clearTimeout(timeout);
					catalogueCache[key] = { found: true, unreachable: true };
					return catalogueCache[key];
				});
		}

		function catalogueVerdict(title, pages) {
			const typed = foldTitle(title);
			const games = [];
			(pages || []).forEach(function (page) {
				const name        = String((page && page.title) || '');
				const description = String((page && page.description) || '');
				if (!/\(video game\)$/i.test(name) && !/video game/i.test(description)) return;
				const clean = catalogueTitle(name);
				if (clean && games.indexOf(clean) === -1) games.push(clean);
			});
			if (games.some(function (name) {
				return foldTitle(name) === typed || foldTitle(baseTitle(name)) === typed;
			})) {
				return { found: true };
			}
			const scored = games.map(function (name) {
				return { title: name, score: Math.max(
					titleScore(typed, foldTitle(name)),
					titleScore(typed, foldTitle(baseTitle(name)))) };
			}).filter(function (hit) { return hit.score >= 0.5; });
			scored.sort(function (a, b) {
				return b.score - a.score || a.title.localeCompare(b.title);
			});
			return { found: false, suggestions: scored.slice(0, 3).map(function (hit) { return hit.title; }) };
		}

		// The emulator names this platform already knows about, so "xBased" is
		// stored as "xbased" rather than as typed.
		function knownEmulators(slug) {
			const config = platformRegistry[slug] || {};
			const names  = (config.emulators || []).filter(name => name && name !== 'All');
			// A single-emulator tab has no list, but its name is still the right
			// suggestion for a report on that platform.
			const own    = platformEmulatorName(config);
			if (own) names.push(own);
			if (slug === currentPlatformSlug) {
				currentData.forEach(row => {
					const emu = (row["Emulator"] || "").trim();
					if (emu) names.push(emu);
				});
			}
			return [...new Set(names)];
		}

		// Spelling for the emulator names. The keyword lists above name the
		// emulator a platform runs ("xbsx2" on the Series X PS2 tab, "melonds"
		// on DS), so the drawer and the cards can say which one it was instead of
		// repeating the platform name or the slug as typed.
		const EMULATOR_NAMES = {
			"pcsx2": "PCSX2",
			"xbsx2": "XBSX2",
			"rpcs3": "RPCS3",
			"shadps4": "shadPS4",
			"vita3k": "Vita3K",
			"cemu": "Cemu",
			"xenia": "Xenia",
			"xemu": "Xemu",
			"xbased": "xbased",
			"dolphin": "Dolphin",
			// The RetroArch core of the same emulator, so the pill says which
			// build the tab was tested on.
			"dolphin (retroarch)": "Dolphin (RetroArch)",
			"lrps2": "LRPS2",
			"flycast": "Flycast",
			"swanstation": "SwanStation",
			"ppsspp": "PPSSPP",
			"beetle saturn": "Beetle Saturn",
			"melonds": "melonDS",
			"mupen64plus": "Mupen64Plus",
			"azahar": "Azahar",
			"eden": "Eden",
			"citron": "Citron",
			"ryujinx": "Ryujinx",
			"kyty": "KytyPS5",
			"kytyps5": "KytyPS5",
			"sharpemu": "SharpEmu",
			// SteamOS and Bazzite runs are the game on the PC itself, not an
			// emulator, so they are labelled PC rather than Native.
			"native": "PC"
		};

		function emulatorDisplayName(value) {
			const key = String(value || "").trim().toLowerCase();
			if (!key) return "";
			if (EMULATOR_NAMES[key]) return EMULATOR_NAMES[key];
			return key.replace(/(^|\s)([a-z])/g, (m, space, letter) => space + letter.toUpperCase());
		}

		// The emulator a platform runs when its sheet has no Emulator column.
		function platformEmulatorName(config) {
			if (!config) return "";
			const keyword = (config.emulatorKeywords && config.emulatorKeywords[0]) || "";
			return emulatorDisplayName(keyword);
		}

		// The card pill sits on one line beside the status and the console, so a
		// build whose name is too long for it gets a short label there. The
		// emulator chips and the drawer keep the full name, which is where there
		// is room to say which build was tested.
		const EMULATOR_SHORT_NAMES = {
			"dolphin (retroarch)": "RA Core",
		};

		function emulatorShortName(value) {
			const given = String(value == null ? "" : value).trim();
			if (!given) return "";
			return EMULATOR_SHORT_NAMES[given.toLowerCase()] || given;
		}

		function emulatorNameFor(row, config) {
			const given = String((row && row["Emulator"]) || "").trim();
			if (given && given.toLowerCase() !== 'not given') return given;
			// A tab that runs several emulators leaves the cell blank when the
			// test did not say which one, so guessing the first would be wrong.
			if (config && config.emulators) return "";
			return platformEmulatorName(config);
		}

		// Every emulator a title has been tried on, deduped case-insensitively and
		// in the order the rows arrive. Reports carry the emulator they were
		// submitted with under the same column, so both kinds of row read the same.
		function emulatorsInRows(rows, config) {
			const seen = new Map();
			(rows || []).forEach(function (row) {
				const name = emulatorNameFor(row, config);
				if (!name) return;
				String(name).split(/\s*,\s*/).forEach(function (part) {
					const clean = part.trim();
					if (!clean || clean.toLowerCase() === 'not given') return;
					const key = clean.toLowerCase();
					if (!seen.has(key)) seen.set(key, clean);
				});
			});
			return [...seen.values()];
		}

		// A submitted report is matched against what the site already has first,
		// so a title you have spelled your way wins over the reporter's typing.
		function tidyReport(report) {
			const statuses = reportStatusOptions(platformStatusCache[report.platform]);
			report.game     = knownTitleFor(report.platform, report.game) || titleCaseGame(report.game);
			report.name     = properName(report.name);
			report.notes    = sentenceCase(report.notes);
			report.version  = String(report.version || "").replace(/\s+/g, " ").trim();
			report.emulator = matchKnown(report.emulator, knownEmulators(report.platform)) ||
				normaliseWords(report.emulator);
			report.status   = matchKnown(report.status, statuses) ||
				canonicalStatus(report.status) || report.status;
			return report;
		}

		function statusesFromRows(rows) {
			const found = new Set();
			(rows || []).forEach(row => {
				const status = canonicalStatus(statusOf(row));
				if (status) found.add(status);
			});
			return [...found].sort((a, b) =>
				(STATUS_WEIGHTS[a.toLowerCase()] || 50) - (STATUS_WEIGHTS[b.toLowerCase()] || 50) ||
				a.localeCompare(b));
		}

		function artTitle(title) {
			// libretro filenames use " - " where the sheets use a colon.
			return (title || "").replace(/:\s*/g, " - ").replace(/\s+/g, " ").trim();
		}

		function artCandidates(title, repos) {
			if (!repos || !repos.length) return [];
			const base = artTitle(title);
			if (!base) return [];
			// libretro names lowercase the little words ("Armed and Dangerous"), the
			// sheets usually capitalise them, so try both spellings.
			const smallWords = base.replace(/\s(And|Of|The|In|To|For|At|On|With|A)\b/g, (m, w) => " " + w.toLowerCase());
			const variants = base === smallWords ? [base] : [base, smallWords];
			const out = [];
			repos.forEach(repo => {
				const dir = `${ART_BASE}/${repo}@master/Named_Boxarts/`;
				variants.forEach(name => {
					ART_REGIONS.forEach(region => out.push(dir + encodeURIComponent(`${name} (${region})`) + ".png"));
					out.push(dir + encodeURIComponent(name) + ".png");
				});
			});
			return out;
		}

		// IGDB index, built daily by fetch_covers.py and committed to the site so
		// the API key never reaches the browser. It is the preferred source;
		// libretro-thumbnails stays as the fallback for anything it misses.
		// Entries are objects (cover, year, genres, developer, publisher); the
		// first builds stored a bare cover URL, so both shapes are read.
		// IGDB spells titles its own way: the sheets have "Jak And Daxter: the
		// Precursor Legacy" where the index has "Jak & Daxter: The Precursor
		// Legacy", and accents differ the same way ("Pokémon" / "Pokemon").
		// A bucket therefore gets a second index keyed by a folded title, and an
		// exact miss falls back to it instead of dropping to libretro.
		const coverFoldedCache = {};

		function foldTitle(value) {
			return String(value == null ? "" : value)
				.normalize('NFD')
				.replace(/[\u0300-\u036f]/g, '')      // accents
				.replace(/&/g, ' and ')
				.replace(/['\u2019`]/g, '')
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, ' ')
				.trim();
		}

		function foldedCoverBucket(key) {
			if (Object.prototype.hasOwnProperty.call(coverFoldedCache, key)) {
				return coverFoldedCache[key];
			}
			const bucket = coverIndex && coverIndex[key];
			let folded = null;
			if (bucket) {
				folded = {};
				Object.keys(bucket).forEach(function (title) {
					const norm = foldTitle(title);
					// First spelling wins, so a title never changes cover between
					// two entries that only differ in punctuation.
					if (norm && !folded[norm]) folded[norm] = bucket[title];
				});
			}
			coverFoldedCache[key] = folded;
			return folded;
		}

		function coverMetaFor(title) {
			if (!coverIndex || !currentPlatformSlug) return {};
			const key = (currentConfig && currentConfig.coverKey) || currentPlatformSlug;
			const bucket = coverIndex[key];
			let entry = bucket && bucket[title];
			if (!entry) {
				const folded = foldedCoverBucket(key);
				entry = folded && folded[foldTitle(title)];
			}
			if (!entry) return {};
			if (typeof entry === 'string') return { cover: entry };
			return entry;
		}

		function coverFor(title) {
			return coverMetaFor(title).cover || "";
		}

		// The search box should find a row by any of the names IGDB holds for it,
		// so a Japanese or fan-translated title finds the sheet's spelling. A light
		// fold only: foldTitle drops everything outside a-z0-9, which would erase a
		// Japanese title entirely, so this keeps the letters and just flattens case,
		// accents and spacing.
		function looseTitle(value) {
			return String(value == null ? "" : value)
				.normalize('NFD')
				.replace(/[\u0300-\u036f]/g, '')
				.toLowerCase()
				.replace(/\s+/g, ' ')
				.trim();
		}

		const coverAltCache = {};

		// Folded once per title and platform, since the filter runs on every key.
		function coverAltNamesFor(title) {
			if (!coverIndex || !currentPlatformSlug) return [];
			const key = ((currentConfig && currentConfig.coverKey) || currentPlatformSlug) + '\n' + title;
			if (Object.prototype.hasOwnProperty.call(coverAltCache, key)) {
				return coverAltCache[key];
			}
			const entry = coverMetaFor(title);
			const names = (entry && Array.isArray(entry.alt)) ? entry.alt : [];
			coverAltCache[key] = names.map(looseTitle).filter(Boolean);
			return coverAltCache[key];
		}

		// ── Which platform a game belongs to ─────────────────────────────
		// The covers index is the site's own IGDB snapshot, one bucket per
		// platform. It is already fetched for the art, so the report form can
		// ask it which platforms a title belongs to without another service,
		// another key or another request: a Nintendo game typed on the PS3 tab
		// is found in the Switch bucket and the form offers to switch before
		// it sends.
		const INDEX_PLATFORM_NAMES = {
			"3ds":             "Nintendo 3DS",
			"dreamcast":       "Dreamcast",
			"gamecube_wii":    "GameCube / Wii",
			"n64":             "Nintendo 64",
			"nds":             "Nintendo DS",
			"nintendo_3ds":    "Nintendo 3DS",
			"nintendo_switch": "Nintendo Switch",
			"playstation_3":   "PS3",
			"playstation_5":   "PS5",
			"ps1":             "PS1",
			"ps2":             "PS2",
			"ps3":             "PS3",
			"ps4":             "PS4",
			"ps5":             "PS5",
			"psp":             "PSP",
			"psvita":          "PS Vita",
			"saturn":          "Sega Saturn",
			"steamos":         "SteamOS",
			"wii_u":           "Wii U",
			"xbox":            "Xbox",
			"xbox_360":        "Xbox 360"
		};
		// The index spells a few platforms twice (the PC sheets and the Series X
		// sheets have their own slug for the same console), so each one folds to
		// a single name and a single switch target.
		const INDEX_PLATFORM_ALIASES = {
			"3ds": "nintendo_3ds",
			"ps3": "playstation_3",
			"ps5": "playstation_5"
		};

		function canonicalPlatformSlug(slug) {
			return INDEX_PLATFORM_ALIASES[slug] || slug;
		}

		function platformLabel(slug) {
			const key = canonicalPlatformSlug(slug);
			return INDEX_PLATFORM_NAMES[key] || INDEX_PLATFORM_NAMES[slug] || String(slug || "").toUpperCase();
		}

		// The tab this page can switch the form to for a platform, or "". The
		// PC-only slugs have no tab on this rig, so they are named but not
		// offered as a switch.
		function reportPlatformKey(slug) {
			const key = canonicalPlatformSlug(slug);
			if (platformRegistry[key]) return key;
			if (platformRegistry[slug]) return slug;
			return "";
		}

		let reportPlatformIndex = null;

		// One pass over the index, folded once: title (and its alternative
		// names) -> the platform slugs it appears on. Built on the first report
		// check rather than at load, so the table never waits for it.
		function platformIndexForTitles() {
			if (reportPlatformIndex || !coverIndex) return reportPlatformIndex;
			const index = {};
			const remember = function (name, slug) {
				[foldTitle(name), looseTitle(name)].forEach(function (key) {
					if (!key) return;
					if (!index[key]) index[key] = [];
					if (index[key].indexOf(slug) === -1) index[key].push(slug);
				});
			};
			Object.keys(coverIndex).forEach(function (slug) {
				const bucket = coverIndex[slug];
				if (!bucket || typeof bucket !== "object") return;
				Object.keys(bucket).forEach(function (title) {
					remember(title, slug);
					const entry = bucket[title];
					if (entry && Array.isArray(entry.alt)) {
						entry.alt.forEach(function (alt) { remember(alt, slug); });
					}
				});
			});
			reportPlatformIndex = index;
			return index;
		}

		// The platforms the index has for a title, this one left out, one entry
		// per console (the two 3DS buckets are one platform). A blank result
		// means the index has nothing to say, so the form leaves the report
		// alone. A non-blank one means the game is filed on other consoles and
		// not on this tab, so the report cannot be sent as typed.
		function reportPlatformsFor(title, excludeSlug) {
			const index = platformIndexForTitles();
			const found = [];
			if (!index) return found;
			[foldTitle(title), looseTitle(title)].forEach(function (key) {
				if (!key || !index[key]) return;
				index[key].forEach(function (slug) {
					const canonical = canonicalPlatformSlug(slug);
					if (excludeSlug && canonical === canonicalPlatformSlug(excludeSlug)) return;
					if (found.indexOf(canonical) === -1) found.push(canonical);
				});
			});
			return found;
		}

		function refreshCoverArt() {
			document.querySelectorAll('.compat-card').forEach(card => {
				const game = card.dataset.game || "";
				const cover = coverFor(game);
				if (!cover) return;

				// A platform with no libretro repo (Switch, PS5) renders without an
				// <img> at all, so create one rather than skipping the card.
				let img = card.querySelector('.card-art-img');
				if (!img) {
					const art = card.querySelector('.card-art');
					if (!art) return;
					img = document.createElement('img');
					img.className = 'card-art-img';
					img.alt = '';
					img.loading = 'lazy';
					img.decoding = 'async';
					art.appendChild(img);
				}
				if (img.getAttribute('src') === cover) {
					img.classList.remove('is-missing');
					return;
				}
				const fallbacks = (currentConfig && currentConfig.art)
					? artCandidates(game, currentConfig.art)
					: [];
				img.dataset.candidates = encodeURIComponent(JSON.stringify([cover].concat(fallbacks)));
				img.dataset.candidateIndex = '0';
				img.classList.remove('is-missing');
				img.onload = function () {
					if (this.parentNode) this.parentNode.classList.add('has-art');
				};
				img.src = cover;
			});
		}

		function monogram(title) {
			const words = (title || "").replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
			if (!words.length) return "?";
			const first  = words[0][0] || "";
			const second = words.length > 1 ? words[1][0] : (words[0][1] || "");
			return (first + second).toUpperCase();
		}

		function monoHue(title) {
			let h = 0;
			const s = title || "";
			for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
			return h;
		}

		// Covers are meant to fill the tile edge to edge, but one wider than the
		// tile would have its left and right edges sliced off by `cover`.
		// `error` on <img> does not bubble, so both handlers capture.
		document.addEventListener('error', function (e) {
			const img = e.target;
			if (!img || !img.classList || !img.classList.contains('card-art-img')) return;
			let list = [];
			try { list = JSON.parse(decodeURIComponent(img.dataset.candidates || "%5B%5D")); }
			catch (err) { list = []; }
			const next = parseInt(img.dataset.candidateIndex || "0", 10) + 1;
			if (next < list.length) {
				img.dataset.candidateIndex = String(next);
				img.src = list[next];
			} else {
				img.classList.add('is-missing');
				if (img.parentNode) img.parentNode.classList.remove('has-art');
			}
		}, true);

		function renderStatusChips(pool) {
			const holder = document.getElementById('status-filter-row');
			if (!holder) return;

			// One row per test, but the chips count games: a title tested on both
			// emulators contributes its best result only, matching the cards.
			const bestByTitle = new Map();
			pool.forEach(row => {
				const key = (row["Game"] || row["Game Title"] || "").trim().toLowerCase();
				if (!key || !statusOf(row)) return;
				const held = bestByTitle.get(key);
				if (!held || statusRank(row) < statusRank(held)) bestByTitle.set(key, row);
			});

			const counts = new Map();
			bestByTitle.forEach(row => {
				const s = statusOf(row);
				counts.set(s, (counts.get(s) || 0) + 1);
			});

			const statuses = [...counts.keys()].sort((a, b) => {
				const wa = STATUS_WEIGHTS[a.toLowerCase()] || 50;
				const wb = STATUS_WEIGHTS[b.toLowerCase()] || 50;
				return wa - wb || counts.get(b) - counts.get(a);
			});

			if (currentStatusFilter !== 'All' && !counts.has(currentStatusFilter)) {
				currentStatusFilter = 'All';
			}

			const chip = (label, value, total, dotClass) =>
				`<button class="status-chip${currentStatusFilter === value ? ' active' : ''}" data-status="${value}">` +
				(dotClass ? `<span class="status-dot ${dotClass}"></span>` : '') +
				`${label}<span>${total}</span></button>`;

			holder.innerHTML = chip('All', 'All', bestByTitle.size, '') +
				statuses.map(s => chip(s, s, counts.get(s), 'status-dot-' + statusSlug(s))).join('');
		}

		// The 7950X sheet, which is the Custom PC Build table.
		const PLATFORMS_7950X = {
			"3ds": {
				name: "NINTENDO 3DS",
				type: "standard",
				emulators: ["All", "Azahar", "Azahar (RetroArch)"],
				emulatorKeywordsMap: {
					"All":               ["azahar", "3ds"],
					"Azahar":            ["azahar", "3ds"],
					"Azahar (RetroArch)":["azahar retroarch", "azahar ra"]
				},
				excludeKeywordsMap: {
					"All":               [],
					"Azahar":            ["retroarch", "ra"],
					"Azahar (RetroArch)":[]
				},
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				configMap: {
					"All": "none",
					"Azahar": "4x Native Resolution",
					"Azahar (RetroArch)": "Hardware Shaders = Off, 4x Native Resolution"
				},
			},
			"gamecube_wii": {
				name: "GAMECUBE / WII",
				type: "standard",
				emulatorKeywords: ["dolphin", "gamecube", "wii"],
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				config: "4x Native Resolution",
			},
			"nintendo_switch": {
				name: "NINTENDO SWITCH",
				type: "standard",
				emulators: ["All", "Eden", "Ryujinx"],
				emulatorKeywordsMap: {
					"All":            ["eden", "ryujinx", "switch", "citron"],
					"Eden":			  ["eden"],
					"Ryujinx":        ["ryujinx", "switch"]
				},
				excludeKeywordsMap: {
					"All":            [],
					"Eden":			  [],
					"Ryujinx":        []
				},
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				configMap: {
					"All": "none",
					"Eden": "Resolution = 2x, Anti-Aliasing Method = SMAA, Anisotropic Filtering = 16x, Enable asynchronous presentation = On, Extended Dynamic State = Disabled, Vertex Input Dynamic State = Off",
					"Ryujinx": "2x Native Resolution, Audio Backend = OpenAL"
				},				
			},
			"ps2": {
				name: "PS2",
				type: "standard",
				emulatorKeywords: ["pcsx2", "ps2"],
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				config: "EE Cycle Rate = 180%, 4x Native Resolution",
			},
			"ps3": {
				name: "PS3",
				type: "standard",
				emulatorKeywords: ["rpcs3", "ps3"],
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				config: "Enable SPU Loop Detection = On, ZCULL Accuracy = Approximate, Multithreaded RSX = On, RSX FIFO Accuracy = Atomic",
			},
			"ps4": {
				name: "PS4",
				type: "ps4",
				emulatorKeywords: ["shadps4", "ps4"],
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				config: "none",
			},
			"ps5": {
				name: "PS5",
				type: "standard",
				emulators: ["All", "KytyPS5", "SharpEmu"],
				emulatorKeywordsMap: {
					"All":            ["kytyps5", "sharpemu", "ps5"],
					"KytyPS5":		  ["kytyps5"],
					"SharpEmu":        ["sharpemu"]
				},
				excludeKeywordsMap: {
					"All":            [],
					"KytyPS5":		  [],
					"SharpEmu":       []
				},
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				config: "none",
			},
			"psvita": {
				name: "PS VITA",
				type: "standard",
				emulatorKeywords: ["vita3k", "psvita"],
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				config: "2x Native Resolution",
			},
			"steamos": {
				name: "SteamOS",
				type: "steamos",
				emulatorKeywords: ["native"],
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				config: "none",
			},
			"wii_u": {
				name: "WII U",
				type: "standard",
				emulatorKeywords: ["cemu", "wiiu"],
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				config: "none",
			},
			"xbox": {
				name: "XBOX",
				type: "standard",
				// The Xbox sheet carries an Emulator column like the Switch one, so the
				// tab gets the same sub-filter chips and per-emulator config badge.
				emulators: ["All", "Xemu", "xbased"],
				emulatorKeywordsMap: {
					"All":            ["xemu", "xbased", "xbox"],
					"Xemu":           ["xemu", "xbox"],
					// xbased uploads follow the same "<Emulator> Performance"
				// convention; the hyphenated spelling is matched too.
					"xbased":         ["xbased", "x-based", "xbox"]
				},
				// The sheet records the Xemu build each test ran on, so the card
				// carries it as a second pill beside the emulator one, and the sort
				// menu gets Build Version entries, as the GTR6 tab does.
				versionPill: true,
				excludeKeywordsMap: {
					"All":            [],
					"Xemu":           ["xbased"],
					"xbased":         ["xemu"]
				},
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				configMap: {
					"All": "none",
					"Xemu": "Backend = Vulkan, 3x Native Resolution",
					"xbased": "Internal Resolution = 4x, Anti-Aliasing (FXAA) = On, Anisotropic Filtering = 16x, Upscaling = AMD FSR 1, 480p (progressive) = On"
				},
			},
			"xbox_360": {
				name: "XBOX 360",
				type: "standard",
				emulatorKeywords: ["xenia", "xbox 360", "x360"],
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				config: "none",
			}
		};

		// ── Rigs ─────────────────────────────────────────────────────────
		// One page per machine, all sharing this script. Each page says which
		// rig it is with data-rig, and reads its own platform map from it. A
		// slug is only unique inside a rig (both machines test PS2), so nothing
		// here is keyed by slug alone. The 7950X table is the Custom PC Build page;
		// the other two sit under it.
				// host + gid -> the published CSV. Both come from
		// _data/compat_tables.json, so no sheet or tab id lives in this file.
		function sheetUrl(host, gid) {
			return host + "?gid=" + gid + "&single=true&output=csv";
		}

		// The Switch sheet records one row per emulator, so its settings are per
		// emulator: Citron's are the ones that were tuned, Ryujinx carries none.
		const CITRON_CONFIG = "Accuracy = Unsafe, Accuracy Level = High, Enable asynchronous presentation = On";

		const PLATFORMS_BEELINK_GTR6 = {
			"3ds": {
				name: "NINTENDO 3DS",
				type: "standard",
				emulatorKeywords: ["azahar", "3ds"],
				config: "Internal Resolution = 3x Native",
			},
			"gamecube_wii": {
				name: "GAMECUBE / WII",
				type: "standard",
				emulatorKeywords: ["dolphin", "gamecube", "wii"],
				config: "Internal Resolution = 2x Native",
			},
			"linux": {
				name: "BAZZITE",
				type: "steamos",
				emulatorKeywords: ["native"],
				config: "none",
				// Native Linux games have no libretro box art, and the IGDB index is
				// built per sheet bucket. Bazzite is the same SteamOS library, so it
				// borrows the SteamOS covers.
				coverKey: "steamos",
			},
			"nintendo_switch": {
				name: "NINTENDO SWITCH",
				type: "standard",
				emulators: ["All", "Citron", "Ryujinx"],
				configMap: {
					"All": CITRON_CONFIG,
					"Citron": CITRON_CONFIG,
					"Ryujinx": "none"
				},
			},
			"ps2": {
				name: "PS2",
				type: "standard",
				emulatorKeywords: ["pcsx2", "ps2"],
				config: "EE Cycle Rate = 180%, Internal Resolution = 2x Native",
			},
			"ps3": {
				name: "PS3",
				type: "standard",
				emulatorKeywords: ["rpcs3", "ps3"],
				config: "ZCULL Accuracy = Approximate, RSX FIFO Accuracy = Atomic",
			},
			"ps4": {
				name: "PS4",
				type: "ps4",
				emulatorKeywords: ["shadps4", "ps4"],
				config: "none",
			},
			"psvita": {
				name: "PS VITA",
				type: "standard",
				emulatorKeywords: ["vita3k", "psvita"],
				config: "Internal Resolution = 1.5x Native",
			},
			"wii_u": {
				name: "WII U",
				type: "standard",
				emulatorKeywords: ["cemu", "wiiu"],
				config: "none",
			},
			"xbox": {
				name: "XBOX",
				type: "standard",
				emulatorKeywords: ["xemu", "xbox"],
				config: "Backend = Vulkan, Internal Resolution = 2x Native",
				// The tab now records the Xemu build each test ran on, the way the
				// Bazzite tab records the Proton version. The build is the useful
				// fact here (the tab is Xemu only), so it takes the card's pill and
				// a sort option of its own.
				versionPill: true
			},
			"xbox_360": {
				name: "XBOX 360",
				type: "standard",
				emulatorKeywords: ["xenia", "xbox 360", "x360"],
				config: "none",
			}
		};

				// The six hub tabs sit in _data/compat_tables.json with the rest, so
		// their gids are not repeated here.

		const PLATFORMS_SERIES_X = {
			"dreamcast": {
				name: "DREAMCAST",
				type: "ps4",
				emulatorKeywords: ["flycast", "dreamcast"],
				config: "Internal Resolution = 1920x1440, Cable Type = VGA, Broadcast Standard = Default, Per-Game VMUs = All VMUs",
			},
			"gamecube_wii": {
				name: "GAMECUBE / WII",
				type: "ps4",
				// Standalone Dolphin and RetroArch's Dolphin core both test
				// these platforms, so the tab carries both builds as an
				// emulator sub-filter with their own settings, rather than
				// splitting one platform across two tabs.
				emulators: ["All", "Dolphin", "Dolphin (RetroArch)"],
				emulatorKeywordsMap: {
					"All":                ["dolphin", "gamecube", "wii"],
					"Dolphin":            ["dolphin", "gamecube", "wii"],
					"Dolphin (RetroArch)": ["dolphin", "gamecube", "wii", "retroarch"],
				},
				excludeKeywordsMap: {
					"All":                [],
					"Dolphin":            [],
					"Dolphin (RetroArch)": [],
				},
				configMap: {
					"All":                "none",
					"Dolphin":            "Internal Resolution = 3x Native (For 1080p), Shader Compilation = Skip Drawing",
					"Dolphin (RetroArch)": "Texture Cache Accuracy = Safe, CPU Clock Rate = 90%, Emulation Speed = 100%",
				},
			},
			"n64": {
				name: "NINTENDO 64",
				type: "standard",
				emulatorKeywords: ["mupen64plus", "n64"],
				config: "4:3 Resolution = 1440x1080",
			},
			"nds": {
				name: "NINTENDO DS",
				type: "ps4",
				emulatorKeywords: ["melonds", "nds"],
				config: "Screen Layout = Left/Right, Threaded Software Renderer = On, Touch Mode = Joystick",
			},
			"ps1": {
				name: "PS1",
				type: "ps4",
				emulatorKeywords: ["swanstation", "ps1"],
				config: "none",
			},
			"ps2": {
				name: "PS2",
				type: "ps4",
				// XBSX2 and RetroArch's LRPS2 core are the same platform,
				// one row per test, with a config each.
				emulators: ["All", "XBSX2", "LRPS2"],
				emulatorKeywordsMap: {
					"All":   ["xbsx2", "ps2"],
					"XBSX2": ["xbsx2", "ps2"],
					"LRPS2": ["lrps2", "ps2", "retroarch"],
				},
				excludeKeywordsMap: {
					"All":   [],
					"XBSX2": [],
					"LRPS2": [],
				},
				configMap: {
					"All":   "none",
					"XBSX2": "Internal Resolution = 3x (1080p)",
					"LRPS2": "Speed Hacks Preset = Balanced, GPU Palette Conversion = On, Fast Texture Invalidation = On",
				},
			},
			"psp": {
				name: "PSP",
				type: "ps4",
				emulatorKeywords: ["ppsspp", "psp"],
				config: "Internal Resolution = 1920x1088",
			},
			"saturn": {
				name: "SEGA SATURN",
				type: "ps4",
				emulatorKeywords: ["beetle saturn", "saturn"],
				config: "none",
			},
			"xbox_360": {
				name: "XBOX 360",
				type: "ps4",
				emulatorKeywords: ["xenia", "xbox 360", "x360"],
				config: "none",
			},
			// The six below arrived with the hub import.
			"nintendo_switch": {
				name: "NINTENDO SWITCH",
				type: "ps4",
				emulatorKeywords: ["eden", "switch"],
				config: "none",
			},
			"nintendo_3ds": {
				name: "NINTENDO 3DS",
				type: "ps4",
				emulatorKeywords: ["azahar", "3ds"],
				config: "none",
			},
			"playstation_3": {
				name: "PS3",
				type: "ps4",
				emulatorKeywords: ["rpcs3", "ps3"],
				config: "none",
			},
			"playstation_5": {
				name: "PS5",
				type: "ps4",
				emulatorKeywords: ["kyty", "ps5"],
				config: "none",
			},
			"wii_u": {
				name: "WII U",
				type: "ps4",
				emulatorKeywords: ["cemu", "wiiu"],
				config: "none",
			},
			"xbox": {
				name: "XBOX",
				type: "ps4",
				emulatorKeywords: ["xemu", "xbox"],
				config: "none",
			}
		};

		
		const RIGS = {
			"7950x": {
				label: "Custom PC Build",
				specs: "Ryzen 9 7950X | Radeon RX 7800 XT | SteamOS",
				reports: false,
				// The rig named in the upload's title, e.g.
				// "... [Ryzen 9 7950X | RX 7800XT]", "... [Beelink GTR6]",
				// "... [Series X]". A card only links a test of its own machine.
				videoTags: ["7950x"],
				nativeTags: ["steamos"],
				platforms: PLATFORMS_7950X
			},
			"beelink-gtr6": {
				label: "Beelink GTR6",
				specs: "Ryzen 9 6900HX | Radeon 680M | Bazzite",
				reports: false,
				videoTags: ["beelink gtr6", "beelink"],
				nativeTags: ["bazzite"],
				platforms: PLATFORMS_BEELINK_GTR6
			},
			"series-x-s": {
				label: "Xbox Series X/S",
				// No specs line: a console page has no build to list, and the
				// badge would only repeat the page title.
				specs: "",
				reports: true,
				consoles: ["Xbox Series X", "Xbox Series S"],
				videoTags: ["series x"],
				nativeTags: ["series x"],
				platforms: PLATFORMS_SERIES_X
			}
		};

		const rigKey = (function () {
			const host = document.querySelector('[data-rig]');
			const value = host ? (host.getAttribute('data-rig') || '') : '';
			return RIGS[value] ? value : '7950x';
		})();
		const rig = RIGS[rigKey];
		const platformRegistry = rig.platforms;

		// ── Sheet + gid registry ─────────────────────────────────────────
		// The tabs, their gids and each rig's published sheet live in
		// _data/compat_tables.json, which Jekyll inlines as window.__compatTables.
		// fetch_sheets.py reads that same file to build the snapshots, so a tab
		// is in both or in neither: there is no second list to forget, and the
		// page cannot end up quietly fetching a live CSV for a gid only one side
		// knows about.
		(function applyTableSources() {
			const tables = (window.__compatTables && window.__compatTables.platforms) || {};
			const hosts  = (window.__compatTables && window.__compatTables.hosts) || {};
			if (!Object.keys(tables).length) {
				console.error('[compat] _data/compat_tables.json did not reach the page, so there are no tabs to build.');
				return;
			}
			Object.keys(RIGS).forEach(function (key) {
				const platforms = RIGS[key].platforms;
				const listed    = tables[key] || {};
				const host      = hosts[key] || '';
				Object.keys(platforms).forEach(function (slug) {
					const entry = listed[slug];
					if (!entry || !entry.gid || !host) {
						console.warn('[compat] ' + key + '/' + slug + ' has no gid in _data/compat_tables.json; hiding the tab rather than fetching the wrong one.');
						delete platforms[slug];
						return;
					}
					platforms[slug].url = sheetUrl(host, entry.gid);
					if (entry.name) platforms[slug].name = entry.name;
				});
				// A tab listed in the file with no settings of its own still
				// shows, as the plain table a new platform gets.
				Object.keys(listed).forEach(function (slug) {
					const entry = listed[slug];
					if (platforms[slug] || !entry || !entry.gid || !host) return;
					platforms[slug] = {
						name: entry.name || slug.toUpperCase(),
						type: 'standard',
						emulatorKeywords: [],
						config: 'none',
						url: sheetUrl(host, entry.gid)
					};
				});
			});
		})();

		// Each rig falls back to its own machine specs, so a platform entry only
		// carries specs when it differs from the machine it was tested on.
		Object.keys(RIGS).forEach(function (key) {
			const platforms = RIGS[key].platforms;
			Object.keys(platforms).forEach(function (slug) {
				const config = platforms[slug];
				config.art = PLATFORM_ART[slug] || [];
				if (!config.specs) config.specs = RIGS[key].specs;
			});
		});

		Object.keys(PLATFORM_ART).forEach(key => {
			if (platformRegistry[key]) platformRegistry[key].art = PLATFORM_ART[key];
		});

		sortedPlatformKeys = Object.keys(platformRegistry).sort((a, b) =>
			platformRegistry[a].name.localeCompare(platformRegistry[b].name)
		);

		// ── Tabs + mobile select ─────────────────────────────────────────
		function renderTabs() {
			const tabsContainer   = $('.excel-tabs');
			const selectContainer = $('#mobile-platform-select');
			tabsContainer.empty();
			selectContainer.empty();
			sortedPlatformKeys.forEach(key => {
				tabsContainer.append(`<li class="excel-tab-btn" data-target="${key}">${platformRegistry[key].name}</li>`);
				selectContainer.append(`<option value="${key}">${platformRegistry[key].name}</option>`);
			});
		}

		function selectPlatform(slug, updateHistory) {
			if (!platformRegistry[slug]) return;
			currentPlatformSlug = slug;
			$('.excel-tab-btn').removeClass('active');
			$(`.excel-tab-btn[data-target="${slug}"]`).addClass('active');
			$('#mobile-platform-select').val(slug);
			if (updateHistory) history.pushState(null, null, `#${slug}`);
			fetchAndBuildWorkspace(slug);
		}

		// ── Sheet snapshot ───────────────────────────────────────────────
		// fetch_sheets.py copies every published tab the site needs into one
		// file, so a visit reads local JSON instead of a Google CSV per platform.
		// Until it arrives, or when a platform is missing from it, that tab falls
		// back to its live CSV.
		const SHEET_SNAPSHOT_URL = '/assets/data/compat_sheets_' + rigKey + '.json';
		let sheetSnapshot       = null;
		let sheetSnapshotDone   = false;
		let sheetSnapshotWaiters = [];

		(function loadSheetSnapshot() {
			// no-cache revalidates rather than skips the cache: the browser asks
			// whether the file changed, so the newest snapshot is picked up on the
			// next visit without a hard refresh, and an unchanged one costs a 304.
			fetch(SHEET_SNAPSHOT_URL, { cache: 'no-cache' })
				.then(response => (response.ok ? response.json() : null))
				.then(data => {
					if (!data || !data.platforms) return;
					sheetSnapshot = data.platforms;
					// The tested counter runs on the same page and would otherwise
					// download this file a second time.
					window.__compatSheets = sheetSnapshot;
					try {
						document.dispatchEvent(new CustomEvent('compat-sheets-ready', { detail: sheetSnapshot }));
					} catch (e) {}
				})
				.catch(() => {})
				.then(() => {
					sheetSnapshotDone = true;
					const waiters = sheetSnapshotWaiters;
					sheetSnapshotWaiters = [];
					waiters.forEach(fn => fn());
				});
		})();

		// Rows as the CSV parser produced them: one object per row, keyed by the
		// tab's own header names, which is what every reader below expects.
		function snapshotRows(slug) {
			const table = sheetSnapshot && sheetSnapshot[slug];
			if (!table || !table.rows || !table.rows.length) return null;
			const columns = table.columns || [];
			return table.rows.map(cells => {
				const row = {};
				columns.forEach((key, index) => {
					row[key] = cells[index] === undefined ? '' : cells[index];
				});
				return row;
			});
		}

		function withPlatformRows(slug, done, failed) {
			const ready = () => {
				const rows = snapshotRows(slug);
				if (rows) { done(rows); return; }
				const config = platformRegistry[slug];
				if (!config || !config.url) { done([]); return; }
				Papa.parse(config.url, {
					download: true,
					header: true,
					skipEmptyLines: true,
					complete: results => done(results.data || []),
					error: () => { if (failed) failed(); }
				});
			};
			if (sheetSnapshotDone) ready();
			else sheetSnapshotWaiters.push(ready);
		}

		// ── Fetch + build ────────────────────────────────────────────────
		function fetchAndBuildWorkspace(slug) {
			const config    = platformRegistry[slug];
			const container = $('#table-workspace-wrapper');
			container.html('<div class="table-loader">Fetching data...</div>');
			currentEmulator = 'All';
			currentStatusFilter = 'All';

			withPlatformRows(slug, function (rows) {
					currentData       = rows.filter(row =>
						(row["Game"] || row["Game Title"] || "") ||
						(row["Status"] || row["Emulation Status"] || "")
					);
					currentConfig     = config;
					rememberPlatformStatuses(slug, currentData);
					currentSearchTerm = '';
					currentSort       = { col: 0, dir: 'asc' };
					currentPage       = 1;

					let sortOptionsHTML = '';
					if (config.type === 'ps4') {
						sortOptionsHTML = `
							<option value="0:asc">Game Title (A–Z)</option>
							<option value="0:desc">Game Title (Z–A)</option>
							<option value="1:asc">Status (Gameplay First)</option>
							<option value="1:desc">Status (Doesn't Boot First)</option>
							<option value="2:desc">Build Version (Newest First)</option>
							<option value="2:asc">Build Version (Oldest First)</option>
						`;
					} else if (config.type === 'steamos') {
						sortOptionsHTML = `
							<option value="0:asc">Game Title (A–Z)</option>
							<option value="0:desc">Game Title (Z–A)</option>
							<option value="1:asc">Status (Playable First)</option>
							<option value="1:desc">Status (Not Playable First)</option>
							<option value="2:desc">Proton Version (Newest First)</option>
							<option value="2:asc">Proton Version (Oldest First)</option>
						`;
					} else if (config.versionPill) {
						sortOptionsHTML = `
							<option value="0:asc">Game Title (A–Z)</option>
							<option value="0:desc">Game Title (Z–A)</option>
							<option value="1:asc">Status (Playable First)</option>
							<option value="1:desc">Status (Not Playable First)</option>
							<option value="2:desc">Build Version (Newest First)</option>
							<option value="2:asc">Build Version (Oldest First)</option>
						`;
					} else {
						sortOptionsHTML = `
							<option value="0:asc">Game Title (A–Z)</option>
							<option value="0:desc">Game Title (Z–A)</option>
							<option value="1:asc">Status (Playable First)</option>
							<option value="1:desc">Status (Not Playable First)</option>
						`;
					}

					// Build emulator sub-filter chips if this platform has multiple emulators
					const emulatorFilterHTML = config.emulators ? `
						<div class="emulator-filter-row" id="emulator-filter-row">
							${config.emulators.map(emu => `
								<button class="emulator-chip ${emu === 'All' ? 'active' : ''}" data-emulator="${emu}">${emu}</button>
							`).join('')}
						</div>
					` : '';

					const html = `
						<div class="dt-meta-badges">
							${
								// The console page has nothing to list, so it gets no
								// Specs badge at all.
								config.specs
									? `<div class="meta-badge"><strong>Specs:</strong> ${config.specs}</div>`
									: ""
							}
						
							${
								(() => {
									const cfg = config.configMap
										? config.configMap[currentEmulator]
										: config.config;
						
									return (cfg && cfg.toLowerCase() !== "none")
										? `<div class="meta-badge" id="config-badge"><strong>Config:</strong> ${cfg}</div>`
										: "";
								})()
							}
						</div>
						${emulatorFilterHTML}
						<div class="data-header-row">
							<input type="text" id="custom-table-search" placeholder="Search titles..." class="compat-search-input">
							<button type="button" id="compat-copy-link" class="compat-copy-link" aria-label="Copy a link to this platform tab">
								<span class="compat-copy-link-text">Copy link</span>
							</button>
							<select id="compat-sort-select" class="compat-mobile-sort">
								<option value="">Sort by...</option>
								${sortOptionsHTML}
							</select>
							<button type="button" id="compat-view-toggle" class="compat-view-toggle">List view</button>
						</div>
						<div class="status-filter-row" id="status-filter-row"></div>
						<div class="compat-card-grid" id="compat-card-grid"></div>
					`;

					container.html(html);
					// The badges belong on the toolbar row beside the support button,
					// not above the search field. The workspace is replaced on every
					// platform switch, so the row's copy is swapped here rather than
					// being rebuilt by the caller.
					$('#compat-meta-badges').empty().append(container.find('.dt-meta-badges'));
					renderFilteredCards();

					// Emulator chip click handler
					$(document).off('click', '.emulator-chip').on('click', '.emulator-chip', function () {
						$('.emulator-chip').removeClass('active');
						$(this).addClass('active');
						currentEmulator = $(this).data('emulator');
						currentPage = 1;
						if (currentConfig.configMap) {
							const cfg = currentConfig.configMap[currentEmulator];
						
							if (cfg && cfg.toLowerCase() !== "none") {
								if ($("#config-badge").length) {
									$("#config-badge").html(`<strong>Config:</strong> ${cfg}`);
								} else {
									$(".dt-meta-badges").append(
										`<div class="meta-badge" id="config-badge"><strong>Config:</strong> ${cfg}</div>`
									);
								}
							} else {
								$("#config-badge").remove();
							}
						}
						renderFilteredCards();
					});

					$('#custom-table-search').on('keyup', function () {
						currentSearchTerm = this.value;
						currentPage = 1;
						renderFilteredCards();
					});

					// Copies the open platform as a link. The tab lives in the address
					// hash, which handleRouting reads on load, so the copied link opens
					// straight to this tab.
					$('#compat-copy-link').on('click', function () {
						const btn  = this;
						const text = btn.querySelector('.compat-copy-link-text');
						const slug = currentPlatformSlug || window.location.hash.replace('#', '');
						const url  = window.location.origin + window.location.pathname +
							window.location.search + (slug ? '#' + slug : '');

						function copied() {
							btn.classList.add('is-copied');
							text.textContent = 'Copied';
							window.clearTimeout(btn._copyTimer);
							btn._copyTimer = window.setTimeout(function () {
								btn.classList.remove('is-copied');
								text.textContent = 'Copy link';
							}, 2000);
						}

						// Fallback for a browser that blocks the clipboard API, for example
						// an insecure origin or a denied permission.
						function legacyCopy() {
							const field = document.createElement('textarea');
							field.value = url;
							field.setAttribute('readonly', '');
							field.style.position = 'fixed';
							field.style.opacity = '0';
							document.body.appendChild(field);
							field.select();
							try { document.execCommand('copy'); } catch (e) {}
							document.body.removeChild(field);
							copied();
						}

						if (navigator.clipboard && navigator.clipboard.writeText) {
							navigator.clipboard.writeText(url).then(copied, legacyCopy);
						} else {
							legacyCopy();
						}
					});

					$(document).off('click', '.status-chip').on('click', '.status-chip', function () {
						currentStatusFilter = $(this).data('status');
						currentPage = 1;
						renderFilteredCards();
					});

					$(document).off('click', '#compat-view-toggle').on('click', '#compat-view-toggle', function () {
						currentView = currentView === 'list' ? 'grid' : 'list';
						$(this).toggleClass('active', currentView === 'list')
							.text(currentView === 'list' ? 'Grid view' : 'List view');
						currentPage = 1;
						renderFilteredCards();
					});

					$('#table-workspace-wrapper').off('change', '#compat-sort-select').on('change', '#compat-sort-select', function () {
						const val = $(this).val();
						if (!val) return;
						const [col, dir] = val.split(':');
						currentSort = { col: parseInt(col), dir };
						currentPage = 1;
						renderFilteredCards();
					});
			}, function () {
				container.html('<div class="table-loader" style="color:#c62828;">Failed to connect to backend sheets. Please refresh or try again later.</div>');
			});
		}

		// ── Helper: Version / Build Numeric Parser Engine ────────────────
		function parseVersionString(str) {
			if (!str) return { isNumeric: false, array: [] };
			
			// Clean string to check if it's explicitly an empty marker
			const cleanStr = str.trim().toLowerCase();
			if (cleanStr === 'n/a' || cleanStr === 'none' || cleanStr === '—') {
				return { isNumeric: false, array: [] };
			}
		
			const matches = str.match(/\d+/g);
			if (!matches) {
				// It's a text entry like "Proton Experimental"
				return { isNumeric: false, array: [], raw: cleanStr };
			}
			
			return { isNumeric: true, array: matches.map(Number) };
		}
		
		// ── Helper: Deep Numeric Array Sorting Rule ──────────────────────
		function compareVersionArrays(aRes, bRes, dir) {
			// Rule 1: Handle non-numeric items (N/A, Experimental) so they always drop to the bottom
			if (!aRes.isNumeric && !bRes.isNumeric) {
				// If both are text, sort them alphabetically relative to each other
				return (aRes.raw || '').localeCompare(bRes.raw || '');
			}
			if (!aRes.isNumeric) return 1; // Push A to the bottom
			if (!bRes.isNumeric) return -1; // Push B to the bottom
		
			// Rule 2: Standard deep numeric sequence evaluation for actual versions
			const maxLength = Math.max(aRes.array.length, bRes.array.length);
			for (let i = 0; i < maxLength; i++) {
				const numA = aRes.array[i] || 0;
				const numB = bRes.array[i] || 0;
				if (numA !== numB) {
					return dir === 'asc' ? numA - numB : numB - numA;
				}
			}
			return 0;
		}

		// ── Render cards (called on load, search, sort) ──────────────────
		function renderFilteredCards() {
			// Cards pick their art while they are built, so drawing them before the
			// cover index has had its chance would show libretro art and then swap
			// it. They wait instead, and the loader stays up until the deadline or
			// the fetch, whichever comes first.
			if (!coverIndexSettled) {
				// Search, sort and pagination can ask for a render more than once
				// inside that window; one redraw covers all of them.
				if (!coverRenderPending) {
					coverRenderPending = true;
					whenCoverIndexSettled(function () {
						coverRenderPending = false;
						renderFilteredCards();
					});
				}
				return;
			}
			const config = currentConfig;
			// Community rows are re-merged on every render, so a platform switch or
			// a report arriving late cannot duplicate them.
			const sheetRows = currentData.filter(function (row) { return !row.__community; });
			currentData     = sheetRows.concat(communityRowsFor(currentPlatformSlug));
			let data        = currentData;

			// Filter by emulator sub-selection (only when not "All")
			if (currentConfig.emulators && currentEmulator !== 'All') {
				data = data.filter(row => {
					const emu = (row["Emulator"] || "").trim();
					return emu === currentEmulator;
				});
			}

			// Status chips are counted before the free-text search so their
			// numbers hold still while typing. Only the sheets' own rows count: a
			// reviewed report must not inflate an official tally.
			renderStatusChips(data.filter(row => !row.__community));

			// Filter by search term
			if (currentSearchTerm) {
				const term  = currentSearchTerm.toLowerCase();
				const loose = looseTitle(currentSearchTerm);
				data = data.filter(row => {
					const game    = (row["Game"] || row["Game Title"] || "").toLowerCase();
					const status  = (row["Status"] || row["Emulation Status"] || "").toLowerCase();
					const notes   = (row["Notes"] || row["Additional Notes"] || "").toLowerCase();
					const version = (row["Proton Version"] || row["Build"] || "").toLowerCase();
					if (game.includes(term) || status.includes(term) ||
					    notes.includes(term) || version.includes(term)) {
						return true;
					}
					// A Japanese or fan-translated title names no row by itself: the
					// sheet keeps the English spelling, so the row is reached through
					// the alternative names stored beside its IGDB entry.
					return !!loose && coverAltNamesFor(row["Game"] || row["Game Title"] || "")
						.some(name => name.includes(loose));
				});
			}

			// Filter by the selected status chip. Only a game whose own sheet row
			// carries that status gets through, and that row is what the card
			// shows, so a reviewed report can never decide a card's result here.
			if (currentStatusFilter !== 'All') {
				const keep = new Set();
				data.forEach(row => {
					if (row.__community) return;
					if (statusOf(row) === currentStatusFilter) keep.add(gameKeyOf(row));
				});
				data = data.filter(row => keep.has(gameKeyOf(row)));
			}

			// Unified Emulation Tier Weight Map: lower weights bubble to the top
			// on ascending sorts (shared with the status chips above).

			// Process Sort routine array
			data = [...data].sort((a, b) => {
				if (currentSort.col === 0) {
					// Alphabetical Rule for Title strings
					const aVal = (a["Game"] || a["Game Title"] || "").toLowerCase();
					const bVal = (b["Game"] || b["Game Title"] || "").toLowerCase();
					return currentSort.dir === 'asc' ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
				} 
				
				if (currentSort.col === 1) {
					// Custom Tier Mapping Evaluator Rules
					const aStatus = (a["Status"] || a["Emulation Status"] || "").toLowerCase().trim();
					const bStatus = (b["Status"] || b["Emulation Status"] || "").toLowerCase().trim();
					
					const weightMap = STATUS_WEIGHTS;
					
					const aWeight = weightMap[aStatus] || 99;
					const bWeight = weightMap[bStatus] || 99;
					
					if (aWeight !== bWeight) {
						return currentSort.dir === 'asc' ? aWeight - bWeight : bWeight - aWeight;
					}
					// Secondary Fallback: Sort alphabetically by title if statuses match
					return (a["Game"] || a["Game Title"] || "").toLowerCase().localeCompare((b["Game"] || b["Game Title"] || "").toLowerCase());
				} 
				
				if (currentSort.col === 2) {
					// Intelligent Version Array Processing
					const aVerStr = (a["Proton Version"] || a["Build"] || "");
					const bVerStr = (b["Proton Version"] || b["Build"] || "");
					
					const aRes = parseVersionString(aVerStr);
					const bRes = parseVersionString(bVerStr);
					
					// Pass direction down to ensure versions flip correctly, but text rules stay at the bottom
					const comparison = compareVersionArrays(aRes, bRes, currentSort.dir);
					if (comparison !== 0) {
						return comparison;
					}
					// Secondary Fallback: Sort alphabetically by title if version numbers match
					return (a["Game"] || a["Game Title"] || "").toLowerCase().localeCompare((b["Game"] || b["Game Title"] || "").toLowerCase());
				}
				return 0;
			});

			const grid = document.getElementById('compat-card-grid');
			if (!grid) return;

			if (data.length === 0) {
				grid.innerHTML = '<div class="table-loader">No results found.</div>';
				document.getElementById('compat-pagination')?.remove();
				return;
			}

			// The sheets carry one row per test, so a title tried on both Xemu and
			// xbased used to arrive as two cards. Fold those rows into one card:
			// it shows the best result plus a test count, and the drawer lists
			// every test with its own settings, notes and video.
			const groups = [];
			const groupIndex = new Map();
			data.forEach(row => {
				const title = (row["Game"] || row["Game Title"] || "").trim();
				const key   = title.toLowerCase();
				let group   = groupIndex.get(key);
				if (!group) {
					group = { title: title, rows: [] };
					groupIndex.set(key, group);
					groups.push(group);
				}
				group.rows.push(row);
			});
			groups.forEach(group => {
				group.rows.sort((a, b) => statusRank(a) - statusRank(b));
				group.best = group.rows.filter(r => !r.__community)[0] || group.rows[0];
			});
			// The rows were already sorted, but folding keeps a title wherever its
			// first row landed; re-sort by status so the order matches the card.
			if (currentSort.col === 1) {
				groups.sort((a, b) => currentSort.dir === 'asc'
					? statusRank(a.best) - statusRank(b.best)
					: statusRank(b.best) - statusRank(a.best));
			}
			currentGroups = groups;

			// Pagination slice
			const pageSize   = getPageSize();
			const totalPages = Math.ceil(groups.length / pageSize);
			if (currentPage > totalPages) currentPage = totalPages;
			const offset   = (currentPage - 1) * pageSize;
			const pageData = groups.slice(offset, offset + pageSize);

			grid.classList.toggle('is-list', currentView === 'list');

			grid.innerHTML = pageData.map((group, index) => {
				const game     = group.title;
				const row      = group.best;
				// Every emulator this title has been tried on, sheet rows and reports
				// alike, so a second emulator that only arrived as a report still
				// folds into the same card and counts in the pill.
				const emulators = emulatorsInRows(group.rows, config);
				// The pill says which emulator the card was tested on, or how many
				// it was tried on. A SteamOS/Bazzite test is the game on the PC
				// itself, so its pill names the Proton build from the sheet: that
				// version is the useful fact there, and it still sits in the drawer.
				// The Xbox tabs record an emulator build too, which gets a pill of
				// its own beside the emulator one, never in place of it.
				const buildVersion = String(row["Proton Version"] || row["Build"] || "").trim();
				const hasBuild     = !!buildVersion && !/^n\/?a$/i.test(buildVersion);
				const emulatorLabel = emulators.length > 1
					? `<span class="card-test-count">${emulators.length} Emulators</span>`
					: (emulators[0] ? `<span class="card-emulator-badge">${escapeHtml(emulatorShortName(emulators[0]))}</span>` : '');
				// A card tested on more than one emulator says so instead of naming
				// a build: one number would claim the tests all ran on it, when the
				// card is holding rows from both. The builds are in the drawer.
				const buildPill = (config.type === 'steamos' || config.versionPill) && hasBuild && emulators.length <= 1
					? `<span class="card-version-badge" title="${config.type === 'steamos' ? 'Proton version' : 'Emulator build'}">${escapeHtml(buildVersion)}</span>`
					: '';
				// Bazzite has no emulator to name, so there the build takes the pill.
				const emulatorPill = config.type === 'steamos'
					? buildPill
					: emulatorLabel + buildPill;
				// Only the Series X/S sheets carry Tested On, so this pill shows
				// on those pages and nowhere else.
				const consoleName = consoleLabel(consoleOf(row));
				const consolePill = consoleName
					? `<span class="card-console-badge">${escapeHtml(consoleName)}</span>`
					: '';
				const tone     = statusToneClass(statusOf(row));
				let status     = statusOf(row);

				// Generate the clean CSS string BEFORE we modify the visual text display
				const statusClean = statusSlug(status);

				// Conditionally shorten the text string specifically for the SteamOS config display layout
				if (config.type === 'steamos' && status.toLowerCase() === 'playable with issues') {
					status = 'Issues';
				}

				const cover = coverMetaFor(game).cover || "";
				const candidates = cover
					? [cover].concat(artCandidates(game, config.art))
					: artCandidates(game, config.art);

				// Notes stay off the card: a two-line note next to a one-line one
				// used to make every card in a row a different height. They live in
				// the drawer instead, one block per test.
				return `
					<div class="compat-card status-${statusClean} ${tone}"
						data-game="${escapeAttr(game)}"
						data-group="${offset + index}">
						<div class="card-art">
							${candidates.length ? `<img class="card-art-img" alt="" loading="lazy" decoding="async"
								src="${candidates[0]}"
								data-candidates="${encodeURIComponent(JSON.stringify(candidates))}"
								data-candidate-index="0"
								onload="this.parentNode.classList.add('has-art')">` : ''}
							<span class="card-art-mono" aria-hidden="true" style="--mono-hue:${monoHue(game)}">${monogram(game)}</span>
						</div>
						<span class="status-pill ${tone}">${escapeHtml(status)}</span>
						<div class="card-body-wrapper">
							<span class="card-game-title" title="${escapeAttr(game)}">${escapeHtml(game)}</span>
							<div class="card-meta-tray">
								${emulatorPill}
								${consolePill}
								<div class="video-container" data-game="${encodeURIComponent(game)}"></div>
							</div>
						</div>
					</div>
				`;
			}).join('');

			// ── Reviews-Style Pagination Controls Generation ──────────────────
			let paginationEl = document.getElementById('compat-pagination');
			if (!paginationEl) {
				paginationEl = document.createElement('div');
				paginationEl.id = 'compat-pagination';
				grid.parentNode.insertBefore(paginationEl, grid.nextSibling);
			}
			
			if (totalPages <= 1) {
				paginationEl.innerHTML = '';
			} else {
				paginationEl.innerHTML = '';
				paginationEl.style.display = "flex";
				paginationEl.style.gap = "8px"; 
				paginationEl.style.alignItems = "center";
				paginationEl.style.justifyContent = "center";
				paginationEl.style.marginTop = "25px";

				function createNavButton(text, targetPage, isDisabled = false) {
					const btn = document.createElement("button");
					btn.innerText = text;  
					btn.style.background = targetPage === currentPage && !isDisabled ? "#252e36" : "transparent";
					btn.style.color = isDisabled ? "rgba(255,255,255,0.2)" : (targetPage === currentPage ? "#ffffff" : "#ccdee9");
					btn.style.border = targetPage === currentPage && !isDisabled ? "1px solid rgba(255,255,255,0.2)" : "1px solid rgba(255,255,255,0.05)";
					btn.style.padding = "8px 16px"; 
					btn.style.borderRadius = "6px";
					btn.style.fontWeight = targetPage === currentPage ? "bold" : "normal";
					btn.style.minWidth = "40px"; 
					btn.style.display = "flex";
					btn.style.justifyContent = "center";
					btn.style.alignItems = "center";
					btn.style.transition = "all 0.2s ease";
					btn.style.setProperty("font-size", "16px", "important"); /* whole px: fractional sizes fringe on Windows */
					
					if (isDisabled) {
						btn.style.cursor = "not-allowed";
					} else {
						btn.style.cursor = "pointer";
						if (targetPage !== currentPage) {
							btn.addEventListener("mouseover", () => {
								btn.style.background = "rgba(255,255,255,0.08)";
								btn.style.borderColor = "rgba(255,255,255,0.15)";
							});
							btn.addEventListener("mouseout", () => {
								btn.style.background = "transparent";
								btn.style.borderColor = "rgba(255,255,255,0.05)";
							});
							btn.addEventListener("click", () => {
								currentPage = targetPage;
								renderFilteredCards();
								window.scrollTo({ top: 0, behavior: 'smooth' });
							});
						}
					}
					return btn;
				}

				const prevArrow = createNavButton("«", currentPage - 1, currentPage === 1);
				paginationEl.appendChild(prevArrow);

				const maxVisibleWindows = 1; 
				let pages = [];
				pages.push(1);
				for (let i = currentPage - maxVisibleWindows; i <= currentPage + maxVisibleWindows; i++) {
					if (i > 1 && i < totalPages) {
						pages.push(i);
					}
				}
				if (totalPages > 1) {
					pages.push(totalPages);
				}
				pages = [...new Set(pages)].sort((a, b) => a - b);

				let lastPageNum = 0;
				pages.forEach(pageNum => {
					if (lastPageNum > 0 && pageNum - lastPageNum > 1) {
						const ellipsis = document.createElement("span");
						ellipsis.innerText = "...";
						ellipsis.style.color = "#ccdee9";
						ellipsis.style.padding = "0 6px";
						ellipsis.style.fontSize = "16px"; 
						paginationEl.appendChild(ellipsis);
					}

					const numBtn = createNavButton(pageNum, pageNum);
					paginationEl.appendChild(numBtn);
					lastPageNum = pageNum;
				});

				const nextArrow = createNavButton("»", currentPage + 1, currentPage === totalPages);
				paginationEl.appendChild(nextArrow);
			}

			autoLinkCardVideos();
		}

		// ── Game info drawer ─────────────────────────────────────────────
		// Everything that does not fit the card's fixed shape (notes, the
		// settings that produced the result) slides in from the right, opened
		// by the info pill on any title that has notes.
		let lastPanelTrigger = null;

		function escapeHtml(str) {
			return String(str == null ? "" : str)
				.replace(/&/g, "&amp;")
				.replace(/</g, "&lt;")
				.replace(/>/g, "&gt;");
		}

		function escapeAttr(str) {
			return escapeHtml(str).replace(/"/g, "&quot;");
		}

		function linkifyNotes(text) {
			const safe = escapeHtml(text);
			if (safe.indexOf("http") === -1) return safe;
			return safe.replace(
				/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<,"']+)/g,
				(match, label, mdUrl, bareUrl) => {
					if (mdUrl) return `<a href="${mdUrl}" target="_blank" rel="noopener" class="notes-link">${label}</a>`;
					return `<a href="${bareUrl}" target="_blank" rel="noopener" class="notes-link">${bareUrl}</a>`;
				}
			);
		}

		function ensurePanel() {
			let root = document.getElementById('compat-panel-root');
			if (root) return root;
			root = document.createElement('div');
			root.id = 'compat-panel-root';
			root.className = 'compat-panel-root';
			root.hidden = true;
			root.innerHTML = `
				<div class="compat-panel-backdrop" data-panel-close></div>
				<aside class="compat-panel" role="dialog" aria-modal="true" aria-labelledby="compat-panel-title">
					<button type="button" class="compat-panel-close" data-panel-close aria-label="Close game info">&times;</button>
					<div class="compat-panel-body" id="compat-panel-body"></div>
				</aside>`;
			document.body.appendChild(root);
			return root;
		}

		// Emulator names are typed by hand in the sheets ("xbased" here,
		// "Xbased" there), so every per-emulator lookup ignores case instead of
		// silently falling back to the tab-wide defaults.
		function entryForEmulator(map, emulator) {
			if (!map) return null;
			if (map[emulator] != null) return map[emulator];
			const wanted = (emulator || "").toLowerCase().trim();
			if (!wanted) return null;
			const key = Object.keys(map).find(k => k.toLowerCase().trim() === wanted);
			return key ? map[key] : null;
		}

		function emulatorKeywordsFor(config, emulator) {
			if (!config) return null;
			if (config.emulatorKeywordsMap) {
				return entryForEmulator(config.emulatorKeywordsMap, emulator)
					|| config.emulatorKeywordsMap['All'];
			}
			return config.emulatorKeywords;
		}

		function emulatorExcludesFor(config, emulator) {
			if (!config) return null;
			if (config.excludeKeywordsMap) {
				return entryForEmulator(config.excludeKeywordsMap, emulator) || [];
			}
			return config.excludeKeywords;
		}

		// The settings that produced one test's result. Platforms with an
		// emulator sub-filter keep a config per emulator.
		function settingsFor(row) {
			if (!currentConfig) return "";
			const emu = (row["Emulator"] || "").trim();
			const cfg = currentConfig.configMap
				? (entryForEmulator(currentConfig.configMap, emu) || currentConfig.configMap[currentEmulator])
				: currentConfig.config;
			return (cfg && cfg.toLowerCase() !== 'none') ? cfg : "";
		}

		function testBlock(title, row, index) {
			const status   = statusOf(row) || "Unknown";
			const emulator = emulatorNameFor(row, currentConfig) || (currentConfig ? currentConfig.name : "");
			const version  = (row["Proton Version"] || row["Build"] || "").trim();
			const notes    = (row["Notes"] || row["Additional Notes"] || "").trim();
			const settings = settingsFor(row);
			const testedOn = consoleOf(row);

			const video = findVideoFor(
				title,
				emulatorKeywordsFor(currentConfig, emulator),
				emulatorExcludesFor(currentConfig, emulator)
			);

			// A community report is not a test, so it says which it is and, while
			// it is unverified, offers the same approval as the sheet's
			// "Reviewed" tick. Approving needs the review link to have been opened
			// in this browser; the token it carried is checked by the Apps Script.
			const reportBadge = '<span class="card-report-badge' +
				(row.__unverified ? ' is-unverified' : '') + '">' +
				(row.__unverified ? 'Unverified' : 'Reviewed') + '</span>';
			const reportData = escapeAttr(JSON.stringify(row.__reports || []));
			const community = !row.__community ? '' :
				'<div class="panel-test-section panel-review">' +
					'<h4>Community report</h4>' +
					'<p>' + reportBadge + ' ' + (row.__unverified
						? 'Shown as submitted. It counts once approved.'
						: 'Counted as a community result.') + '</p>' +
					(row.__unverified && reviewToken
						? '<div class="compat-review-actions">' +
							'<button type="button" class="compat-approve-btn" data-approve="' + reportData + '">Approve</button>' +
							'<button type="button" class="compat-reject-btn" data-reject="' + reportData + '">Reject</button>' +
							'</div>' +
							'<p class="compat-approve-status" role="status" aria-live="polite"></p>'
						: '') +
				'</div>';

			return `
				<div class="panel-test${index === 0 ? ' is-open' : ''}" data-test="${index}">
					<button type="button" class="panel-test-head" aria-expanded="${index === 0}">
						<span class="panel-test-emu">${escapeHtml(emulator)}</span>
						<span class="status-pill ${statusToneClass(status)}">${escapeHtml(status)}</span>
						<span class="panel-test-caret" aria-hidden="true"></span>
					</button>
					<div class="panel-test-body">
						${version ? `<div class="panel-test-line"><span>Version</span><span class="panel-tag-mono">${escapeHtml(version)}</span></div>` : ''}
						${testedOn ? `<div class="panel-test-line"><span>Console</span><span>${escapeHtml(testedOn)}</span></div>` : ''}
						${settings ? `<div class="panel-test-section"><h4>Settings</h4><p>${escapeHtml(settings)}</p></div>` : ''}
						<div class="panel-test-section"><h4>Notes</h4><p>${notes ? linkifyNotes(notes) : 'No notes recorded for this test yet.'}</p></div>
						${community}
						${video ? `<a class="compat-panel-video" href="https://youtu.be/${video.id}" target="_blank" rel="noopener">Watch the test</a>` : ''}
					</div>
				</div>`;
		}

		function openGamePanel(card) {
			const root  = ensurePanel();
			const body  = root.querySelector('#compat-panel-body');
			const group = currentGroups[parseInt(card.dataset.group, 10)];
			if (!group) return;

			const game   = group.title;
			const meta   = coverMetaFor(game);
			const cover  = meta.cover || "";
			const year   = meta.year ? String(meta.year) : "";
			const genres = (meta.genres || []).join(", ");
			const best   = group.best;
			const sub    = [year, genres].filter(Boolean).join(" \u00b7 ");

			const facts = [
				["Released", year],
				["Genre", genres],
				["Developer", meta.developer || ""],
				["Publisher", meta.publisher || ""],
				["Platform", currentConfig ? currentConfig.name : ""]
			].filter(pair => pair[1]);

			body.className = 'compat-panel-body ' + statusToneClass(statusOf(best));
			body.innerHTML = `
				<div class="compat-panel-hero">
					<div class="panel-cover">
						${cover ? `<img src="${escapeAttr(cover)}" alt="" onload="this.parentNode.classList.add('has-art')">` : ''}
						<span aria-hidden="true">${monogram(game)}</span>
					</div>
					<div class="panel-hero-text">
						<h2 class="compat-panel-title" id="compat-panel-title">${escapeHtml(game)}</h2>
						${sub ? `<p class="compat-panel-sub">${escapeHtml(sub)}</p>` : ''}
						<div class="compat-panel-tags">
							<span class="panel-tag">${group.rows.length} ${group.rows.length === 1 ? 'test' : 'tests'}</span>
							<span class="status-pill ${statusToneClass(statusOf(best))}">${escapeHtml(statusOf(best) || 'Unknown')}</span>
						</div>
					</div>
				</div>
				${facts.length ? `<dl class="compat-panel-facts">${facts.map(pair =>
					`<div><dt>${pair[0]}</dt><dd>${escapeHtml(pair[1])}</dd></div>`).join('')}</dl>` : ''}
				<div class="compat-panel-section">
					<h3>Tests</h3>
					<div class="panel-tests">
						${group.rows.map((row, i) => testBlock(game, row, i)).join('')}
					</div>
				</div>
				${rig.reports ? `<button type="button" class="compat-panel-report" data-report-game="${escapeAttr(game)}">Report a result for this game</button>` : ''}
			`;

			lastPanelTrigger = card;
			root.hidden = false;
			// Reading layout first means the closed state is painted before the
			// class flips, so the drawer slides in instead of snapping.
			void root.offsetWidth;
			root.classList.add('is-open');
			document.body.classList.add('compat-panel-open');
			root.querySelector('.compat-panel-close').focus({ preventScroll: true });
		}

		function closeGamePanel() {
			const root = document.getElementById('compat-panel-root');
			if (!root || root.hidden) return;
			root.classList.remove('is-open');
			document.body.classList.remove('compat-panel-open');
			window.setTimeout(function () {
				if (!root.classList.contains('is-open')) root.hidden = true;
			}, 260);
			if (lastPanelTrigger) {
				lastPanelTrigger.focus({ preventScroll: true });
				lastPanelTrigger = null;
			}
		}

		$(document).on('click', '.compat-card', function (e) {
			// The video badge keeps its own click (it opens YouTube).
			if ($(e.target).closest('.vault-video-link').length) return;
			openGamePanel(this);
		});

		$(document).on('click', '[data-panel-close]', closeGamePanel);

		// ── Approving or rejecting a community report ────────────────────
		// The sheet's "Reviewed" and "Rejected" columns are the only source of
		// truth, so this writes to them and the page re-reads the queue. The
		// token from the review link is the only credential, and it lives in the
		// Apps Script (Script Properties > REVIEW_TOKEN), never in this file.
		// Rejecting leaves the queue row in place, marked Rejected, so an
		// incorrect submission is still on record; it just stops showing here.
		function reviewReports(reports, rejected) {
			return fetch(REPORTS_ENDPOINT, {
				method: 'POST',
				headers: { 'Content-Type': 'text/plain;charset=utf-8', 'Accept': 'application/json' },
				body: JSON.stringify({
					action: 'verify',
					verified: !rejected,
					rejected: !!rejected,
					token: reviewToken,
					reports: reports
				})
			}).then(function (r) {
				return r.json().catch(function () { return {}; });
			}).then(function (res) {
				// Anything but an explicit ok:true is a refusal: the queue answers
				// JSON, so an empty body means it did not take the approval.
				if (!res || res.ok !== true) {
					throw new Error((res && res.error) || 'The queue did not accept that');
				}
				return res;
			});
		}

		function runReview(block, reports, rejected) {
			const status = block.querySelector('.compat-approve-status');
			const buttons = block.querySelectorAll('.compat-approve-btn, .compat-reject-btn');
			const title  = document.getElementById('compat-panel-title');
			const game   = title ? title.textContent : '';
			buttons.forEach(function (el) { el.disabled = true; });
			status.textContent = rejected ? 'Rejecting...' : 'Approving...';
			status.className = 'compat-approve-status';

			reviewReports(reports, rejected).then(function () {
				// Flip the local copy first so the drawer reopens already showing
				// the new state, then re-read the queue for the truth.
				if (rejected) {
					communityReports = communityReports.filter(function (report) {
						return !reports.some(function (done) {
							return report.at === done.at && report.game === done.game;
						});
					});
				} else {
					reports.forEach(function (done) {
						communityReports.forEach(function (report) {
							if (report.at === done.at && report.game === done.game) report.reviewed = true;
						});
					});
				}
				renderFilteredCards();
				const card = Array.prototype.slice.call(document.querySelectorAll('.compat-card'))
					.filter(function (el) { return el.dataset.game === game; })[0];
				// A rejected report can be the game's only test, so the card it
				// came from may have gone; the drawer then has nothing to show.
				if (card) openGamePanel(card);
				else closeGamePanel();
				loadLiveReports();
			}).catch(function (err) {
				const message = (err && err.message) || (rejected
					? 'Could not reject that report.'
					: 'Could not approve that report.');
				status.textContent = message;
				status.className = 'compat-approve-status is-error';
				// The queue refusing the link is the one refusal that will
				// repeat on every try, so take the buttons away as well:
				// re-opening the review link is then the whole fix.
				if (/review link/i.test(message)) {
					forgetReviewLink();
					buttons.forEach(function (el) { el.remove(); });
					return;
				}
				buttons.forEach(function (el) { el.disabled = false; });
			});
		}

		$(document).on('click', '.compat-approve-btn', function () {
			const block   = this.closest('.panel-review');
			const reports = JSON.parse(this.getAttribute('data-approve') || '[]');
			if (!block || !reports.length) return;
			runReview(block, reports, false);
		});

		$(document).on('click', '.compat-reject-btn', function () {
			const block   = this.closest('.panel-review');
			const reports = JSON.parse(this.getAttribute('data-reject') || '[]');
			if (!block || !reports.length) return;
			if (!window.confirm('Reject this report? It is removed from the site and the queue row is kept, marked Rejected.')) return;
			runReview(block, reports, true);
		});

		// Each test is its own accordion panel, so both emulators' results for a
		// folded card are readable one at a time.
		$(document).on('click', '.panel-test-head', function () {
			const test = this.closest('.panel-test');
			if (!test) return;
			const wasOpen = test.classList.contains('is-open');
			test.parentNode.querySelectorAll('.panel-test').forEach(el => {
				el.classList.remove('is-open');
				const head = el.querySelector('.panel-test-head');
				if (head) head.setAttribute('aria-expanded', 'false');
			});
			if (!wasOpen) {
				test.classList.add('is-open');
				this.setAttribute('aria-expanded', 'true');
			}
		});

		// ── Report a result ──────────────────────────────────────────────
		// Reports are posted straight to the site owner's inbox by FormSubmit's
		// AJAX endpoint, so a reporter never needs an account anywhere. A static
		// site has no server, so the per-title daily limit lives in localStorage
		// (three a day, the same shape as xbased's own report form): it stops a
		// slip of the finger, not a determined spammer. FormSubmit's own spam
		// filtering covers that side.
		const REPORT_ENDPOINT   = 'https://formsubmit.co/ajax/rhyswyrill@gmail.com';
		const REPORT_LIMIT      = 3;
		const REPORT_LOG_KEY    = 'compat-report-log';
		const REPORT_TIMEOUT    = 15000;

		// Reports normally go to the inbox, which a static site cannot avoid. Set
		// this to the Apps Script web app URL (apps-script/compat-reports.gs) and
		// they are logged in the sheet instead, as a review queue. Every report
		// shows on the page: tick "Reviewed" in the sheet or approve it here, and
		// both write the same column.
		const REPORTS_ENDPOINT  = 'https://script.google.com/macros/s/AKfycbzEo8jSBz_8NYwnKqFPJpexX95ag0_5tVgPsv8ib2Zpy4UXSHy5DHD4tn9QLRkQDkUu/exec';

		// The review link. Opening any page with ?review=<token> stores the token
		// in this browser and takes it straight back out of the address bar, so
		// it is not left in the history or sent on as a referrer. Approvals post
		// it, and the Apps Script compares it with REVIEW_TOKEN in Script
		// Properties. Without it the drawer shows reports as read-only.
		const REVIEW_TOKEN_KEY = 'compat-review-token';
		let reviewToken = '';
		(function readReviewToken() {
			try {
				const url  = new URL(window.location.href);
				const from = url.searchParams.get('review');
				if (from) {
					reviewToken = from.trim();
					try { window.localStorage.setItem(REVIEW_TOKEN_KEY, reviewToken); } catch (e) {}
					url.searchParams.delete('review');
					history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
					return;
				}
				reviewToken = window.localStorage.getItem(REVIEW_TOKEN_KEY) || '';
			} catch (e) {
				reviewToken = '';
			}
		})();

		// A token the queue refuses is one this browser would keep failing
		// with on every try, because the stored copy is what the buttons
		// post. Dropping it here turns the drawer read-only, so a fresh
		// review link is the fix instead of an error that never changes.
		function forgetReviewLink() {
			reviewToken = '';
			try { window.localStorage.removeItem(REVIEW_TOKEN_KEY); } catch (e) {}
		}

		let communityReports = [];

		// A deliberately plain key: enough to tell "Sonic Adventure" from
		// "Sonic Adventure 2", without the sheet matcher's edition stripping.
		function reportGameKey(value) {
			return String(value || '')
				.toLowerCase()
				.replace(/&/g, ' and ')
				.replace(/[^a-z0-9]+/g, ' ')
				.trim();
		}

		function applyCommunityReports(list) {
			communityReports = (Array.isArray(list) ? list : [])
				// Unverified reports show as well, marked as such, so a
				// submission is visible straight away and can be approved from
				// here or by ticking "Reviewed" in the sheet. A report that has
				// been approved into the platform sheet is no longer a community
				// result: it is that sheet's own row now.
				.filter(function (report) {
					return report && report.game && report.platform && report.status &&
						!report.moved && !report.rejected;
				})
				.map(function (report) {
					report.reviewed = !!report.reviewed;
					return report;
				});
			if (communityReports.length) renderFilteredCards();
			// A report may name an emulator the sheet has not listed yet, so an
			// already-open report form picks it up too.
			const openRoot = document.getElementById('compat-report-root');
			if (openRoot && !openRoot.hidden) syncReportEmulators(openRoot);
		}

		// The queue as of the last scheduled snapshot. Reading this instead of
		// the Apps Script keeps community reports off the page's critical path.
		function loadReportSnapshot() {
			return fetch('/assets/data/compat_reports.json', { cache: 'no-cache' })
				.then(function (r) { return r.ok ? r.json() : null; })
				.then(function (data) {
					if (!data) return false;
					applyCommunityReports(data.reports || []);
					return true;
				})
				.catch(function () { return false; });
		}

		// The queue itself, for the two cases the snapshot cannot serve: it is
		// missing, or something was just approved or reported and has to show
		// now rather than at the next run.
		function loadLiveReports() {
			if (!REPORTS_ENDPOINT) return Promise.resolve();
			return fetch(REPORTS_ENDPOINT + (REPORTS_ENDPOINT.indexOf('?') === -1 ? '?' : '&') + 'mode=reports', {
				headers: { 'Accept': 'application/json' }
			})
				.then(function (r) { return r.ok ? r.json() : null; })
				.then(function (data) {
					if (!data) return;
					applyCommunityReports(data.reports || data);
				})
				.catch(function () {
					// The sheet itself still works without community reports.
				});
		}

		function loadCommunityReports() {
			// Only the Series X/S page shows reports, so the other two do not
			// download the queue's snapshot at all.
			if (!rig.reports) return;
			loadReportSnapshot().then(function () {
				// The snapshot is only as fresh as the last scheduled run, so a
				// report sent a minute ago would vanish on the next reload until
				// that run landed. Every visitor reads the queue too, once the
				// page has drawn, and the newer answer replaces it.
				loadLiveReports();
			});
		}

		// One row per game + status + reviewed state. These sit beside the sheet's
		// own result and never replace it. Two reports of the same result add up to
		// one row with a count.
		function communityRowsFor(slug) {
			if (!communityReports.length || !slug) return [];
			// The report form is only on the Series X/S page, and the review queue
			// stores no rig, so every reviewed report is this page's. The other two
			// machines show only the results in their own sheets.
			if (rigKey !== 'series-x-s') return [];

			const groups = new Map();
			communityReports.forEach(function (report) {
				if (report.platform !== slug) return;
				const title  = String(report.game || '').trim();
				const key    = reportGameKey(title);
				const status = canonicalStatus(report.status) || String(report.status || '').trim();
				if (!key || !status) return;

				const groupKey = key + '|' + status.toLowerCase() + '|' + (report.reviewed ? 'yes' : 'no');
				let group = groups.get(groupKey);
				if (!group) {
					groups.set(groupKey, group = {
						title: title,
						key: key,
						status: status,
						unverified: !report.reviewed,
						emulators: new Set(),
						versions: new Set(),
						consoles: new Set(),
						notes: [],
						reports: [],
						count: 0
					});
				}
				group.count += 1;
				group.reports.push({ at: report.at, game: title });
				if (report.emulator) group.emulators.add(String(report.emulator).trim());
				if (report.version) group.versions.add(String(report.version).trim());
				if (report.testedOn) group.consoles.add(String(report.testedOn).trim());
				if (report.notes) group.notes.push(String(report.notes).trim());
			});

			const rows = [];
			groups.forEach(function (group) {
				rows.push({
					"Game":     group.title,
					"Status":   group.status,
					"Emulator": [...group.emulators].join(', '),
					"Build":    [...group.versions].join(', '),
					"Notes":    group.notes.slice(0, 3).join(' '),
					"Tested On": [...group.consoles].join(', '),
					__community:    true,
					__unverified:   group.unverified,
					__reports:      group.reports,
					__confirmations: group.count
				});
			});
			return rows;
		}

		function reportLog() {
			try { return JSON.parse(window.localStorage.getItem(REPORT_LOG_KEY) || '{}') || {}; }
			catch (e) { return {}; }
		}

		function todayKey() {
			return new Date().toISOString().slice(0, 10);
		}

		function reportsToday(game) {
			const entry = reportLog()[String(game || '').trim().toLowerCase()];
			return entry && entry.date === todayKey() ? (entry.count || 0) : 0;
		}

		function recordReport(game) {
			const log  = reportLog();
			const key  = String(game || '').trim().toLowerCase();
			const prev = log[key];
			log[key] = {
				date: todayKey(),
				count: prev && prev.date === todayKey() ? (prev.count || 0) + 1 : 1
			};
			try { window.localStorage.setItem(REPORT_LOG_KEY, JSON.stringify(log)); } catch (e) {}
		}

		function setReportStatus(root, message, tone, mailtoHref) {
			const el = root && root.querySelector('#compat-report-status');
			if (!el) return;
			el.textContent = message || '';
			el.className = 'compat-report-status' + (tone ? ' is-' + tone : '');
			if (mailtoHref) {
				el.appendChild(document.createTextNode(' '));
				const link = document.createElement('a');
				link.href = mailtoHref;
				link.textContent = 'Send it by email instead';
				el.appendChild(link);
			}
		}

		// A static site has no server to fall back on, so if the form service is
		// unreachable (it commonly blocks requests from a local copy) the report
		// is offered as a pre-filled email rather than being lost.
		function reportMailto(data, platformName) {
			const subject = 'Compatibility report: ' + data.game + ' (' + platformName + ')';
			const body = [
				'Game: ' + data.game,
				'Platform: ' + platformName,
				'Status: ' + data.status,
				'Emulator: ' + (data.emulator || 'Not given'),
				'Console: ' + (data.console || 'Not given'),
				'Version: ' + (data.version || 'Not given'),
				'',
				data.notes,
				'',
				'Reported by: ' + (data.name || 'Anonymous')
			].join('\n');
			return 'mailto:rhyswyrill@gmail.com' +
				'?subject=' + encodeURIComponent(subject) +
				'&body=' + encodeURIComponent(body);
		}

		function ensureReportModal() {
			let root = document.getElementById('compat-report-root');
			if (root) return root;
			root = document.createElement('div');
			root.id = 'compat-report-root';
			root.className = 'compat-report-root';
			root.hidden = true;
			root.innerHTML = `
				<div class="compat-panel-backdrop" data-report-close></div>
				<div class="compat-report-dialog" role="dialog" aria-modal="true" aria-labelledby="compat-report-title">
					<button type="button" class="compat-panel-close" data-report-close aria-label="Close report form">&times;</button>
					<h2 class="compat-report-title" id="compat-report-title">Report a result</h2>
					<p class="compat-report-intro">Tell me how a game ran and I&rsquo;ll add it to the sheet. No account needed. Reports are sent straight to me, three per game per day.</p>
					<form class="compat-report-form" id="compat-report-form">
						<label class="is-wide">Game
							<input name="game" list="compat-report-games" placeholder="Game title" autocomplete="off" required>
						</label>
						<label>Platform
							<select name="platform"></select>
						</label>
						<label hidden>Console
							<select name="console">
								<option value="">Select a console</option>
							</select>
						</label>
						<label>Emulator
							<select name="emulator"></select>
						</label>
						<label hidden>Emulator name
							<input name="emulator_other" placeholder="Emulator name" autocomplete="off">
						</label>
						<label>Status
							<select name="status"></select>
						</label>
						<label>Emulator version / build
							<input name="version" placeholder="e.g. 0.7.127" autocomplete="off">
						</label>
						<label class="is-wide">What happens
							<textarea name="notes" rows="4" placeholder="How far it gets, what breaks, any workarounds..."></textarea>
						</label>
						<label class="is-wide">Your name (optional)
							<input name="name" autocomplete="name">
						</label>
						<datalist id="compat-report-games"></datalist>
						<p class="compat-report-status is-wide" id="compat-report-status" role="status" aria-live="polite"></p>
						<div class="compat-report-actions is-wide">
							<button type="button" class="compat-report-cancel" data-report-close>Cancel</button>
							<button type="submit" class="compat-report-submit">Send report</button>
						</div>
					</form>
				</div>`;
			document.body.appendChild(root);
			return root;
		}

		// The emulators a platform actually runs, so a report picks one instead of
		// typing a name the sheet has never seen. Everything the platform's sheet
		// recorded is included, and a report that used something new gets the
		// "Not listed" field instead.
		function reportEmulatorOptions(slug) {
			const config = platformRegistry[slug] || {};
			const names  = new Map();
			const add = value => {
				String(value || '').split(/\s*,\s*/).forEach(part => {
					const name = part.trim();
					const key  = name.toLowerCase();
					if (!key || key === 'all' || key === 'not given') return;
					// The spelling map fixes a keyword ("xbsx2" -> XBSX2); anything
					// else keeps the sheet's own spelling instead of being run
					// through the badge capitalisation.
					if (!names.has(key)) names.set(key, EMULATOR_NAMES[key] || name);
				});
			};
			(config.emulators || []).forEach(add);
			if (config.emulatorKeywordsMap) Object.keys(config.emulatorKeywordsMap).forEach(add);
			add(platformEmulatorName(config));
			if (slug === currentPlatformSlug) {
				currentData.forEach(row => add(row["Emulator"]));
			}
			// Reports are this page's own, and one may name an emulator the sheet
			// has not caught up with yet.
			communityReports.forEach(report => {
				if (report.platform === slug) add(report.emulator);
			});
			return [...names.values()].sort((a, b) => a.localeCompare(b));
		}

		// A build that reads like a version someone typed: not blank, and not a
		// commit hash.
		function looksLikeVersion(value) {
			const clean = String(value == null ? '' : value).trim();
			return !!clean && /\d/.test(clean) && !/^[0-9a-f]{7,}$/i.test(clean);
		}

		// The most recent build the site already knows for this platform, taken
		// from its sheet and then from its reports.
		function reportVersionExample(slug) {
			if (slug === currentPlatformSlug) {
				const row = currentData.find(item => looksLikeVersion(item["Build"] || item["Proton Version"]));
				if (row) return (row["Build"] || row["Proton Version"]).trim();
			}
			const report = communityReports.find(item =>
				item.platform === slug && looksLikeVersion(item.version));
			return report ? String(report.version).trim() : '';
		}

		// "Not listed" reveals a free-text field, so an emulator the site has
		// never heard of can still be reported on.
		function syncReportOtherEmulator(form) {
			const select = form.elements.emulator;
			const other  = form.elements.emulator_other;
			if (!select || !other) return;
			const isOther = select.value === '__other';
			const label   = other.closest('label');
			if (label) label.hidden = !isOther;
			other.required = isOther;
			if (!isOther) other.value = '';
		}

		function syncReportEmulators(root) {
			const form   = root.querySelector('#compat-report-form');
			const slug   = form.elements.platform.value;
			const select = form.elements.emulator;
			const held   = select.value;
			const names  = reportEmulatorOptions(slug);
			select.innerHTML =
				'<option value="">Select an emulator</option>' +
				names.map(name => `<option value="${escapeAttr(name)}">${escapeHtml(name)}</option>`).join('') +
				'<option value="__other">Not listed, add it</option>';
			if (held && names.indexOf(held) !== -1) select.value = held;
			syncReportOtherEmulator(form);
			// The build example belongs to this platform, so a Series X report is
			// not shown a desktop Proton version as the thing to type.
			form.elements.version.placeholder = 'e.g. ' + (reportVersionExample(slug) || '1.0');
		}

		// The report form offers the statuses the selected platform's sheet
		// actually uses, instead of one list borrowed from every platform. The
		// sheets mostly record successes, so the three core report outcomes stay
		// available; "Untested" only appears where that platform uses it.
		const REPORT_CORE_STATUSES = ["Playable", "Playable with Issues", "Not Playable"];
		const REPORT_FALLBACK_STATUSES = REPORT_CORE_STATUSES.concat(["Untested"]);
		const platformStatusCache = {};

		function rememberPlatformStatuses(slug, rows) {
			platformStatusCache[slug] = statusesFromRows(rows);
			return platformStatusCache[slug];
		}

		function reportStatusOptions(statuses) {
			if (!statuses || !statuses.length) return REPORT_FALLBACK_STATUSES.slice();
			const list = statuses.slice();
			REPORT_CORE_STATUSES.forEach(status => {
				if (list.indexOf(status) === -1) list.push(status);
			});
			return list.sort((a, b) =>
				(STATUS_WEIGHTS[a.toLowerCase()] || 50) - (STATUS_WEIGHTS[b.toLowerCase()] || 50) ||
				a.localeCompare(b));
		}

		function loadPlatformStatuses(slug, done) {
			if (platformStatusCache[slug]) { done(platformStatusCache[slug]); return; }
			const config = platformRegistry[slug];
			if (!config) { done(null); return; }
			let settled = false;
			const finish = list => { if (settled) return; settled = true; done(list); };
			withPlatformRows(slug, rows => finish(rememberPlatformStatuses(slug, rows || [])), () => finish(null));
		}

		function syncReportStatuses(root) {
			const form   = root.querySelector('#compat-report-form');
			const slug   = form.elements.platform.value;
			const select = form.elements.status;
			const held   = select.value;
			const apply  = list => {
				const options = reportStatusOptions(list);
				select.innerHTML = options
					.map(status => `<option value="${escapeAttr(status)}">${escapeHtml(status)}</option>`)
					.join('');
				if (held && options.indexOf(held) !== -1) select.value = held;
				syncReportNotesRequirement(form);
			};
			apply(platformStatusCache[slug]);
			if (!platformStatusCache[slug]) loadPlatformStatuses(slug, apply);
		}

		// "Playable" already says the thing the sheet needs, so the write-up is
		// optional there. Every other status has to explain itself: the notes
		// field is required and the browser blocks an empty form.
		function syncReportNotesRequirement(form) {
			const notes    = form.elements.notes;
			const playable = (form.elements.status.value || '').trim().toLowerCase() === 'playable';
			notes.required  = !playable;
			notes.placeholder = playable
				? 'Optional for Playable. Anything worth knowing about how it runs...'
				: 'How far it gets, what breaks, any workarounds...';
		}

		// The title list for the form: what the chosen platform already has, so
		// an existing spelling is one keystroke away and the check below has
		// something to compare against. Snapshot only, so it never waits.
		function fillReportGames(root, slug) {
			const list = root.querySelector('#compat-report-games');
			if (!list) return;
			const titles = platformTitles(slug);
			const names  = titles
				? [...titles.values()]
				: (slug === currentPlatformSlug
					? [...new Set(currentData.map(row => (row["Game"] || row["Game Title"] || "").trim()).filter(Boolean))]
					: []);
			// The tab's own titles come first. The covers index then adds the
			// games it knows on other platforms, labelled with the platform, so
			// picking one that does not belong to this tab is already a hint: the
			// form switches to that platform once the title is committed.
			const seen = new Set(names.map(foldTitle));
			const extra = [];
			if (coverIndex) {
				const own = canonicalPlatformSlug(slug);
				Object.keys(coverIndex).forEach(function (key) {
					if (canonicalPlatformSlug(key) === own) return;
					const bucket = coverIndex[key];
					if (!bucket || typeof bucket !== "object") return;
					Object.keys(bucket).forEach(function (title) {
						const folded = foldTitle(title);
						if (!folded || seen.has(folded)) return;
						seen.add(folded);
						extra.push({ title: title, label: platformLabel(key) });
					});
				});
			}
			extra.sort(function (a, b) { return a.title.localeCompare(b.title); });
			const options = names.sort((a, b) => a.localeCompare(b))
				.map(function (title) { return { title: title, label: "" }; })
				.concat(extra.slice(0, 1200));
			list.innerHTML = options.map(function (option) {
				const label = option.label ? ' label="' + escapeAttr(option.label) + '"' : '';
				return '<option value="' + escapeAttr(option.title) + '"' + label + '></option>';
			}).join('');
		}

		function syncReportConsole(form) {
			const select = form.elements.console;
			if (!select) return;
			const label = select.closest('label');
			const names = rig.consoles || [];
			// Only the Series X/S page has two consoles to choose between: the
			// desktop and mini PC pages each have one machine, so the field stays
			// hidden there and its required flag off, or the browser would block
			// a send on a control nobody can see.
			if (label) label.hidden = !names.length;
			select.required = names.length > 0;
			select.innerHTML = '<option value="">Select a console</option>' +
				names.map(name => `<option value="${escapeAttr(name)}">${escapeHtml(consoleLabel(name))}</option>`).join('');
		}

		function openReport(prefillGame) {
			const root = ensureReportModal();
			const form = root.querySelector('#compat-report-form');
			form.reset();

			form.elements.platform.innerHTML = sortedPlatformKeys
				.map(key => `<option value="${key}">${escapeHtml(platformRegistry[key].name)}</option>`)
				.join('');
			form.elements.platform.value = currentPlatformSlug || sortedPlatformKeys[0];

			fillReportGames(root, form.elements.platform.value);
			syncReportConsole(form);

			syncReportEmulators(root);
			syncReportStatuses(root);
			if (prefillGame) form.elements.game.value = prefillGame;

			root.hidden = false;
			void root.offsetWidth;
			root.classList.add('is-open');
			document.body.classList.add('compat-panel-open');
			form.elements.game.focus({ preventScroll: true });
		}

		function closeReport() {
			const root = document.getElementById('compat-report-root');
			if (!root || root.hidden) return;
			root.classList.remove('is-open');
			const panel = document.getElementById('compat-panel-root');
			if (!panel || panel.hidden) document.body.classList.remove('compat-panel-open');
			window.setTimeout(function () {
				if (!root.classList.contains('is-open')) root.hidden = true;
			}, 260);
		}

		// The report form is only on the Series X/S page, so the handler is a
		// no-op elsewhere, where there is no button for it.
		$(document).on('click', '#compat-report-btn', function () {
			if (!rig.reports) return;
			openReport('');
		});

		$(document).on('click', '[data-report-game]', function () {
			if (!rig.reports) return;
			const game = this.getAttribute('data-report-game') || '';
			closeGamePanel();
			openReport(game);
		});

		$(document).on('click', '[data-report-close]', closeReport);

		$(document).on('change', '#compat-report-form select[name="platform"]', function () {
			const root = document.getElementById('compat-report-root');
			allowUnknownTitle = false;
			syncReportEmulators(root);
			syncReportStatuses(root);
			fillReportGames(root, this.value);
		});

		$(document).on('change', '#compat-report-form select[name="status"]', function () {
			syncReportNotesRequirement(this.form);
		});

		$(document).on('input', '#compat-report-form input[name="game"]', function () {
			allowUnknownTitle = false;
			const root  = document.getElementById('compat-report-root');
			const title = this.value.trim();
			if (catalogueTimer) window.clearTimeout(catalogueTimer);
			// Long enough not to fire on every keystroke, short enough that the
			// answer is usually in hand before Send is pressed, so an unknown
			// title costs the send nothing.
			if (!root || !title || title.length < 3) return;
			catalogueTimer = window.setTimeout(function () {
				// Read the field again: the form may have been sent and reset
				// since the keystroke, and a sent report needs no check.
				const form = document.getElementById('compat-report-form');
				if (!form) return;
				const value = form.elements.game.value.trim();
				const platform = form.elements.platform.value;
				if (!value || value.length < 3 || !platform) return;
				if (knownTitleFor(platform, value)) return;
				if (Object.prototype.hasOwnProperty.call(catalogueCache, foldTitle(value))) return;
				catalogueLookup(value);
			}, 700);
		});

		// A title is committed when the field loses focus or a suggestion is
		// picked. If the covers index knows it on another console, the platform
		// box is moved to that console (one candidate) or the choice is offered
		// (several), so a report cannot go in under the wrong platform by
		// accident.
		$(document).on('change', '#compat-report-form input[name="game"]', function () {
			const root  = document.getElementById('compat-report-root');
			const form  = this.form;
			if (!root || !form) return;
			const value    = this.value.trim();
			const platform = form.elements.platform.value;
			if (!value || value.length < 3 || !platform) return;
			if (knownTitleFor(platform, value)) return;
			const elsewhere = reportPlatformsFor(value, platform);
			if (!elsewhere.length) return;

			const only = elsewhere.length === 1 ? reportPlatformKey(elsewhere[0]) : '';
			if (only && only !== platform) {
				form.elements.platform.value = only;
				allowUnknownTitle = false;
				syncReportEmulators(root);
				syncReportStatuses(root);
				fillReportGames(root, only);
				setReportStatus(root,
					'Switched to ' + platformLabel(elsewhere[0]) + ', where the site has this game. Change it back if that is wrong.',
					'');
				return;
			}

			askReportPlatform(root, form, { game: value, platform: platform }, elsewhere);
		});

		$(document).on('change', '#compat-report-form select[name="emulator"]', function () {
			syncReportOtherEmulator(this.form);
			if (this.value === '__other') this.form.elements.emulator_other.focus();
		});

		// A report is filed into a sheet, so its title is checked against the
		// platform's list first. A near miss asks once instead of sending a
		// second spelling of a game the tab already has; a genuinely new game
		// is sent as typed, after that one question.
		let allowUnknownTitle = false;
		let catalogueTimer = null;

		function askReportTitle(root, form, data, prompt) {
			const el = root.querySelector('#compat-report-status');
			if (!el) return;
			const suggestions = prompt.suggestions || [];
			const pick = function (label, title, plain) {
				const button = document.createElement('button');
				button.type = 'button';
				button.className = 'compat-report-suggest' + (plain ? ' is-plain' : '');
				button.textContent = label;
				button.addEventListener('click', function () {
					if (title) form.elements.game.value = title;
					allowUnknownTitle = !title;
					setReportStatus(root, '', '');
					$(form).trigger('submit');
				});
				return button;
			};

			el.textContent = '';
			el.className = 'compat-report-status is-error';
			el.appendChild(document.createTextNode(prompt.message || ''));
			suggestions.forEach(function (title, index) {
				if (index > 0) {
					el.appendChild(document.createTextNode(index === suggestions.length - 1 ? ' or ' : ', '));
				}
				el.appendChild(pick(title, title, false));
			});
			if (suggestions.length) el.appendChild(document.createTextNode('? '));
			el.appendChild(pick(prompt.confirm || 'Send it as a new game', '', true));
		}

		// The typed game is on other consoles: name the platforms the site's IGDB
		// index has for it and offer to switch the form to one, which also
		// re-fills the emulator, status and console lists for that platform.
		// This is not a warning to click past: the index is IGDB's own platform
		// list, so "X is not on X" means the report as typed is wrong. There is
		// deliberately no "Send it anyway", or the check would be a suggestion.
		function askReportPlatform(root, form, data, platforms) {
			const el = root.querySelector('#compat-report-status');
			if (!el) return;
			const names = platforms.map(platformLabel);
			const switchable = platforms.filter(function (slug) {
				return !!reportPlatformKey(slug);
			});

			el.textContent = '';
			el.className = 'compat-report-status is-error';
			el.appendChild(document.createTextNode(
				'"' + data.game + '" is not on ' + platformLabel(data.platform) +
				'. The site has it on ' + names.join(', ') + '. '
			));

			const switchTo = function (slug) {
				const key = reportPlatformKey(slug);
				if (!key) return;
				form.elements.platform.value = key;
				allowUnknownTitle = false;
				syncReportEmulators(root);
				syncReportStatuses(root);
				fillReportGames(root, key);
				setReportStatus(root, '', '');
				$(form).trigger('submit');
			};

			switchable.forEach(function (slug) {
				const button = document.createElement('button');
				button.type = 'button';
				button.className = 'compat-report-suggest';
				button.textContent = 'Report it on ' + platformLabel(slug);
				button.addEventListener('click', function () { switchTo(slug); });
				el.appendChild(button);
			});

			// A game the site only has on a platform this page cannot switch to
			// leaves no button at all, so say what to do instead of a dead end.
			if (!switchable.length) {
				el.appendChild(document.createTextNode(
					'Pick another game, or change the platform to one above.'
				));
			}
		}

		// A verdict from the catalogue: a real game sends straight away (the
		// sheet not having it yet is the point of the report), anything else
		// asks once before filing it.
		function applyCatalogueVerdict(root, form, data, verdict) {
			if (!verdict || verdict.found) {
				allowUnknownTitle = true;
				setReportStatus(root, '', '');
				$(form).trigger('submit');
				return;
			}
			const suggestions = verdict.suggestions || [];
			askReportTitle(root, form, data, {
				message: suggestions.length
					? '"' + data.game + '" is not a game I can find. Did you mean '
					: 'I cannot find a game called "' + data.game + '" anywhere. ',
				suggestions: suggestions,
				confirm: 'Send it anyway'
			});
		}

		$(document).on('submit', '#compat-report-form', function (e) {
			e.preventDefault();
			const form = this;
			if (typeof form.reportValidity === 'function' && !form.reportValidity()) return;

			const root = document.getElementById('compat-report-root');
			const data = {
				game:     form.elements.game.value.trim(),
				platform: form.elements.platform.value,
				emulator: form.elements.emulator.value === '__other'
					? form.elements.emulator_other.value.trim()
					: form.elements.emulator.value.trim(),
				status:   form.elements.status.value,
				version:  form.elements.version.value.trim(),
				notes:    form.elements.notes.value.trim(),
				console:  form.elements.console ? form.elements.console.value.trim() : '',
				name:     form.elements.name.value.trim()
			};
			// Match the typed words against the spelling the site already uses,
			// so the sheet does not collect five casings of the same game. The
			// tidied text goes back into the form, so what is sent is what is
			// on screen.
			tidyReport(data);
			form.elements.game.value  = data.game;
			form.elements.notes.value = data.notes;
			form.elements.name.value  = data.name;

			if (!data.game) return;

			// Series X/S reports carry the console in the sheet's Tested On
			// column, so a send without one would file a blank there. The select
			// is required, but a browser that ignores a required control it is
			// not showing would otherwise get past it.
			if (rig.consoles && rig.consoles.length && !data.console) {
				setReportStatus(root, 'Choose the console you tested on.', 'error');
				if (form.elements.console) form.elements.console.focus();
				return;
			}

			// The platform check runs on every submit, including one the reporter
			// reached through "Send it as a new game": the covers index may know
			// the title on other consoles, and a hand-typed spelling is not a
			// reason to file it on a platform the game is not on. A title the tab
			// already lists is settled, so the index cannot block it.
			if (!knownTitleFor(data.platform, data.game)) {
				const elsewhere = reportPlatformsFor(data.game, data.platform);
				if (elsewhere.length) {
					askReportPlatform(root, form, data, elsewhere);
					return;
				}
			}

			if (!allowUnknownTitle) {
				// First the platform's own list: a near miss there is a typo of a
				// game this tab already has, and answering costs no request.
				const close = titleSuggestions(data.platform, data.game, 3);
				if (close.length) {
					const tab = platformRegistry[data.platform] ? platformRegistry[data.platform].name : data.platform;
					askReportTitle(root, form, data, {
						message: '"' + data.game + '" is not on ' + tab + '. Did you mean ',
						suggestions: close,
						confirm: 'Send it as a new game'
					});
					return;
				}
				// A title this tab already lists is settled: it goes straight
				// out, with no catalogue request at all.
				if (!knownTitleFor(data.platform, data.game)) {
					// Not on this tab: it may simply be a game the sheet has not
					// got yet, so check that it is a game at all before filing it.
					// The answer is usually already cached from typing.
					const held = catalogueCache[foldTitle(data.game)];
					if (held) {
						applyCatalogueVerdict(root, form, data, held);
						return;
					}
					setReportStatus(root, 'Checking that "' + data.game + '" is a game...', '');
					catalogueLookup(data.game).then(function (verdict) {
						const panel = document.getElementById('compat-report-root');
						if (!panel || panel.hidden) return;
						applyCatalogueVerdict(root, form, data, verdict);
					});
					return;
				}
			}
			if (!data.notes && (data.status || '').trim().toLowerCase() !== 'playable') {
				setReportStatus(root,
					'Add a description of how it runs. Only a Playable report can skip it.',
					'error');
				if (form.elements.notes) form.elements.notes.focus();
				return;
			}

			if (reportsToday(data.game) >= REPORT_LIMIT) {
				setReportStatus(root,
					'You have already sent ' + REPORT_LIMIT + ' reports for ' + data.game + ' today. Try again tomorrow.',
					'error');
				return;
			}

			const platformName = platformRegistry[data.platform]
				? platformRegistry[data.platform].name
				: data.platform;

			const submit = form.querySelector('.compat-report-submit');
			const label  = submit ? submit.textContent : '';
			if (submit) { submit.disabled = true; submit.textContent = 'Sending…'; }
			setReportStatus(root, '', '');

			// The sheet bridge takes plain text: a JSON content type would make the
			// browser send a CORS preflight, which the Apps Script endpoint does
			// not answer. It parses the body itself either way.
			const usingSheet = !!REPORTS_ENDPOINT;
			const fields = {
				game: data.game,
				platform: platformName,
				emulator: data.emulator || 'Not given',
				tested_on: data.console || 'Not given',
				status: data.status,
				version: data.version || 'Not given',
				notes: data.notes,
				reported_by: data.name || 'Anonymous'
			};
			const queuePayload = Object.assign({
				action: 'report',
				platform_slug: data.platform,
				rig: rigKey,
				submitted_at: new Date().toISOString()
			}, fields);
			const mailPayload = Object.assign({
				_subject: 'Compatibility report: ' + data.game + ' (' + platformName + ')',
				_template: 'table'
			}, fields);

			// One POST with its own timeout. The form service can hang without
			// ever resolving, which used to leave the button on "Sending…" for
			// good, and the queue's fallback needs a live signal of its own
			// rather than the one that just timed out.
			const post = function (url, payload, contentType) {
				const controller = typeof AbortController === 'function' ? new AbortController() : null;
				const timeout = controller
					? window.setTimeout(function () { controller.abort(); }, REPORT_TIMEOUT)
					: null;
				const done = function () { if (timeout) window.clearTimeout(timeout); };
				return fetch(url, {
					method: 'POST',
					headers: { 'Content-Type': contentType, 'Accept': 'application/json' },
					signal: controller ? controller.signal : undefined,
					// keepalive lets the request finish if the tab is closed or the
					// page navigates while it is still in flight.
					keepalive: true,
					body: JSON.stringify(payload)
				})
					.then(function (r) {
						if (!r.ok) throw new Error('HTTP ' + r.status);
						return r.json().catch(function () { return {}; });
					}, function (err) { done(); throw err; })
					.then(function (res) {
						done();
						if (res && (String(res.success) === 'false' || res.ok === false)) {
							throw new Error(res.message || res.error || 'Send failed');
						}
						return res;
					}, function (err) { done(); throw err; });
			};

			// The review queue is an Apps Script web app on a fixed deployment
			// URL, so a stale or retired deployment answers 404 and takes the
			// queue down with it. A report is too much typing to lose to that: if
			// the queue refuses it, the same report goes to the inbox instead.
			const toQueue = usingSheet
				? post(REPORTS_ENDPOINT, queuePayload, 'text/plain;charset=utf-8')
					.then(function () { return 'queue'; })
					.catch(function (err) {
						console.warn('Report queue unavailable (' + (err && err.message) + '); emailing the report instead.');
						return post(REPORT_ENDPOINT, mailPayload, 'application/json')
							.then(function () { return 'inbox'; });
					})
				: post(REPORT_ENDPOINT, mailPayload, 'application/json')
					.then(function () { return 'inbox'; });

			// The Apps Script queue takes seconds to answer, so the form thanks the
			// reporter as soon as the report is on its way instead of holding the
			// button until the sheet has written it. Only a failed send speaks
			// again, and the typed report stays in the form until it is accepted.
			setReportStatus(root,
				'Thanks, your report is on its way. It shows on the game straight away, marked unverified until I check it.',
				'success');

			toQueue
				.then(function (via) {
					recordReport(data.game);
					form.reset();
					form.elements.platform.value = currentPlatformSlug || sortedPlatformKeys[0];
					syncReportEmulators(root);
					syncReportStatuses(root);
					// The snapshot predates this report, so the queue answers.
					if (rig.reports) loadLiveReports();
					if (via !== 'queue') {
						setReportStatus(root,
							'Thanks, your report is in. The review queue is offline just now, so it went to my inbox instead.',
							'success');
					}
				})
				.catch(function () {
					setReportStatus(root,
						'Could not send that just now. Try again in a moment, or email it instead.',
						'error',
						reportMailto(data, platformName));
				})
				.then(function () {
					if (submit) { submit.disabled = false; submit.textContent = label; }
				});
		});

		$(document).on('keydown', function (e) {
			if (e.key === 'Escape' || e.keyCode === 27) {
				closeReport();
				closeGamePanel();
			}
		});

		// ── Video cross-referencing (updated with regex extractor rule) ──
		const TITLE_ALIASES = {
			"bayonetta origins cereza and lost demon": "bayonetta origins",
			"diablo iii eternal collection": "diablo iii",
			"touch detective 2 5": "touch detective",
			"touch detective 3": "touch detective",
			"shin megami tensei v vengeance": "shin megami tensei v"
		};
		// Edition markers that describe the same game (stripped iteratively on both sides
		// before comparing, so "Deluxe/HD/Remastered" suffixes never break a match).
		const EDITION_WORDS = /\b(game of the year|definitive edition|complete edition|enhanced edition|ultimate edition|eternal collection|goty|remastered|remaster|deluxe|enhanced|hd|edition)\b/g;
		function normaliseTitle(str) {
			let s = (str || "").toLowerCase().replace(/&/g, " and ");
			s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
			// Letters and numbers in any script, so a Japanese upload title is
			// compared as written instead of folding to nothing.
			s = s.replace(/[^\p{L}\p{N}]+/gu, " ");
			s = s.replace(/\bthe\b/g, " ");
			s = s.replace(/\s+/g, " ").trim();
			let prev = null;
			while (prev !== s) {
				prev = s;
				s = s.replace(EDITION_WORDS, " ").replace(/\s+/g, " ").trim();
			}
			return TITLE_ALIASES[s] || s;
		}
		// The same match is used for the card badge and for each test block in
		// the drawer, so both point at the same video.
		function findVideoFor(title, emuKeywords, excludeKeywords) {
			if (!externalVideoCache || externalVideoCache.length === 0) return null;

			const gameTitle      = (title || "").replace(/▶ Watch Test/g, "");
			const cleanGameTitle = normaliseTitle(gameTitle);
			if (!cleanGameTitle) return null;
			// IGDB keeps the Japanese and fan-translated names beside the English
			// one, so an upload titled with either still finds this row. The sheet
			// spelling stays the first key, and TITLE_ALIASES remains the
			// hand-written fallback normaliseTitle applies to every key.
			const altTitleKeys = coverAltNamesFor(gameTitle)
				.map(normaliseTitle)
				.filter(function (key) { return key && key !== cleanGameTitle; });

			return externalVideoCache.find(vid => {
					if (!vid.title || !vid.id) return false;
					const ytTitle = vid.title.toLowerCase();

					// Exact validation via explicit header title pattern evaluation logic
					const extracted = ytTitle.match(/^is\s+(.+?)\s+playable\?/i);
					if (!extracted) return false;
					const videoGameTitle = normaliseTitle(extracted[1]);

					const hardwareMatches   = (rig.videoTags || []).some(function (tag) {
						return ytTitle.includes(tag);
					});
					const structuralMatches = videoGameTitle === cleanGameTitle ||
						altTitleKeys.indexOf(videoGameTitle) !== -1;
		
					let platformIsolates = false;
					if (emuKeywords && emuKeywords.includes("native")) {
						// A native game is uploaded under the distro the rig runs:
						// SteamOS on the desktop, Bazzite on the mini PC.
						const nativeTags = rig.nativeTags || ["steamos"];
						platformIsolates = nativeTags.some(function (tag) {
							return ytTitle.includes(tag);
						});
					} else if (emuKeywords && Array.isArray(emuKeywords)) {
						platformIsolates = emuKeywords.some(k => ytTitle.includes(k.toLowerCase()));
					}
		
					let containsExcluded = false;
					if (excludeKeywords && Array.isArray(excludeKeywords)) {
						containsExcluded = excludeKeywords.some(f => ytTitle.includes(f.toLowerCase()));
					}
		
					return hardwareMatches && structuralMatches && platformIsolates && !containsExcluded;
				}) || null;
		}

		function autoLinkCardVideos() {
			if (!externalVideoCache || externalVideoCache.length === 0) return;

			document.querySelectorAll('.compat-card').forEach(card => {
				const titleEl = card.querySelector('.card-game-title');
				if (!titleEl) return;

				// The badge belongs to the result the card shows, not to the tab's
				// filter: a folded card's best test picks the emulator whose video
				// it links (so an xbased result links the xbased upload).
				const group    = currentGroups[parseInt(card.dataset.group, 10)];
				const bestRow  = group ? group.best : null;
				const emulator = bestRow ? (bestRow["Emulator"] || "").trim() : currentEmulator;

				const matchedVideo = findVideoFor(
					titleEl.innerText,
					emulatorKeywordsFor(currentConfig, emulator),
					emulatorExcludesFor(currentConfig, emulator)
				);

				if (matchedVideo) {
					const container = card.querySelector('.video-container');
					if (container && !container.querySelector('.vault-video-link')) {
						const videoLink = document.createElement('a');
						videoLink.href = `https://youtu.be/${matchedVideo.id}`;
						videoLink.target = "_blank";
						videoLink.className = "vault-video-link";
						videoLink.innerHTML = '<i class="fas fa-play"></i>';
						videoLink.title = "Watch Test Video";
						container.appendChild(videoLink);
					}
				}
			});
		}

		// ── Routing ──────────────────────────────────────────────────────
		function handleRouting() {
			const hash = window.location.hash.toLowerCase().replace('#', '').trim();
			if (hash && platformRegistry[hash]) {
				selectPlatform(hash, false);
			} else if (sortedPlatformKeys.length > 0) {
				selectPlatform(sortedPlatformKeys[0], false);
			}
		}

		renderTabs();

		// Responsive breakpoint active pagination update calculation routine
		let lastPageSize = getPageSize();
		window.addEventListener('resize', () => {
			const newSize = getPageSize();
			if (newSize !== lastPageSize) {
				lastPageSize = newSize;
				currentPage  = 1;
				renderFilteredCards();
			}
		});

		$(document).on('click', '.excel-tab-btn', function () {
			selectPlatform($(this).data('target'), true);
		});

		$('#mobile-platform-select').on('change', function () {
			selectPlatform($(this).val(), true);
		});

		window.addEventListener('hashchange', handleRouting);
		handleRouting();
		loadCommunityReports();
	});
