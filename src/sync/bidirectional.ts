import { AgendaEvent, hashEvent } from "../core/event";
import { eventToVCalendar } from "../core/ical-gen";
import { MonthlyStore, SyncSummary } from "../store/monthly-store";
import { CalDavHttpError } from "../connectors/caldav/caldav-connector";
import { SyncedCalendar } from "../settings/settings";
import { planSync } from "./plan";
import { MOVE_POLICY, MovePolicy } from "./move-policy";
import { calendarOf } from "./calendar-scope";
import { createCalendarFor } from "./placement";
import { calendarDisplayName, fetchAllCalendars } from "./multi-fetch";
import { t } from "../i18n";

export type Notify = (message: string) => void;

export interface CalDavSource {
  fetch(calendarUrl: string): Promise<AgendaEvent[]>;
  putEvent(url: string, ics: string, ifMatch?: string): Promise<{ status: number; etag?: string; text?: string }>;
  deleteEvent(url: string, ifMatch: string): Promise<{ status: number }>;
  moveEvent(url: string, destination: string, ifMatch: string): Promise<{ status: number; etag?: string }>;
}

export interface BidirectionalSummary {
  pulled: number;
  pushed: number;
  created: number;
  /** Events moved to another calendar with MOVE this round. */
  moved: number;
  /** Participant events whose target_calendar was ignored because moving them is not allowed. */
  moveBlocked: number;
  adopted: number;
  /** No-href local events left for future rounds because this round hit the create cap. */
  createBacklog: number;
  conflicts: number;
  deleted: number;
  markedServerDeleted: number;
  /** Calendars that failed temporarily this round (deletion judgement and creates were skipped). */
  failedCalendars: number;
  /** Calendars the server reported as gone (HTTP 404/410). */
  missingCalendars: number;
  /** Uids found in more than one calendar; only one copy was synced. */
  duplicates: number;
  /** No-href local events not created this round because a calendar failed. */
  createsDeferred: number;
  store: SyncSummary;
}

export interface SyncTarget {
  /** Checked calendars to fetch and sync. */
  calendars: SyncedCalendar[];
  /** Where new (no-href) local events are created. */
  defaultUrl: string;
}

/** One calendar that is also the create target — the pre-multi-calendar behavior. */
export function singleCalendarTarget(url: string): SyncTarget {
  return { calendars: [{ url, name: "", category: "" }], defaultUrl: url };
}

