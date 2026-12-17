// Serves the static site, handles lead form submissions, and injects one
// Meta Pixel and Microsoft Clarity into every HTML page.
//
// Default pixel: "Conversion Pixel", owned by the Aligned and Thriving business portfolio.
// NWS pages get their own pixel, owned by the Neurodiverse Wellness Systems portfolio,
// so NWS traffic and leads are counted separately and never land on the default pixel.
const DEFAULT_PIXEL_ID = "441908771967847";
const PIXEL_BY_PREFIX = [
  { prefix: "/neurodiverse-wellness", id: "4431977637052983" }, // NWS Pixel
];
const SKIP_PREFIXES = ["/admin"];

// Microsoft Clarity: session recordings and heatmaps. Injected site-wide from
// here for the same reason the Pixel is, so no page carries its own copy.
const CLARITY_ID = "zmk8gzto3a";

// Never served to the public, whatever is sitting in the assets directory.
const PRIVATE_PREFIXES = ["/admin"];

// Pages whose form is a booking (Schedule). Every other form counts as a Lead.
const BOOKING_PATHS = ["/book", "/coregulation/book"];

// ---------------------------------------------------------------------------
// Canonical URL shape
// ---------------------------------------------------------------------------

// One URL per page, with the trailing slash, because that is the only shape
// the asset handler serves a 200 for. It already sends the no-slash path to
// the slash version, but with a 307, which Google treats as temporary and
// will not consolidate. These answer with a 301 before the assets are ever
// reached, so the permanent signal is the one crawlers see.

// Dead paths that show up in Search Console, sent to a real page in one hop
// rather than to their own slash version and then to a 404. Keys are written
// without the trailing slash; both shapes match.
const MOVED = new Map([
  ["/retreat", "/bridge-to-healthy-love/"],
  ["/before-the-first-", "/before-the-first-date/"],
]);

// Ad landing pages served from /practice-dating/index.html. Each one keeps
// its own URL; only the file behind it is shared. The keys carry the
// trailing slash because canonicalPath redirects a bare path to the slash
// form first, so that is the only shape which ever reaches the asset
// lookup below.
const PRACTICE_PAGES = new Set([
  "/practice-dating/safe/",
  "/practice-dating/how-it-works/",
]);

function canonicalPath(url) {
  const path = url.pathname;

  const bare = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  const moved = MOVED.get(bare);
  if (moved) return moved + url.search;

  if (path === "/" || path.endsWith("/")) return null;

  // A last segment with a dot is a file (/theme.css, /sitemap.xml, an image),
  // and a file must never be sent to a directory.
  const last = path.slice(path.lastIndexOf("/") + 1);
  if (last.includes(".")) return null;

  // Query strings carry utm_content, which the ad landing page reads to pick
  // its hook, so they ride along.
  return path + "/" + url.search;
}

// ---------------------------------------------------------------------------
// Lead intake
// ---------------------------------------------------------------------------

const ALLOWED_ORIGINS = [
  "https://nicoleandcasey.com",
  "https://www.nicoleandcasey.com",
];

// The list above, plus the host this request actually arrived on.
//
// What the list defends against is a POST from somebody else's site. A page
// served by this Worker posting back to the same Worker is not that: it is
// the same origin, so it is already as trusted as the list itself. Without
// this, every preview is a dead end. The form cannot submit, no progress is
// recorded, and nothing but the rendering can be checked before a merge,
// which is how a whole evening went into finding out that /api/guide had
// been answering bad_origin all along.
//
// Host is what Cloudflare routed on, not something the page chooses, and the
// comparison is exact, so evil.example cannot reach this by claiming a Host.
function originAllowed(request, origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  const host = request.headers.get("Host") || "";
  return host !== "" && origin === "https://" + host;
}

// Who gets the notification. Must match allowed_destination_addresses in
// wrangler.jsonc, and both must be verified destination addresses in
// Cloudflare Email Routing or the send fails with E_RECIPIENT_NOT_ALLOWED.
const NOTIFY_TO = ["cconnel86@gmail.com", "nicole.tiffany.cruz@gmail.com"];

// Sender for the notification. Must be on a domain onboarded to Cloudflare
// Email Sending. Deliberately not hello@: this is a machine sender, and
// Reply-To carries the submitter so replying from Gmail reaches them.
const NOTIFY_FROM = "forms@nicoleandcasey.com";

// Where people pick a time for the fit call. Both the thank-you page and
// the confirmation email append name and email to it, so whoever clicks
// lands on Cal.com with those fields already filled in.
const BOOKING_URL = "https://cal.com/bridgetohealthylove/30min";

const CONFIRM_FROM = "Nicole & Casey <hello@nicoleandcasey.com>";
const CONFIRM_REPLY_TO = "hello@nicoleandcasey.com";

// Field length caps. Anything longer is truncated, not rejected, so a long
// honest answer still reaches us rather than being thrown away.
const MAX_FIELD = 2000;
const MAX_FIELDS = 40;
const MAX_BODY_BYTES = 32 * 1024;

// No newlines: keeps user input out of mail headers.
const EMAIL_RE = /^[^\s@<>,;:"'\\]+@[^\s@<>,;:"'\\]+\.[a-z]{2,}$/i;

// Field order for the notification table. Anything not listed is appended
// after these, so a new form field still shows up without a code change.
const FIELD_ORDER = [
  "Program",
  "First Name",
  "Last Name",
  "Name",
  "Email",
  "Phone",
];
const UTM_FIELDS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "Landing page",
  // The trail after the first touch, from utm-touch.js. Shown here next to
  // the first-touch rows, and deliberately not sent to Meta: Meta does its
  // own attribution and these would only muddy it.
  "Last ad",
  "Ad visits",
  "Ad path",
];

// Never shown in the notification body.
const HIDDEN_FIELDS = new Set([
  "_honey",
  "_subject",
  "_template",
  "cf-turnstile-response",
  // Stamped by the Pixel wrapper for the Conversions API, not by a human.
  "_eventId",
  "_hookVariant",
  // Set by a ?test=1 visit. Read directly off the body, and kept out of the
  // notification rows because the subject line already says TEST.
  "_test",
  // The Facebook click id and when it arrived. Plumbing for Meta's _fbc,
  // not something a human would want to read in an email.
  "_fbclid",
  "_fbclidTs",
]);

// NWS pages are counted on their own pixel. One place decides, so the
// browser tag and the server event can never disagree about which one.
function pixelForPath(path) {
  const match = PIXEL_BY_PREFIX.find((m) => path.startsWith(m.prefix));
  return match ? match.id : DEFAULT_PIXEL_ID;
}

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clean(v) {
  // Strip control characters, collapse to a single trimmed string, cap length.
  return String(v == null ? "" : v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim()
    .slice(0, MAX_FIELD);
}

function jsonResponse(status, body, origin) {
  const headers = { "content-type": "application/json" };
  if (origin) {
    headers["access-control-allow-origin"] = origin;
    headers["vary"] = "Origin";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

async function verifyTurnstile(token, ip, secret) {
  if (!secret) return { ok: false, why: "no-secret" };
  if (!token) return { ok: false, why: "no-token" };
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  try {
    const res = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { method: "POST", body: form }
    );
    const out = await res.json();
    return { ok: out.success === true, why: (out["error-codes"] || []).join(",") };
  } catch (err) {
    return { ok: false, why: "verify-threw" };
  }
}

function buildRows(data) {
  const seen = new Set([...HIDDEN_FIELDS]);
  const rows = [];
  const push = (k) => {
    if (seen.has(k)) return;
    seen.add(k);
    if (data[k] === undefined || data[k] === "") return;
    rows.push([k, data[k]]);
  };
  FIELD_ORDER.forEach(push);
  Object.keys(data)
    .filter((k) => !UTM_FIELDS.includes(k))
    .forEach(push);
  UTM_FIELDS.forEach(push);
  return rows;
}

// The Sheet's columns, in order. The Apps Script writes this same list as
// its header row, so the two must stay in step. The last four are left empty
// for a human to fill in.
const SHEET_COLUMNS = [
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
  "Notes",
];

// Fields that already have a column of their own. Anything else a page
// sends lands in "Other fields" rather than being silently dropped, so a
// new question on any form cannot lose an answer.
const SHEET_MAPPED = new Set([
  "Program", "landing_page", "Landing page", "First Name", "Name", "Email",
  "Phone", "Growth work", "Dating now", "Open to paid program",
  "What made you curious", "Qualified", "utm_source", "utm_medium",
  "utm_campaign", "utm_term", "utm_content", "Last ad", "Ad visits", "Ad path",
]);

// Mountain time, which is the clock we read. Falls back to UTC if the
// runtime ever lacks time zone data.
function sheetStamp() {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Denver",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hour12: false, timeZoneName: "short",
    })
      .format(new Date())
      .replace(",", "");
  } catch (err) {
    return new Date().toISOString();
  }
}

function sheetRow(info) {
  const d = info.data;
  const extra = Object.keys(d)
    .filter((k) => !SHEET_MAPPED.has(k))
    .map((k) => `${k}: ${d[k]}`)
    .join("\n");

  return {
    "Received": sheetStamp(),
    "Event ID": info.leadEventId,
    "Test": info.isTest ? "TEST" : "",
    "Program": info.program,
    "Landing variant": d.landing_page || "",
    "Landing page": d["Landing page"] || "",
    "Submitted from": info.refPath || "/",
    "First Name": info.firstName,
    "Email": info.email,
    "Phone": d.Phone || "",
    "Growth work": d["Growth work"] || "",
    "Dating now": d["Dating now"] || "",
    "Open to paid program": d["Open to paid program"] || "",
    "What made you curious": d["What made you curious"] || "",
    "Qualified": d.Qualified || "",
    "utm_source": d.utm_source || "",
    "utm_medium": d.utm_medium || "",
    "utm_campaign": d.utm_campaign || "",
    "utm_term": d.utm_term || "",
    "utm_content": d.utm_content || "",
    "Last ad": d["Last ad"] || "",
    "Ad visits": d["Ad visits"] || "",
    "Ad path": d["Ad path"] || "",
    "Other fields": extra,
    "Call held": "",
    "Became client": "",
    "Amount": "",
    "Notes": "",
  };
}

