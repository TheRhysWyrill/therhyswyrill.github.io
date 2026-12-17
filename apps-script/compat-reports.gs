/**
 * Is It Playable: report bridge.
 *
 * A static site cannot write to a Google Sheet, so this small Apps Script web
 * app does it. It lives inside the compatibility spreadsheet itself, so there
 * is no server to host and no key to keep.
 *
 * How a report travels:
 *   1. Every submission is appended to the "Reports" tab. That tab is the
 *      review queue: nothing appears on the site yet.
 *   2. Approve it: tick "Reviewed" on the row here, or press Approve on the
 *      site beside that game (step 7 is the review link that unlocks it).
 *      Approving from the site also files the result in the platform tab (onto
 *      the game's own row when it is already there, otherwise as a new row) and
 *      marks the queue row "Moved", so a result ends up in the sheet you edit
 *      and stops being shown as a community report. Un-approving puts the row
 *      back the way it was, or removes it when approval added it.
 *   3. Until it is approved the report still shows on the site, marked
 *      unverified. The official result stays whatever the platform tab says.
 *
 * Setup, once:
 *   1. In the spreadsheet: Extensions > Apps Script. Replace Code.gs with this
 *      file, then Save (disk icon or Ctrl+S).
 *   2. Top right: Deploy > New deployment. Do not use Deploy > Manage
 *      deployments here: that only edits a deployment that already exists.
 *   3. Next to "Select type" click the gear icon and choose "Web app".
 *   4. Under "Deployment configuration":
 *        Description       any text, "reports" is fine
 *        Execute as        Me
 *        Who has access    Anyone
 *      "Anyone with a Google account" is the wrong one: the page posts without
 *      logging in, so that choice rejects every report.
 *   5. Click Deploy. It then asks you to authorize: pick your account, then
 *      Advanced > "Go to ... (unsafe)" > Allow. That warning is normal for
 *      your own script.
 *   6. Copy the "Web app URL" that ends in /exec into REPORTS_ENDPOINT in
 *      assets/js/compat-table.js.
 *   7. Optional: to make a hand-ticked "Reviewed" file the result too, install
 *      the edit trigger once: Triggers (clock icon) > Add trigger > function
 *      onEditReviewed, event source "From spreadsheet", event type "On edit".
 *   8. To approve from the site as well: Project Settings (the gear icon) >
 *      Script Properties > Add script property. Name it REVIEW_TOKEN and put a
 *      long random string in the value. That string is the token in the review
 *      link, which is the page's own URL with ?review=<token> on the end, e.g.
 *      https://therhyswyrill.github.io/compatibility/series-x-s/?review=<token>
 *      Opening that link once unlocks the Approve buttons in that browser, and
 *      the token is kept there. Without it the site cannot approve anything;
 *      ticking "Reviewed" here still works. To revoke it, change the value.
 *      Case and a space at either end are ignored, so a link typed on a
 *      phone still works even if its first letter was capitalised.
 *   9. To have the committed queue catch up within a minute of a report,
 *      instead of at the next hourly run: create a fine-grained personal
 *      access token for this repository with "Contents: Read and write" (a
 *      classic token needs the repo scope), then add it under Project
 *      Settings (the gear icon) > Script Properties as GITHUB_TOKEN. The
 *      script only ever reads it from there, so it is never in this file,
 *      the page or a report. To revoke it, delete the token on GitHub.
 *  10. To fire the video vault sync at 18:15 UK time each day instead of
 *      waiting on GitHub's own cron (which can start hours late): set the
 *      project time zone to London under Project Settings (the gear icon) >
 *      Time zone, then run the vaultSyncTrigger function once from the
 *      editor. It uses GITHUB_TOKEN from step 9. Re-running it replaces the
 *      old trigger instead of adding a second one.
 *
 * If you edit this file later: Deploy > Manage deployments > the pencil icon on
 * the existing deployment > Version: New version > Deploy. The URL stays put.
 *
 * The "Reports" tab is created on first use, with its header. An older tab
 * gets the Reviewed, Moved and Tested On columns added. Nothing else to set up.
 *
 * A submitted title is filed under the spelling the platform tab already uses,
 * so "NFS: Most Wanted" becomes "Need for Speed: Most Wanted" and "GTA3"
 * becomes "Grand Theft Auto III" rather than starting a second spelling of the
 * same game. A title with no match is stored as typed.
 */

