#!/usr/bin/env node
// Throwaway diagnostic for the multi-calendar phase 2 spike. Not part of the plugin, not bundled.
// Talks to real iCloud CalDAV. Credentials come only from environment variables.
// Usage: node scripts/probe-icloud-phase2.mjs <colors|move-plain|put-dup|attendee-create|attendee-move <href> <etag>|attendee-cleanup <href> <etag>>

const USAGE =
  "Usage: node scripts/probe-icloud-phase2.mjs <colors | move-plain | put-dup | attendee-create | attendee-move <href> <etag> | attendee-cleanup <href> <etag>>\n" +
  "Env: OGENDA_PROBE_USER, OGENDA_PROBE_PASS (all); OGENDA_PROBE_CAL_A, OGENDA_PROBE_CAL_B (write steps); OGENDA_PROBE_ATTENDEE (attendee-create)";

const NEEDS = {
  colors: [],
  "move-plain": ["OGENDA_PROBE_CAL_A", "OGENDA_PROBE_CAL_B"],
  "put-dup": ["OGENDA_PROBE_CAL_A", "OGENDA_PROBE_CAL_B"],
  "attendee-create": ["OGENDA_PROBE_CAL_A", "OGENDA_PROBE_CAL_B", "OGENDA_PROBE_ATTENDEE"],
  "attendee-move": ["OGENDA_PROBE_CAL_A", "OGENDA_PROBE_CAL_B"],
  "attendee-cleanup": ["OGENDA_PROBE_CAL_A", "OGENDA_PROBE_CAL_B"],
};
const NEEDS_ARGS = { "attendee-move": 2, "attendee-cleanup": 2 };

const cmd = process.argv[2];
const args = process.argv.slice(3);
if (!cmd || !(cmd in NEEDS)) {
  console.error(USAGE);
  process.exit(1);
}
const missing = ["OGENDA_PROBE_USER", "OGENDA_PROBE_PASS", ...NEEDS[cmd]].filter((n) => !process.env[n]);
if (missing.length) {
  console.error("Missing environment variable(s): " + missing.join(", "));
  console.error(USAGE);
  process.exit(1);
}
if ((NEEDS_ARGS[cmd] ?? 0) > args.length) {
  console.error(`Subcommand ${cmd} needs <href> <etag>`);
  console.error(USAGE);
  process.exit(1);
}

const USER = process.env.OGENDA_PROBE_USER;
const PASS = process.env.OGENDA_PROBE_PASS;
const CAL_A = process.env.OGENDA_PROBE_CAL_A;
const CAL_B = process.env.OGENDA_PROBE_CAL_B;
const ATTENDEE = process.env.OGENDA_PROBE_ATTENDEE;
const AUTH = "Basic " + Buffer.from(`${USER}:${PASS}`).toString("base64");
const XML_CT = "application/xml; charset=utf-8";

// --- pre-network validation (exit 3 before any request is sent) ---
const dir = (u) => (u.endsWith("/") ? u : u + "/");
function calKey(u) {
  const x = new URL(u);
  return x.origin + dir(x.pathname);
}
function refuse(msg) {
  console.error("Refusing to run: " + msg);
  process.exit(3);
}
if (CAL_A && CAL_B && calKey(CAL_A) === calKey(CAL_B)) {
  refuse("OGENDA_PROBE_CAL_A and OGENDA_PROBE_CAL_B are the same calendar.");
}
/** Resolve a user-supplied href; it must be an ogenda-probe-* resource inside calendar A or B. */
function probeHref(href) {
  let u;
  try {
    u = new URL(href, CAL_A);
  } catch {
    return refuse("href is not a valid URL.");
  }
  const inCal = [CAL_A, CAL_B].some((c) => {
    const k = new URL(c);
    return u.origin === k.origin && u.pathname.startsWith(dir(k.pathname));
  });
  const last = u.pathname.split("/").pop();
  if (!inCal || !/^ogenda-probe-/.test(last)) {
    refuse("href must be an ogenda-probe-* resource inside OGENDA_PROBE_CAL_A or OGENDA_PROBE_CAL_B.");
  }
  return u.toString();
}
const HREF = args.length >= 1 && (cmd === "attendee-move" || cmd === "attendee-cleanup") ? probeHref(args[0]) : null;

function sanitize(s) {
  return String(s).split(PASS).join("***").split(AUTH).join("***");
}