// Appends one request to a private Google Sheet, through an Apps Script web
// app that accepts nothing without the shared secret.
//
// Both halves must be Worker Secrets. A plaintext Variable set in the
// dashboard is wiped by the next deploy from wrangler.jsonc, silently.
// tab is optional. Left out, the row goes to the first tab with the lead
// columns, which is what every lead has always done and still does. Named,
// it goes to that tab. The script refuses a name it does not know rather
// than creating one, so a typo here shows up in the log below.
// extra is optional too, and is merged into the request beside row and tab.
// Only the guide uses it, to set sendGuide, and only Apps Script reads it.
// Returns whether the row actually landed. Every caller but the guide
// request ignores that, which is why it can be added without touching them.
// The one place that talks to Apps Script. Returns its parsed answer, or
// null when there was not one, so a caller that needs to tell "the row is
// not there" from "the write did not happen" can.
async function sheetCall(env, row, tab, extra) {
  if (!env.SHEET_URL || !env.SHEET_SECRET) {
    console.log("sheet skipped: not configured");
    return null;
  }
  const body = { secret: env.SHEET_SECRET, row };
  if (tab) body.tab = tab;
  if (extra && typeof extra === "object") Object.assign(body, extra);

  let res, detail;
  try {
    res = await fetch(env.SHEET_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    detail = await res.text().catch(() => "");
  } catch (err) {
    console.log("sheet threw", err && err.message);
    return null;
  }

  // Apps Script answers 200 whatever happens: when it refuses the write for
  // a bad secret, and even when it serves its own authorization page instead
  // of running at all. The status is therefore meaningless here and the body
  // is the only truthful signal. Reading res.ok cost an hour of believing
  // rows were landing when nothing was.
  let parsed = null;
  try {
    parsed = JSON.parse(detail);
  } catch (err) {
    // Not JSON at all, which means Apps Script returned a page rather than
    // our script's answer. That is a failure however it is dressed.
  }

  // Every outcome is logged, not only failures. A silent success that is
  // not actually arriving is the hardest kind of break to find.
  console.log("sheet", parsed && parsed.ok === true ? "ok" : "FAILED",
              res.status, detail.slice(0, 200));
  return parsed;
}

async function sendToSheet(env, row, tab, extra) {
  const out = await sheetCall(env, row, tab, extra);
  return !!(out && out.ok === true);
}

function notifyBodies(program, rows) {
  const text =
    `New fit call request: ${program}\n\n` +
    rows.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n`;

  const html =
    `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#2f2a26">` +
    `<h2 style="font-weight:500;color:#1e1b19">New fit call request: ${esc(program)}</h2>` +
    `<table cellpadding="6" cellspacing="0" border="0" style="border-collapse:collapse;font-size:14px">` +
    rows
      .map(
        ([k, v]) =>
          `<tr style="border-bottom:1px solid #e4ddd4">` +
          `<td style="color:#6b625b;vertical-align:top;white-space:nowrap">${esc(k)}</td>` +
          `<td style="vertical-align:top">${esc(v).replace(/\n/g, "<br>")}</td></tr>`
      )
      .join("") +
    `</table></body></html>`;

  return { text, html };
}

function confirmBodies(firstName, program, toEmail) {
  const hi = firstName ? `Hi ${firstName},` : "Hi,";

  // Same prefill the thank-you button builds, so Cal.com fills in the name
  // and email either way. Falls back to the bare link if we are missing one,
  // which is what the button does too.
  const bookUrl =
    firstName && toEmail
      ? `${BOOKING_URL}?name=${encodeURIComponent(firstName)}&email=${encodeURIComponent(toEmail)}`
      : BOOKING_URL;
  const text =
    `${hi}\n\n` +
    `Thanks for reaching out about ${program}. We got your request.\n\n` +
    `If you haven't already, book your free fit call here:\n${bookUrl}\n\n` +
    `If none of the times work, or you have a question first, just reply to this email.\n\n` +
    `The fit call is a short video call to see if we're a good fit for each other.\n\n` +
    `Nicole and Casey\n` +
    `nicoleandcasey.com\n\n` +
    `(If you didn't request this, you can ignore this email.)\n`;

  const p = `margin:0 0 16px`;
  const html =
    `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:16px;line-height:1.6;color:#2f2a26">` +
    `<p style="${p}">${esc(hi)}</p>` +
    `<p style="${p}">Thanks for reaching out about ${esc(program)}. We got your request.</p>` +
    `<p style="${p}">If you haven't already, book your free fit call here:</p>` +
    // Inline styles only, and a visible URL underneath: plenty of clients
    // strip backgrounds or block the button, and the link still has to work.
    `<p style="margin:0 0 8px"><a href="${esc(bookUrl)}" style="display:inline-block;background:#A8654F;color:#ffffff;` +
    `font-size:14px;font-weight:500;letter-spacing:.08em;text-transform:uppercase;` +
    `text-decoration:none;padding:14px 28px">Book your fit call</a></p>` +
    // Short display text, prefilled href: the long query string reads as
    // noise, and anyone who clicks it still gets their details filled in.
    `<p style="margin:0 0 16px;font-size:13px"><a href="${esc(bookUrl)}" ` +
    `style="color:#6b625b">cal.com/bridgetohealthylove/30min</a></p>` +
    `<p style="${p}">If none of the times work, or you have a question first, just reply to this email.</p>` +
    `<p style="${p}">The fit call is a short video call to see if we're a good fit for each other.</p>` +
    `<p style="${p}">Nicole and Casey<br>nicoleandcasey.com</p>` +
    `<p style="margin:24px 0 0;font-size:13px;color:#6b625b">(If you didn't request this, you can ignore this email.)</p>` +
    `</body></html>`;

  return { text, html };
}

async function sendConfirmation(env, toEmail, firstName, program) {
  if (!env.RESEND_API_KEY) return;
  const { text, html } = confirmBodies(firstName, program, toEmail);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from: CONFIRM_FROM,
      to: [toEmail],
      reply_to: CONFIRM_REPLY_TO,
      subject: firstName
        ? `We got your request, ${firstName}`
        : "We got your request",
      text,
      html,
    }),
  });
  if (!res.ok) {
    console.log("confirmation failed", res.status, await res.text().catch(() => ""));
  }
}

// ---------------------------------------------------------------------------
// Meta Conversions API
// ---------------------------------------------------------------------------

// The browser Lead is the easy one to lose. An in-app browser, a content
// blocker, or a phone with tracking switched off for Facebook can all drop
// it before it reaches Meta, and 92% of the ad traffic arrives in an in-app
// browser. This sends a second copy from the edge, where nothing on the
// visitor's device can block it.
//
// Meta merges the two when event_name and event_id match, so a lead is never
// counted twice. The Pixel wrapper stamps the id onto the request; when the
// Pixel never ran, there is no id and no browser event, so the server copy
// stands alone, which is the whole point.
//
// Active. META_CAPI_TOKEN is set as a Worker secret and server Leads are
// arriving in Events Manager. The guard on sendCapiLead's first line stays
// as a safety net: if the secret is ever cleared, by a dashboard edit or a
// deploy, this goes quiet and logs "capi skipped: no token" rather than
// failing the lead.
const META_API_VERSION = "v26.0";

// Ids we accept from the browser. Anything else is replaced or dropped,
// because this ends up in a request to Meta and the page is reachable by
// anyone.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_VARIANT = /^[A-Za-z0-9_-]{1,32}$/;

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Meta's normalisation: trim, lower case, strip what is not a letter.
function normName(v) {
  return String(v || "").trim().toLowerCase().replace(/[^a-z\u00C0-\u024F]/g, "");
}

// Digits with a country code, or nothing. A number we cannot place is worse
// than no number: it matches the wrong person or nobody.
function normPhone(v) {
  const d = String(v || "").replace(/\D/g, "");
  if (d.length === 10) return "1" + d;
  if (d.length === 11 && d[0] === "1") return d;
  return "";
}

// Meta's click id, as it appears in their own _fbc cookie:
// fb.<subdomainIndex>.<creationTimeMs>.<fbclid>. The index is 1 for a cookie
// on the registrable domain, which is what Meta's tag would have written.
//
// Only used when the real cookie is absent, which is exactly when the Pixel
// was blocked. Those are the leads the server copy exists to rescue, and
// without this they reached Meta with no click id at all.
const SAFE_FBCLID = /^[A-Za-z0-9_-]{1,255}$/;

function buildFbc(cookieValue, fbclid, ts) {
  // The browser's real cookie always wins: it is Meta's own, and it may
  // carry a click this page never saw.
  if (cookieValue) return cookieValue;
  if (!SAFE_FBCLID.test(fbclid)) return "";
  const ms = Math.floor(Number(ts));
  if (!Number.isFinite(ms) || ms <= 0) return "";
  return "fb.1." + ms + "." + fbclid;
}

// ---------------------------------------------------------------------------
// Book links: /go/paperback and /go/kindle
// ---------------------------------------------------------------------------
//
// The buy buttons point here rather than straight at Amazon, for three
// reasons. A click is recorded even when the Pixel is blocked, which on this
// site is most of the traffic, since it arrives through the Facebook and
// Instagram in-app browsers. The redirect is served before any phone hands
// off to the Amazon app, so a click is recorded there too, where the browser
// would never have painted a page. And the Amazon Attribution tag lives in
// one place, so adding or changing it never touches the page.
//
// Nothing here may delay the visitor. The redirect is returned at once and
// the Sheet and Meta calls run behind it on ctx.waitUntil.

const BOOK_LINKS = {
  "/go/paperback": {
    book: "paperback",
    label: "memoir_buy_paperback",
    url: "https://www.amazon.com/dp/B0GZ7HNV9P",
    // Amazon Attribution tag for this book. The query string Amazon gives
    // you, with no leading "?" and no leading "&". Empty would mean the
    // plain Amazon URL. Note the ASIN above carries no trailing hyphen:
    // Amazon's own tag URL for the paperback has one after B0GZ7HNV9P and
    // it is not part of the ASIN.
    tag: "maas=maas_adg_98F7D07C08C57DE50F05E3A9E0D00E55_afap_abs&ref_=aa_maas&tag=maas",
  },
  "/go/kindle": {
    book: "kindle",
    label: "memoir_buy_kindle",
    url: "https://www.amazon.com/dp/B0GZWS9453",
    tag: "maas=maas_adg_2002466339EC06477E69A049A807247D_afap_abs&ref_=aa_maas&tag=maas",
  },
};

// Link scanners and crawlers fetch any URL that appears in a post, a message
// or an email, and /go/ is public. Left alone they would inflate both the
// Sheet and the Meta event with clicks no person ever made.
const BOT_UA = /bot|crawler|spider|crawling|facebookexternalhit|facebookcatalog|slurp|bingpreview|preview|fetcher|monitor|scanner|curl|wget|python-requests|headless|lighthouse|pingdom|uptime|validator|whatsapp|telegram|discord|slack|skype|embedly|quora link preview|vkshare|redditbot|applebot|petalbot|ahrefs|semrush|mj12|dotbot|screaming frog/i;

function bookTargetUrl(link) {
  const tag = String(link.tag || "").replace(/^[?&]+/, "");
  if (!tag) return link.url;
  return link.url + (link.url.indexOf("?") === -1 ? "?" : "&") + tag;
}

