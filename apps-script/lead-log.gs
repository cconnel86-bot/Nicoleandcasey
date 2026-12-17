/**
 * Lead log for the site.
 *
 * The site's Cloudflare Worker posts one request here and this appends it
 * as a row. Nothing else can write: every request must carry the shared
 * secret below, and anything without it is ignored.
 *
 * Paste your own secret on the next line. Copy it from the line of the
 * same name in the version you are replacing, so the Worker's existing
 * SHEET_SECRET keeps working. Nothing else in this file needs changing.
 */
// Which copy of this file is in the editor. Bumped whenever the file
// changes, returned on every write, and logged by testTabRouting, because
// working out which version was live by reading rows cost an evening once.
// The Worker logs the sheet's answer, so this shows up in Worker logs too.
const SCRIPT_VERSION = '2026-12-17c';

const SHARED_SECRET = 'PASTE_YOUR_SECRET_HERE';

/**
 * Which tab a row goes to.
 *
 * A request with no "tab" goes to the first tab with the LEAD columns,
 * exactly as before this file changed, so the lead flow is unaffected by
 * the addition below. A request naming a tab goes to that tab, created on
 * first use with its own header row.
 *
 * A tab name that is not listed here is refused rather than created. A
 * typo in the Worker should surface as a failure in the log, not as a
 * junk tab nobody notices.
 */
const LEAD_COLUMNS = [
  "Received",
  "Event ID",
  "Test",
  "Program",
  "Landing variant",
  "Landing page",
  "Submitted from",
  "First Name",
  "Email",
  "Phone",
  "Growth work",
  "Dating now",
  "Open to paid program",
  "What made you curious",
  "Qualified",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "Last ad",
  "Ad visits",
  "Ad path",
  "Other fields",
  "Call held",
  "Became client",
  "Amount",
  "Notes"
];

const BOOKCLICK_COLUMNS = [
  "Received",
  "Book",
  "Event ID",
  "Status",
  "Test",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "Last ad",
  "Ad visits",
  "Referrer page",
  "Notes"
];

const GUIDEREQUEST_COLUMNS = [
  "Received",
  "Event ID",
  "Test",
  "First Name",
  "Email",
  "Email sent",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "Last ad",
  "Ad visits",
  "Referrer page",
  // Written by the Worker after the row exists: progress through the nine
  // pages, and what the Worker has sent. Apps Script never fills these.
  "Furthest page",
  "Finished",
  "Email sent at",
  "Reminder sent",
  "Notes",
  // Added at the END on purpose. appendTo only fills in names past the end
  // of the existing header, and only when everything before them already
  // matches, so a column added here labels itself on the next write. A
  // column added in the middle would not, which is how "Furthest page"
  // silently swallowed every progress update for a day.
  //
  // Which page the reader came from: start, practice-dating, attunement,
  // or direct when they landed on the guide itself from an ad.
  "From page"
];

const GUIDEANSWER_COLUMNS = [
  "Received",
  "Event ID",
  "Test",
  "Page",
  "Question",
  "Answer",
  "utm_content",
  "Notes"
];

// One row per visit to a page carrying the intro reel. Written once, when
// the page goes away, so a row is a finished visit rather than a running
// total. Seconds, not percentages: "half of them are gone by second 4" is
// something you can act on, "52% average completion" is not.
const VIDEOVIEW_COLUMNS = [
  "Received",
  "Visit ID",
  "Test",
  "Page",
  // The furthest whole second reached while the reel was at least half on
  // screen AND the tab was in front. A reel looping in a background tab is
  // not being watched, and counting it would inflate every number here.
  "Max second",
  "Sound on",
  "Sound on at",
  "Completed",
  "Completed with sound",
  "Loops",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "From page",
  // Filled only when the player never built, so a non-empty Notes on this
  // tab is always something to look at.
  "Notes",
  /* Milliseconds from the tracker starting to the reel's first frame.
     Blank means playback never began. Before this column, "they left inside
     the first second" and "the video never played at all" were the same
     row: max second 0, and nothing else to tell them apart.

     After "Notes", which reads oddly and is deliberate. appendTo writes a
     row positionally in THIS file's order and can only label a header cell
     it does not yet have when that cell is past the end of the existing
     header. Slotting this in after "Loops", where it belongs by meaning,
     would have shifted every column after it by one on new rows while every
     old row kept the old alignment, and the only warning would have been a
     line in the execution log. Position beats tidiness here. */
  "Started ms"
];

// One row per submission of the hesitation box under the hero buttons. A
// chip on its own is a complete answer, so most rows will have a Chip and
// nothing else; Question, First Name and Email are only filled in by the
// people who wanted a reply.
const QUESTION_COLUMNS = [
  "Received",
  "Event ID",
  "Test",
  "Page",
  // One of the six offered chips, checked against that list in the Worker
  // before it gets here, so this column stays countable.
  "Chip",
  "Question",
  "First Name",
  "Email",
  // The same vv- id the video tracker writes on its own row for that visit,
  // when the page had one. It is what joins a question to the watch that led
  // to it; without it the two rows are strangers.
  "Visit ID",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "From page",
  // Last on purpose, same as the other tabs. appendTo can only label a column
  // it does not yet have when that column is past the end of the existing
  // header, so anything added later goes AFTER this one, never before it.
  "Notes"
];