var SHEET_NAME   = 'Reports';
var MAX_LENGTH   = 2000;
var REVIEWED_COL = 10;
var MOVED_COL    = 11;
var UNDO_COL     = 12;
var CONSOLE_COL  = 13;
var REJECTED_COL = 14;
var REVIEW_PROP  = 'REVIEW_TOKEN';

// Optional: a fine-grained token with Contents: Read and write (or a classic
// one with the repo scope), kept in Script Properties, lets a report ask the
// snapshot workflow to run now instead of waiting for the hourly run.
var GITHUB_PROP  = 'GITHUB_TOKEN';
var GITHUB_REPO  = 'TheRhysWyrill/therhyswyrill.github.io';
var GITHUB_EVENT = 'report-submitted';
var GITHUB_VAULT_EVENT = 'vault-sync';

var HEADER = [
  'Timestamp', 'Game', 'Platform', 'Platform Slug', 'Emulator',
  'Status', 'Version', 'Notes', 'Reporter', 'Reviewed', 'Moved', 'Moved Undo',
  'Tested On', 'Rejected'
];

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.action === 'verify') return setVerified(body);
    if (body.action && body.action !== 'report') {
      return json({ ok: false, error: 'Unknown action' });
    }

    var game   = text(body.game);
    var status = text(body.status);
    if (!game || !status) {
      return json({ ok: false, error: 'A report needs a game and a status' });
    }
    // Playable needs no write-up, but anything else has to say what happens.
    if (status.toLowerCase() !== 'playable' && !text(body.notes)) {
      return json({ ok: false, error: 'A report for a status other than Playable needs a description' });
    }

    // Tested On is the Series X/S sheet's console column. A report without it
    // would file a blank cell there, so the console is asked for first.
    var slug     = text(body.platform_slug);
    var testedOn = text(body.tested_on);
    if (slug === 'series-x-s' && (!testedOn || testedOn.toLowerCase() === 'not given')) {
      return json({ ok: false, error: 'Choose the console you tested on (Xbox Series X or Series S)' });
    }

    var sheet = reportSheet();
    ensureHeader(sheet);

    // Keep one spelling per game: a title that matches a row in the platform
    // tab is filed under that row's spelling.
    game = canonicalGame(game, text(body.platform_slug), text(body.platform), text(body.emulator));

    sheet.appendRow([
      new Date(),
      game,
      text(body.platform) || text(body.platform_slug),
      text(body.platform_slug),
      text(body.emulator),
      status,
      text(body.version),
      text(body.notes),
      text(body.reported_by) || 'Anonymous',
      false,
      false,
      '',
      testedOn
    ]);

    triggerSnapshotSync();
    return json({ ok: true });
  } catch (err) {
    return json({ ok: false, error: String(err) });
  }
}

function doGet() {
  return json({ ok: true, reports: getReports() });
}

/**
 * Asks the snapshot workflow to run now that a report has landed, so the
 * committed queue catches up in a minute instead of at the next hourly run.
 * It is only a nudge: with no token, or with GitHub unreachable, the report
 * is saved either way and the hourly run still picks it up.
 */
function triggerSnapshotSync() {
  var token = text(PropertiesService.getScriptProperties().getProperty(GITHUB_PROP));
  if (!token) {
    console.warn('No ' + GITHUB_PROP + ' script property, so the snapshot waits for the hourly run.');
    return;
  }

  try {
    var response = UrlFetchApp.fetch('https://api.github.com/repos/' + GITHUB_REPO + '/dispatches', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/vnd.github+json'
      },
      payload: JSON.stringify({ event_type: GITHUB_EVENT }),
      muteHttpExceptions: true
    });

    var code = response.getResponseCode();
    if (code < 200 || code > 299) {
      console.warn('The snapshot dispatch answered ' + code + ', so the hourly run will pick the report up.');
    }
  } catch (err) {
    console.warn('Could not ask the snapshot workflow to run: ' + err);
  }
}

/**
 * Asks the video vault sync workflow to run now. Run once from the editor to
 * install the daily 18:15 trigger (see step 10 at the top of this file).
 * Without GITHUB_TOKEN it logs a warning and adds nothing.
 */