export interface SyncOptions {
  /** Max PUT-creates per round; a larger backlog drains across rounds. Default 100. */
  maxCreatesPerRound?: number;
  /** Pause between server write requests, to stay under server-side throttling. Default 250. */
  paceMs?: number;
  /** Backoff delays (ms) for retrying a write that got HTTP 503. Default [2000, 5000]. */
  retry503Delays?: number[];
  /** Persist accumulated local changes to disk every N staged events. Default 10. */
  flushEvery?: number;
  /** Which events may change calendar. Default MOVE_POLICY. */
  movePolicy?: MovePolicy;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_MAX_CREATES = 100;
const DEFAULT_PACE_MS = 250;
const DEFAULT_RETRY_503 = [2000, 5000];
const DEFAULT_FLUSH_EVERY = 10;

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function withBaseHash(ev: AgendaEvent): AgendaEvent {
  return { ...ev, baseHash: hashEvent(ev) };
}

function resourceUrl(calendarUrl: string, uid: string): string {
  return calendarUrl.replace(/\/?$/, "/") + encodeURIComponent(uid) + ".ics";
}

function isOk(status: number): boolean {
  return status >= 200 && status < 300;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function syncBidirectional(
  source: CalDavSource,
  target: SyncTarget,
  store: MonthlyStore,
  notify: Notify,
  opts: SyncOptions = {},
): Promise<BidirectionalSummary> {
  const maxCreates = opts.maxCreatesPerRound ?? DEFAULT_MAX_CREATES;
  const paceMs = opts.paceMs ?? DEFAULT_PACE_MS;
  const retry503 = opts.retry503Delays ?? DEFAULT_RETRY_503;
  const flushEvery = Math.max(1, opts.flushEvery ?? DEFAULT_FLUSH_EVERY);
  const sleep = opts.sleep ?? realSleep;

  const read = await store.readEvents();
  const local = read.events;
  // local hrefs pick the winning copy when a uid shows up in more than one calendar
  const localHrefByUid = new Map<string, string>();
  for (const l of local) if (l.fields["href"]) localHrefByUid.set(l.uid, l.fields["href"]);
  const { server, fetched, missing, failed, duplicateTitles } = await fetchAllCalendars(
    (url) => source.fetch(url),
    target.calendars,
    target.defaultUrl,
    localHrefByUid,
  );
  // nothing fetched: fail the whole round with the original error before writing anything,
  // same as a failed fetch in the single-calendar days
  if (fetched.size === 0) throw (failed[0] ?? missing[0]).error;

  for (const m of missing) {
    notify(t("sync.calendarMissing", { name: calendarDisplayName(m.calendar), status: (m.error as CalDavHttpError).status }));
  }
  for (const f of failed) {
    notify(t("sync.calendarFailed", { name: calendarDisplayName(f.calendar), msg: errMsg(f.error) }));
  }
  if (duplicateTitles.length) notify(t("sync.duplicateUid", { titles: duplicateTitles.join("、") }));

  const syncState = await store.readSyncState();
  const calendarUrls = target.calendars.map((c) => c.url);
  const plan = planSync(server, local, syncState.tracked, {
    calendarOf: (h) => calendarOf(h, calendarUrls),
    fetched,
    // a temporarily failed calendar may hold any "missing" uid: judge no server deletions this round
    // (a missing calendar has no events, so it doesn't block the judgement)
    judgeDeletions: failed.length === 0,
    gone: new Set(missing.map((m) => m.calendar.url)),
  }, opts.movePolicy ?? MOVE_POLICY);

  // Adopted events already carry the SERVER event's baseHash from planSync — never re-hash them.
  const toApply: AgendaEvent[] = plan.applyServer.map(withBaseHash);
  toApply.push(...plan.adopt);

  // Incremental persistence: staged changes reach disk in batches during the round, so an
  // abort (timeout, crash, quitting Obsidian) can only lose the events staged since the
  // last flush — never the whole round. The tracked-state ledger is still written once at
  // the end so it can never run ahead of what's actually on disk.
  const storeSummary: SyncSummary = { added: 0, updated: 0, months: [] };
  let flushedUpTo = 0;
  const flush = async (): Promise<void> => {
    if (flushedUpTo >= toApply.length) return;
    const s = await store.sync(toApply.slice(flushedUpTo));
    flushedUpTo = toApply.length;
    storeSummary.added += s.added;
    storeSummary.updated += s.updated;
    for (const m of s.months) if (!storeSummary.months.includes(m)) storeSummary.months.push(m);
  };
  const flushIfDue = async (): Promise<void> => {
    if (toApply.length - flushedUpTo >= flushEvery) await flush();
  };
  await flush(); // pulls + adoptions are local-only; persist them before any server write

  // Throttle pacing: sleep before every server write except the first.
  let writes = 0;
  const pace = async (): Promise<void> => {
    if (writes++ > 0 && paceMs > 0) await sleep(paceMs);
  };
  const putWith503Retry = async (url: string, ics: string, ifMatch?: string) => {
    let res = await source.putEvent(url, ics, ifMatch);
    for (const delay of retry503) {
      if (res.status !== 503) break;
      await sleep(delay);
      writes++;
      res = await source.putEvent(url, ics, ifMatch);
    }
    return res;
  };

  let pushed = 0;
  let created = 0;
  let moved = 0;
  const pushFailed = new Set<string>();
  // Drops a move request that can't succeed (the caller tells the user once). No withBaseHash:
  // target_calendar is not hashed, and rehashing would mark an unpushed local edit as synced.
  const dropMoveRequest = (ev: AgendaEvent): void => {
    if (pushFailed.has(ev.uid)) return;
    const latest = [...toApply].reverse().find((e) => e.uid === ev.uid) ?? ev;
    toApply.push({ ...latest, targetCalendar: undefined });
  };

  for (const ev of plan.pushUpdate) {
    // planSync only puts events with hasHref === true into pushUpdate, so href is always set here.
    await pace();
    try {
      const res = await putWith503Retry(ev.href!, eventToVCalendar(ev), ev.etag);
      if (isOk(res.status)) {
        toApply.push(withBaseHash({ ...ev, etag: res.etag ?? ev.etag }));
        pushed++;
        await flushIfDue();
      } else if (res.status === 412) {
        pushFailed.add(ev.uid);
        notify(t("sync.pushSkipped", { title: ev.title }));
      } else {
        pushFailed.add(ev.uid);
        notify(t("sync.pushFailed", { title: ev.title, status: res.status }));
        console.error(`[ogenda] pushUpdate failed for ${ev.uid} (${ev.title}): HTTP ${res.status}`, {
          url: ev.href,
          ics: eventToVCalendar(ev),
          responseBody: res.text,
        });
      }
    } catch (e) {
      // one bad event must never abort the round — the rest still apply and persist
      pushFailed.add(ev.uid);
      notify(t("sync.pushFailedNet", { title: ev.title, msg: errMsg(e) }));
      console.error(`[ogenda] pushUpdate threw for ${ev.uid} (${ev.title})`, e);
    }
  }

  // Moves run after the edit pushes so a combined edit + calendar change lands its content
  // first and moves with the fresh etag. One attempt only; a failure leaves target_calendar for next round.
  for (const m of plan.move) {
    if (pushFailed.has(m.event.uid)) continue;
    const latest = [...toApply].reverse().find((e) => e.uid === m.event.uid) ?? m.event;
    const ifMatch = latest.etag ?? m.etag;
    const destination = m.toCalendar.replace(/\/?$/, "/") + m.fromHref.slice(m.fromHref.lastIndexOf("/") + 1);
    await pace();
    try {
      const res = await source.moveEvent(m.fromHref, destination, ifMatch);
      if (isOk(res.status)) {
        toApply.push(withBaseHash({ ...latest, href: destination, etag: res.etag ?? ifMatch, targetCalendar: undefined }));
        moved++;
        await flushIfDue();
      } else if (res.status === 412) {
        notify(t("sync.moveSkipped", { title: m.event.title }));
      } else if (res.status === 404 || res.status === 410) {
        // the event or the target calendar is gone: retrying would fail every round
        notify(t("sync.moveGone", { title: m.event.title, status: res.status }));
        dropMoveRequest(m.event);
      } else {
        notify(t("sync.moveFailed", { title: m.event.title, status: res.status }));
        console.error(`[ogenda] move failed for ${m.event.uid} (${m.event.title}): HTTP ${res.status}`, {
          url: m.fromHref,
          destination,
        });
      }
    } catch (e) {
      notify(t("sync.moveFailedNet", { title: m.event.title, msg: errMsg(e) }));
      console.error(`[ogenda] move threw for ${m.event.uid} (${m.event.title})`, e);
    }
  }
  // Requests that can never be carried out: tell the user once, then drop them.
  const unmovable: [AgendaEvent[], string][] = [
    [plan.blockedMoves, "sync.moveBlocked"],
    [plan.moveSourceUnchecked, "sync.moveSourceUnchecked"],
    [plan.moveTargetGone, "sync.moveTargetGone"],
  ];
  for (const [events, key] of unmovable) {
    if (!events.length) continue;
    notify(t(key, { titles: events.map((e) => e.title).join("、") }));
    events.forEach(dropMoveRequest);
  }
  if (moved > 0) notify(t("sync.moved", { count: moved }));

  // While a calendar is failing we can't confirm a no-href uid isn't already on the server
  // (adoption needs that), so creating now could duplicate it: leave every create for next round.
  const createsDeferred = failed.length > 0 ? plan.pushCreate.length : 0;
  const toCreate = failed.length > 0 ? [] : plan.pushCreate;
  const creates = toCreate.slice(0, Math.max(0, maxCreates));
  const createBacklog = toCreate.length - creates.length;
  for (const ev of creates) {
    const url = resourceUrl(createCalendarFor(ev, target, fetched), ev.uid);
    await pace();
    try {
      const res = await putWith503Retry(url, eventToVCalendar(ev));
      if (isOk(res.status)) {
        toApply.push(withBaseHash({ ...ev, origin: "synced", href: url, etag: res.etag, targetCalendar: undefined }));
        created++;
        await flushIfDue();
      } else {
        notify(t("sync.createFailed", { title: ev.title, status: res.status }));
        console.error(`[ogenda] pushCreate failed for ${ev.uid} (${ev.title}): HTTP ${res.status}`, {
          url,
          ics: eventToVCalendar(ev),
          responseBody: res.text,
        });
      }
    } catch (e) {
      notify(t("sync.createFailedNet", { title: ev.title, msg: errMsg(e) }));
      console.error(`[ogenda] pushCreate threw for ${ev.uid} (${ev.title})`, e);
    }
  }
  if (createBacklog > 0) {
    notify(t("sync.createRemaining", { done: creates.length, created, remaining: createBacklog }));
  }
  if (createsDeferred > 0) notify(t("sync.createsDeferred", { count: createsDeferred }));

  for (const c of plan.conflicts) {
    toApply.push(withBaseHash(c.server));
    notify(t("sync.conflict", { title: c.server.title }));
    await flushIfDue();
  }

  let deleted = 0;
  const confirmedDeleted: string[] = [];
  for (const d of plan.deleteRemote) {
    await pace();
    try {
      const res = await source.deleteEvent(d.href, d.etag);
      if (isOk(res.status) || res.status === 404) {
        confirmedDeleted.push(d.uid);
        deleted++;
      } else if (res.status === 412) {
        notify(t("sync.deleteSkipped", { uid: d.uid }));
      } else {
        notify(t("sync.deleteFailed", { uid: d.uid, status: res.status }));
      }
    } catch (e) {
      notify(t("sync.deleteFailedNet", { uid: d.uid, msg: errMsg(e) }));
      console.error(`[ogenda] deleteRemote threw for ${d.uid}`, e);
    }
  }
  if (confirmedDeleted.length) await store.removeByUid(confirmedDeleted);

  for (const ev of plan.markServerDeleted) {
    toApply.push(withBaseHash(ev));
  }
  const markedServerDeleted = plan.markServerDeleted.length;

  // tracked-state ledger (D3): rebuilt fresh each round, not carried forward from the old
  // ledger — anything confirmed present on both sides is (re)tracked, anything not
  // re-derived here (deleted, gone from one side, or never synced) is naturally dropped.
  // Building it this way (rather than copying the old ledger and subtracting) is what lets
  // events that were already synced under pre-D3 code get seeded into tracking on their
  // first D3 sync, even when nothing about them changed this round.
  // The one exception is plan.carryTracked: entries whose server copy wasn't judged this round
  // (calendar not fetched, or another one failed) are kept as-is, or a local deletion made in
  // the meantime would come back as a "new" server event next round.
  const serverByUidForTracking = new Map(server.map((s) => [s.uid, s]));
  const newTracked: Record<string, { href: string; etag: string }> = { ...plan.carryTracked };
  for (const l of local) {
    if (!l.hasHref) continue;
    const s = serverByUidForTracking.get(l.uid);
    if (s?.href && s?.etag) newTracked[l.uid] = { href: s.href, etag: s.etag };
  }
  for (const ev of toApply) {
    if (ev.href && ev.etag) newTracked[ev.uid] = { href: ev.href, etag: ev.etag };
  }
  // a deleteRemote uid that wasn't confirmed deleted (412/error) must stay tracked, or the
  // next sync loses the memory that this was a pending local deletion and instead treats it
  // as a brand-new server event — silently resurrecting what the user deleted.
  for (const d of plan.deleteRemote) {
    if (!confirmedDeleted.includes(d.uid)) newTracked[d.uid] = { href: d.href, etag: d.etag };
  }

  await flush();
  // written after the final flush, so a failed sync doesn't leave the ledger ahead of
  // what's actually on disk (e.g. a pushCreate's new href tracked but never written locally).
  await store.writeSyncState({ tracked: newTracked });
  notify(
    t("sync.complete", {
      applied: plan.applyServer.length,
      adopted: plan.adopt.length,
      pushed,
      created,
      conflicts: plan.conflicts.length,
      deleted,
      serverDeleted: markedServerDeleted,
      months: storeSummary.months.join(", ") || t("sync.noChange"),
    }),
  );

  return {
    pulled: plan.applyServer.length,
    pushed,
    created,
    moved,
    moveBlocked: plan.blockedMoves.length,
    adopted: plan.adopt.length,
    createBacklog,
    conflicts: plan.conflicts.length,
    deleted,
    markedServerDeleted,
    failedCalendars: failed.length,
    missingCalendars: missing.length,
    duplicates: duplicateTitles.length,
    createsDeferred,
    store: storeSummary,
  };
}