const TABS = {
  BookClicks: BOOKCLICK_COLUMNS,
  GuideRequests: GUIDEREQUEST_COLUMNS,
  GuideAnswers: GUIDEANSWER_COLUMNS,
  VideoViews: VIDEOVIEW_COLUMNS,
  Questions: QUESTION_COLUMNS
};

/* ---- this file does not send mail -------------------------------------
   It used to mail the guide through MailApp. The Worker now sends both
   guide emails through Resend, which is the only sender, so a request
   cannot be emailed twice and there is no second copy of any key here.
   This file logs and updates rows. Nothing else. */

const COLUMNS = LEAD_COLUMNS;

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return out({ ok: false, error: 'no_body' });
    }
    const body = JSON.parse(e.postData.contents);

    if (body.secret !== SHARED_SECRET) {
      return out({ ok: false, error: 'bad_secret' });
    }

    const tab = body.tab ? String(body.tab) : '';
    let sheet;
    let columns;

    if (!tab) {
      // The original path, byte for byte in behaviour: first tab, lead
      // columns, no name needed.
      sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
      columns = LEAD_COLUMNS;
    } else {
      columns = TABS[tab];
      if (!columns) {
        return out({ ok: false, error: 'unknown_tab' });
      }
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      sheet = ss.getSheetByName(tab) || ss.insertSheet(tab);
    }

    var row = body.row || {};

    // An update changes an existing row instead of adding one. The Worker
    // uses it to fill in progress and what it sent, which is the only way
    // those columns can be filled: the row is written when the request
    // arrives, long before any of it is known.
    //
    // Only GuideRequests, and only by Event ID. Narrow on purpose: an
    // update that can reach any tab by any column is a way to rewrite the
    // whole sheet from one leaked secret.
    if (body.update === true) {
      if (tab !== 'GuideRequests') {
        return out({ ok: false, error: 'update_not_allowed' });
      }
      const key = String(row['Event ID'] || '');
      if (!key) {
        return out({ ok: false, error: 'no_key' });
      }
      const r = updateIn(sheet, columns, row, 'Event ID', key);
      return out({
        ok: r.found === 1,
        tab: tab,
        updated: r.wrote,
        missing: r.missing.length ? r.missing : undefined,
        v: SCRIPT_VERSION,
        error: r.found === 1 ? undefined : 'no_row'
      });
    }

    appendTo(sheet, columns, row);
    return out({ ok: true, tab: tab || 'first', v: SCRIPT_VERSION });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

function appendTo(sheet, columns, row) {
  // A new sheet is 26 columns wide, A to Z, and appendRow throws if the
  // row is wider than the sheet. Widen it first.
  const short = columns.length - sheet.getMaxColumns();
  if (short > 0) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), short);
  }

  // Writes the header row once, the first time anything arrives.
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(columns);
    sheet.setFrozenRows(1);
  } else {
    // A tab written before a column was added still has the old header, and
    // nothing would ever put the new names in it.
    //
    // This used to append the missing names to the end, which is only right
    // when the new columns were added at the end. "Furthest page" was added
    // before "Notes", so appending wrote Finished into column 16 and left
    // column 15 still saying "Notes". Nothing complained, and because
    // updateIn finds its column by name, every "Furthest page" update was
    // then dropped without a trace.
    //
    // So it no longer guesses. It fills in names past the end only when
    // everything before them already matches, and otherwise says exactly
    // which cell is wrong and leaves the sheet alone. Row data is written
    // in the order of this file's column list either way, so a mismatched
    // header is a labelling problem to fix by hand, not lost data.
    const width = sheet.getLastColumn();
    const header = sheet.getRange(1, 1, 1, width).getValues()[0].map(String);
    let aligned = true;
    for (let i = 0; i < Math.min(width, columns.length); i++) {
      if (header[i] !== columns[i]) {
        Logger.log('HEADER MISMATCH in "' + sheet.getName() + '" column ' +
                   (i + 1) + ': sheet says "' + header[i] + '", this file says "' +
                   columns[i] + '". Fix the header cell by hand. Updates that ' +
                   'name that column are being skipped.');
        aligned = false;
      }
    }
    if (aligned && width < columns.length) {
      sheet.getRange(1, width + 1, 1, columns.length - width)
           .setValues([columns.slice(width)]);
    }
  }

  sheet.appendRow(
    columns.map(function (name) {
      const v = row[name];
      return v === undefined || v === null ? '' : String(v);
    })
  );
}

