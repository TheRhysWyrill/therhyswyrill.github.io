---
layout: default
title: "Video Vault"
permalink: /content/
position: 3
---
<div class="vault-page">
	<div class="isolated-cinematic-card">
		<div class="billboard-overlay"></div>
		<div class="billboard-title-card">
			<h1>Video Vault</h1>
			<p class="billboard-subtitle">
				A comprehensive digital vault for edited Complete Journeys, emulation performance logs, complete longplays, and raw livestream archives. Explore the collection to see how games hold up across various systems and setups.
			</p>
		</div>
	</div>
	
	<div class="vault-fluid-row vault-fluid-row--tabs">
	<div class="channel-tabs">
	<button class="tab-btn active" onclick="switchChannel('trw')">
		TRW (Complete Journeys)
		</button>
	<button class="tab-btn" onclick="switchChannel('iip')">
		Is It Playable? (Performance)
		</button>
	<button class="tab-btn" onclick="switchChannel('tga')">
		The Gaming Archive (Longplays)
		</button>
	<button class="tab-btn" onclick="switchChannel('vods')">
		Full Livestream VODs
		</button>
	</div>
	</div>
	
	<div class="vault-fluid-row">
	<hr style="border: 0; height: 1px; background: linear-gradient(to right, rgba(255,255,255,0), rgba(255,255,255,0.1), rgba(255,255,255,0)); margin: 15px 0 20px 0;">
	</div>
	
	<div class="vault-fluid-row" id="vault-content-container">
	<div class="vault-header-wrapper">
		<div>
	<h2 id="channel-title">Complete Journeys &amp; Playthroughs</h2>
	<p id="channel-description">Edited Complete Journeys, plus the full playlist for each numbered playthrough. Streams and VOD recordings live on their own tab.</p>
	<p id="vault-progress" class="vault-progress" aria-live="polite"></p>
	<p id="vault-result-count" class="sr-only" role="status" aria-live="polite"></p>
		</div>
	<div class="vault-header-search">
		<input type="text" id="vault-search" class="vault-search-input" placeholder="Filter videos..." oninput="handleSearch()">
		<div class="vault-header-controls">
			<label class="vault-unwatched-toggle"><input type="checkbox" id="unwatched-only"> Unwatched only</label>
			<select id="vault-sort" class="vault-filter-select" onchange="handleSortChange()">
				<option value="newest" selected>Release date (Newest)</option>
				<option value="oldest">Release date (Oldest)</option>
				<option value="alpha">A–Z</option>
			</select>
		</div>
		</div>
	</div>
	
	<div id="video-vault-grid">
	</div>
	
	<div id="pagination-container" class="pagination-controls">
			<!-- JavaScript will dynamically inject the chevrons and numbers here -->
		</div>
	</div>
	
	<script src="/assets/js/pagination.js" defer></script>
	<script>
	{% comment %} Complete Journeys videos cross-link to their written reviews
	(TRW tab only — performance logs, longplays and VODs never match). {% endcomment %}
	const reviewUrlByTitle = {
	{%- assign review_pages = site.pages | where: "layout", "review" -%}
	{%- for r in review_pages %}
	{{ r.game_title | downcase | jsonify }}: {{ r.url | jsonify }}{%- unless forloop.last %},{% endunless %}
	{%- endfor %}
	};

	const channelsConfig = {
	trw: { title: "Complete Journeys & Playthroughs", desc: "Edited Complete Journeys, plus the full playlist for each numbered playthrough. Streams and VOD recordings live on their own tab.", tag: "Complete Journey", color: "#9146ff" },
	iip: { title: "Emulation & Proton Testing", desc: "Performance testing to see how emulation holds up and testing how 'plug and play' the Proton compatibility layer is.", tag: "Performance Log", color: "#c0c0c0" },
	tga: { title: "No-Commentary Longplays", desc: "Clean, mostly unedited, no-commentary complete playthroughs.", tag: "Longplay", color: "#d4af37", playlistSuffix: " Full | Gameplay | Longplay | No Commentary | Walkthrough" },
	vods: { title: "Full Livestream VODs", desc: "Unedited stream recordings vaulted permanently from past live streams.", tag: "Live VOD", color: "#a91b1b" }
	};
	
	let videoDatabase = {};
	let trwCards = null;
	// VOD and TGA tabs: one card per multi-part series, pointing at its
	// playlist, built once the playlist snapshot for the channel has loaded.
	let seriesCards = {};
	const PLAYLIST_SOURCES = {
	vods: '/assets/data/playlists_vods.json',
	tga: '/assets/data/playlists_tga.json'
	};
	let currentChannel = localStorage.getItem('vault_channel') || 'trw';
	let currentPage = parseInt(localStorage.getItem('vault_page')) || 1;
	let searchQuery = localStorage.getItem('vault_search') || '';
	let filteredVideos = [];
	let inFlightChannel = null;
	const itemsPerPage = 18;
	// Every tab opens on its newest upload. A previous version defaulted to
	// channel order, so an unknown saved value falls back to the date sort.
	let vaultSort = localStorage.getItem('vault_sort') || 'newest';
	if (['newest', 'oldest', 'alpha'].indexOf(vaultSort) === -1) vaultSort = 'newest';
	// Watched-tracker store: video IDs the viewer has marked as watched,
	// persisted locally so progress survives revisits without any backend.
	const watchedStore = {
	set: new Set(JSON.parse(localStorage.getItem('vault_watched') || '[]')),
	save() { localStorage.setItem('vault_watched', JSON.stringify([...this.set])); },
	has(id) { return this.set.has(id); },
	toggle(id) { this.set.has(id) ? this.set.delete(id) : this.set.add(id); this.save(); }
	};

