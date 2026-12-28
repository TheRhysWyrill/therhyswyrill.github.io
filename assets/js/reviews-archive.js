/*
 * Reviews archive: filters, sort, search and in-page paging.
 *
 * The build writes the archive pages themselves (twenty cards each), so this
 * file is not needed to browse: with script off the page links work. It starts
 * on the first use of a control, fetches /reviews-cards.json once, appends the
 * cards the current page does not already show, and then filters, sorts,
 * searches and pages over the whole archive in place.
 *
 * Page level numbers come from the grid's data attributes, written by
 * _includes/reviews-archive.html:
 *   data-page-size      cards per page
 *   data-archive-page   which page this document is
 *   data-archive-root   /reviews/, the address a filtered view lives on
 */
(function () {
'use strict';

  // One HTML escape for the card markup built here and the search highlights,
  // which run in different scopes.
  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Keep the sticky filter bar flush under the sticky navbar. The navbar's
  // height comes from percentage padding, so it changes with the viewport
  // width and can't be hard-coded; read it live and hand it to CSS.
  (function () {
    const bar = document.querySelector('.reviews-header-container');
    const nav = document.querySelector('.site-header');
    if (!bar || !nav) return;
    const sync = () => bar.style.setProperty('--sticky-offset', nav.offsetHeight + 'px');
    sync();
    window.addEventListener('resize', sync, { passive: true });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(sync);
  })();
  // ── All the other cards, fetched only when a control needs them ────────
  // Every page of the archive is built as real markup, so browsing, refresh
  // and back all work with script off. The filters, sort and search do look at
  // the whole archive, so they need every card: this loads the index once, on
  // the first use of a control or straight away for a deep link, and adds only
  // the cards the current page does not already show.
  //
  // It emits the same card markup the build does — see cardHtml below, and
  // the "one markup skeleton" spec that holds the two together.
  //
  // window.reviewsArchive.whenReady(cb) runs cb once the index has settled,
  // one way or the other: a failed fetch downgrades the archive to the
  // build-rendered first page rather than leaving it dead.
  window.reviewsArchive = (function () {
    const grid = document.querySelector('.archive-grid');
    if (!grid) return { activate: function () { return Promise.resolve(); }, whenReady: function (cb) { cb(); } };

    const SRC = '/reviews-cards.json';
    const FETCH_TIMEOUT_MS = 8000;

    let settleCallbacks = [];
    let settled = false;
    let loadPromise = null;

    const VERDICTS = {
      'recommended': { glyph: '\u2713', label: 'Recommended' },
      'not-sure': { glyph: '\u2013', label: 'Not Sure' },
      'not-recommended': { glyph: '\u2717', label: 'Not Recommended' }
    };

    function cardHtml(c) {
      const slug = String(c.verdict || '').toLowerCase().replace(/ /g, '-');
      const verdict = VERDICTS[slug] || { glyph: '?', label: '' };
      // Same shape as the build-time card in _includes/review-card.html.
      const full = esc(c.image);
      const coverImg = c.image
        ? '<img src="' + full + '" alt="" class="archive-card-img" loading="lazy" decoding="async" width="1280" height="720" onerror="this.parentNode.classList.add(\'archive-card-image-missing\');this.remove()" />'
        : '<div class="archive-card-placeholder">No Art Available</div>';
      // Genre and year sit in the card body, always readable, the same way
      // the build card renders them. The wrappers stay even when both are
      // empty, so the two renderers keep one shape.
      const pills =
        '<div class="archive-card-meta"><div class="archive-card-pills">' +
        (c.genre ? '<span class="archive-card-pill archive-card-pill--genre" title="' + esc(c.genre) + '">' + esc(c.genre) + '</span>' : '') +
        (c.year ? '<span class="archive-card-pill archive-card-pill--year">' + esc(c.year) + '</span>' : '') +
        '</div></div>';
      const summary = c.summary
        ? '<p class="archive-card-summary">' + esc(c.summary) + '</p>'
        : '';
      const written = c.date_label
        ? '<div class="archive-card-inline-date"><span>' + esc(c.date_label) + '</span></div>'
        : '';
      return '<a href="' + esc(c.url) + '" class="game-archive-card game-archive-card--compact"' +
        ' title="' + esc(c.title) + '"' +
        ' data-date="' + esc(c.date) + '" data-year="' + esc(c.year) + '"' +
        ' data-platform="' + esc(c.platform) + '" data-genre="' + esc(c.genre) + '"' +
        ' data-verdict="' + esc(slug) + '">' +
        '<div class="archive-card-image-wrap">' + coverImg +
        '<span class="archive-verdict-tag archive-badge-' + esc(slug) + '" role="img" aria-label="Verdict: ' + esc(verdict.label) + '" title="Verdict: ' + esc(verdict.label) + '"><span aria-hidden="true">' + verdict.glyph + '</span></span>' +
        '<span class="archive-card-platform">' + esc(c.platform) + '</span>' +
        '</div>' +
        '<div class="archive-card-details">' +
        '<h3 class="archive-card-title">' + esc(c.title) + '</h3>' + pills + summary + written +
        '</div></a>';
    }

    function settle() {
      settled = true;
      const waiting = settleCallbacks;
      settleCallbacks = [];
      waiting.forEach(function (cb) { cb(); });
    }

    function load() {
      if (loadPromise) return loadPromise;
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let timer = null;
      if (controller) {
        timer = setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS);
      }
      loadPromise = fetch(SRC, controller ? { signal: controller.signal } : undefined)
        .then(function (response) {
          if (!response.ok) throw new Error('HTTP ' + response.status);
          return response.json();
        })
        .then(function (cards) {
          if (!Array.isArray(cards) || !cards.length) return;
          // This document already renders one page of cards and the index
          // holds every review, so add only the ones not on the page.
          const onPage = new Set(
            Array.prototype.map.call(grid.querySelectorAll('.game-archive-card'), function (card) {
              return card.getAttribute('href');
            })
          );
          const missing = cards.filter(function (card) {
            return card && card.url && !onPage.has(card.url);
          });
          if (missing.length) grid.insertAdjacentHTML('beforeend', missing.map(cardHtml).join(''));
        })
        .catch(function (error) {
          // Nothing here is needed to read the first page, so this is a
          // downgrade rather than a failure: the archive initialises with the
          // build-rendered cards instead of staying dead.
          console.warn('reviews archive: card index unavailable', error);
        })
        .then(function () {
          if (timer) clearTimeout(timer);
          settle();
        });
      return loadPromise;
    }

    // A deep link has to be right on arrival. Everything else waits for an
    // actual change, so a visitor who only reads the pages never downloads
    // the index at all.
    const ARCHIVE_PARAMS = ['sort', 'year', 'platform', 'genre', 'verdict', 'q', 'page'];
    const params = new URLSearchParams(window.location.search);
    const controls = document.querySelector('.filter-controls-group');

    function activate() {
      return load();
    }

    if (ARCHIVE_PARAMS.some(function (key) { return params.has(key); })) {
      activate();
    } else if (controls) {
      ['change', 'input', 'pointerdown'].forEach(function (type) {
        controls.addEventListener(type, activate, { once: true, passive: true });
      });
      // "Surprise me" needs every card, and its own handler only exists after
      // the index settles. Catch the first press here and finish the job.
      controls.addEventListener('click', function (event) {
        if (settled) return;
        const target = event.target instanceof Element ? event.target.closest('#surprise-review') : null;
        if (!target) return;
        activate().then(function () {
          const all = Array.from(grid.querySelectorAll('.game-archive-card'));
          if (!all.length) return;
          const pick = all[Math.floor(Math.random() * all.length)];
          window.location.href = pick.getAttribute('href');
        });
      });
    }

    return {
      activate: activate,
      whenReady: function (cb) {
        if (settled) cb();
        else settleCallbacks.push(cb);
      }
    };
  })();
  document.addEventListener("DOMContentLoaded", function () {
    // The cards come first: the filters, the sort order, the pagination and
    // the search all read the grid, so the archive is wired up once the card
    // index has settled rather than on DOMContentLoaded.
    window.reviewsArchive.whenReady(initArchive);
  });

  function initArchive() {
    const searchInput = document.getElementById("live-search");
    const pageIndicator = document.getElementById("pageIndicator");
    const paginationNav = document.getElementById("paginationNav");

    // Zero results used to leave an empty grid and nothing else. The message
    // reuses the Reset button's handler, so both paths clear the same state.
    const emptyReset = document.getElementById("archive-empty-reset");
    if (emptyReset) {
      emptyReset.addEventListener("click", function () {
        const reset = document.getElementById("reset-filters");
        if (reset) reset.click();
      });
    }

    const filterYear = document.getElementById("filter-year");
    const filterPlatform = document.getElementById("filter-platform");
    const filterGenre = document.getElementById("filter-genre");
    const filterVerdict = document.getElementById("filter-verdict");
    const liveResults = document.getElementById("reviews-result-count");

    // Each card's title, lowercased, computed once. Search is title-only, and
    // the cache keeps typing cheap across 635 cards.
    const haystacks = new WeakMap();
    function cardHaystack(card) {
      let text = haystacks.get(card);
      if (text === undefined) {
        const title = card.querySelector(".archive-card-title");
        text = (title ? title.textContent : "").toLowerCase().trim();
        haystacks.set(card, text);
      }
      return text;
    }

    // What the last filter pass matched, so "Surprise me" picks from the
    // archive the visitor is actually looking at.
    let lastFilteredCards = null;

    // The result line is the archive's status line: visible, so the count is
    // never blank, and the polite live region as well. Only the first write is
    // immediate; the rest are debounced so fast typing does not queue an
    // announcement per keystroke.
    let announceTimer = null;
    let announced = false;
    function announceResults(text) {
      if (!liveResults) return;
      clearTimeout(announceTimer);
      // The build writes the first line, so the first update after the archive
      // takes over has to land now: a deep link would otherwise show the
      // unfiltered total for a moment.
      if (!announced) {
        announced = true;
        liveResults.textContent = text;
        return;
      }
      announceTimer = setTimeout(function () { liveResults.textContent = text; }, 300);
    }

    // The grid carries the page size, which page this document is, how many
    // pages there are and where a filtered view lives, so the build and this
    // script cannot drift apart.
    const gridEl = document.querySelector(".archive-grid");
    const itemsPerPage = parseInt(gridEl && gridEl.dataset.pageSize, 10) || 20;
    const archiveRoot = (gridEl && gridEl.dataset.archiveRoot) || "/reviews/";
    // This document is one page of the archive, so start where it says.
    let currentPage = parseInt(gridEl && gridEl.dataset.archivePage, 10) || 1;

    // Search is title-only on purpose. Genre, platform, year and verdict all
    // have dropdowns, and a body match buries the game the visitor typed.

    // ── Search-match highlighting ───────────────────────────────────────────
    // The title is what search matches, so the title is what gets marked. The
    // original text is parked on the card so clearing the box restores it.
    function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
    function clearHighlights(cards) {
      cards.forEach(card => {
        const title = card.querySelector(".archive-card-title");
        if (title && card.dataset.origTitle !== undefined) {
          title.textContent = card.dataset.origTitle;
          delete card.dataset.origTitle;
        }
      });
    }
    function highlightMatches(cards, query) {
      if (!query) return;
      const re = new RegExp(escapeRegExp(query), "i");
      cards.forEach(card => {
        const title = card.querySelector(".archive-card-title");
        if (!title) return;
        if (card.dataset.origTitle === undefined) card.dataset.origTitle = title.textContent;
        const text = card.dataset.origTitle;
        if (!re.test(text)) return;
        const escapedQuery = escapeRegExp(esc(query));
        title.innerHTML = esc(text).replace(new RegExp(escapedQuery, "gi"), m => "<mark class=\"search-hit\">" + m + "</mark>");
      });
    }
    // ── URL state sync (shareable / bookmarkable filter views) ──────────
    const VALID_SORTS = ["alpha-asc", "alpha-desc", "date-desc", "date-asc", "release-desc", "release-asc"];
    const DEFAULT_SORT = "date-desc"; // reviews are dated by the final stream date, so newest-first is the natural landing view
    
    function syncStateToUrl() {
      if (!window.history || !window.history.replaceState) return;
      const params = new URLSearchParams();
      const sort = document.getElementById("sort-order").value;
      if (sort && sort !== DEFAULT_SORT) params.set("sort", sort);
      if (filterYear.value) params.set("year", filterYear.value);
      if (filterPlatform.value) params.set("platform", filterPlatform.value);
      if (filterGenre.value) params.set("genre", filterGenre.value);
      if (filterVerdict.value) params.set("verdict", filterVerdict.value);
      const query = searchInput ? searchInput.value.trim() : "";
      if (query) params.set("q", query);
      if (currentPage > 1) params.set("page", String(currentPage));
      const qs = params.toString();
      // A filtered view lives on the archive root, whatever page the visitor
      // started from, so a reload or a shared link lands on filtered page 1.
      const filtered = qs.split("&").some(function (pair) {
        return pair !== "" && pair.indexOf("page=") !== 0;
      });
      const base = filtered ? archiveRoot : window.location.pathname;
      window.history.replaceState(null, "", qs ? base + "?" + qs : base);
    }
    
    function applyStateFromUrl() {
      const params = new URLSearchParams(window.location.search);
      let matched = false;
      
      const sort = params.get("sort");
      if (sort && VALID_SORTS.indexOf(sort) !== -1) {
        document.getElementById("sort-order").value = sort;
        matched = true;
      }
      
      function applySelect(select, key) {
        const value = params.get(key);
        if (!value) return false;
        for (let i = 0; i < select.options.length; i++) {
            if (select.options[i].value === value) {
              select.value = value;
              return true;
            }
        }
        return false;
      }
      
      if (applySelect(filterYear, "year")) matched = true;
      if (applySelect(filterPlatform, "platform")) matched = true;
      if (applySelect(filterGenre, "genre")) matched = true;
      if (applySelect(filterVerdict, "verdict")) matched = true;
      
      const query = params.get("q");
      if (query) {
        if (searchInput) searchInput.value = query;
        matched = true;
      }
      
      const page = parseInt(params.get("page"), 10);
      if (page > 1) {
        currentPage = page;
        matched = true;
      }
      
      return matched;
    }
    

    function getSeriesKeyAndNumber(card) {
      const titleEl = card.querySelector('.archive-card-title') || card;
      let cleanTitle = titleEl.innerText.toLowerCase().trim();
      cleanTitle = cleanTitle.replace(/\s*[:|-]?\s*(remastered|remake|edition|game of the year|goty)$/i, '').trim();
      const match = cleanTitle.match(/(.*?)\s*(?:(?:\b\d+\b)|(?:\b[ivxlcdm]+\b))$/i);
      if (match) {
        const base = match[1].replace(/[:|-]\s*$/, '').trim();
        const numPart = cleanTitle.replace(base, '').match(/\d+/);
        const num = numPart ? parseInt(numPart[0], 10) : 2; 
        return { base: base, num: num };
      }
      return { base: cleanTitle, num: 1 };
    }

    // Equal keys get the same order the page markup has: URL ascending, which
    // is what the build's date groups use. Without this, a tie falls back to
    // the order the cards happen to sit in, and that starts with this page's
    // cards rather than the first page's.
    function compareHref(a, b) {
      const ha = a.getAttribute("href") || "";
      const hb = b.getAttribute("href") || "";
      return ha < hb ? -1 : ha > hb ? 1 : 0;
    }

    function sortDOMCards() {
      const parentContainer = document.querySelector(".archive-grid");
      const currentCards = document.querySelectorAll(".game-archive-card");
      if (currentCards.length === 0) return;

      const sortBy = document.getElementById("sort-order").value;

      const sortedCardsArray = Array.from(currentCards).sort((a, b) => {
        if (sortBy === "date-desc" || sortBy === "date-asc") {
          const dateA = new Date(a.dataset.date || "2000-01-01");
          const dateB = new Date(b.dataset.date || "2000-01-01");
          return (sortBy === "date-desc" ? dateB - dateA : dateA - dateB) || compareHref(a, b);
        } 
        
        if (sortBy === "release-desc" || sortBy === "release-asc") {
          const yearA = parseInt(a.dataset.year, 10) || 0;
          const yearB = parseInt(b.dataset.year, 10) || 0;
          return (sortBy === "release-desc" ? yearB - yearA : yearA - yearB) || compareHref(a, b);
        }

        if (sortBy === "alpha-asc" || sortBy === "alpha-desc") {
          const itemA = getSeriesKeyAndNumber(a);
          const itemB = getSeriesKeyAndNumber(b);
          
          if (itemA.base < itemB.base) return sortBy === "alpha-asc" ? -1 : 1;
          if (itemA.base > itemB.base) return sortBy === "alpha-asc" ? 1 : -1;
          
          return (sortBy === "alpha-asc" ? itemA.num - itemB.num : itemB.num - itemA.num) || compareHref(a, b);
        }
        return compareHref(a, b);
      });

      sortedCardsArray.forEach(card => parentContainer.appendChild(card));
    }
    
    document.getElementById("sort-order").addEventListener("change", () => {
      currentPage = 1;
      sortDOMCards();
      updatePagination();
      syncStateToUrl();
      updateResetVisibility();
    });

    // Cards are hidden with an inline !important display, because the grid's
    // own rules are !important too. Only the cards that change are touched, so
    // filtering no longer rewrites the style attribute of all 635 of them.
    function applyCardVisibility(allCards, visibleCards) {
      const visible = new Set(visibleCards);
      allCards.forEach(card => {
        const shouldShow = visible.has(card);
        const shown = card.style.display !== "none";
        if (shouldShow !== shown) {
          card.style.setProperty("display", shouldShow ? "" : "none", "important");
        }
      });
    }

    // The review pages read this order for their prev/next buttons. It used to
    // be written on every keystroke; one write per settled filter is enough.
    let orderSaveTimer = null;
    function saveReviewOrder(urls) {
      clearTimeout(orderSaveTimer);
      orderSaveTimer = setTimeout(function () {
        try { localStorage.setItem('custom_review_order', JSON.stringify(urls)); } catch (e) {}
      }, 400);
    }

    // ── Counts inside the dropdowns ────────────────────────────────────────
    // Every option says how many reviews it would return with the other
    // filters and the search left as they are, so the facet you are looking at
    // ignores its own choice (and its placeholder counts the whole archive).
    // The work is one pass per facet over the cards, not one pass per option,
    // which keeps a full recount cheap enough to run on every keystroke.
    const FACETS = [
      { id: "filter-genre", attr: "genre", split: true },
      { id: "filter-platform", attr: "platform", split: false },
      { id: "filter-year", attr: "year", split: false },
      { id: "filter-verdict", attr: "verdict", split: false }
    ];

    function cardValues(card, facet) {
      const raw = (card.dataset[facet.attr] || "").trim();
      if (!facet.split) return raw;
      return raw.split(",").map(function (value) { return value.trim(); }).filter(Boolean);
    }

    function updateFacetCounts(cards, query) {
      const selected = {};
      FACETS.forEach(function (facet) {
        const select = document.getElementById(facet.id);
        if (select) selected[facet.id] = select.value;
      });

      // Only the cards the search matches take part: a count is a count of
      // results, and every facet already respects the box.
      const rows = [];
      Array.prototype.forEach.call(cards, function (card) {
        if (query && !cardHaystack(card).includes(query)) return;
        const row = {};
        FACETS.forEach(function (facet) { row[facet.attr] = cardValues(card, facet); });
        rows.push(row);
      });

      FACETS.forEach(function (facet) {
        const select = document.getElementById(facet.id);
        if (!select) return;

        const counts = Object.create(null);
        let total = 0;

        rows.forEach(function (row) {
          let passes = true;
          FACETS.forEach(function (other) {
            if (other.id === facet.id) return;
            const wanted = selected[other.id];
            if (!wanted) return;
            const values = row[other.attr];
            if (other.split ? values.indexOf(wanted) === -1 : values !== wanted) passes = false;
          });
          if (!passes) return;
          total += 1;
          const own = facet.split ? row[facet.attr] : [row[facet.attr]];
          own.forEach(function (value) {
            if (value) counts[value] = (counts[value] || 0) + 1;
          });
        });

        Array.prototype.forEach.call(select.options, function (option) {
          // Keep the wording once, so repeated updates cannot stack counts.
          if (!option.hasAttribute("data-label")) {
            option.setAttribute("data-label", option.textContent.trim());
          }
          const label = option.getAttribute("data-label");
          const count = option.value === "" ? total : (counts[option.value] || 0);
          option.textContent = label + " (" + count + ")";
        });
      });
    }

    function updatePagination(options) {
      const sortedCards = document.querySelectorAll(".game-archive-card");
      const query = searchInput ? searchInput.value.toLowerCase().trim() : "";
      const selYear = filterYear.value;
      const selPlatform = filterPlatform.value;
      const selGenre = filterGenre.value;
      const selVerdict = filterVerdict.value;
      
      const filteredCards = Array.from(sortedCards).filter(card => {
        // Title only: every other field already has a dropdown, and a summary
        // or body match buried the game the visitor was typing.
        let matchesSearch = !query || cardHaystack(card).includes(query);
        const matchesYear = !selYear || card.dataset.year === selYear;
        const matchesPlatform = !selPlatform || card.dataset.platform === selPlatform;
        
        const cardGenre = card.dataset.genre || "";
        // Exact match against each comma-separated tag, not a substring test.
        // `includes` made "Horror" swallow the Survival Horror reviews (76
        // instead of 65) and "Adventure" pull in "Narrative Adventure", while
        // the dropdown it drives is built from the same split — so the filter
        // and its own options disagreed.
        const cardGenres = cardGenre.split(",").map(g => g.trim());
        const matchesGenre = !selGenre || cardGenres.includes(selGenre);
        const matchesVerdict = !selVerdict || card.dataset.verdict === selVerdict;
      
        return matchesSearch && matchesYear && matchesPlatform && matchesGenre && matchesVerdict;
      });
      
      // Counts in the dropdowns, from the same filters and search.
      updateFacetCounts(sortedCards, query);

      const currentUrls = filteredCards.map(card => {
        try { return new URL(card.href).pathname; } catch(e) { return card.getAttribute('href'); }
      });
      lastFilteredCards = filteredCards;
      saveReviewOrder(currentUrls);

      const emptyState = document.getElementById("archive-empty");
      if (emptyState) {
        const isEmpty = filteredCards.length === 0;
        emptyState.hidden = !isEmpty;
        if (isEmpty) {
          const detail = document.getElementById("archive-empty-detail");
          const typed = searchInput ? searchInput.value.trim() : "";
          if (detail) {
            detail.textContent = typed
              ? 'Nothing matches "' + typed + '". Try a broader term, or clear the filters.'
              : "No reviews match the selected filters.";
          }
        }
      }

      const totalPages = Math.ceil(filteredCards.length / itemsPerPage);
      // A shared/bookmarked URL can point past the last page - clamp back into range
      if (currentPage > totalPages) currentPage = Math.max(totalPages, 1);

      // "Showing 21 to 40 of 635 matching reviews" says where the visitor is in
      // the archive, which a bare total never did.
      if (filteredCards.length === 0) {
        announceResults("No matching reviews");
      } else if (totalPages <= 1) {
        announceResults(filteredCards.length === 1 ? "1 matching review" : filteredCards.length + " matching reviews");
      } else {
        const firstShown = (currentPage - 1) * itemsPerPage + 1;
        const lastShown = Math.min(currentPage * itemsPerPage, filteredCards.length);
        announceResults("Showing " + firstShown + " to " + lastShown + " of " + filteredCards.length + " matching reviews");
      }
      // Clear marks across the whole grid, not just the cards about to be
      // shown: a card marked a moment ago can be on another page now, and it
      // would come back with the mark still in its title.
      clearHighlights(sortedCards);

      if (filteredCards.length === 0 || totalPages <= 1) {
        if (paginationNav) paginationNav.style.setProperty("display", "none", "important");
        applyCardVisibility(sortedCards, filteredCards);
        highlightMatches(filteredCards, query);
        return;
      }
      
      if (paginationNav) {
        paginationNav.style.setProperty("display", "flex", "important");
      }
      
      const start = (currentPage - 1) * itemsPerPage;
      const end = start + itemsPerPage;
      const pageCards = filteredCards.slice(start, end);
      applyCardVisibility(sortedCards, pageCards);
      highlightMatches(pageCards, query);
      
      if (pageIndicator) {
        window.setupPaginationNav({
          container: pageIndicator,
          totalPages: totalPages,
          currentPage: currentPage,
          activeColor: "#252e36",
          onPageChange: (targetPage) => {
            currentPage = targetPage;
            updatePagination({ focusFirst: true });
            syncStateToUrl();
          }
        });
      }

      if (options && options.focusFirst && pageCards[0]) {
        // The re-render removes the button that was pressed, so focus would
        // fall back to the body. Give it to the first card of the new page.
        window.scrollTo(0, 0);
        pageCards[0].focus({ preventScroll: true });
      }
    }

    [filterYear, filterPlatform, filterGenre, filterVerdict].forEach(select => {
      select.addEventListener("change", () => {
        currentPage = 1;
        updatePagination();
        syncStateToUrl();
        updateResetVisibility();
      });
    });
    
    if (searchInput) {
      searchInput.addEventListener("input", function () {
        currentPage = 1;
        updatePagination();
        syncStateToUrl();
        updateResetVisibility();
      });
    }

    // Reset is only relevant when something is actually set; shown/hidden
    // as sort, filters or search change.
    function updateResetVisibility() {
      const hasSort = document.getElementById("sort-order").value !== DEFAULT_SORT;
      const hasFilters = filterYear.value !== "" || filterPlatform.value !== "" ||
        filterGenre.value !== "" || filterVerdict.value !== "";
      const hasSearch = searchInput ? searchInput.value.trim() !== "" : false;
      if (resetFiltersBtn) resetFiltersBtn.hidden = !(hasSort || hasFilters || hasSearch);
      if (clearSearchBtn) clearSearchBtn.hidden = !hasSearch;
      updateChips();
    }

    // ── Active-filter chips: one removable pill per non-default filter ────
    function chipLabel(select) {
      const opt = select.options[select.selectedIndex];
      return opt ? opt.textContent : "";
    }
    function updateChips() {
      const wrap = document.getElementById("active-chips");
      if (!wrap) return;
      const chips = [];
      const sortSel = document.getElementById("sort-order");
      if (sortSel.value !== DEFAULT_SORT) chips.push({ kind: "sort", label: "Sort: " + chipLabel(sortSel) });
      if (filterYear.value) chips.push({ kind: "year", label: "Year: " + chipLabel(filterYear) });
      if (filterPlatform.value) chips.push({ kind: "platform", label: "Platform: " + chipLabel(filterPlatform) });
      if (filterGenre.value) chips.push({ kind: "genre", label: "Genre: " + chipLabel(filterGenre) });
      if (filterVerdict.value) chips.push({ kind: "verdict", label: "Verdict: " + chipLabel(filterVerdict) });
      if (searchInput && searchInput.value.trim()) chips.push({ kind: "search", label: "\u201C" + searchInput.value.trim() + "\u201D" });

      wrap.hidden = chips.length === 0;
      // Built as nodes, not as an HTML string: the search chip's label is the
      // text the visitor typed, and a shared link brings it in through ?q=, so
      // pasting it into innerHTML ran whatever markup it contained.
      wrap.textContent = "";
      chips.forEach(function (c) {
        const chip = document.createElement("span");
        chip.className = "active-chip";
        chip.dataset.kind = c.kind;
        chip.appendChild(document.createTextNode(c.label));
        const clear = document.createElement("button");
        clear.type = "button";
        clear.className = "chip-clear";
        clear.dataset.kind = c.kind;
        clear.setAttribute("aria-label", "Remove " + c.label + " filter");
        clear.textContent = "\u00d7";
        chip.appendChild(clear);
        wrap.appendChild(chip);
      });
    }

    function clearChip(kind) {
      currentPage = 1;
      if (kind === "sort") {
        document.getElementById("sort-order").value = DEFAULT_SORT;
        sortDOMCards();
      } else if (kind === "year") { filterYear.value = ""; }
      else if (kind === "platform") { filterPlatform.value = ""; }
      else if (kind === "genre") { filterGenre.value = ""; }
      else if (kind === "verdict") { filterVerdict.value = ""; }
      else if (kind === "search") { if (searchInput) searchInput.value = ""; }
      updatePagination();
      syncStateToUrl();
      updateResetVisibility();
    }

    document.addEventListener("click", function (e) {
      const btn = e.target.closest ? e.target.closest(".chip-clear") : null;
      if (btn) { e.preventDefault(); clearChip(btn.dataset.kind); }
    });

    const resetFiltersBtn = document.getElementById("reset-filters");
    const clearSearchBtn = document.getElementById("clear-search");
    if (resetFiltersBtn) {
      resetFiltersBtn.addEventListener("click", function () {
        document.getElementById("sort-order").value = DEFAULT_SORT;
        filterYear.value = "";
        filterPlatform.value = "";
        filterGenre.value = "";
        filterVerdict.value = "";
        if (searchInput) searchInput.value = "";
        currentPage = 1;
        sortDOMCards();
        updatePagination();
        syncStateToUrl();
        updateResetVisibility();
      });
    }

    if (clearSearchBtn) {
      clearSearchBtn.addEventListener("click", function () {
        if (searchInput) searchInput.value = "";
        currentPage = 1;
        updatePagination();
        syncStateToUrl();
        updateResetVisibility();
        if (searchInput) searchInput.focus();
      });
    }

    // Surprise me: jump to a uniformly random review across the whole archive
    const surpriseBtn = document.getElementById("surprise-review");
    if (surpriseBtn) {
      surpriseBtn.addEventListener("click", function () {
        // Only what the filters match: a card the visitor filtered out is a
        // surprise for the wrong reason.
        const all = lastFilteredCards && lastFilteredCards.length
          ? lastFilteredCards
          : Array.from(document.querySelectorAll(".game-archive-card"));
        if (!all.length) return;
        const pick = all[Math.floor(Math.random() * all.length)];
        window.location.href = pick.getAttribute("href");
      });
    }

    // The address is the state now: the page path (or ?page=) says which page
    // this is, so there is nothing to restore from an earlier visit.
    applyStateFromUrl();

    sortDOMCards();
    updatePagination();
    syncStateToUrl();
    updateResetVisibility();

    // Cards present, filters populated, URL state applied: the archive is up.
    document.documentElement.dataset.archiveReady = "true";
  }

  // Clickable genre/year pills: cards are <a> elements (so real nested links
  // are invalid HTML) — intercept clicks on the pills and navigate to the
  // filtered archive instead of the review. Registered outside initArchive
  // because the build-rendered first page carries pills and has to stay
  // clickable while the rest of the card index is still on its way.
  document.addEventListener("click", function (e) {
    const genre = e.target.closest ? e.target.closest(".archive-card-pill--genre") : null;
    const year = e.target.closest ? e.target.closest(".archive-card-pill--year") : null;
    if (!genre && !year) return;
    const card = (genre || year).closest(".game-archive-card");
    if (!card) return;
    e.preventDefault();
    e.stopPropagation();
    if (genre) {
      const first = (card.dataset.genre || "").split(",")[0].trim();
      if (first) window.location.href = "/reviews/?genre=" + encodeURIComponent(first);
    } else if (year) {
      const y = card.dataset.year || "";
      if (y) window.location.href = "/reviews/?year=" + encodeURIComponent(y);
    }
  });

  // Keyboard shortcuts: "/" focuses the search box, arrow keys paginate.
  document.addEventListener("keydown", function (e) {
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    if (e.key === "/") {
      e.preventDefault();
      const box = document.getElementById("live-search");
      if (box) { box.focus(); box.select(); }
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const nav = document.querySelector(".pagination-nav");
      if (!nav || nav.offsetParent === null) return;
      const btns = nav.querySelectorAll(".pagination-btn");
      if (!btns.length) return;
      const target = e.key === "ArrowLeft" ? btns[0] : btns[btns.length - 1];
      if (target && !target.classList.contains("is-disabled")) {
        e.preventDefault();
        target.click();
      }
    }
  });
})();