// Finds one row by a key column and writes only the fields the caller
// sent. A field the caller leaves out keeps whatever is in the cell, so a
// later update never wipes an earlier one.
//
// Reads the header rather than trusting the column order, because a sheet
// someone has reordered by hand would otherwise be written to blind.
function updateIn(sheet, columns, row, keyName, keyValue) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { found: 0, wrote: 0, missing: [] };

  const header = sheet.getRange(1, 1, 1, sheet.getLastColumn())
                      .getValues()[0].map(String);
  const keyCol = header.indexOf(keyName);
  if (keyCol < 0) return { found: 0, wrote: 0, missing: [keyName] };

  const keys = sheet.getRange(2, keyCol + 1, lastRow - 1, 1).getValues();
  let target = -1;
  for (let i = keys.length - 1; i >= 0; i--) {
    if (String(keys[i][0]) === keyValue) { target = i + 2; break; }
  }
  if (target < 0) return { found: 0, wrote: 0, missing: [] };

  let wrote = 0;
  const missing = [];
  for (const name in row) {
    if (!Object.prototype.hasOwnProperty.call(row, name)) continue;
    if (name === keyName) continue;
    const col = header.indexOf(name);
    if (col < 0) {
      // The column the caller asked for is not in the header. Skipping it
      // quietly is how "Furthest page" went missing for a day, so say so.
      missing.push(name);
      continue;
    }
    const v = row[name];
    sheet.getRange(target, col + 1).setValue(v === null || v === undefined ? '' : String(v));
    wrote++;
  }
  if (missing.length) {
    Logger.log('NO SUCH COLUMN in "' + sheet.getName() + '": ' + missing.join(', ') +
               '. Those values were not written. Check the header row.');
  }
  // found, not wrote. The row being there and a column being there are two
  // different questions, and answering both with one number reported a
  // header problem as a missing row.
  return { found: 1, wrote: wrote, missing: missing };
}

function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

/**
 * Run this once from the editor to prove tab routing before the site
 * sends anything. Select testTabRouting in the function dropdown and
 * press Run.
 *
 * It writes one row to the first tab and one row to BookClicks, both
 * marked Test = 1, then prints what it did in the execution log. It needs
 * no secret, because it is not going over the web.
 *
 * Delete both rows afterwards if you want the sheet clean.
 */
function testTabRouting() {
  const stamp = new Date().toLocaleString('en-US', { timeZone: 'America/Denver' });

  doPost({ postData: { contents: JSON.stringify({
    secret: SHARED_SECRET,
    row: {
      "Received": stamp,
      "Event ID": "editor-test",
      "Test": "1",
      "Program": "TAB ROUTING TEST, safe to delete",
      "First Name": "Test",
      "Notes": "written by testTabRouting"
    }
  }) } });

  doPost({ postData: { contents: JSON.stringify({
    secret: SHARED_SECRET,
    tab: "BookClicks",
    row: {
      "Received": stamp,
      "Book": "paperback",
      "Event ID": "editor-test",
      "Status": "ok",
      "Test": "1",
      "utm_source": "editor",
      "utm_medium": "test",
      "Referrer page": "/memoir/",
      "Notes": "written by testTabRouting"
    }
  }) } });

  doPost({ postData: { contents: JSON.stringify({
    secret: SHARED_SECRET,
    tab: "GuideRequests",
    row: {
      "Received": stamp,
      "Event ID": "editor-test",
      "Test": "1",
      "First Name": "Test",
      "Email": "nobody@example.invalid",
      "utm_source": "editor",
      "Referrer page": "/before-the-first-date/guide/",
      "Notes": "written by testTabRouting"
    }
  }) } });

  doPost({ postData: { contents: JSON.stringify({
    secret: SHARED_SECRET,
    tab: "GuideAnswers",
    row: {
      "Received": stamp,
      "Event ID": "editor-test",
      "Test": "1",
      "Page": "4-beauty",
      "Question": "Do you walk into a date with a checklist?",
      "Answer": "A short one",
      "utm_content": "editor",
      "Notes": "written by testTabRouting"
    }
  }) } });

  doPost({ postData: { contents: JSON.stringify({
    secret: SHARED_SECRET,
    tab: "Questions",
    row: {
      "Received": stamp,
      "Event ID": "editor-test",
      "Test": "1",
      "Page": "start",
      "Chip": "Cost",
      "Question": "Written by testTabRouting, safe to delete",
      "First Name": "Test",
      "Visit ID": "editor-test",
      "utm_source": "editor",
      "Notes": "written by testTabRouting"
    }
  }) } });

  const names = SpreadsheetApp.getActiveSpreadsheet().getSheets()
    .map(function (s) { return s.getName(); });
  Logger.log('Tabs now in this spreadsheet: ' + names.join(', '));
  // The Worker fills these four in later, by Event ID. Exercised here so a
  // broken update shows up in the editor rather than on a live reader.
  const upd = doPost({ postData: { contents: JSON.stringify({
    secret: SHARED_SECRET,
    tab: "GuideRequests",
    update: true,
    row: {
      "Event ID": "editor-test",
      "Furthest page": "4-beauty",
      "Finished": "no",
      "Reminder sent": stamp
    }
  }) } });

  Logger.log('Wrote one row each to ' + names[0] +
             ', BookClicks, GuideRequests, GuideAnswers and Questions.');
  Logger.log('Update by Event ID: ' + upd.getContent());
  Logger.log('This file no longer sends mail. The Worker sends both guide emails.');
  Logger.log('Script version in this editor: ' + SCRIPT_VERSION);
}