/** One request; prints method, URL, status, ETag/Location and the first 500 chars of the body. */
async function dav(method, url, { headers = {}, body } = {}) {
  console.log(`\n> ${method} ${url}`);
  let res;
  try {
    res = await fetch(url, {
      method,
      redirect: "manual",
      headers: { Authorization: AUTH, ...headers },
      body,
    });
  } catch (e) {
    console.error("Request failed: " + sanitize(e && e.message ? e.message : e));
    process.exit(2);
  }
  const text = await res.text();
  console.log(`< ${res.status}`);
  for (const h of ["etag", "location"]) {
    const v = res.headers.get(h);
    if (v) console.log(`  ${h.toUpperCase() === "ETAG" ? "ETag" : "Location"}: ${v}`);
  }
  if (text) console.log("  body: " + text.slice(0, 500));
  return { status: res.status, etag: res.headers.get("etag"), text };
}

const ok = (s) => s >= 200 && s < 300;

// --- discovery (mirrors caldavListCalendars in src/main.ts) ---
function hrefInside(xml, tag) {
  const m = new RegExp(`<(?:\\w+:)?${tag}[^>]*>[\\s\\S]*?<(?:\\w+:)?href[^>]*>\\s*([^<\\s]+)\\s*<`, "i").exec(xml);
  return m ? m[1] : null;
}
function tagText(block, tag) {
  const m = new RegExp(`<(?:\\w+:)?${tag}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, "i").exec(block);
  return m ? m[1].trim() : null;
}

async function discover() {
  const r1 = await dav("PROPFIND", "https://caldav.icloud.com/", {
    headers: { Depth: "0", "Content-Type": XML_CT },
    body: `<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`,
  });
  const principal = hrefInside(r1.text, "current-user-principal");
  if (!principal) throw new Error("no current-user-principal");
  const principalUrl = new URL(principal, "https://caldav.icloud.com").toString();

  const r2 = await dav("PROPFIND", principalUrl, {
    headers: { Depth: "0", "Content-Type": XML_CT },
    body: `<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`,
  });
  const home = hrefInside(r2.text, "calendar-home-set");
  if (!home) throw new Error("no calendar-home-set");
  const homeUrl = new URL(home, principalUrl).toString();

  const r3 = await dav("PROPFIND", homeUrl, {
    headers: { Depth: "1", "Content-Type": XML_CT },
    body: `<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/"><d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><a:calendar-color xmlns:a="http://apple.com/ns/ical/"/></d:prop></d:propfind>`,
  });
  if (!ok(r3.status)) throw new Error("home listing failed: " + r3.status);
  const cals = [];
  for (const block of r3.text.split(/<(?:\w+:)?response[\s>]/i).slice(1)) {
    const href = tagText(block, "href");
    const rt = tagText(block, "resourcetype") ?? "";
    if (!href || !/<(?:\w+:)?calendar[\s/>]/i.test(rt)) continue;
    cals.push({
      url: new URL(href, homeUrl).toString(),
      name: tagText(block, "displayname") ?? "(none)",
      color: tagText(block, "calendar-color") ?? "(none)",
    });
  }
  return cals;
}

// --- safety: only write when both calendars are the dedicated probe calendars ---
async function displayName(url) {
  const r = await dav("PROPFIND", url, {
    headers: { Depth: "0", "Content-Type": XML_CT },
    body: `<d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>`,
  });
  return tagText(r.text, "displayname") ?? "";
}
async function guardCalendars() {
  for (const [label, url] of [["A", CAL_A], ["B", CAL_B]]) {
    const name = await displayName(url);
    console.log(`  calendar ${label} displayname: ${name}`);
    if (!name.startsWith("Ogenda Probe")) {
      console.error(`Refusing to write: calendar ${label} display name does not start with "Ogenda Probe".`);
      process.exit(3);
    }
  }
}

// --- probe events ---
function icsDate(offsetDays, hour) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(hour)}0000Z`;
}
function stamp() {
  return Date.now();
}
function makeIcs(uid, extra = []) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Ogenda//probe//EN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${icsDate(0, new Date().getUTCHours())}`,
    `DTSTART:${icsDate(3, 9)}`,
    `DTEND:${icsDate(3, 10)}`,
    "SUMMARY:Ogenda probe",
    ...extra,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