async function sendCapiBookClick(env, info) {
  if (!env.META_CAPI_TOKEN) {
    console.log("capi skipped: no token");
    return;
  }

  const user_data = {};
  if (info.ip) user_data.client_ip_address = info.ip;
  if (info.ua) user_data.client_user_agent = info.ua;
  // Same origin navigation, so Meta's own cookies arrive with the hop. These
  // are the whole reason the server copy matches as well as it does.
  if (info.fbp) user_data.fbp = info.fbp;
  if (info.fbc) user_data.fbc = info.fbc;

  const event = {
    event_name: "BookClick",
    event_time: Math.floor(Date.now() / 1000),
    // The id the browser minted for this very click. Meta collapses the pair
    // on event_name plus event_id, so both have to match exactly.
    event_id: info.eventId,
    action_source: "website",
    user_data,
    custom_data: { content_name: "memoir", book_link: info.label },
  };
  if (info.sourceUrl) event.event_source_url = info.sourceUrl;

  const payload = { data: [event], access_token: env.META_CAPI_TOKEN };
  if (env.META_TEST_EVENT_CODE) payload.test_event_code = env.META_TEST_EVENT_CODE;

  const res = await fetch(
    `https://graph.facebook.com/${META_API_VERSION}/${info.pixelId}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  const detail = await res.text().catch(() => "");
  console.log(
    "capi",
    res.ok ? "ok" : "failed",
    res.status,
    "pixel=" + info.pixelId,
    "events=BookClick",
    "book=" + info.book,
    detail.slice(0, 300)
  );
}

function handleBookLink(request, env, ctx, url, path) {
  const link = BOOK_LINKS[path];
  const target = bookTargetUrl(link);
  const ua = request.headers.get("user-agent") || "";

  // A crawler gets the redirect and nothing else: no row, no event. Checked
  // first, so a bot can never reach the Sheet even with an id in hand.
  if (BOT_UA.test(ua)) {
    console.log("book click: bot, redirect only", "book=" + link.book);
    return Response.redirect(target, 302);
  }

  const q = url.searchParams;
  const eventId = clean(q.get("eid")).slice(0, 80);
  const isTest = q.get("t") === "1";
  const referrerPage = clean(q.get("r")).slice(0, 200);

  // Three outcomes, and only the first reaches Meta.
  //   ok      a real click, with the browser's event id to match against
  //   test    our own click; logged so the logging can be proved, never sent
  //   no_id   a bookmark, a shared link or a stripped referrer. Counted in
  //           our own records, never sent, because an unmatched server event
  //           is indistinguishable from a real one afterwards.
  const status = isTest ? "test" : eventId ? "ok" : "no_id";

  ctx.waitUntil(
    sendToSheet(
      env,
      {
        "Received": sheetStamp(),
        "Book": link.book,
        "Event ID": eventId,
        "Status": status,
        "Test": isTest ? "1" : "",
        "utm_source": clean(q.get("s")).slice(0, 120),
        "utm_medium": clean(q.get("m")).slice(0, 120),
        "utm_campaign": clean(q.get("c")).slice(0, 120),
        "utm_content": clean(q.get("n")).slice(0, 120),
        "Last ad": clean(q.get("la")).slice(0, 120),
        "Ad visits": clean(q.get("av")).slice(0, 10),
        "Referrer page": referrerPage,
        "Notes": "",
      },
      "BookClicks"
    )
  );

  if (status === "ok") {
    const cookies = request.headers.get("cookie") || "";
    ctx.waitUntil(
      sendCapiBookClick(env, {
        eventId,
        book: link.book,
        label: link.label,
        // The pixel the page itself would have used, not this path's.
        pixelId: pixelForPath(referrerPage || "/memoir/"),
        sourceUrl: referrerPage
          ? new URL(referrerPage, url).toString()
          : new URL("/memoir/", url).toString(),
        ip: request.headers.get("cf-connecting-ip") || "",
        ua,
        fbp: readCookie(cookies, "_fbp"),
        fbc: readCookie(cookies, "_fbc"),
      })
    );
  } else {
    console.log("book click:", status, "book=" + link.book, "no meta event");
  }

  return Response.redirect(target, 302);
}

function readCookie(header, name) {
  const m = String(header || "").match(
    new RegExp("(?:^|;\\s*)" + name + "=([^;]*)")
  );
  return m ? decodeURIComponent(m[1]) : "";
}

async function sendCapiLead(env, info) {
  if (!env.META_CAPI_TOKEN) {
    console.log("capi skipped: no token");
    return;
  }

  const user_data = {};
  if (info.ip) user_data.client_ip_address = info.ip;
  if (info.ua) user_data.client_user_agent = info.ua;

  // Everything that identifies a person is hashed here and leaves as a
  // digest. The raw email and phone never go to Meta.
  if (info.email) user_data.em = [await sha256Hex(info.email.trim().toLowerCase())];
  const fn = normName(info.firstName);
  if (fn) user_data.fn = [await sha256Hex(fn)];
  const ph = normPhone(info.phone);
  if (ph) user_data.ph = [await sha256Hex(ph)];

  // The two cookies Meta's own tag sets. They are the strongest match signal
  // there is, and the form posts same origin, so they arrive with it.
  if (info.fbp) user_data.fbp = info.fbp;
  if (info.fbc) user_data.fbc = info.fbc;

  const custom_data = { content_name: info.program, content_category: info.path };
  if (info.hookVariant) custom_data.hook_variant = info.hookVariant;

  const event = {
    event_name: "Lead",
    event_time: Math.floor(Date.now() / 1000),
    event_id: info.eventId,
    action_source: "website",
    user_data,
    custom_data,
  };
  if (info.sourceUrl) event.event_source_url = info.sourceUrl;

  // A screened-in request also seeds the lookalike audience. It goes in the
  // same request, sharing the Lead's user data and its id with a -q suffix,
  // which is the id the browser's copy carries too. Deduplication matters
  // more here than on Lead: a double counted QualifiedLead inflates the seed
  // audience, and a bad seed is harder to notice and to undo than a count.
  const events = [event];
  if (info.qualified) {
    events.push(
      Object.assign({}, event, {
        event_name: "QualifiedLead",
        event_id: info.eventId + "-q",
      })
    );
  }

  const payload = { data: events, access_token: env.META_CAPI_TOKEN };
  // Set this secret temporarily to watch events land in the Test Events tab.
  if (env.META_TEST_EVENT_CODE) payload.test_event_code = env.META_TEST_EVENT_CODE;

  const res = await fetch(
    `https://graph.facebook.com/${META_API_VERSION}/${info.pixelId}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  // Logged either way. A failure-only log cannot tell "it worked" apart from
  // "it never ran", which is a question worth one line to answer.
  const detail = await res.text().catch(() => "");
  console.log(
    "capi",
    res.ok ? "ok" : "failed",
    res.status,
    "pixel=" + info.pixelId,
    "events=" + events.map((e) => e.event_name).join("+"),
    "test_code=" + (env.META_TEST_EVENT_CODE ? "set" : "unset"),
    detail.slice(0, 300)
  );
}

// ---------------------------------------------------------------------------
// Cal.com booking webhook
// ---------------------------------------------------------------------------
//
// A booking made straight from the confirmation email never opens a page of
// ours, so nothing in the browser can report it. Those bookings were simply
// invisible. Cal.com posts here instead and the server sends the event.
//
// Everything keys on the Cal booking uid. The embed on our own pages now
// sends the same id, so one booking is one Schedule however it was made, and
// Cal's retries collapse into the same event rather than inflating the count.

// Server copy of a booking, and the only copy when no browser was involved.
async function sendCapiSchedule(env, info) {
  if (!env.META_CAPI_TOKEN) {
    console.log("cal capi skipped: no token");
    return;
  }

  // No browser here, so no IP, user agent, _fbp or _fbc. Email and name are
  // all Meta gets, hashed, which still matches most people.
  const user_data = {};
  if (info.email) user_data.em = [await sha256Hex(info.email.trim().toLowerCase())];
  const fn = normName(info.firstName);
  if (fn) user_data.fn = [await sha256Hex(fn)];
  const ln = normName(info.lastName);
  if (ln) user_data.ln = [await sha256Hex(ln)];

  const event = {
    event_name: "Schedule",
    event_time: Math.floor(Date.now() / 1000),
    event_id: info.eventId,
    action_source: "website",
    user_data,
    custom_data: { content_name: info.title || "Fit call" },
  };
  if (info.sourceUrl) event.event_source_url = info.sourceUrl;

  const payload = { data: [event], access_token: env.META_CAPI_TOKEN };
  if (env.META_TEST_EVENT_CODE) payload.test_event_code = env.META_TEST_EVENT_CODE;

  const res = await fetch(
    `https://graph.facebook.com/${META_API_VERSION}/${DEFAULT_PIXEL_ID}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  const detail = await res.text().catch(() => "");
  console.log(
    "cal capi",
    res.ok ? "ok" : "failed",
    res.status,
    "event_id=" + info.eventId,
    detail.slice(0, 300)
  );
}

// Cal.com signs the raw body with the secret from its webhook settings and
// sends the digest in x-cal-signature-256.
async function calSignature(secret, body) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Constant time. A compare that returns on the first difference leaks the
// signature one character at a time to anyone patient enough to measure.
function sameSignature(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// A booking we made ourselves rather than a real one. Two ways to tell it
// apart: a name in our own test shape, or an address on the list in
// TEST_EMAILS.
//
// The list lives in a Secret so that no address is ever written into this
// file or its history, and the reason is returned rather than a bare true
// so a log line can say which rule matched. That is the only way to tell a
// loaded TEST_EMAILS from a silently empty one.
//
// The name rule is deliberately narrow: TEST on its own, or TEST followed
// by a digit or a space. A wider rule would silently drop a real booking
// from anyone called Testa or Tester, and nothing would look wrong.
const TEST_NAME = /^test(\d|\s|$)/i;

function testBookingReason(env, name, email) {
  if (TEST_NAME.test((name || "").trim())) return "name";

  const list = (env.TEST_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (list.length && list.includes((email || "").trim().toLowerCase())) {
    return "email-list";
  }
  return "";
}

async function handleCalWebhook(request, env, ctx) {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  // Unsigned is unverifiable, so nothing is sent. This endpoint is public,
  // and an unguarded one would let anyone post bookings into the ad data.
  if (!env.CAL_WEBHOOK_SECRET) {
    console.log("cal webhook refused: no secret configured");
    return new Response("Not configured", { status: 503 });
  }

  const body = await request.text();
  const given = request.headers.get("x-cal-signature-256") || "";
  const expected = await calSignature(env.CAL_WEBHOOK_SECRET, body);
  if (!sameSignature(given, expected)) {
    console.log("cal webhook rejected: bad signature");
    return new Response("Bad signature", { status: 401 });
  }

  let hook;
  try {
    hook = JSON.parse(body);
  } catch (err) {
    console.log("cal webhook rejected: bad json");
    return new Response("Bad request", { status: 400 });
  }

  const trigger = clean(hook && hook.triggerEvent).slice(0, 40);
  if (trigger !== "BOOKING_CREATED") {
    // Genuine, just not a trigger we act on. 200 so Cal stops retrying.
    console.log("cal webhook ignored:", trigger);
    return new Response("Ignored", { status: 200 });
  }

  const p = (hook && hook.payload) || {};
  const uid = clean(p.uid);
  if (!SAFE_ID.test(uid)) {
    // Without the uid there is no dedup key, and an event that cannot merge
    // is worse than no event: it double counts every embed booking.
    console.log("cal webhook: unusable uid, nothing sent");
    return new Response("OK", { status: 200 });
  }

  const attendee =
    (Array.isArray(p.attendees) && p.attendees[0]) || {};
  const attendeeName = clean(attendee.name);
  const attendeeEmail = clean(attendee.email);

  // Our own test bookings stop here. Logged so the booking is still
  // accounted for, with neither the name nor the address in the line.
  const testReason = testBookingReason(env, attendeeName, attendeeEmail);
  if (testReason) {
    console.log(
      "cal webhook TEST booking (reason=" + testReason + "), nothing sent, uid=" + uid
    );
    return new Response("OK", { status: 200 });
  }

  const parts = attendeeName.split(/\s+/).filter(Boolean);

  ctx.waitUntil(
    sendCapiSchedule(env, {
      eventId: "cal-" + uid,
      email: attendeeEmail,
      firstName: parts[0] || "",
      lastName: parts.length > 1 ? parts[parts.length - 1] : "",
      title: clean(p.title),
      sourceUrl: BOOKING_URL,
    }).catch((err) => console.log("cal capi threw", err && err.message))
  );

  return new Response("OK", { status: 200 });
}

async function handleLead(request, env, ctx) {
  const origin = request.headers.get("Origin") || "";
  const allowed = originAllowed(request, origin);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: allowed ? 204 : 403,
      headers: allowed
        ? {
            "access-control-allow-origin": origin,
            "access-control-allow-methods": "POST, OPTIONS",
            "access-control-allow-headers": "content-type",
            "access-control-max-age": "86400",
            vary: "Origin",
          }
        : {},
    });
  }

  if (request.method !== "POST") {
    return jsonResponse(405, { error: "method_not_allowed" });
  }
  if (!allowed) {
    return jsonResponse(403, { error: "bad_origin" });
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return jsonResponse(413, { error: "too_large" }, origin);
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch (err) {
    return jsonResponse(400, { error: "bad_json" }, origin);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(400, { error: "bad_json" }, origin);
  }

  // Honeypot. 200 so a bot sees success and does not retry, but nothing is sent.
  if (clean(body._honey)) {
    return jsonResponse(200, { ok: true }, origin);
  }

  const data = {};
  let count = 0;
  for (const [k, v] of Object.entries(body)) {
    if (count >= MAX_FIELDS) break;
    if (typeof v !== "string" && typeof v !== "number") continue;
    const key = clean(k).slice(0, 80);
    if (!key || HIDDEN_FIELDS.has(key)) continue;
    const val = clean(v);
    if (!val) continue;
    data[key] = val;
    count++;
  }

  const email = clean(body.Email);
  if (!EMAIL_RE.test(email)) {
    return jsonResponse(400, { error: "bad_email" }, origin);
  }
  data.Email = email;

  const ts = await verifyTurnstile(
    clean(body["cf-turnstile-response"]),
    request.headers.get("CF-Connecting-IP"),
    env.TURNSTILE_SECRET
  );
  if (!ts.ok) {
    return jsonResponse(400, { error: "turnstile_failed", why: ts.why }, origin);
  }

  const program = data.Program || "Unspecified";
  const firstName = data["First Name"] || data.Name || "";
  const rows = buildRows(data);
  const { text, html } = notifyBodies(program, rows);

  // The page that submitted. It decides the pixel, what Meta records as the
  // source URL, and which page the Sheet credits.
  const ref = request.headers.get("Referer") || "";
  let refPath = "";
  try {
    refPath = new URL(ref).pathname.replace(/\/+$/, "") || "/";
  } catch (err) {
    refPath = "";
  }

  // One id for this submission, shared by the Sheet row, the browser Lead
  // and the server copy, so a row can be traced to its Meta event.
  // The browser's id when it sent one, ours with an srv- marker when it did
  // not. An invented id can never match a browser event, so it has to be
  // countable in Meta rather than indistinguishable from a real one that
  // simply went unmatched. Without the marker there is no way to tell how
  // much of a dedup warning is a bug and how much is the server recovering
  // leads the browser could not report.
  const stampedId = clean(body._eventId);
  const leadEventId = SAFE_ID.test(stampedId)
    ? stampedId
    : "srv-" + crypto.randomUUID();

  // A test of ours, started by a ?test=1 visit. It still reaches the inbox
  // and the Sheet, both marked TEST, and sends Meta nothing at all. There is
  // no way to tag a browser Pixel event as a test, so not firing is the only
  // way to keep it out of the numbers.
  const isTest = clean(body._test) === "1";

  // Every request is kept in a private Sheet as well as the inbox, so a lead
  // survives an email that is missed, filtered or deleted.
  //
  // Deliberately before the notification rather than after it. A failed send
  // is exactly when the Sheet matters, and the 502 below returns without
  // reaching the rest of this handler. waitUntil keeps running after the
  // response either way.
  ctx.waitUntil(
    sendToSheet(
      env,
      sheetRow({ data, email, program, firstName, refPath, leadEventId, isTest })
    ).catch((err) => console.log("sheet threw", err && err.message))
  );

  // Notify us. This one is awaited: if it fails, the visitor is told, and
  // cta-form.js falls back to FormSubmit so the lead is never lost.
  if (!env.NOTIFY_EMAIL) {
    return jsonResponse(500, { error: "no_binding" }, origin);
  }
  try {
    await env.NOTIFY_EMAIL.send({
      from: NOTIFY_FROM,
      to: NOTIFY_TO,
      // camelCase: the Workers binding uses replyTo. The REST API and
      // Resend both use reply_to, and passing that here is ignored
      // silently, which would send replies to NOTIFY_FROM instead.
      replyTo: email,
      subject: `${isTest ? "[TEST] " : ""}New fit call request: ${program}`,
      text,
      html,
    });
  } catch (err) {
    console.log("notification failed", err && err.message);
    return jsonResponse(502, { error: "notify_failed" }, origin);
  }

  // Confirm to the submitter after we have already answered the browser, so
  // it never slows the visitor down. A failure here is logged, not surfaced.
  ctx.waitUntil(
    sendConfirmation(env, email, firstName, program).catch((err) =>
      console.log("confirmation threw", err && err.message)
    )
  );

  // Server copy of the Lead, on the page and id worked out above. Booking
  // pages fire Schedule in the browser, not Lead, so they are left out
  // rather than counted as something they are not.
  if (isTest) {
    console.log("capi skipped: test submission");
  } else if (!BOOKING_PATHS.includes(refPath)) {
    const cookies = request.headers.get("Cookie") || "";
    const variant = clean(body._hookVariant);
    ctx.waitUntil(
      sendCapiLead(env, {
        pixelId: pixelForPath(refPath || "/"),
        // The browser's id when the Pixel ran, so Meta merges the pair.
        // Ours when it did not, so the event still has one.
        eventId: leadEventId,
        email,
        firstName,
        phone: data.Phone || "",
        program,
        // Screened in by the form's own data-qualify rules. The browser
        // fires QualifiedLead on exactly this condition, so both copies
        // agree on which requests seed the lookalike audience.
        qualified: data.Qualified === "Yes",
        path: refPath || "/",
        sourceUrl: ref,
        hookVariant: SAFE_VARIANT.test(variant) ? variant : "",
        ip: request.headers.get("CF-Connecting-IP") || "",
        ua: request.headers.get("User-Agent") || "",
        fbp: readCookie(cookies, "_fbp"),
        // The real cookie when the Pixel wrote one, rebuilt from the click
        // id the page kept when it did not.
        fbc: buildFbc(
          readCookie(cookies, "_fbc"),
          clean(body._fbclid),
          clean(body._fbclidTs)
        ),
      }).catch((err) => console.log("capi threw", err && err.message))
    );
  }

  return jsonResponse(200, { ok: true }, origin);
}

// ---------------------------------------------------------------------------
// The Five Shifts guide
// ---------------------------------------------------------------------------
//
// The request page takes a first name and an email and sends the reader
// straight into the guide. The nine reading pages report where they got to
// and what they tapped. The guide email is sent from here, by the Worker,
// when they reach the last page, or once at the 24 hour sweep if they never
// did. Apps Script does not send anything any more, so one request cannot be
// emailed twice by two different senders.
//
// Progress lives in KV, not in the sheet. Tying progress to the request
// means writing as they move, and against the sheet that would be nine
// round trips through Apps Script per reader. The sheet row is written once
// when the request arrives, so a request is never invisible, and is updated
// once more when the email goes out.

// The switch. While it is false nothing is emailed: the reader still gets
// the guide on screen, the row still records where they got to, and the
// Email sent column reads "held, not live" so the held ones are visible.
//
// Turned on 2026-12-16, after the pages were checked on production and two
// hourly sweeps came back clean. Turning it off again is safe at any time:
// a held send marks nothing, so the first sweep after it goes back on picks
// up everyone held in between and sends them Email A. Nobody falls through
// the gap, which is the whole reason the switch works this way.
const GUIDE_EMAIL_LIVE = true;

// A plain short name: start, practice-dating, attunement, direct.
const FROM_PAGE_OK = /^[A-Za-z0-9_-]{1,40}$/;

// The Apps Script version that first knows the "From page" column.
//
// appendTo writes a row in the order of the SCRIPT's own column list, not
// the Worker's. A name the script has never heard of is therefore not
// refused, it is simply never written, which means deploying this Worker
// before pasting the new script would lose the originating page on every
// row in between without a word.
//
// The script reports its version on every write. When the answer comes
// back older than this, the same value is put where an old script does
// write: Notes. Nothing is lost whichever side goes live first, and once
// the script is current the fallback never runs again.
const GUIDE_SCRIPT_FROM_PAGE = "2026-12-16c";

// Plain string compare, which is correct for these: the format is a
// zero-padded date with an optional letter, so it sorts chronologically.
// An answer with no version at all is treated as old, which errs toward
// writing the fallback rather than toward losing the value.
function scriptKnowsFromPage(answer) {
  const v = answer && answer.v ? String(answer.v) : "";
  return v !== "" && v >= GUIDE_SCRIPT_FROM_PAGE;
}

// Two forms on purpose. The emails need the absolute address; what is handed
// back to the request page has to be a path, because that page refuses
// anything that does not start with a slash rather than follow a redirect to
// wherever an answer tells it to go.
const GUIDE_PATH = "/before-the-first-date/guide/";
const GUIDE_BASE = "https://nicoleandcasey.com" + GUIDE_PATH;
const GUIDE_PDF_URL =
  "https://nicoleandcasey.com/assets/Five-Shifts-Before-the-First-Date-Guide.pdf";
const GUIDE_CALL_URL =
  "https://nicoleandcasey.com/before-the-first-date/start/" +
  "?utm_source=guide&utm_medium=email&utm_campaign=btfd_guide";
const GUIDE_SITE_URL = "https://nicoleandcasey.com";
const GUIDE_SUBJECT = "Your guide: Five Shifts That Make Dating Feel Good Again";

// Held for 60 days. Long enough that a reader who comes back a month later
// is still tied to their row, short enough that nothing accumulates.
const GUIDE_TTL_SECONDS = 60 * 24 * 60 * 60;
const GUIDE_REMINDER_AFTER_MS = 24 * 60 * 60 * 1000;

// The nine, in order. The label is how the page is named in the reminder
// email, which is why it reads as a sentence rather than as a slug.
const GUIDE_STEPS = [
  { slug: "1-start", label: "the introduction" },
  { slug: "2-why-listen", label: "our story" },
  { slug: "3-dating-is-a-process", label: "Dating is a process" },
  { slug: "4-beauty", label: "Shift 1, looking for the beauty in the person in front of you" },
  { slug: "5-boundaries", label: "Shift 2, trusting your boundaries" },
  { slug: "6-behavior", label: "Shift 3, waiting for the behavior" },
  { slug: "7-chemistry", label: "Shift 4, giving it time" },
  { slug: "8-practice", label: "Shift 5, choosing what's best for you" },
  { slug: "9-next-step", label: "your next step" },
];
const GUIDE_LAST = GUIDE_STEPS[GUIDE_STEPS.length - 1].slug;

function guideStepIndex(slug) {
  for (let i = 0; i < GUIDE_STEPS.length; i++) {
    if (GUIDE_STEPS[i].slug === slug) return i;
  }
  return -1;
}

// The eight tap questions, worded exactly as the nine pages show them. A page
// sends only a question id and the index of the answer; the words that reach
// the sheet come from here. So a page edited in the browser can still pick a
// wrong answer, but it cannot put its own text in the sheet, and an id or an
// index this table does not have is refused outright.
const GUIDE_QUESTIONS = {
  q1: {
    page: "1-start",
    q: "Which of these sounds most like dating right now?",
    a: ["Exhausting", "Hopeful but slow", "I have stopped trying"],
  },
  q2: {
    page: "2-why-listen",
    q: "How much work have you already done on yourself?",
    a: ["Years of it", "Some", "Just starting"],
  },
  q3: {
    page: "3-dating-is-a-process",
    q: "How soon do you usually decide about someone?",
    a: ["By the end of the first date", "In the first few weeks", "I give it months"],
  },
  q4: {
    page: "4-beauty",
    q: "Do you walk into a date with a checklist?",
    a: ["Yes, a long one", "A short one", "Not really"],
  },
  q5: {
    page: "5-boundaries",
    q: "Which is closer to how you show up?",
    a: ["Guarded", "Open, with boundaries", "Somewhere in between"],
  },
  q6: {
    page: "6-behavior",
    q: "Have you ever given the title before the behavior showed up?",
    a: ["More than once", "Once", "No"],
  },
  q7: {
    page: "7-chemistry",
    q: "When chemistry hits hard, what happens?",
    a: ["I move faster than I mean to", "I pull back", "I stay steady"],
  },
  q8: {
    page: "8-practice",
    q: "Which one is harder for you?",
    a: ["Knowing what to do", "Being able to do it in the moment"],
  },
};

// ---------------------------------------------------------------------------
// The two emails
// ---------------------------------------------------------------------------
//
// Approved by Casey and Nicole. Copy, not code: no edit here without them.

// Sent when they reach the last page. They have just read the guide, so this
// one leads with the PDF rather than inviting them to go and read it.
function guideEmailA(firstName) {
  const hi = firstName ? "Hi " + firstName + "," : "Hi,";
  return (
    hi + "\n\n" +
    "We're Nicole and Casey, wellness and relationship coaches. We believe " +
    "finding healthy love is less about luck and more about developing skills " +
    "that most of us were never taught. We created this guide to introduce you " +
    "to five shifts that can fundamentally change how you approach dating, even " +
    "before the first date.\n\n" +
    "Here's the PDF to keep:\n" +
    GUIDE_PDF_URL + "\n\n" +
    "We'd love to hear what resonates with you, challenges your perspective, or " +
    "brings up questions. You can reply directly to this email or schedule a free " +
    "conversation with us:\n" +
    GUIDE_CALL_URL + "\n\n" +
    "Warmly,\n" +
    "Nicole and Casey\n" +
    GUIDE_SITE_URL
  );
}

// Sent once, 24 hours on, to someone who never reached the last page. The
// approved body, with the guide link pointing at where they stopped.
function guideEmailB(firstName, slug, rid) {
  const hi = firstName ? "Hi " + firstName + "," : "Hi,";
  const i = Math.max(0, guideStepIndex(slug));
  const step = GUIDE_STEPS[i];
  const back =
    GUIDE_BASE + step.slug + "/" +
    "?utm_source=guide&utm_medium=email&utm_campaign=btfd_guide" +
    "&utm_content=reminder&r=" + encodeURIComponent(rid);

  // Someone who only opened page one has not made it anywhere yet, and
  // telling them they made it to the introduction reads as a joke at their
  // expense. From page two on, naming where they stopped is the point.
  const madeIt = i >= 1 ? "You made it to " + step.label + ". " : "";

  return (
    hi + "\n\n" +
    "We're Nicole and Casey, wellness and relationship coaches. We believe " +
    "finding healthy love is less about luck and more about developing skills " +
    "that most of us were never taught. We created this guide to introduce you " +
    "to five shifts that can fundamentally change how you approach dating, even " +
    "before the first date.\n\n" +
    madeIt + "Pick up where you left off here:\n" +
    back + "\n\n" +
    "Or save the PDF for later:\n" +
    GUIDE_PDF_URL + "\n\n" +
    "We'd love to hear what resonates with you, challenges your perspective, or " +
    "brings up questions. You can reply directly to this email or schedule a free " +
    "conversation with us:\n" +
    GUIDE_CALL_URL + "\n\n" +
    "Warmly,\n" +
    "Nicole and Casey\n" +
    GUIDE_SITE_URL
  );
}

// Through Resend, on the address the fit call confirmation already sends
// from, so nothing new has to be verified and no address is added anywhere.
// Returns what to write in the sheet, never throws at the caller.
async function sendGuideEmail(env, toEmail, text) {
  if (!GUIDE_EMAIL_LIVE) return "held, not live";
  if (!env.RESEND_API_KEY) return "no key";
  if (!toEmail) return "no address";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: CONFIRM_FROM,
        to: [toEmail],
        reply_to: CONFIRM_REPLY_TO,
        subject: GUIDE_SUBJECT,
        text,
      }),
    });
    if (res.ok) return "sent";
    const detail = await res.text().catch(() => "");
    console.log("guide email failed", res.status, detail.slice(0, 200));
    return "failed " + res.status;
  } catch (err) {
    console.log("guide email threw", err && err.message);
    return "threw";
  }
}

// ---------------------------------------------------------------------------
// Where a reader is, between pages
// ---------------------------------------------------------------------------
//
// One KV entry per request. The metadata carries everything the 24 hour
// sweep needs to decide, so the sweep lists rather than reading every entry.

function guideKey(rid) {
  return "guide:" + rid;
}

async function guideRead(env, rid) {
  if (!env.GUIDE_KV) return null;
  try {
    return await env.GUIDE_KV.get(guideKey(rid), { type: "json" });
  } catch (err) {
    console.log("kv read threw", err && err.message);
    return null;
  }
}

async function guideWrite(env, rid, state) {
  if (!env.GUIDE_KV) return false;
  try {
    await env.GUIDE_KV.put(guideKey(rid), JSON.stringify(state), {
      expirationTtl: GUIDE_TTL_SECONDS,
      metadata: {
        t: state.started,
        f: state.finished ? 1 : 0,
        e: state.emailedAt ? 1 : 0,
        r: state.reminderAt ? 1 : 0,
        x: state.test ? 1 : 0,
        // Work the sweep still owes the sheet: a row that never confirmed,
        // or progress that failed to write. Kept in the metadata so a sweep
        // with nothing to do does not have to read every entry to find out.
        p: state.rowPending ? 1 : 0,
        d: state.rowDirty ? 1 : 0,
      },
    });
    return true;
  } catch (err) {
    console.log("kv write threw", err && err.message);
    return false;
  }
}

// Fills in the four columns the row cannot have when it is first written.
// Returns whether the sheet confirmed it, so a caller can mark the state
// dirty and let the sweep try again rather than losing the progress.
function guideUpdateRow(env, rid, fields) {
  return sendToSheet(env, Object.assign({ "Event ID": rid }, fields),
                     "GuideRequests", { update: true });
}

// An update that is allowed to fail. On failure the fields are parked on the
// state for the sweep to retry, merged with anything already parked, so the
// last value for each column is the one that eventually lands.
async function guideUpdateRowOrPark(env, rid, state, fields) {
  const ok = await guideUpdateRow(env, rid, fields);
  if (ok) {
    if (state.rowDirty) {
      state.rowDirty = false;
      state.pendingFields = null;
      await guideWrite(env, rid, state);
    }
    return true;
  }
  state.rowDirty = true;
  state.pendingFields = Object.assign({}, state.pendingFields || {}, fields);
  await guideWrite(env, rid, state);
  console.log("guide row parked for retry", rid);
  return false;
}

function guideStamp() {
  return sheetStamp();
}

// Whether a send would actually leave the building for this reader.
//
// While the switch is off, a real reader's send is HELD: nothing goes out,
// and nothing may be marked, or they would be recorded as emailed and the
// sweep would never come back for them once the switch is flipped.
//
// A test reader is different. "skipped, test" is the final answer for them
// whatever the switch says, so they are marked straight away and the sweep
// never looks at them again. That also means a test reader cannot be used
// to rehearse the flip: they are settled the moment they finish.
function guideSendIsHeld(state) {
  return !GUIDE_EMAIL_LIVE && !state.test;
}

// ---------------------------------------------------------------------------
// Video views
// ---------------------------------------------------------------------------

// The Apps Script version that first knows the VideoViews tab. Same guard as
// the guide rows: appendTo writes a row in the SCRIPT's column order, so a
// tab it has never heard of is created with no headers and the values land
// in the wrong places. Deploying this Worker before pasting the new script
// would quietly produce a mangled tab, so this says so in the log.
const VIDEO_SCRIPT_VERSION = "2026-12-17c";

function scriptKnowsVideoViews(answer) {
  const v = answer && answer.v ? String(answer.v) : "";
  return v !== "" && v >= VIDEO_SCRIPT_VERSION;
}

// A plain short name: start, attunement.
const VIDEO_PAGE_OK = /^[A-Za-z0-9_-]{1,40}$/;

// Whole seconds, nothing silly. The reel is 31.4s and loops, so a visit can
// legitimately pass it; the ceiling is only there to stop a junk value
// landing in a sheet cell.
function wholeSeconds(v) {
  const n = Math.floor(Number(v));
  if (!isFinite(n) || n < 0 || n > 86400) return "";
  return String(n);
}

// Milliseconds, with a ceiling of its own rather than borrowing the one
// above. 86400 is a generous number of seconds and a mean number of
// milliseconds: a reel that took 90 seconds to start would have been
// rejected and written as blank, which is exactly the value that means it
// never started at all. Ten minutes is past any real start.
function wholeMillis(v) {
  if (v === "" || v == null) return "";
  const n = Math.floor(Number(v));
  if (!isFinite(n) || n < 0 || n > 600000) return "";
  return String(n);
}

// One row per visit, written when the page goes away. It arrives by
// sendBeacon, so nobody is waiting for the answer: this returns 204 at once
// and does the writing in waitUntil rather than holding a connection open
// while a page is unloading.
async function handleVideoView(request, env, ctx) {
  const origin = request.headers.get("Origin") || "";
  const allowed = originAllowed(request, origin);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: allowed ? 204 : 403,
      headers: allowed
        ? {
            "access-control-allow-origin": origin,
            "access-control-allow-methods": "POST, OPTIONS",
            "access-control-allow-headers": "content-type",
            "access-control-max-age": "86400",
            vary: "Origin",
          }
        : {},
    });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { error: "method_not_allowed" });
  }

  // A beacon does not always carry an Origin header. An absent one is only
  // accepted when the Referer is a page on this same host, so a cross-site
  // beacon still cannot write a row.
  if (!allowed) {
    const ref = request.headers.get("Referer") || "";
    let refHost = "";
    try { refHost = new URL(ref).host; } catch (err) { refHost = ""; }
    const host = request.headers.get("Host") || "";
    if (!(origin === "" && refHost !== "" && refHost === host)) {
      return jsonResponse(403, { error: "bad_origin" });
    }
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return jsonResponse(413, { error: "too_large" }, origin);
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch (err) {
    return jsonResponse(400, { error: "bad_json" }, origin);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(400, { error: "bad_json" }, origin);
  }

  const isTest = clean(body._test) === "1";

  const claimedId = clean(body._visitId);
  const visitId = SAFE_ID.test(claimedId) ? claimedId : "srv-" + crypto.randomUUID();

  const claimedPage = clean(body.page);
  const page = VIDEO_PAGE_OK.test(claimedPage) ? claimedPage : "unknown";

  const claimedFrom = clean(body.from_page);
  const fromPage = FROM_PAGE_OK.test(claimedFrom) ? claimedFrom : "";

  const row = {
    "Received": sheetStamp(),
    "Visit ID": visitId,
    "Test": isTest ? "1" : "",
    "Page": page,
    "Max second": wholeSeconds(body.max_sec),
    "Sound on": clean(body.sound_on) === "1" ? "yes" : "no",
    "Sound on at": wholeSeconds(body.sound_sec),
    "Completed": clean(body.completed) === "1" ? "yes" : "no",
    "Completed with sound": clean(body.completed_with_sound) === "1" ? "yes" : "no",
    "Loops": wholeSeconds(body.loops),
    // Milliseconds from the tracker starting to the reel's first frame.
    // Blank means it never played, which is the answer to a question the
    // row could not previously tell apart from an instant bounce: both
    // reported max second 0 and nothing else.
    "Started ms": wholeMillis(body.started_ms),
    "utm_source": clean(body.utm_source),
    "utm_medium": clean(body.utm_medium),
    "utm_campaign": clean(body.utm_campaign),
    "utm_term": clean(body.utm_term),
    "utm_content": clean(body.utm_content),
    "From page": fromPage,
    // Written by the page only when the player never built. Everything else
    // leaves it empty, so a non-empty Notes is always something to look at.
    "Notes": clean(body.note).slice(0, 120),
  };

  ctx.waitUntil(
    (async () => {
      try {
        const answer = await sheetCall(env, row, "VideoViews");
        if (!(answer && answer.ok === true)) {
          console.log("video row failed", visitId);
          return;
        }
        if (!scriptKnowsVideoViews(answer)) {
          console.log(
            "video sheet script is older than", VIDEO_SCRIPT_VERSION,
            "- the VideoViews tab may have no headers yet", visitId
          );
        }
      } catch (err) {
        console.log("video sheet threw", err && err.message);
      }
    })()
  );

  // Nothing goes to Meta from here, on purpose. The browser sends
  // VideoSound and VideoComplete itself, and a watched video is not a
  // conversion: putting it through the Conversions API would place it in
  // front of the optimiser as though it were one.
  return new Response(null, {
    status: 204,
    headers: allowed
      ? { "access-control-allow-origin": origin, vary: "Origin" }
      : {},
  });
}

// ---------------------------------------------------------------------------
// /api/question
// ---------------------------------------------------------------------------

// The Apps Script version that first knows the Questions tab. Same guard as
// the guide and video rows: appendTo writes a row in the SCRIPT's column
// order, so a tab it has never heard of is created with no headers and the
// values land in the wrong places. Deploying this Worker before pasting the
// new script would quietly produce a mangled tab, so this says so in the log.
const QUESTION_SCRIPT_VERSION = "2026-12-17b";

function scriptKnowsQuestions(answer) {
  const v = answer && answer.v ? String(answer.v) : "";
  return v !== "" && v >= QUESTION_SCRIPT_VERSION;
}

// A plain short name: start, attunement.
const QUESTION_PAGE_OK = /^[A-Za-z0-9_-]{1,40}$/;

// The chips the box offers. Checked against this list rather than taken as
// sent, because anything arriving in a request body is the visitor's to set
// and this value goes into a sheet cell that gets counted. An unrecognised
// value is dropped rather than recorded, which keeps the tally honest; the
// free text is where unexpected answers belong.
const QUESTION_CHIPS = new Set([
  "Safety",
  "It feels awkward",
  "Cost",
  "Time",
  "Not sure it would work for me",
  "Something else",
]);

function questionNotifyBodies(page, rows) {
  const text =
    `New question from ${page}\n\n` +
    rows.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n`;

  const html =
    `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#2f2a26">` +
    `<h2 style="font-weight:500;color:#1e1b19">New question from ${esc(page)}</h2>` +
    `<table cellpadding="6" cellspacing="0" border="0" style="border-collapse:collapse;font-size:14px">` +
    rows
      .map(
        ([k, v]) =>
          `<tr style="border-bottom:1px solid #e4ddd4">` +
          `<td style="color:#6b625b;vertical-align:top;white-space:nowrap">${esc(k)}</td>` +
          `<td style="vertical-align:top">${esc(v).replace(/\n/g, "<br>")}</td></tr>`
      )
      .join("") +
    `</table></body></html>`;

  return { text, html };
}

// Server copy of a question, paired with the browser's QuestionAsked on the
// same id. Not a Lead on purpose, for the same reason a guide request is not:
// Lead is a fit call request, and folding a question into it would move the
// cost per lead on every fit call campaign without anything actually changing.
async function sendCapiQuestion(env, info) {
  if (!env.META_CAPI_TOKEN) {
    console.log("capi skipped: no token");
    return;
  }

  const user_data = {};
  if (info.ip) user_data.client_ip_address = info.ip;
  if (info.ua) user_data.client_user_agent = info.ua;
  if (info.email) user_data.em = [await sha256Hex(info.email.trim().toLowerCase())];
  const fn = normName(info.firstName);
  if (fn) user_data.fn = [await sha256Hex(fn)];
  if (info.fbp) user_data.fbp = info.fbp;
  if (info.fbc) user_data.fbc = info.fbc;

  const custom_data = { content_name: "bfd_question_box" };
  if (info.page) custom_data.page = info.page;
  if (info.chip) custom_data.chip = info.chip;
  if (info.utmContent) custom_data.utm_content = info.utmContent;
  if (info.utmSource) custom_data.utm_source = info.utmSource;
  if (info.utmCampaign) custom_data.utm_campaign = info.utmCampaign;

  const event = {
    event_name: "QuestionAsked",
    event_time: Math.floor(Date.now() / 1000),
    event_id: info.eventId,
    action_source: "website",
    user_data,
    custom_data,
  };
  if (info.sourceUrl) event.event_source_url = info.sourceUrl;

  const payload = { data: [event], access_token: env.META_CAPI_TOKEN };
  if (env.META_TEST_EVENT_CODE) payload.test_event_code = env.META_TEST_EVENT_CODE;

  const res = await fetch(
    `https://graph.facebook.com/${META_API_VERSION}/${info.pixelId}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  const detail = await res.text().catch(() => "");
  console.log(
    "capi",
    res.ok ? "ok" : "failed",
    res.status,
    "pixel=" + info.pixelId,
    "events=QuestionAsked",
    "test_code=" + (env.META_TEST_EVENT_CODE ? "set" : "unset"),
    detail.slice(0, 300)
  );
}

async function handleQuestion(request, env, ctx) {
  const origin = request.headers.get("Origin") || "";
  const allowed = originAllowed(request, origin);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: allowed ? 204 : 403,
      headers: allowed
        ? {
            "access-control-allow-origin": origin,
            "access-control-allow-methods": "POST, OPTIONS",
            "access-control-allow-headers": "content-type",
            "access-control-max-age": "86400",
            vary: "Origin",
          }
        : {},
    });
  }

  if (request.method !== "POST") {
    return jsonResponse(405, { error: "method_not_allowed" });
  }
  if (!allowed) {
    return jsonResponse(403, { error: "bad_origin" });
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return jsonResponse(413, { error: "too_large" }, origin);
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch (err) {
    return jsonResponse(400, { error: "bad_json" }, origin);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(400, { error: "bad_json" }, origin);
  }

  // Honeypot. 200 so a bot reads it as success and does not come back, but
  // nothing is written and nothing is sent.
  if (clean(body._honey)) {
    return jsonResponse(200, { ok: true }, origin);
  }

  const isTest = clean(body._test) === "1";

  const claimedChip = clean(body.chip);
  const chip = QUESTION_CHIPS.has(claimedChip) ? claimedChip : "";
  const questionText = clean(body.text).slice(0, MAX_FIELD);
  const firstName = clean(body.name).slice(0, 80);

  const claimedEmail = clean(body.email).slice(0, 200);
  // An address that does not parse is dropped rather than refused. They were
  // told it is optional, and losing the answer over a typo in a field nobody
  // asked them to fill in would be the wrong trade.
  const email = EMAIL_RE.test(claimedEmail) ? claimedEmail : "";

  // A chip on its own is a complete answer. An empty submission is not.
  if (!chip && !questionText) {
    return jsonResponse(400, { error: "empty" }, origin);
  }

  const ts = await verifyTurnstile(
    clean(body["cf-turnstile-response"]),
    request.headers.get("CF-Connecting-IP"),
    env.TURNSTILE_SECRET
  );
  if (!ts.ok) {
    return jsonResponse(400, { error: "turnstile_failed", why: ts.why }, origin);
  }

  const ref = request.headers.get("Referer") || "";
  let refPath = "";
  try {
    refPath = new URL(ref).pathname.replace(/\/+$/, "") || "/";
  } catch (err) {
    refPath = "";
  }

  // The browser's id when it sent one, ours with the srv- marker when it did
  // not, for the same reason /api/lead and /api/guide do it: an invented id
  // can never pair with a browser event, so it has to be countable as the
  // server's own rather than indistinguishable from a real unmatched one.
  const stamped = clean(body._eventId);
  const eventId = SAFE_ID.test(stamped) ? stamped : "srv-" + crypto.randomUUID();

  // The video tracker's id for this visit, when the page had one. It ties a
  // question to what they watched before asking it.
  const claimedVisit = clean(body._visitId);
  const visitId = SAFE_ID.test(claimedVisit) ? claimedVisit : "";

  const claimedPage = clean(body.page);
  const page = QUESTION_PAGE_OK.test(claimedPage) ? claimedPage : "unknown";

  const claimedFrom = clean(body.from_page);
  const fromPage = FROM_PAGE_OK.test(claimedFrom) ? claimedFrom : "";

  const row = {
    "Received": sheetStamp(),
    "Event ID": eventId,
    "Test": isTest ? "1" : "",
    "Page": page,
    "Chip": chip,
    "Question": questionText,
    "First Name": firstName,
    "Email": email,
    "Visit ID": visitId,
    "utm_source": clean(body.utm_source),
    "utm_medium": clean(body.utm_medium),
    "utm_campaign": clean(body.utm_campaign),
    "utm_term": clean(body.utm_term),
    "utm_content": clean(body.utm_content),
    "From page": fromPage,
    "Notes": "",
  };

  // The row is the record. It is written before anything else is attempted,
  // and awaited, because an answer that reaches nobody is the thing this
  // whole box exists to avoid.
  let wrote = false;
  try {
    const answer = await sheetCall(env, row, "Questions");
    wrote = !!(answer && answer.ok === true);
    if (wrote && !scriptKnowsQuestions(answer)) {
      console.log(
        "question sheet script is older than", QUESTION_SCRIPT_VERSION,
        "- the Questions tab may have no headers yet", eventId
      );
    }
  } catch (err) {
    console.log("question sheet threw", err && err.message);
  }
  if (!wrote) {
    console.log("question row failed", eventId);
  }

  // Mail us only when there is something to answer. A bare chip is a vote,
  // not a message, and putting every vote in the inbox would train us both to
  // stop opening them.
  const worthSending = !!(questionText || email);

  if (!worthSending) {
    console.log("question notification skipped: chip only", eventId);
  } else if (isTest) {
    // Deliberately not sent, unlike /api/lead, which mails itself marked
    // [TEST]. A test here would be indistinguishable from the real thing in
    // an inbox that is meant to be read and replied to.
    console.log("question notification skipped: test submission", eventId);
  } else if (!env.NOTIFY_EMAIL) {
    console.log("question notification skipped: no binding", eventId);
  } else {
    const rows = [
      ["Page", page],
      ["Hesitation", chip || "(none picked)"],
      ["Question", questionText || "(none)"],
      ["Name", firstName || "(not given)"],
      ["Email", email || "(not given)"],
      ["From page", fromPage || "(none)"],
      ["Campaign", clean(body.utm_campaign) || "(none)"],
      ["Ad", clean(body.utm_content) || "(none)"],
      ["Event ID", eventId],
    ];
    const bodies = questionNotifyBodies(page, rows);
    const message = {
      from: NOTIFY_FROM,
      to: NOTIFY_TO,
      subject: `New question from ${page}: ${chip || "free text"}`,
      text: bodies.text,
      html: bodies.html,
    };
    // camelCase: the Workers binding uses replyTo. Set only when they gave an
    // address, so a reply reaches them rather than NOTIFY_FROM.
    if (email) message.replyTo = email;
    ctx.waitUntil(
      env.NOTIFY_EMAIL.send(message).catch((err) =>
        console.log("question notification failed", err && err.message)
      )
    );
  }

  if (isTest) {
    console.log("capi skipped: test question");
  } else {
    const cookies = request.headers.get("Cookie") || "";
    ctx.waitUntil(
      sendCapiQuestion(env, {
        pixelId: pixelForPath(refPath || "/"),
        eventId,
        page,
        chip,
        email,
        firstName,
        utmContent: clean(body.utm_content),
        utmSource: clean(body.utm_source),
        utmCampaign: clean(body.utm_campaign),
        sourceUrl: ref,
        ip: request.headers.get("CF-Connecting-IP") || "",
        ua: request.headers.get("User-Agent") || "",
        fbp: readCookie(cookies, "_fbp"),
        fbc: buildFbc(
          readCookie(cookies, "_fbc"),
          clean(body._fbclid),
          clean(body._fbclidTs)
        ),
      }).catch((err) => console.log("capi threw", err && err.message))
    );
  }

  return jsonResponse(200, { ok: true }, origin);
}

// ---------------------------------------------------------------------------
// Meta
// ---------------------------------------------------------------------------

// Server copy of a guide request, paired with the browser's GuideRequest on
// the same id. Not a Lead on purpose: Lead is a fit call request, and folding
// a guide download into it would move the cost per lead on every fit call
// campaign without anything actually changing.
async function sendCapiGuideRequest(env, info) {
  if (!env.META_CAPI_TOKEN) {
    console.log("capi skipped: no token");
    return;
  }

  const user_data = {};
  if (info.ip) user_data.client_ip_address = info.ip;
  if (info.ua) user_data.client_user_agent = info.ua;
  if (info.email) user_data.em = [await sha256Hex(info.email.trim().toLowerCase())];
  const fn = normName(info.firstName);
  if (fn) user_data.fn = [await sha256Hex(fn)];
  if (info.fbp) user_data.fbp = info.fbp;
  if (info.fbc) user_data.fbc = info.fbc;

  const custom_data = { content_name: "five_shifts_guide" };
  if (info.utmContent) custom_data.utm_content = info.utmContent;
  if (info.utmSource) custom_data.utm_source = info.utmSource;
  if (info.utmCampaign) custom_data.utm_campaign = info.utmCampaign;

  const event = {
    event_name: "GuideRequest",
    event_time: Math.floor(Date.now() / 1000),
    event_id: info.eventId,
    action_source: "website",
    user_data,
    custom_data,
  };
  if (info.sourceUrl) event.event_source_url = info.sourceUrl;

  const payload = { data: [event], access_token: env.META_CAPI_TOKEN };
  if (env.META_TEST_EVENT_CODE) payload.test_event_code = env.META_TEST_EVENT_CODE;

  const res = await fetch(
    `https://graph.facebook.com/${META_API_VERSION}/${info.pixelId}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  const detail = await res.text().catch(() => "");
  console.log(
    "capi",
    res.ok ? "ok" : "failed",
    res.status,
    "pixel=" + info.pixelId,
    "events=GuideRequest",
    "test_code=" + (env.META_TEST_EVENT_CODE ? "set" : "unset"),
    detail.slice(0, 300)
  );
}

// ---------------------------------------------------------------------------
// /api/guide
// ---------------------------------------------------------------------------

async function handleGuide(request, env, ctx) {
  const origin = request.headers.get("Origin") || "";
  const allowed = originAllowed(request, origin);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: allowed ? 204 : 403,
      headers: allowed
        ? {
            "access-control-allow-origin": origin,
            "access-control-allow-methods": "POST, OPTIONS",
            "access-control-allow-headers": "content-type",
            "access-control-max-age": "86400",
            vary: "Origin",
          }
        : {},
    });
  }

  if (request.method !== "POST") {
    return jsonResponse(405, { error: "method_not_allowed" });
  }
  if (!allowed) {
    return jsonResponse(403, { error: "bad_origin" });
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return jsonResponse(413, { error: "too_large" }, origin);
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch (err) {
    return jsonResponse(400, { error: "bad_json" }, origin);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(400, { error: "bad_json" }, origin);
  }

  const ref = request.headers.get("Referer") || "";
  let refPath = "";
  try {
    refPath = new URL(ref).pathname.replace(/\/+$/, "") || "/";
  } catch (err) {
    refPath = "";
  }

  const isTest = clean(body._test) === "1";
  const kind = clean(body.kind);

  if (kind === "step") return handleGuideStep(body, env, ctx, origin, isTest);
  if (kind === "answer") return handleGuideAnswer(body, env, ctx, origin, refPath, isTest);
  if (kind !== "request") {
    return jsonResponse(400, { error: "bad_kind" }, origin);
  }

  // Honeypot. 200 so a bot reads it as success and does not come back, but
  // nothing is written and nothing is sent.
  if (clean(body._honey)) {
    return jsonResponse(200, { ok: true, next: GUIDE_PATH }, origin);
  }

  const email = clean(body.email);
  if (!EMAIL_RE.test(email)) {
    return jsonResponse(400, { error: "bad_email" }, origin);
  }
  const firstName = clean(body.firstName).slice(0, 80);

  const ts = await verifyTurnstile(
    clean(body["cf-turnstile-response"]),
    request.headers.get("CF-Connecting-IP"),
    env.TURNSTILE_SECRET
  );
  if (!ts.ok) {
    return jsonResponse(400, { error: "turnstile_failed", why: ts.why }, origin);
  }

  // The browser's id when it sent one, ours with the srv- marker when it did
  // not, for the same reason /api/lead does it: an invented id can never pair
  // with a browser event, so it has to be countable as the server's own.
  // This id is also the request id: it keys the KV entry, it is what the
  // guide pages carry, and it is the Event ID on the row and on every answer.
  const stamped = clean(body._eventId);
  const rid = SAFE_ID.test(stamped) ? stamped : "srv-" + crypto.randomUUID();

  // Which page sent them. The browser reads it off the link's from= and
  // keeps it for the tab; checked again here because anything that arrives
  // in a request body is the visitor's to set, and this value goes into a
  // sheet cell. Anything that is not a plain short name is recorded as
  // direct, which is also the honest answer for a reader who landed on the
  // guide itself from an ad.
  const claimedFrom = clean(body.from_page);
  const fromPage = FROM_PAGE_OK.test(claimedFrom) ? claimedFrom : "direct";

  const started = Date.now();
  const state = {
    rid,
    email,
    firstName,
    started,
    furthest: GUIDE_STEPS[0].slug,
    finished: false,
    emailedAt: "",
    reminderAt: "",
    test: isTest,
    rowPending: false,
    rowDirty: false,
    pendingFields: null,
    row: null,
  };

  // Test marked "1", not "TEST". Everything downstream reads this exact
  // value to decide whether a real email may go out.
  const row = {
    "Received": guideStamp(),
    "Event ID": rid,
    "Test": isTest ? "1" : "",
    "First Name": firstName,
    "Email": email,
    "Email sent": "",
    "utm_source": clean(body.utm_source),
    "utm_medium": clean(body.utm_medium),
    "utm_campaign": clean(body.utm_campaign),
    "utm_term": clean(body.utm_term),
    "utm_content": clean(body.utm_content),
    "Last ad": clean(body.last_ad),
    "Ad visits": clean(body.ad_visits),
    // Where the form was submitted from, which is always this guide's own
    // request page. Kept because it has always been here, but it answers a
    // different question from "From page" below and the two should not be
    // read as the same thing.
    "Referrer page": refPath || "/",
    "Furthest page": GUIDE_STEPS[0].slug,
    "Finished": "no",
    "Email sent at": "",
    "Reminder sent": "",
    "Notes": "",
    "From page": fromPage,
  };

  // KV is the record, not the sheet. The row is written here because a
  // request should be visible straight away, but a bad minute at Google is
  // not a reason to stop a reader getting the thing they asked for: the
  // state is already saved, the sweep will put the row in, and they go
  // through either way. The row is parked on the state so the sweep has
  // something to write rather than a reconstruction of it.
  let wrote = false;
  try {
    // sheetCall rather than sendToSheet, because the script's own answer
    // carries the version and the version decides whether "From page"
    // actually landed.
    const answer = await sheetCall(env, row, "GuideRequests");
    wrote = !!(answer && answer.ok === true);

    if (wrote && !scriptKnowsFromPage(answer)) {
      console.log("guide sheet script is older than", GUIDE_SCRIPT_FROM_PAGE,
                  "- From page written to Notes instead", rid);
      ctx.waitUntil(
        guideUpdateRow(env, rid, { "Notes": "From page: " + fromPage })
      );
    }
  } catch (err) {
    console.log("guide sheet threw", err && err.message);
  }
  if (!wrote) {
    state.rowPending = true;
    state.row = row;
    console.log("guide row pending, will retry on the sweep", rid);
  }
  await guideWrite(env, rid, state);

  if (isTest) {
    console.log("capi skipped: test guide request");
  } else {
    const cookies = request.headers.get("Cookie") || "";
    ctx.waitUntil(
      sendCapiGuideRequest(env, {
        pixelId: pixelForPath(refPath || "/"),
        eventId: rid,
        email,
        firstName,
        utmContent: clean(body.utm_content),
        utmSource: clean(body.utm_source),
        utmCampaign: clean(body.utm_campaign),
        sourceUrl: ref,
        ip: request.headers.get("CF-Connecting-IP") || "",
        ua: request.headers.get("User-Agent") || "",
        fbp: readCookie(cookies, "_fbp"),
        fbc: buildFbc(
          readCookie(cookies, "_fbc"),
          clean(body._fbclid),
          clean(body._fbclidTs)
        ),
      }).catch((err) => console.log("capi threw", err && err.message))
    );
  }

  // Where to send them. Built here rather than in the page so the id and the
  // first page are decided in one place.
  return jsonResponse(
    200,
    { ok: true, next: GUIDE_PATH + GUIDE_STEPS[0].slug + "/?r=" + encodeURIComponent(rid) },
    origin
  );
}

// A page of the guide, reached. Moves the furthest page forward, never back,
// and sends the guide the moment they land on the last one.
async function handleGuideStep(body, env, ctx, origin, isTest) {
  const rid = clean(body.rid);
  const page = clean(body.page);
  const idx = guideStepIndex(page);
  if (idx < 0) {
    return jsonResponse(400, { error: "bad_page" }, origin);
  }
  // A reader who opened a guide page without ever filling in the form has no
  // request to tie progress to. Their events still reach Meta and Clarity
  // from the page; there is simply nothing here to record.
  if (!SAFE_ID.test(rid)) {
    return jsonResponse(200, { ok: true, tracked: false }, origin);
  }

  const state = await guideRead(env, rid);
  if (!state) {
    return jsonResponse(200, { ok: true, tracked: false }, origin);
  }

  const was = guideStepIndex(state.furthest);
  const moved = idx > was;
  if (moved) state.furthest = page;

  const finishing = page === GUIDE_LAST && !state.finished;
  if (finishing) state.finished = true;

  // Only the last page sends.
  if (finishing && !state.emailedAt) {
    const held = guideSendIsHeld(state);
    let outcome;

    if (held) {
      // Nothing goes out, so nothing is marked. They stay eligible, and the
      // first sweep after the switch is flipped sends Email A. Marking here
      // would record them as emailed and they would never hear from us.
      outcome = "held, not live";
      await guideWrite(env, rid, state);
    } else {
      // Marked before the send, so a reader who reloads the last page twice
      // in a second cannot start two.
      state.emailedAt = guideStamp();
      await guideWrite(env, rid, state);
      outcome = state.test
        ? "skipped, test"
        : await sendGuideEmail(env, state.email, guideEmailA(state.firstName));
    }

    ctx.waitUntil(
      guideUpdateRowOrPark(env, rid, state, {
        "Furthest page": state.furthest,
        "Finished": "yes",
        "Email sent": outcome,
        "Email sent at": state.emailedAt || "",
      }).catch((err) => console.log("guide row threw", err && err.message))
    );
    return jsonResponse(
      200, { ok: true, tracked: true, finished: true, held }, origin);
  }

  if (moved) {
    await guideWrite(env, rid, state);
    ctx.waitUntil(
      guideUpdateRowOrPark(env, rid, state, { "Furthest page": state.furthest })
        .catch((err) => console.log("guide row threw", err && err.message))
    );
  }
  return jsonResponse(200, { ok: true, tracked: true, finished: state.finished }, origin);
}

// A tap on one of the nine pages. No email, no Meta event from here: the
// page fires GuideAnswer itself, because an answer is worth nothing to Meta
// without the browser's own match data. This writes the row and stops.
//
// No Turnstile either, because a challenge on every tap would cost more
// reading than the answer is worth. What keeps it honest instead is that
// both the question and the answer have to exist in GUIDE_QUESTIONS above,
// so the worst a script can do is add rows that were already possible.
function handleGuideAnswer(body, env, ctx, origin, refPath, isTest) {
  const qid = clean(body.q);
  const item = Object.prototype.hasOwnProperty.call(GUIDE_QUESTIONS, qid)
    ? GUIDE_QUESTIONS[qid]
    : null;
  if (!item) {
    return jsonResponse(400, { error: "bad_question" }, origin);
  }

  const index = parseInt(clean(body.a), 10);
  if (!Number.isInteger(index) || index < 0 || index >= item.a.length) {
    return jsonResponse(400, { error: "bad_answer" }, origin);
  }

  // The request id when they came through the form, so every answer sits
  // with the request it belongs to. The page's own session id when they
  // did not, so a direct reader's answers still hold together.
  const rid = clean(body.rid);
  const sid = clean(body.sid);
  const key = SAFE_ID.test(rid) ? rid : sid;
  if (!SAFE_ID.test(key)) {
    return jsonResponse(400, { error: "bad_sid" }, origin);
  }

  const row = {
    "Received": guideStamp(),
    "Event ID": key,
    "Test": isTest ? "1" : "",
    "Page": item.page,
    "Question": item.q,
    "Answer": item.a[index],
    "utm_content": clean(body.utm_content),
    "Notes": "",
  };

  ctx.waitUntil(
    sendToSheet(env, row, "GuideAnswers").catch((err) =>
      console.log("guide answer threw", err && err.message)
    )
  );

  return jsonResponse(200, { ok: true }, origin);
}

// ---------------------------------------------------------------------------
// The 24 hour sweep
// ---------------------------------------------------------------------------
//
// Runs on a cron trigger. Reads the metadata on each KV entry rather than
// the entry itself, so deciding who is owed a reminder costs one list call
// rather than one read per reader.
//
// At most one reminder, ever. The entry is marked before the send, so a
// sweep that overlaps the one before it cannot send the same reminder twice.
// Puts a row back that never confirmed. Tries an update first and only
// appends when Apps Script says there is no such row, so a row that did
// land while its answer was lost is not written a second time.
async function guideRetryRow(env, rid, state) {
  if (!state.row) {
    state.rowPending = false;
    await guideWrite(env, rid, state);
    return false;
  }

  const probe = await sheetCall(
    env, { "Event ID": rid, "Furthest page": state.furthest },
    "GuideRequests", { update: true });

  // Only "no_row" is proof the row is missing. Anything else, including no
  // answer at all, leaves it pending for the next sweep rather than risking
  // a duplicate.
  if (probe && probe.ok === true) {
    state.rowPending = false;
    state.row = null;
    await guideWrite(env, rid, state);
    console.log("guide row was already there", rid);
    return true;
  }
  if (!probe || probe.error !== "no_row") {
    console.log("guide row still unreachable, leaving pending", rid);
    return false;
  }

  const row = Object.assign({}, state.row, {
    "Furthest page": state.furthest,
    "Finished": state.finished ? "yes" : "no",
  });
  const answer = await sheetCall(env, row, "GuideRequests");
  const ok = !!(answer && answer.ok === true);
  if (ok) {
    state.rowPending = false;
    state.row = null;
    await guideWrite(env, rid, state);
    console.log("guide row written late", rid);

    // Same guard as the live path: a script that does not know the column
    // drops the value silently, so it goes to Notes instead.
    if (!scriptKnowsFromPage(answer) && row["From page"]) {
      console.log("late guide row: From page written to Notes instead", rid);
      await guideUpdateRow(env, rid, { "Notes": "From page: " + row["From page"] });
    }
  }
  return ok;
}

async function sweepGuideReminders(env) {
  if (!env.GUIDE_KV) {
    console.log("sweep skipped: no KV binding");
    return;
  }
  const now = Date.now();
  let cursor;
  let looked = 0;
  let sentA = 0;
  let sentB = 0;
  let rows = 0;

  for (let page = 0; page < 20; page++) {
    let list;
    try {
      list = await env.GUIDE_KV.list({ prefix: "guide:", cursor });
    } catch (err) {
      console.log("sweep list threw", err && err.message);
      return;
    }

    for (const key of list.keys) {
      looked++;
      const m = key.metadata || {};
      const owesSheet = m.p || m.d;
      const owesEmailA = m.f && !m.e;
      const aged = m.t && now - m.t >= GUIDE_REMINDER_AFTER_MS;
      const owesEmailB = !m.f && !m.e && !m.r && aged;
      if (!owesSheet && !owesEmailA && !owesEmailB) continue;

      const rid = key.name.slice("guide:".length);
      const state = await guideRead(env, rid);
      if (!state) continue;

      // 1. Anything the sheet never took. Done first, so an email that is
      //    about to go out writes onto a row that exists.
      if (state.rowPending) {
        if (await guideRetryRow(env, rid, state)) rows++;
      }
      if (state.rowDirty && state.pendingFields && !state.rowPending) {
        if (await guideUpdateRowOrPark(env, rid, state, state.pendingFields)) rows++;
      }

      // 2. Someone who finished while the switch was off. This is the whole
      //    reason finishing does not mark them: the moment the switch goes
      //    on, the next sweep owes them Email A.
      if (state.finished && !state.emailedAt) {
        if (guideSendIsHeld(state)) continue;
        state.emailedAt = guideStamp();
        await guideWrite(env, rid, state);
        const outcome = state.test
          ? "skipped, test"
          : await sendGuideEmail(env, state.email, guideEmailA(state.firstName));
        sentA++;
        await guideUpdateRowOrPark(env, rid, state, {
          "Furthest page": state.furthest,
          "Finished": "yes",
          "Email sent": outcome,
          "Email sent at": state.emailedAt,
        }).catch((err) => console.log("guide row threw", err && err.message));
        continue;
      }

      // 3. Someone who stalled. One reminder, ever.
      if (state.finished || state.emailedAt || state.reminderAt) continue;
      if (!aged) continue;
      if (guideSendIsHeld(state)) continue;

      state.reminderAt = guideStamp();
      await guideWrite(env, rid, state);

      const outcome = state.test
        ? "skipped, test"
        : await sendGuideEmail(
            env, state.email,
            guideEmailB(state.firstName, state.furthest, rid)
          );
      sentB++;

      await guideUpdateRowOrPark(env, rid, state, {
        "Furthest page": state.furthest,
        "Finished": "no",
        "Email sent": outcome,
        "Email sent at": state.reminderAt,
        "Reminder sent": state.reminderAt,
      }).catch((err) => console.log("guide row threw", err && err.message));
    }

    if (list.list_complete) break;
    cursor = list.cursor;
  }

  console.log("guide sweep: looked at " + looked + ", sent A " + sentA +
              ", sent B " + sentB + ", rows repaired " + rows +
              ", live=" + GUIDE_EMAIL_LIVE);
}

// ---------------------------------------------------------------------------
// Meta Pixel
// ---------------------------------------------------------------------------

function pixelSnippet(id) {
  return `
<!-- Meta Pixel -->
<script>
(function () {
  // A test visit tells Meta nothing at all. Every page's own code already
  // checks this before its custom events, but PageView is fired here, by
  // the tag itself, so it was never covered and every ?test=1 visit anywhere
  // on the site counted one. fbevents.js is not even fetched.
  //
  // The URL is read as well as the flag because utm-touch.js, which sets the
  // flag, is deferred and has not necessarily run yet.
  var test = false;
  try { test = new URLSearchParams(location.search).get('test') === '1'; } catch (e) {}
  if (!test) {
    try { test = sessionStorage.getItem('nc_test') === '1'; } catch (e) {}
  }
  if (test) {
    // A stub, so anything that calls fbq without checking does not throw.
    // It records nothing and sends nothing.
    window.fbq = window.fbq || function () {};
    window.fbq.queue = [];
    window.fbq.loaded = true;
    window.fbq.version = '2.0';
    window.NC_PIXEL_OFF = 'test visit';
    return;
  }

!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
document,'script','https://connect.facebook.net/en_US/fbevents.js');

// Off before init, which is the only point at which it is read. Automatic
// event detection guesses at what a button means and had started reporting
// the guide's tap answers as SubscribedButtonClick, eight chances per
// reader to put a junk event in Events Manager. Everything we actually
// want is sent by name from our own code.
fbq('set', 'autoConfig', false, '${id}');
fbq('init', '${id}');
fbq('track', 'PageView');
})();
</script>
<script>

(function () {
  var BOOKING = ${JSON.stringify(BOOKING_PATHS)};
  var path = location.pathname.replace(/\\/+$/, '') || '/';
  var isBooking = BOOKING.indexOf(path) !== -1;

  // Lead / Schedule: fire only after the send is confirmed successful.
  // Two senders count: the site's own /api/lead, and the FormSubmit
  // fallback cta-form.js uses when /api/lead cannot be reached.
  //
  // fired guards against counting one submission twice when the fallback
  // runs after /api/lead has already succeeded. The form hides on success,
  // so there is no second legitimate submission on these pages.
  var fired = false;

  // One id shared by the browser Lead and the server copy of it, so Meta
  // merges them instead of counting two. Older in-app browsers have no
  // randomUUID, hence the fallback.
  function newEventId() {
    try {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    } catch (e) {}
    return 'e' + Date.now() + '-' + Math.random().toString(16).slice(2, 10);
  }

  var origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';

      var isApi = url.indexOf('/api/lead') !== -1;
      var isFormSubmit = url.indexOf('formsubmit.co/ajax/') !== -1;
      if (!isApi && !isFormSubmit) return origFetch.apply(this, arguments);

      var program = '', qualified = false, eventId = '', isTest = false;
      try {
        var sent = JSON.parse(init && init.body || '{}');
        program = sent.Program || '';
        qualified = sent.Qualified === 'Yes';
        isTest = sent._test === '1';

        // Take the id the form minted, which cta-form.js now does before it
        // sends. Minting here is the fallback for a page that posts without
        // cta-form.js, and it no longer matters whether this script survived
        // the ad blocker.
        //
        // The FormSubmit fallback is included now too: it used to fire a
        // browser Lead with no id at all, which Meta could never deduplicate
        // against anything. Booking pages send Schedule, which has no server
        // copy, so they are still left untouched. If anything here throws,
        // init is still the caller's own object and the submission goes out
        // exactly as it would have.
        if (!isBooking && init && typeof init.body === 'string') {
          var minted = typeof sent._eventId === 'string' && sent._eventId;
          var id = minted ? sent._eventId : newEventId();
          var rewrite = !minted;

          sent._eventId = id;
          if (window.__hookVariant && !sent._hookVariant) {
            sent._hookVariant = window.__hookVariant;
            rewrite = true;
          }

          // Only rebuild the body when something actually changed, so a
          // request the form already stamped goes out exactly as written.
          if (rewrite) {
            var patched = {};
            for (var k in init) {
              if (Object.prototype.hasOwnProperty.call(init, k)) patched[k] = init[k];
            }
            patched.body = JSON.stringify(sent);
            init = patched;
          }
          eventId = id;
        }
      } catch (e) { eventId = ''; }

      var p = origFetch.call(this, input, init);

      p.then(function (res) {
        if (!res || !res.ok || fired) return;
        fired = true;
        // A test of ours. Clarity still records it, so the session is there
        // to watch, but Meta is told nothing.
        if (isTest) return;
        var params = { content_name: program || path, content_category: path };
        // only /start sets this, so every other page is unaffected
        try { if (window.__hookVariant) params.hook_variant = window.__hookVariant; } catch (e) {}
        try {
          // eventID is what Meta dedupes the server copy against.
          if (eventId) fbq('track', 'Lead', params, { eventID: eventId });
          else fbq('track', isBooking ? 'Schedule' : 'Lead', params);
        } catch (e) {}
        // Lookalike seed: only screened-in requests. Lead still fires for all.
        //
        // The id is the Lead's with a -q suffix, which the server copy uses
        // too. This one matters more than Lead does: a double counted
        // QualifiedLead inflates the seed audience, and a bad seed is far
        // harder to notice and to undo than a bad count.
        if (qualified) {
          try {
            if (eventId) fbq('trackCustom', 'QualifiedLead', params, { eventID: eventId + '-q' });
            else fbq('trackCustom', 'QualifiedLead', params);
          } catch (e) {}
        }
      }).catch(function () {});
      return p;
    };
  }

  // Contact: clicks on email or phone links.
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href^="mailto:"], a[href^="tel:"]');
    if (!a) return;
    try {
      fbq('track', 'Contact', {
        content_name: a.getAttribute('href').indexOf('tel:') === 0 ? 'phone' : 'email',
        content_category: path
      });
    } catch (e) {}
  }, true);
})();
</script>
<noscript><img height="1" width="1" style="display:none"
src="https://www.facebook.com/tr?id=${id}&ev=PageView&noscript=1"/></noscript>
<!-- End Meta Pixel -->
`;
}

function claritySnippet(id) {
  return `
<script type="text/javascript">
    (function(c,l,a,r,i,t,y){
        c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
        t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
        y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
    })(window, document, "clarity", "script", "${id}");
</script>
`;
}

export default {
  // Cron trigger. The only thing on a schedule here: the 24 hour guide
  // reminder. Everything else is request driven.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sweepGuideReminders(env));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // Runs before the static assets: run_worker_first is on, so this route
    // is ours and never falls through to a 404 from ASSETS.
    if (path === "/api/lead") return handleLead(request, env, ctx);

    // Cal.com posts here when a booking is made. Verified by signature, so
    // an unsigned request never reaches the Conversions API.
    if (path === "/api/cal-webhook") return handleCalWebhook(request, env, ctx);

    // The guide request page and the nine reading pages both post here.
    // Beside /api/lead for the same reason: it carries no trailing slash
    // and must not be sent to one first.
    if (path === "/api/guide") return handleGuide(request, env, ctx);

    // One summary per visit of the intro reel, sent by beacon as the page
    // goes away. Up here for the same reason as the others.
    if (path === "/api/video") return handleVideoView(request, env, ctx);

    // The hesitation box under the hero buttons. Up here for the same reason
    // as the others.
    if (path === "/api/question") return handleQuestion(request, env, ctx);

    // Before canonicalPath, for the same reason /api/lead is: these paths
    // carry no trailing slash and must not be redirected to one first.
    if (BOOK_LINKS[path]) return handleBookLink(request, env, ctx, url, path);

    // The theme editor is an internal tool. It stays in the repo so it can be
    // opened locally from a clone, but it is not served to the public. 404
    // rather than 403, so the path gives nothing away.
    if (PRIVATE_PREFIXES.some((p) => path === p || path.startsWith(p + "/"))) {
      return new Response("Not found", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    // After /api/lead and /admin, so neither is ever redirected.
    const to = canonicalPath(url);
    if (to) return Response.redirect(new URL(to, url).toString(), 301);

    // The three practice-dating ad URLs are one page. Each ad gets a real
    // URL of its own, and the page picks its opening from the path, which
    // a link shortener or an in-app browser cannot strip the way it strips
    // utm_content. Serving one file keeps a later fix from having to be
    // made three times, which is how copies drift apart.
    //
    // The visitor's URL is untouched: only the asset lookup is redirected.
    const alias = PRACTICE_PAGES.has(path) ? "/practice-dating/" : "";
    const response = await env.ASSETS.fetch(
      alias ? new Request(new URL(alias, url).toString(), request) : request
    );

    const type = response.headers.get("content-type") || "";
    if (!type.includes("text/html")) return response;
    if (SKIP_PREFIXES.some((p) => path.startsWith(p))) return response;

    const PIXEL_ID = pixelForPath(path);

    // Each tag is guarded on its own id, so a bad value for one never stops
    // the other from loading. Both ids are valid today, so this changes
    // nothing about what is served right now.
    const pixelOk = /^\d+$/.test(PIXEL_ID);
    const clarityOk = /^[a-z0-9]+$/.test(CLARITY_ID);
    if (!pixelOk && !clarityOk) return response;

    return new HTMLRewriter()
      .on("head", {
        element(el) {
          if (clarityOk) el.append(claritySnippet(CLARITY_ID), { html: true });
          if (pixelOk) el.append(pixelSnippet(PIXEL_ID), { html: true });
        },
      })
      .transform(response);
  },
};