function vaultSyncTrigger() {
  var token = text(PropertiesService.getScriptProperties().getProperty(GITHUB_PROP));
  if (!token) {
    console.warn('No ' + GITHUB_PROP + ' script property, so no vault sync trigger was installed.');
    return;
  }

  var zone = ScriptApp.getScriptTimeZone();
  if (zone !== 'Europe/London') {
    console.warn('Project time zone is ' + zone + ', not Europe/London. Set it under Project Settings so 18:15 lands at 18:15 UK time.');
  }

  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'sendVaultSync') ScriptApp.deleteTrigger(trigger);
  });
  ScriptApp.newTrigger('sendVaultSync')
    .timeBased()
    .everyDays(1)
    .atHour(18)
    .nearMinute(15)
    .create();
  console.log('Vault sync trigger installed for 18:15 (' + zone + ') each day.');
}

/** The trigger's target: sends the vault-sync dispatch to GitHub. */
function sendVaultSync() {
  var token = text(PropertiesService.getScriptProperties().getProperty(GITHUB_PROP));
  if (!token) {
    console.warn('No ' + GITHUB_PROP + ' script property, so the vault sync trigger has nothing to send.');
    return;
  }

  try {
    var response = UrlFetchApp.fetch('https://api.github.com/repos/' + GITHUB_REPO + '/dispatches', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/vnd.github+json'
      },
      payload: JSON.stringify({ event_type: GITHUB_VAULT_EVENT }),
      muteHttpExceptions: true
    });
    var code = response.getResponseCode();
    if (code < 200 || code > 299) {
      console.warn('The vault sync dispatch answered ' + code + '.');
    }
  } catch (err) {
    console.warn('Could not ask the vault sync workflow to run: ' + err);
  }
}

/**
 * Approve (or un-approve) reports from the site. Approving writes the result
 * into the platform tab and marks the queue row "Moved"; the "Reviewed" column
 * you can tick by hand means the same thing. The token comes from the review
 * link and lives in Script Properties, so it is never in the page's source.
 */
function setVerified(body) {
  var expected = reviewToken();
  if (!expected) {
    return json({ ok: false, error: 'No review link is set. Add REVIEW_TOKEN under Project Settings > Script Properties.' });
  }
  var sent = reviewTokenOf(body.token);
  if (sent !== expected) {
    // The owner's own Executions log gets the two lengths and where they
    // part, which tells a stale link from a link with something stuck to
    // it, and never the token itself.
    console.warn('The review link did not match: sent ' + sent.length +
      ' and stored ' + expected.length + ' characters, first difference at ' +
      firstDifference(sent, expected) + '.');
    return json({ ok: false, error: 'That review link is not valid.' });
  }

  var wanted = Array.isArray(body.reports) ? body.reports : [];
  if (!wanted.length) return json({ ok: false, error: 'No reports named' });

  var sheet = reportSheet();
  ensureHeader(sheet);
  var last = sheet.getLastRow();
  if (last < 2) return json({ ok: false, error: 'The queue is empty' });

  var width    = HEADER.length;
  var rows     = sheet.getRange(2, 1, last - 1, width).getValues();
  var value    = body.verified === false ? false : true;
  var rejected = body.rejected === true;
  var picked   = [];

  wanted.forEach(function (entry) {
    var game = text(entry && entry.game).toLowerCase();
    var at   = entry && entry.at ? new Date(entry.at).getTime() : NaN;

    for (var i = 0; i < rows.length; i++) {
      if (text(rows[i][1]).toLowerCase() !== game) continue;
      var rowAt = new Date(rows[i][0]).getTime();
      if (isNaN(at) || Math.abs(rowAt - at) > 1000) continue;
      picked.push(i);
      break;
    }
  });

  if (!picked.length) return json({ ok: false, error: 'That report is no longer in the queue' });

  // Check every tab before writing anything, so a report whose platform has no
  // tab leaves the queue untouched instead of half-approved. Rejecting needs
  // no tab: it only puts an approved row back.
  if (value && !rejected) {
    for (var p = 0; p < picked.length; p++) {
      var queueRow = rows[picked[p]];
      if (platformTarget(queueRow)) continue;
      return json({
        ok: false,
        error: 'No ' + text(queueRow[2] || queueRow[3]) + ' tab to add that report to, so nothing was changed.'
      });
    }
  }

  picked.forEach(function (index) {
    if (rejected) rejectRow(sheet, index + 2);
    else reviewRow(sheet, index + 2, value);
  });

  return json({
    ok: true,
    updated: picked.length,
    moved: value && !rejected ? picked.length : 0,
    rejected: rejected ? picked.length : 0
  });
}