// YouTube sometimes 404s a size variant it has not generated yet and answers
// with a 120x90 placeholder instead. Step up to the next real size until a
// full frame arrives, so every card shows a real 16:9 thumbnail.	// Normalises a game title for matching: video titles carry suffixes like
	// "| Complete Journey #809" that the review front matter never has.
	function normaliseGameTitle(title) {
	return (title || '')
	.toLowerCase()
	.replace(/\s*[\|\-–—]\s*complete journey.*$/i, '')
	.replace(/\s*[\|\-–—]\s*complete playthrough.*$/i, '')
	.replace(/\s*#\d+\s*$/, '')
	.replace(/[^a-z0-9]+/g, ' ')
	.trim();
	}
	const reviewLookup = {};
	for (const [t, u] of Object.entries(reviewUrlByTitle)) {
	const key = normaliseGameTitle(t);
	if (key && !reviewLookup[key]) reviewLookup[key] = u;
	}
	function findReviewUrl(videoTitle) {
	if (currentChannel !== 'trw') return null; // TRW tab only, never the other channels
	return reviewLookup[normaliseGameTitle(videoTitle)] || null;
	}

	function escapeHtml(value) {
	return String(value == null ? '' : value)
	.replace(/&/g, '&amp;')
	.replace(/</g, '&lt;')
	.replace(/>/g, '&gt;')
	.replace(/"/g, '&quot;');
	}
	function nextThumb(img) {
	const queue = (img.dataset.thumbNext || '').split(',').filter(Boolean);
	if (!queue.length) return;
	const size = queue.shift();
	img.dataset.thumbNext = queue.join(',');
	img.src = 'https://img.youtube.com/vi/' + img.dataset.videoId + '/' + size + '.jpg';
}
	
	// -- URL state sync (shareable / bookmarkable vault views) ----------------
	function syncStateToUrl() {
	if (!window.history || !window.history.replaceState) return;
	const params = new URLSearchParams();
	if (currentChannel !== 'trw') params.set('channel', currentChannel);
	if (searchQuery && searchQuery.trim()) params.set('q', searchQuery.trim());
	if (currentPage > 1) params.set('page', String(currentPage));
	const qs = params.toString();
	window.history.replaceState(null, '', qs ? '?' + qs : window.location.pathname);
	}
	
	function applyStateFromUrl() {
	const params = new URLSearchParams(window.location.search);
	let matched = false;
	
	const channel = params.get('channel');
	if (channel && channelsConfig[channel]) {
	currentChannel = channel;
	matched = true;
	}
	
	const query = params.get('q');
	if (query) {
	searchQuery = query;
	matched = true;
	}
	
	const page = parseInt(params.get('page'), 10);
	if (page > 1) {
	currentPage = page;
	matched = true;
	}
	
	return matched;
	}
	
	
	document.addEventListener("DOMContentLoaded", () => {
	applyStateFromUrl();
	document.getElementById('vault-search').value = searchQuery;
	const sortSel = document.getElementById('vault-sort');
	if (sortSel) { sortSel.value = vaultSort; } // the markup's onchange already calls handleSortChange; adding a listener here too would render twice per change
	const unwatchedBox = document.getElementById('unwatched-only');
	if (unwatchedBox) unwatchedBox.addEventListener('change', () => { currentPage = 1; updateFilteredList(); renderVault(); });
	applyChannelUI(currentChannel);
	loadChannel(currentChannel);
	});
	
	// The TRW tab is a curated list: the Complete Journey playlist plus one
	// card per numbered Playthrough playlist. Raw streams and VOD playlists
	// stay out of it, even though the VOD playlists count towards completion.
	function addDays(iso, days) {
	const d = new Date(iso + 'T00:00:00Z');
	if (isNaN(d.getTime())) return iso;
	d.setUTCDate(d.getUTCDate() + days);
	return d.toISOString().slice(0, 10);
	}

	function journeySortDate(num, known) {
	if (!num || !known || !known.size) return '';
	if (known.has(num)) return known.get(num);
	const nums = [...known.keys()].sort((a, b) => a - b);
	const lo = nums[0], hi = nums[nums.length - 1];
	if (num > hi) return addDays(known.get(hi), num - hi);
	if (num < lo) return addDays(known.get(lo), -(lo - num));
	let best = lo;
	for (const n of nums) {
	if (n <= num) best = n; else break;
	}
	return known.get(best);
	}

	function playthroughSortDate(num, known) {
	if (!num || !known || !known.size) return '';
	if (known.has(num)) return known.get(num);
	const nums = [...known.keys()].sort((a, b) => a - b);
	let best = null;
	for (const n of nums) {
	if (n <= num) best = n; else break;
	}
	if (best == null) best = nums[0];
	// Three days per playthrough is a stable order, not a claim about the
	// real upload date: these dates are used only by the date sort and are
	// never shown on the card.
	return addDays(known.get(best), (num - best) * 3);
	}

	// "... | Part 3/5" or "... | 3/5" marks one video of a multi-part series.
	function partInfo(title) {
	const m = /\|\s*(?:part\s*)?(\d+)\s*\/\s*(\d+)\s*$/i.exec(title || '');
	return m ? { num: Number(m[1]), total: Number(m[2]) } : null;
	}

	// The game name behind a video title: the part marker, the trailing
	// " | ..." segments and a "Full Game" suffix all come off, so the result
	// can be compared with the channel's playlist titles.
	function gameKey(title) {
	let text = (title || '').replace(/\s*\|\s*(?:part\s*)?\d+\s*\/\s*\d+\s*$/i, '');
	while (text.indexOf('|') !== -1) text = text.replace(/\s*\|\s*[^|]*$/, '');
	text = text.replace(/\s*\bfull game\b.*$/i, '').replace(/\s*\bfull\s*$/i, '');
	// A re-release name and a year in brackets are not part of the game's
	// name on the playlist, so they come off before the comparison.
	text = text.replace(/\s*\((?:19|20)\d{2}\)\s*$/, '').replace(/\s*\bremastered\b\s*$/i, '');
	const words = text.replace(/[^a-z0-9]+/gi, ' ').trim().toLowerCase().split(' ').filter(Boolean);
	// "Assassin's Creed II" on the playlist is the same game as "Assassin's
	// Creed 2" on the video, so a trailing roman numeral becomes a digit.
	const roman = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };
	if (words.length > 1 && roman[words[words.length - 1]]) words[words.length - 1] = roman[words[words.length - 1]];
	return words.join(' ');
	}

	function playlistFor(title, byKey) {
	const key = gameKey(title);
	return key && byKey.has(key) ? byKey.get(key) : null;
	}

	// One card per multi-part series, linked to the series playlist. A series
	// with no matching playlist keeps its individual videos instead: a stale
	// snapshot must never make a video unreachable.
	function buildSeriesCards(videos, playlists, config) {
	const byKey = new Map();
	(playlists || []).forEach(p => {
	if (!p || !p.id) return;
	const key = gameKey(p.title);
	if (key && !byKey.has(key)) byKey.set(key, p);
	});

	const order = [];
	const groups = new Map();
	(videos || []).forEach(v => {
	const part = partInfo(v.title);
	const base = (v.title || '').replace(/\s*\|\s*(?:part\s*)?\d+\s*\/\s*\d+\s*$/i, '').replace(/\s+/g, ' ').trim();
	const key = part ? 'series:' + base.toLowerCase() : 'video:' + v.id;
	if (!groups.has(key)) {
	groups.set(key, { base: base, videos: [] });
	order.push(key);
	}
	groups.get(key).videos.push(v);
	});

	const out = [];
	order.forEach(key => {
	const group = groups.get(key);
	const first = group.videos[0];
	const playlist = partInfo(first.title) ? playlistFor(first.title, byKey) : null;
	if (playlist) {
	const dates = group.videos.map(v => v.published).filter(Boolean).sort();
	// The card keeps the channel's own title wording: the VOD tab reuses
	// the series label its videos carry, the TGA tab reuses the longplay
	// suffix after the playlist's game name.
	const label = config.playlistSuffix
	? (playlist.title || group.base) + config.playlistSuffix
	: group.base;
	out.push({
	id: 'playlist:' + playlist.id,
	title: label,
	published: dates[dates.length - 1] || '',
	tag: config.tag,
	thumb: playlist.thumb || first.id,
	url: 'https://www.youtube.com/playlist?list=' + playlist.id,
	searchText: group.videos.map(v => v.title).join(' | ')
	});
	return;
	}
	group.videos.forEach(v => {
	out.push({
	id: v.id,
	title: v.title,
	published: v.published,
	tag: config.tag,
	thumb: v.id,
	url: 'https://www.youtube.com/watch?v=' + v.id
	});
	});
	});
	return out;
	}

	function buildTrwCards(videos, playlists, journeys) {
	const byId = new Map((videos || []).map(v => [v.id, v]));
	const known = new Map();
	(videos || []).forEach(v => {
	const m = /complete journey\s*#(\d+)/i.exec(v.title || '');
	if (m && v.published) known.set(Number(m[1]), v.published);
	});

	const journeyVideos = (journeys && Array.isArray(journeys.videos) && journeys.videos.length)
	? journeys.videos
	: (videos || []).filter(v => /complete journey/i.test(v.title || ''));
	const cards = [];
	const seen = new Set();

	journeyVideos.forEach(v => {
	if (!v || !v.id || seen.has(v.id)) return;
	if (!/complete journey\s*#\d+/i.test(v.title || '')) return;
	seen.add(v.id);
	const meta = byId.get(v.id) || {};
	const numMatch = /complete journey\s*#(\d+)/i.exec(v.title || '');
	const num = numMatch ? Number(numMatch[1]) : null;
	cards.push({
	id: v.id,
	title: v.title || meta.title || '',
	published: meta.published || journeySortDate(num, known),
	tag: 'Complete Journey',
	thumb: v.id,
	url: 'https://www.youtube.com/watch?v=' + v.id
	});
	});

	const knownPlayDates = new Map();
	(playlists || []).forEach(p => {
	const m = /^Playthrough\s*#(\d+)/i.exec(p.title || '');
	if (!m || !p.thumb) return;
	const meta = byId.get(p.thumb);
	if (meta && meta.published) knownPlayDates.set(Number(m[1]), meta.published);
	});

	(playlists || []).forEach(p => {
	const match = /^Playthrough\s*#(\d+)\s*:\s*(.+)$/i.exec(p.title || '');
	if (!match) return;
	const num = Number(match[1]);
	const game = (match[2] || '').replace(/\s*\[Complete\]\s*$/i, '').trim();
	if (!p.id || !game || seen.has(p.id)) return;
	seen.add(p.id);
	const thumbMeta = p.thumb ? byId.get(p.thumb) : null;
	cards.push({
	id: p.id,
	// The number belongs in the name, so a playlist sits beside the numbered
	// Complete Journey videos it continues.
	title: game + ' | Complete Playthrough #' + match[1],
	published: (thumbMeta && thumbMeta.published) || playthroughSortDate(num, knownPlayDates),
	tag: 'Playthrough',
	thumb: p.thumb || p.id,
	url: 'https://www.youtube.com/playlist?list=' + p.id,
	playlist: true
	});
	});

	return cards;
	}

	function channelItems(channelKey) {
	if (channelKey === 'trw') {
	if (trwCards && trwCards.length) return trwCards;
	return (videoDatabase.trw || []).filter(v => /complete journey/i.test(v.title || ''));
	}
	if (seriesCards[channelKey] && seriesCards[channelKey].length) return seriesCards[channelKey];
	return videoDatabase[channelKey] || [];
	}

	// Fetches a channel's data file on demand and caches it for repeat visits
	function loadChannel(channelKey) {
	if (videoDatabase[channelKey]) {
	updateFilteredList();
	renderVault();
	return;
	}
	inFlightChannel = channelKey;
	const grid = document.getElementById('video-vault-grid');
	grid.innerHTML = `<p style="color: #718096; grid-column: 1 / -1; text-align: center; padding: 40px 0;">Loading ${channelsConfig[channelKey].title}...</p>`;
	
	const requests = [fetch(`/assets/data/videos_${channelKey}.json`).then(response => {
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	return response.json();
	})];
	if (channelKey === 'trw') {
	requests.push(fetch('/assets/data/playlists_trw.json').then(r => r.ok ? r.json() : []).catch(() => []));
	requests.push(fetch('/assets/data/complete_journeys.json').then(r => r.ok ? r.json() : null).catch(() => null));
	}
	if (PLAYLIST_SOURCES[channelKey]) {
	requests.push(fetch(PLAYLIST_SOURCES[channelKey]).then(r => r.ok ? r.json() : []).catch(() => []));
	}
	Promise.all(requests)
	.then(([videos, playlists, journeys]) => {
	videoDatabase[channelKey] = videos;
	if (channelKey === 'trw') trwCards = buildTrwCards(videos, playlists || [], journeys);
	else if (PLAYLIST_SOURCES[channelKey]) seriesCards[channelKey] = buildSeriesCards(videos, playlists || [], channelsConfig[channelKey]);
	if (inFlightChannel !== channelKey) return; // user switched away mid-flight
	inFlightChannel = null;
	updateFilteredList();
	renderVault();
	})
	.catch(err => {
	console.error("Error retrieving video logs:", err);
	if (inFlightChannel !== channelKey) return;
	inFlightChannel = null;
	grid.innerHTML = `<p style="color: #718096; grid-column: 1 / -1; text-align: center; padding: 40px 0;">Could not load this channel's archive. Please try again later.</p>`;
	});
	}
	
	function updateFilteredList() {
	const baseVideos = channelItems(currentChannel);
	syncSortAvailability(baseVideos);
	const searchTokens = searchQuery.toLowerCase().split(/\s+/).filter(token => token.length > 0);
	const unwatchedOnly = document.getElementById('unwatched-only') && document.getElementById('unwatched-only').checked;
	
	filteredVideos = applySort(baseVideos.filter(video => {
	// A series card carries every part's title, so a search for any one part
	// still finds the playlist that holds it.
	const titleLower = (video.searchText || video.title || '').toLowerCase();
	if (unwatchedOnly && watchedStore.has(video.id)) return false;
	return searchTokens.every(token => titleLower.includes(token));
}));
	
	localStorage.setItem('vault_channel', currentChannel);
	localStorage.setItem('vault_page', currentPage);
	localStorage.setItem('vault_search', searchQuery);
	}
	
	// Upload dates only exist for the slice of each channel the fetcher has dated
// so far. Rather than leave a date sort that silently reorders nothing, grey
// the options out until there is something to sort by, so an inert control
// reads as unavailable instead of broken.
function syncSortAvailability(videos) {
const sel = document.getElementById('vault-sort');
if (!sel) return;
const dated = videos.some(v => v && v.published);
for (const opt of sel.options) {
if (opt.value !== 'newest' && opt.value !== 'oldest') continue;
opt.disabled = !dated;
opt.textContent = opt.value === 'newest'
? (dated ? 'Release date (Newest)' : 'Release date (no dates yet)')
: (dated ? 'Release date (Oldest)' : 'Release date (no dates yet)');
}
if (!dated && (vaultSort === 'newest' || vaultSort === 'oldest')) {
vaultSort = 'alpha'; // nothing to order by, so fall back to A-Z
localStorage.setItem('vault_sort', vaultSort);
}
sel.value = vaultSort;
sel.title = dated ? '' : 'Upload dates are still being collected for this channel.';
}

function applySort(list) {
	const copy = list.map((v, i) => ({ v: v, i: i, d: v.published || '' }));
	if (vaultSort === 'alpha') {
	copy.sort((a, b) => (a.v.title || '').localeCompare(b.v.title || '') || (a.i - b.i));
	} else if (vaultSort === 'newest' || vaultSort === 'oldest') {
	const dir = vaultSort === 'newest' ? -1 : 1;
	copy.sort((a, b) => {
	const da = a.d, db = b.d;
	if (da && db) return (da < db ? -dir : da > db ? dir : 0) || (a.i - b.i);
	if (da) return -1; // a dated upload outranks an undated one
	if (db) return 1;
	return a.i - b.i; // both undated: keep the channel's own order
	});
	}
	return copy.map(entry => entry.v);
	}
	function handleSortChange() {
	vaultSort = document.getElementById('vault-sort').value;
	localStorage.setItem('vault_sort', vaultSort);
	currentPage = 1;
	updateFilteredList();
	renderVault();
	}
	function renderProgress() {
	const listable = channelItems(currentChannel);
	const done = listable.filter(v => watchedStore.has(v.id)).length;
	const el = document.getElementById('vault-progress');
	if (el) el.textContent = done + ' / ' + listable.length + ' watched';
	}

	// Screen-reader announcement of the filtered/total vault count.
	let vaultAnnounceTimer = null;
	function announceVaultResults(count, total) {
	const el = document.getElementById('vault-result-count');
	if (!el) return;
	clearTimeout(vaultAnnounceTimer);
	const msg = count === total ? total + ' videos in this tab'
		: count === 1 ? '1 video matches' : count + ' of ' + total + ' videos match';
	vaultAnnounceTimer = setTimeout(() => { el.textContent = msg; }, 350);
	}
	function toggleWatched(event, videoId) {
	event.preventDefault();
	event.stopPropagation();
	watchedStore.toggle(videoId);
	const btn = event.currentTarget;
	const on = watchedStore.has(videoId);
	btn.classList.toggle('is-watched', on);
	btn.setAttribute('aria-pressed', on ? 'true' : 'false');
	btn.lastChild.textContent = on ? ' Watched' : ' Mark watched';
	renderProgress();
	if (document.getElementById('unwatched-only').checked) {
	currentPage = 1;
	updateFilteredList();
	renderVault();
	}
	}
	function renderVault() {
	const grid = document.getElementById('video-vault-grid');
	const config = channelsConfig[currentChannel];
	
	document.getElementById('channel-title').innerText = config.title;
	document.getElementById('channel-description').innerText = config.desc;
	
	const totalPages = Math.ceil(filteredVideos.length / itemsPerPage) || 1;
	if (currentPage > totalPages) currentPage = totalPages;
	if (currentPage < 1) currentPage = 1;
	syncStateToUrl();
	
	const start = (currentPage - 1) * itemsPerPage;
	const end = start + itemsPerPage;
	const activePageVideos = filteredVideos.slice(start, end);
	
	grid.innerHTML = '';
	renderProgress();
	announceVaultResults(filteredVideos.length, channelItems(currentChannel).length);
	
	if (activePageVideos.length === 0) {
		grid.innerHTML = `<p style="color: #718096; grid-column: 1 / -1; text-align: center; padding: 40px 0;">No matching entries found.</p>`;
		setupPagination(totalPages);
		return;
	}
	
	activePageVideos.forEach(video => {
	const card = document.createElement('div');
	card.className = 'media-card';
	card.style.cssText = 'background: rgba(20, 24, 33, 0.4); border: 1px solid rgba(255, 255, 255, 0.05); border-radius: 8px; overflow: hidden;';
	// Real <img> with lazy loading instead of a background-image so the browser can defer offscreen thumbnails
	const href = video.url || `https://www.youtube.com/watch?v=${video.id}`;
	const thumb = video.thumb || video.id;
	const tag = video.tag || config.tag;
	card.innerHTML = `
	<a href="${href}" target="_blank" rel="noopener" style="text-decoration: none;">
	<img src="https://img.youtube.com/vi/${thumb}/mqdefault.jpg" alt="${escapeHtml(video.title)} thumbnail" loading="lazy" decoding="async" width="320" height="180" data-video-id="${thumb}" data-thumb-next="hq720,maxresdefault" onload="if (this.naturalWidth < 320) nextThumb(this)" onerror="nextThumb(this)" style="width: 100%; height: auto; display: block; border-bottom: 1px solid rgba(255,255,255,0.05);">
	</a>
	<div style="padding: 12px;">
	<span style="display: inline-block; color: ${config.color}; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.4px; padding: 2px 9px; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 999px;">${escapeHtml(tag)}</span>
	<h4 style="color: #fff; font-size: 13px; margin: 7px 0 0 0; font-weight:600; line-height: 18px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; height: 35.56px;">${escapeHtml(video.title)}</h4>
	<button type="button" class="watched-toggle${watchedStore.has(video.id) ? ' is-watched' : ''}" aria-pressed="${watchedStore.has(video.id)}" onclick="toggleWatched(event, '${video.id}')">&#10003;&nbsp;${watchedStore.has(video.id) ? 'Watched' : 'Mark watched'}</button>
	${(() => {
	const reviewUrl = findReviewUrl(video.title);
	return reviewUrl ? `<a href="${reviewUrl}" style="display: inline-block; margin-top: 8px; margin-left: 8px; color: #a78bfa; font-size: 12px; line-height: 16px; font-weight: 600; text-decoration: none;">&#9998;&nbsp;Review</a>` : '';
	})()}
	</div>
	`;
	grid.appendChild(card);
	});
	
	setupPagination(totalPages);
	}
	
	function setupPagination(totalPages) {
	const container = document.getElementById('pagination-container');
	
	window.setupPaginationNav({
		container: container,
		totalPages: totalPages,
		currentPage: currentPage,
		activeColor: channelsConfig[currentChannel].color,
		onPageChange: (targetPage) => {
			currentPage = targetPage;
			localStorage.setItem('vault_page', currentPage);
			renderVault();
			document.getElementById('vault-content-container').scrollIntoView({ behavior: 'smooth' });
		}
	});
	}
	
	function handleSearch() {
	searchQuery = document.getElementById('vault-search').value;
	currentPage = 1; 
	updateFilteredList();
	renderVault();
	}
	
	function switchChannel(channelKey) {
	currentChannel = channelKey;
	currentPage = 1;
	searchQuery = '';
	document.getElementById('vault-search').value = '';
	
	applyChannelUI(channelKey);
	loadChannel(channelKey);
	}
	
	function applyChannelUI(channelKey) {
	const config = channelsConfig[channelKey];
	const tabs = document.querySelectorAll('.tab-btn');
	const keys = Object.keys(channelsConfig);
	
	tabs.forEach((btn, idx) => {
	btn.classList.toggle('active', keys[idx] === channelKey);
	});
	
	// Per-channel accent color consumed by the .tab-btn.active and
	// pagination .is-active styles instead of inline JS styling
	document.querySelector('.vault-page').style.setProperty('--tab-accent', config.color);
	}
	
	function changePage(direction) {
	currentPage += direction;
	localStorage.setItem('vault_page', currentPage);
	renderVault();	document.getElementById('vault-content-container').scrollIntoView({ behavior: 'smooth' });
	}
	// Keyboard shortcuts: "/" focuses the filter box, arrow keys paginate.
	document.addEventListener('keydown', function (e) {
	const t = e.target;
	if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
	if (e.key === '/') {
	e.preventDefault();
	const box = document.getElementById('vault-search');
	if (box) { box.focus(); box.select(); }
	return;
	}
	if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
	const nav = document.querySelector('.pagination-nav');
	if (!nav || nav.offsetParent === null) return;
	const btns = nav.querySelectorAll('.pagination-btn');
	if (!btns.length) return;
	const target = e.key === 'ArrowLeft' ? btns[0] : btns[btns.length - 1];
	if (target && !target.classList.contains('is-disabled')) {
	e.preventDefault();
	target.click();
	}
	}
	});
	</script>
</div>