function newProbe(step) {
  const ts = stamp();
  return { name: `ogenda-probe-${step}-${ts}.ics`, uid: `ogenda-probe-${step}-${ts}@ogenda` };
}
async function putEvent(calUrl, name, uid, extra) {
  const url = dir(calUrl) + name;
  const r = await dav("PUT", url, {
    headers: { "Content-Type": "text/calendar; charset=utf-8", "If-None-Match": "*" },
    body: makeIcs(uid, extra),
  });
  return { url, ...r };
}
async function del(url, etag) {
  const h = etag ? { "If-Match": etag } : {};
  return dav("DELETE", url, { headers: h });
}
async function moveTo(srcUrl, etag, destCalUrl) {
  const name = srcUrl.split("/").pop();
  const dest = dir(destCalUrl) + name;
  const headers = { Destination: dest, Overwrite: "F" };
  if (etag) headers["If-Match"] = etag;
  const r = await dav("MOVE", srcUrl, { headers });
  return { dest, ...r };
}

// --- subcommands ---
async function colors() {
  const cals = await discover();
  console.log("\n=== calendars ===");
  for (const c of cals) console.log(`${c.url}\n  name: ${c.name}\n  calendar-color: ${c.color}`);
}

async function movePlain() {
  await guardCalendars();
  const { name, uid } = newProbe("move");
  const put = await putEvent(CAL_A, name, uid);
  if (!ok(put.status)) return console.error("PUT failed; stopping.");
  const mv = await moveTo(put.url, put.etag, CAL_B);
  console.log(`\nMOVE status ${mv.status}, ETag returned: ${mv.etag ?? "(none)"}, PUT etag was: ${put.etag ?? "(none)"}`);
  const dst = await dav("GET", mv.dest);
  console.log(`target GET ${dst.status}, ETag ${dst.etag ?? "(none)"}, contains UID: ${dst.text.includes(uid)}`);
  const src = await dav("GET", put.url);
  console.log(`source GET ${src.status}`);
  if (dst.status === 200) await del(mv.dest, dst.etag);
  if (src.status === 200) await del(put.url);
}

async function putDup() {
  await guardCalendars();
  const ts = stamp();
  const uid = `ogenda-probe-dup-${ts}@ogenda`;
  const nameA = `ogenda-probe-dup-${ts}.ics`;
  const nameB = `ogenda-probe-dup-${ts}-b.ics`;
  const created = [];
  const a = await putEvent(CAL_A, nameA, uid);
  if (!ok(a.status)) return console.error("PUT A failed; stopping.");
  created.push(a.url);
  const b = await putEvent(CAL_B, nameB, uid);
  console.log(`\nsame UID in B while A still exists: status ${b.status}`);
  if (ok(b.status)) created.push(b.url);
  await del(a.url);
  created.shift();
  if (!ok(b.status)) {
    const b2 = await putEvent(CAL_B, nameB, uid);
    console.log(`\ndelete-then-create in B: status ${b2.status}`);
    if (ok(b2.status)) created.push(b2.url);
  }
  for (const u of created) await del(u);
}

async function attendeeCreate() {
  await guardCalendars();
  const { name, uid } = newProbe("attendee");
  const put = await putEvent(CAL_A, name, uid, [
    `ORGANIZER:mailto:${USER}`,
    `ATTENDEE;RSVP=TRUE:mailto:${ATTENDEE}`,
  ]);
  console.log(`\nhref: ${put.url}\netag: ${put.etag ?? "(none)"}`);
}

async function attendeeMove() {
  await guardCalendars();
  const etag = args[1];
  const mv = await moveTo(HREF, etag, CAL_B);
  console.log(`\nMOVE status ${mv.status}, ETag: ${mv.etag ?? "(none)"}, destination: ${mv.dest}`);
  const dst = await dav("GET", mv.dest);
  const lines = dst.text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/).filter((l) => /^(ORGANIZER|ATTENDEE)/i.test(l));
  console.log(`\nFor attendee-cleanup use:\n  href: ${mv.dest}\n  etag: ${dst.etag ?? "(none)"}`);
  console.log(`target GET ${dst.status}; participant lines:\n  ` + (lines.join("\n  ") || "(none)"));
}

async function attendeeCleanup() {
  await guardCalendars();
  console.warn(
    "WARNING: deleting an event with attendees may send a cancellation email to the attendee. That email does NOT count toward the spike result."
  );
  await del(HREF, args[1]);
}

const run = { colors, "move-plain": movePlain, "put-dup": putDup, "attendee-create": attendeeCreate, "attendee-move": attendeeMove, "attendee-cleanup": attendeeCleanup };
run[cmd]().catch((e) => {
  console.error("Error: " + sanitize(e && e.message ? e.message : e));
  process.exit(2);
});