/**
 * Rejects a queue row: the report stops showing on the site, and if it had
 * already been approved into its platform tab that row is put back, so a
 * rejected report never leaves a result behind. The queue row itself is kept,
 * marked Rejected, so an incorrect submission is still on record.
 */
function rejectRow(sheet, rowNumber) {
  var width = HEADER.length;
  var row   = sheet.getRange(rowNumber, 1, 1, width).getValues()[0];

  if (isTrue(row[MOVED_COL - 1])) {
    var target = platformTarget(row);
    var undo   = parseUndo(row[UNDO_COL - 1]);
    if (target && undo) undoReport(row, target, undo);
    row[MOVED_COL - 1] = false;
    row[UNDO_COL - 1]  = '';
  }

  row[REVIEWED_COL - 1] = false;
  row[REJECTED_COL - 1] = true;
  sheet.getRange(rowNumber, 1, 1, width).setValues([row]);
}

/**
 * The review token in one shape, from either the review link or Script
 * Properties: trimmed, without the quotes a paste can bring along, and in
 * lower case. Neither the sheet nor the page ever shows the two side by
 * side, so a capital a phone keyboard adds, or a space the value picks up,
 * should not be what decides whether approving works. A review link is not
 * a password: ignoring case costs one guess per letter and nothing more.
 */
