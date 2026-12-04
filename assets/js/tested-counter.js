/*
 * Tested-games counter for the Is It Playable data.
 *
 * Counts the rows with a real test result (any status except "untested" / "to
 * be tested" / blank) in the machine's own platforms and exposes:
 *
 *   window.__compatTestedCount   -> number
 *   window.__compatTestedDetails -> { tested, backlog, platforms: [...] }
 *
 * The rows come from assets/data/compat_sheets_<rig>.json, the snapshot that
 * fetch_sheets.py writes. On a compatibility page the table has already
 * fetched that file and publishes it as window.__compatSheets, so the counter
 * reuses it instead of downloading the same data again. A page that names
 * data-rig="all" (the numbers page) counts every machine: the three snapshots
 * are read together and a title tested on any of them counts once, so the
 * site-wide figure is games rather than machine-tests.
 *
 * Consumers can listen for the "compat-tested-count" event.
 */
(function () {
  'use strict';

  // Every machine the site carries a page for, in the order of the nav.
  var RIGS = ['7950x', 'beelink-gtr6', 'series-x-s'];

  function rigOfPage() {
    var host = document.querySelector('[data-rig]');
    var key = host ? (host.getAttribute('data-rig') || '') : '';
    return key || '7950x';
  }

  var rigKey = rigOfPage();

  function publish(details) {
    details.rig = rigKey;
    window.__compatTestedCount = details.tested;
    window.__compatTestedDetails = details;
    var evt;
    try { evt = new CustomEvent('compat-tested-count', { detail: details }); }
    catch (e) { evt = document.createEvent('CustomEvent'); evt.initCustomEvent('compat-tested-count', false, false, details); }
    document.dispatchEvent(evt);
  }

  function columnIndex(columns, names) {
    for (var i = 0; i < names.length; i++) {
      var at = columns.indexOf(names[i]);
      if (at >= 0) return at;
    }
    return -1;
  }

  function isUntested(status) {
    return !status || status === 'to be tested' || status === 'to-be-tested' || status === 'untested';
  }

  // One platform's rows as { game, tested }, so the single-machine and
  // site-wide counts read the sheet the same way.
  function platformRows(entry) {
    var columns = (entry.columns || []).map(function (h) { return String(h).trim().toLowerCase(); });
    var gameCol = columnIndex(columns, ['game title', 'game']);
    var statusCol = columnIndex(columns, ['status', 'emulation status']);
    if (gameCol < 0) return [];

    var rows = [];
    (entry.rows || []).forEach(function (row) {
      var game = String(row[gameCol] == null ? '' : row[gameCol]).trim();
      if (!game) return;
      var status = statusCol < 0 ? '' : String(row[statusCol] == null ? '' : row[statusCol]).trim().toLowerCase();
      rows.push({ game: game, tested: !isUntested(status) });
    });
    return rows;
  }

  // One platform's rows, counted into the shared totals.
  function countPlatform(entry, totals) {
    var tested = 0;
    platformRows(entry).forEach(function (row) {
      if (row.tested) { totals.tested++; tested++; } else totals.backlog++;
    });
    if (tested > 0) totals.platforms.push(entry.name || '');
  }

  function publishPlatforms(platforms) {
    if (!platforms) return false;
    var totals = { tested: 0, backlog: 0, platforms: [] };
    Object.keys(platforms).forEach(function (slug) {
      countPlatform(platforms[slug] || {}, totals);
    });
    publish(totals);
    return true;
  }

  // A title tested on any machine counts once, and only counts as backlog when
  // no machine has tested it yet: the numbers page reports games, not the sum
  // of every machine's copy of the sheet.
  function publishAllRigs(snapshots) {
    var tested = Object.create(null);
    var platforms = [];
    var seenPlatform = Object.create(null);

    snapshots.forEach(function (data) {
      var map = (data && data.platforms) || {};
      Object.keys(map).forEach(function (slug) {
        var entry = map[slug] || {};
        var testedHere = false;
        platformRows(entry).forEach(function (row) {
          var key = row.game.toLowerCase().replace(/\s+/g, ' ').trim();
          if (!key) return;
          if (row.tested) { tested[key] = true; testedHere = true; }
          else if (!(key in tested)) tested[key] = false;
        });
        var name = entry.name || '';
        if (testedHere && name && !seenPlatform[name]) {
          seenPlatform[name] = true;
          platforms.push(name);
        }
      });
    });

    var totals = { tested: 0, backlog: 0, platforms: platforms };
    Object.keys(tested).forEach(function (key) {
      if (tested[key]) totals.tested++;
      else totals.backlog++;
    });
    publish(totals);
  }

  function fetchJSON(key) {
    return fetch('/assets/data/compat_sheets_' + key + '.json')
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }

  function fetchSnapshot() {
    if (rigKey === 'all') {
      Promise.all(RIGS.map(fetchJSON)).then(function (snapshots) {
        // One failed file should not blank the page: count what arrived.
        if (snapshots.some(Boolean)) publishAllRigs(snapshots);
      });
      return;
    }

    fetchJSON(rigKey).then(function (data) { publishPlatforms(data && data.platforms); });
  }

  function load() {
    if (publishPlatforms(window.__compatSheets)) return;

    var done = false;
    function onReady(event) {
      if (done) return;
      done = true;
      document.removeEventListener('compat-sheets-ready', onReady);
      publishPlatforms(event.detail);
    }
    document.addEventListener('compat-sheets-ready', onReady);

    // The table owns that request. If it is not on this page, or its snapshot
    // never arrives, read the file here rather than waiting indefinitely.
    window.setTimeout(function () {
      if (done) return;
      done = true;
      document.removeEventListener('compat-sheets-ready', onReady);
      fetchSnapshot();
    }, 2500);
  }

  // The bar is decoration next to the table, so it runs once the page is up
  // rather than competing with the first paint and the platform data.
  function schedule() {
    if (window.requestIdleCallback) window.requestIdleCallback(load, { timeout: 2000 });
    else setTimeout(load, 300);
  }

  window.__compatTestedCount = null;
  window.__compatTestedDetails = null;

  if (document.readyState === 'complete') schedule();
  else window.addEventListener('load', schedule, { once: true });
})();
