# The Google Apps Script

`lead-log.gs` is the script bound to the leads spreadsheet. It takes every
write the Worker makes: leads, book clicks, guide requests and guide answers.

**Nothing here is deployed by git.** Workers Builds does not touch it, and a
push does not change what is running. This folder exists so the file has a
history and so there is one answer to "which version is live", which cost an
evening once.

## Changing it

1. Edit the file here and commit it.
2. Paste the whole file over the one in the Apps Script editor.
3. Put the real secret on the `SHARED_SECRET` line. It is
   `PASTE_YOUR_SECRET_HERE` in this copy and must stay that way in git.
4. **Manage deployments, edit the existing deployment, New version.**
   Never a new deployment: a new one gets a new URL, and the Worker's
   `SHEET_URL` still points at the old one.

## Telling which version is running

`SCRIPT_VERSION` near the top is returned on every write and logged by
`testTabRouting`. Two ways to read it without guessing:

- Run `testTabRouting` in the editor and look at the log.
- Tail the Worker logs. The Worker prints the sheet's whole answer, so the
  version appears next to every row it writes.

If the version in the editor does not match the version here, the running
script is not this file.

## What it does not do

It does not send mail. It used to send the guide through MailApp; the Worker
now sends both guide emails through Resend, so there is one sender and a
request cannot be emailed twice. The only writes it makes are appends, and
updates to GuideRequests by Event ID.

## Why it is in `.assetsignore`

`wrangler.jsonc` serves the repository root as static assets. Without the
`apps-script/` line in `.assetsignore` this file would be fetchable at
`https://nicoleandcasey.com/apps-script/lead-log.gs`. It holds no secret,
but the sheet's structure is nobody else's business.