function reviewTokenOf(value) {
  return text(value).replace(/^['"]+/, '').replace(/['"]+$/, '').toLowerCase();
}

/** The review token set in Script Properties, read the same way as a link. */
function reviewToken() {
  return reviewTokenOf(PropertiesService.getScriptProperties().getProperty(REVIEW_PROP));
}

/** Where two tokens first differ, so the log can say what kind of miss it was. */
function firstDifference(a, b) {
  var at = 0;
  while (at < a.length && at < b.length && a.charAt(at) === b.charAt(at)) at++;
  return at;
}

/**
 * Sets one queue row's Reviewed state and keeps its platform row in step.
 * Approving files the result (onto the game's own row when the tab lists it,
 * otherwise as a new row); un-approving puts that row back, or removes it when
 * approval was what added it. Returns an error message, or '' on success.
 */
function reviewRow(sheet, rowNumber, value) {
  var width = HEADER.length;
  var row   = sheet.getRange(rowNumber, 1, 1, width).getValues()[0];

  if (value) {
    var target = platformTarget(row);
    if (!target) return 'No ' + text(row[2] || row[3]) + ' tab to add that report to.';
    row[UNDO_COL - 1]  = fileReport(row, target);
    row[MOVED_COL - 1] = true;
  } else if (isTrue(row[MOVED_COL - 1])) {
    var target = platformTarget(row);
    var undo   = parseUndo(row[UNDO_COL - 1]);
    if (target && undo) undoReport(row, target, undo);
    row[MOVED_COL - 1] = false;
    row[UNDO_COL - 1]  = '';
  }

  row[REVIEWED_COL - 1] = value;
  // Approving or un-approving a report clears a rejection, so the Reviewed
  // tick and the Rejected flag can never both be set.
  row[REJECTED_COL - 1] = false;
  sheet.getRange(rowNumber, 1, 1, width).setValues([row]);
  return '';
}

/**
 * Optional, installed once from Triggers (onEditReviewed, From spreadsheet, On
 * edit): ticking or un-ticking Reviewed by hand then files the report or puts
 * the platform row back, the same as approving from the site. Without the
 * trigger the sheet tick only marks the report.
 */
function onEditReviewed(e) {
  if (!e || !e.range || !e.range.getSheet) return;
  var sheet = e.range.getSheet();
  if (sheet.getName() !== SHEET_NAME) return;
  if (e.range.getColumn() !== REVIEWED_COL || e.range.getRow() < 2) return;

  ensureHeader(sheet);
  reviewRow(sheet, e.range.getRow(), isTrue(e.range.getValue()));
}

// The platform tabs spell their columns differently ("Game" / "Game Title",
// "Build" / "Proton Version") and not all of them have an Emulator column, so a
// report is placed by header name rather than by column position.
var PLATFORM_COLUMNS = {
  game:     ['game', 'game title'],
  status:   ['status'],
  notes:    ['notes', 'additional notes'],
  emulator: ['emulator'],
  version:  ['build', 'proton version'],
  console:  ['tested on', 'console']
};

function columnIndexes(header) {
  var found = {};
  Object.keys(PLATFORM_COLUMNS).forEach(function (field) {
    for (var i = 0; i < header.length; i++) {
      if (PLATFORM_COLUMNS[field].indexOf(text(header[i]).toLowerCase()) === -1) continue;
      found[field] = i;
      return;
    }
  });
  return found;
}

/** The tab a queue row belongs in, and where its values go, or null. */
function platformTarget(report) {
  var sheet = platformSheet(SpreadsheetApp.getActiveSpreadsheet(), text(report[3]), text(report[2]), text(report[4]));
  if (!sheet) return null;
  var width = Math.max(sheet.getLastColumn(), 1);
  var cols  = columnIndexes(sheet.getRange(1, 1, 1, width).getValues()[0]);
  if (cols.game === undefined || cols.status === undefined) return null;
  return { sheet: sheet, cols: cols, width: width };
}

/**
 * Writes one queue row into its platform tab, updating the game's row when the
 * tab already lists that game (and, on a tab with an Emulator column, the row
 * for that emulator) and adding a row when it does not.
 *
 * Returns the undo record kept on the queue row: the values the row held before
 * the update, or null when approval added the row.
 */
function fileReport(report, target) {
  var game   = reportValue(report[1]);
  var emu    = reportValue(report[4]);
  var index  = findPlatformRow(target, game, emu);
  var values;

  if (index) {
    var before = target.sheet.getRange(index, 1, 1, target.width).getValues()[0];
    values     = before.slice();
    writeCells(values, report, target);
    target.sheet.getRange(index, 1, 1, target.width).setValues([values]);
    return JSON.stringify({ values: before });
  }

  values = [];
  for (var i = 0; i < target.width; i++) values.push('');
  writeCells(values, report, target);
  target.sheet.appendRow(values);
  clearTitleCache(target.sheet);
  return JSON.stringify({ values: null });
}

/** Puts back what approval changed, or removes the row it added. */
function undoReport(report, target, undo) {
  var index = findPlatformRow(target, reportValue(report[1]), reportValue(report[4]));
  if (!index) return;  // The row was edited or removed by hand since.

  if (undo.values) {
    var values = [];
    for (var i = 0; i < target.width; i++) {
      values.push(i < undo.values.length ? undo.values[i] : '');
    }
    target.sheet.getRange(index, 1, 1, target.width).setValues([values]);
  } else {
    target.sheet.deleteRow(index);
  }
  clearTitleCache(target.sheet);
}

/** The row a report belongs on in its tab, or 0 when the game is not there yet. */
function findPlatformRow(target, game, emulator) {
  var lastRow = target.sheet.getLastRow();
  if (lastRow < 2 || !game) return 0;

  var titles  = target.sheet.getRange(2, target.cols.game + 1, lastRow - 1, 1).getValues();
  var emuCol  = target.cols.emulator;
  var emus    = emuCol === undefined ? [] : target.sheet.getRange(2, emuCol + 1, lastRow - 1, 1).getValues();
  var wanted  = titleKey(game);
  var emuWanted = emulator.toLowerCase();
  var blank   = 0;

  for (var i = 0; i < titles.length; i++) {
    if (titleKey(titles[i][0]) !== wanted) continue;
    // A tab without an Emulator column has one row per game, and a report that
    // did not name an emulator cannot tell two rows apart, so both take the
    // first title match.
    if (emuCol === undefined || !emuWanted) return i + 2;
    var rowEmu = text(emus[i][0]).toLowerCase();
    if (rowEmu === emuWanted) return i + 2;
    if (!rowEmu && !blank) blank = i + 2;
  }
  return blank;
}

// A report cell only replaces a sheet cell when it has something to say, so
// approving a bare "Playable" report does not wipe the notes or build the row
// already had.
function writeCells(cells, report, target) {
  cells[target.cols.game] = reportValue(report[1]);

  [
    ['status',   5],
    ['notes',    7],
    ['emulator', 4],
    ['version',  6],
    ['console',  12]
  ].forEach(function (pair) {
    var col   = target.cols[pair[0]];
    var value = reportValue(report[pair[1]]);
    if (col !== undefined && value) cells[col] = value;
  });
  return cells;
}

function clearTitleCache(sheet) {
  try { CacheService.getScriptCache().remove('titles:' + sheet.getName()); } catch (e) {}
}

function parseUndo(raw) {
  try {
    var undo = JSON.parse(text(raw));
    return undo && typeof undo === 'object' ? undo : null;
  } catch (e) {
    return null;
  }
}

/** A report cell with the form's "left blank" placeholder undone. */
function reportValue(value) {
  var clean = text(value);
  return clean.toLowerCase() === 'not given' ? '' : clean;
}

/**
 * The aggregate the page renders. Reporter names are deliberately left out:
 * the page only needs the result, and the sheet keeps the attribution.
 */
function getReports() {
  var sheet = reportSheet();
  ensureHeader(sheet);
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];

  return values.slice(1).map(function (row) {
    return {
      game: row[1],
      platform: row[3] || row[2],
      emulator: row[4],
      testedOn: row[CONSOLE_COL - 1],
      status: row[5],
      version: row[6],
      notes: row[7],
      reviewed: isTrue(row[REVIEWED_COL - 1]),
      moved: isTrue(row[MOVED_COL - 1]),
      rejected: isTrue(row[REJECTED_COL - 1]),
      at: row[0]
    };
  }).filter(function (report) {
    // A report that has become a sheet row is no longer a community result:
    // showing both would count the same test twice.
    return report.game && report.platform && report.status && !report.moved && !report.rejected;
  });
}

/** Writes the header into an empty tab, and adds columns to an older one. */
function ensureHeader(sheet) {
  if (sheet.getLastRow() < 1) {
    sheet.getRange(1, 1, 1, HEADER.length).setValues([HEADER]);
    sheet.setFrozenRows(1);
    return;
  }
  [REVIEWED_COL, MOVED_COL, UNDO_COL, CONSOLE_COL, REJECTED_COL].forEach(function (col) {
    if (!text(sheet.getRange(1, col).getValue())) {
      sheet.getRange(1, col).setValue(HEADER[col - 1]);
    }
  });
}

/*
 * One spelling per game.
 *
 * Reports are typed by hand, so the same game arrives as "NFS: Most Wanted",
 * "need for speed most wanted" and "GTA3". Each of those is folded down to a
 * plain key (casing, punctuation, roman numerals, the usual abbreviations) and
 * compared with the titles the platform tab already has. The first match wins
 * and its spelling is what gets stored. Titles that match nothing are kept as
 * typed, because the sheet may simply not list that game yet.
 */
var GAME_COLUMNS = ['game', 'game title'];

var ROMAN = {
  i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10,
  xi: 11, xii: 12
};

var ABBREVIATIONS = {
  nfs: 'need for speed',
  gta: 'grand theft auto',
  gt: 'gran turismo',
  cod: 'call of duty',
  ff: 'final fantasy',
  mgs: 'metal gear solid',
  tlou: 'the last of us',
  rdr: 'red dead redemption',
  ssb: 'super smash bros',
  kh: 'kingdom hearts'
};

function canonicalGame(game, slug, platform, emulator) {
  var book   = SpreadsheetApp.getActiveSpreadsheet();
  var target = platformSheet(book, slug, platform, emulator);
  var titles = target ? cachedSheetTitles(target) : [];

  var match = matchTitle(game, titles);
  if (match) return match;

  // Not in this platform's tab: check the others too, so the queue does not
  // grow a second spelling for a title that only exists on another platform.
  book.getSheets().forEach(function (sheet) {
    if (sheet.getName() === SHEET_NAME) return;
    if (target && sheet.getName() === target.getName()) return;
    titles = titles.concat(cachedSheetTitles(sheet));
  });

  return matchTitle(game, titles) || game;
}

/** The sheet spelling for a typed title, or "" when nothing matches. */
function matchTitle(game, titles) {
  var typed = text(game);
  var key   = titleKey(typed);
  if (!typed || !key) return '';

  var folded = '';
  for (var i = 0; i < titles.length; i++) {
    var title = text(titles[i]);
    if (!title) continue;
    if (title.toLowerCase() === typed.toLowerCase()) return title;
    if (!folded && titleKey(title) === key) folded = title;
  }
  return folded;
}

/** A title folded to plain words, so spelling and punctuation stop mattering. */
function titleKey(value) {
  var words = String(value == null ? '' : value)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['\u2019`]/g, '')
    .replace(/([a-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ');

  var out = [];
  for (var i = 0; i < words.length; i++) {
    var word = words[i];
    if (!word) continue;
    if (ABBREVIATIONS[word]) out = out.concat(ABBREVIATIONS[word].split(' '));
    else if (ROMAN[word]) out.push(String(ROMAN[word]));
    else out.push(word);
  }

  if (out[0] === 'the') out.shift();
  return out.join(' ');
}

/**
 * The tab for a platform, found by its slug or its display name.
 *
 * A tab can be named for its platform alone ("XBOX") or for the platform and
 * the emulator it covers ("XBOX | xbased"). The site never sees the name,
 * because it reads every tab by gid, so the bar costs it nothing; the queue
 * does see it, and filing a report has to pick the right tab by it.
 *
 * Only the part before the bar names the platform, so "XBOX 360 | Xenia" is a
 * 360 tab and never an XBOX one. When a platform has a tab per emulator the
 * report's emulator decides between them; a single tab is taken as it is.
 */
function platformSheet(book, slug, platform, emulator) {
  var wanted = [sheetKey(slug), sheetKey(platform)].filter(Boolean);
  if (!wanted.length) return null;

  var asked = sheetKey(emulator);
  var hits  = [];

  book.getSheets().forEach(function (sheet) {
    var name = sheet.getName();
    if (name === SHEET_NAME) return;

    var parts = name.split('|');
    if (wanted.indexOf(sheetKey(parts[0])) === -1) return;

    hits.push({
      sheet: sheet,
      whole: parts.length === 1,
      emu:   sheetKey(parts.slice(1).join(' '))
    });
  });

  if (hits.length === 1) return hits[0].sheet;
  if (asked) {
    for (var i = 0; i < hits.length; i++) if (hits[i].emu === asked) return hits[i].sheet;
  }
  for (var j = 0; j < hits.length; j++) if (hits[j].whole) return hits[j].sheet;
  return null;
}

function sheetKey(value) {
  return String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * The titles a tab lists, cached for a few hours.
 *
 * Reading every tab on each submission was most of the delay between pressing
 * send and the thank you: one report read the whole book to spell-check a
 * title. Titles change rarely, so a tab's list is kept in the script cache,
 * and only a new game row has to wait for the cache to expire (six hours).
 * Each tab is its own entry because one cache value is capped at 100 KB.
 */
var TITLE_CACHE_TTL = 21600;

function cachedSheetTitles(sheet) {
  var cache = CacheService.getScriptCache();
  var key   = 'titles:' + sheet.getName();
  var hit   = cache.get(key);
  if (hit !== null) {
    try { return JSON.parse(hit); } catch (e) {}
  }

  var titles = sheetTitles(sheet);
  var packed = JSON.stringify(titles);
  // A tab too big to cache is read again next time instead of failing the put.
  if (packed.length < 90000) {
    try { cache.put(key, packed, TITLE_CACHE_TTL); } catch (e) {}
  }
  return titles;
}

/** The game titles a tab lists, read from its Game or Game Title column. */
function sheetTitles(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];

  var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var column = 0;
  for (var i = 0; i < header.length; i++) {
    if (GAME_COLUMNS.indexOf(text(header[i]).toLowerCase()) !== -1) {
      column = i + 1;
      break;
    }
  }
  if (!column) return [];

  var titles = [];
  sheet.getRange(2, column, lastRow - 1, 1).getValues().forEach(function (row) {
    var title = text(row[0]);
    if (title) titles.push(title);
  });
  return titles;
}

function isTrue(value) {
  if (value === true) return true;
  return text(value).toLowerCase() === 'true';
}

/** The Reports tab, created on first use so there is nothing to set up. */
function reportSheet() {
  var book  = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = book.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = book.insertSheet(SHEET_NAME);
  return sheet;
}

/** Trimmed, length-capped text, so one submission cannot bloat the sheet. */
function text(value) {
  return String(value == null ? '' : value).trim().slice(0, MAX_LENGTH);
}

function json(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
