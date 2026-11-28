import { AgendaEvent, hashEvent, parseReminderMinutes, unescapeMultiline } from "../core/event";
import { LocalEvent } from "../store/monthly-store";
import { MOVE_POLICY, MovePolicy, hasParticipants } from "./move-policy";

export interface SyncConflict {
  uid: string;
  local: LocalEvent;
  server: AgendaEvent;
}

export interface PlannedMove {
  /** fieldsToEvent(本地块),带 targetCalendar。 */
  event: AgendaEvent;
  /** 本轮服务器那份的 href(事件现在实际所在的位置)。 */
  fromHref: string;
  /** 本轮服务器那份的 etag。 */
  etag: string;
  /** scope.calendarOf(targetCalendar) 的返回值(勾选列表里的原始串)。 */
  toCalendar: string;
}

export interface SyncPlan {
  pushUpdate: AgendaEvent[];
  pushCreate: AgendaEvent[];
  applyServer: AgendaEvent[];
  /**
   * Local no-href blocks whose uid already exists on the server: record the server's
   * href/etag locally instead of blindly re-creating (a re-PUT would clobber the server
   * copy every round without ever making progress).
   */
  adopt: AgendaEvent[];
  conflicts: SyncConflict[];
  deleteRemote: { uid: string; href: string; etag: string }[];
  markServerDeleted: AgendaEvent[];
  /**
   * Ledger entries to keep as-is this round: the server copy is missing but we can't judge it
   * (its calendar wasn't fetched, or another calendar failed), whether or not the local block still exists.
   */
  carryTracked: Record<string, { href: string; etag: string }>;
  move: PlannedMove[];
  /** 带参与者、target_calendar 指向另一个勾选日历,但 policy 不允许移动的事件。 */
  blockedMoves: AgendaEvent[];
  /** target_calendar 指向勾选日历,但事件本身所在的日历没勾选:服务器那份拉不到,永远移不了。 */
  moveSourceUnchecked: AgendaEvent[];
  /** target_calendar 指向的日历本轮被服务器报 404/410。 */
  moveTargetGone: AgendaEvent[];
}

export interface PlanScope {
  /** href 所属的已勾选日历(原始 URL 串);不属于任何已勾选日历时返回 undefined。 */
  calendarOf(href: string): string | undefined;
  /** 本轮拉取成功的日历,字符串与 calendarOf 的返回值同一套。 */
  fetched: ReadonlySet<string>;
  /** 本轮有日历临时失败时为 false:整轮不标记服务器已删。 */
  judgeDeletions: boolean;
  /** 本轮被服务器报 404/410 的日历,字符串与 calendarOf 的返回值同一套。 */
  gone?: ReadonlySet<string>;
}

/** 单日历的旧行为:所有 href 都属于同一个已拉取的日历。 */
export const SINGLE_CALENDAR_SCOPE: PlanScope = {
  calendarOf: () => "*",
  fetched: new Set(["*"]),
  judgeDeletions: true,
};

/** Reconstructs the calendar-writable fields (+ sync metadata) of an AgendaEvent from a monthly-doc block. */
export function fieldsToEvent(fields: Record<string, string>): AgendaEvent {
  const attendees = (fields["attendees"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const exdates = (fields["exdates"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const reminderRaw = Object.prototype.hasOwnProperty.call(fields, "reminders") ? fields["reminders"] : fields["reminder"];
  const reminders = parseReminderMinutes(reminderRaw);
  return {
    uid: fields["uid"] ?? "",
    title: fields["title"] ?? "",
    start: fields["start"] ?? "",
    end: fields["end"],
    allDay: fields["all_day"] === undefined ? undefined : fields["all_day"] === "true",
    tz: fields["tz"],
    location: fields["location"],
    description: fields["description"] ? unescapeMultiline(fields["description"]) : undefined,
    organizer: fields["organizer"],
    attendees: attendees.length ? attendees : undefined,
    status: fields["status"],
    category: fields["category"],
    targetCalendar: fields["target_calendar"],
    rrule: fields["rrule"],
    exdates: exdates.length ? exdates : undefined,
    ...(reminders ? { reminders } : {}),
    reminder: reminders?.[0],
    origin: fields["origin"] === "synced" ? "synced" : "local",
    href: fields["href"],
    etag: fields["etag"],
    baseHash: fields["base_hash"],
  };
}

/**
 * Three-way diff (spec §6): local hash vs base_hash detects local edits;
 * server etag vs the locally-recorded etag detects server-side changes.
 * Deletion propagation (local block removed, or server no longer has a
 * previously-synced uid) is out of scope for D2 — see D3.
 */
export function planSync(
  server: AgendaEvent[],
  local: LocalEvent[],
  tracked: Record<string, { href: string; etag: string }> = {},
  scope: PlanScope = SINGLE_CALENDAR_SCOPE,
  policy: MovePolicy = MOVE_POLICY
): SyncPlan {
  const serverByUid = new Map(server.map((s) => [s.uid, s]));
  const localUids = new Set(local.map((l) => l.uid));
  const localByUid = new Map(local.map((l) => [l.uid, l]));

  const pushUpdate: AgendaEvent[] = [];
  const pushCreate: AgendaEvent[] = [];
  const applyServer: AgendaEvent[] = [];
  const adopt: AgendaEvent[] = [];
  const conflicts: SyncConflict[] = [];
  const deleteRemote: { uid: string; href: string; etag: string }[] = [];
  const markServerDeleted: AgendaEvent[] = [];
  const carryTracked: Record<string, { href: string; etag: string }> = {};
  const move: PlannedMove[] = [];
  const blockedMoves: AgendaEvent[] = [];
  const moveSourceUnchecked: AgendaEvent[] = [];
  const moveTargetGone: AgendaEvent[] = [];

  for (const l of local) {
    if (!l.hasHref) {
      const s = serverByUid.get(l.uid);
      if (s?.href) {
        // Adoption: the block predates href tracking (e.g. an import), yet the server
        // already holds this uid. Take the server's href/etag into the local block;
        // base_hash is the SERVER event's hash, so any real content difference shows up
        // as a pushUpdate next round and the local version wins the push.
        adopt.push({
          ...fieldsToEvent(l.fields),
          origin: "synced",
          href: s.href,
          etag: s.etag,
          baseHash: hashEvent(s),
        });
      } else {
        pushCreate.push(fieldsToEvent(l.fields));
      }
      continue;
    }
    const s = serverByUid.get(l.uid);
    // Cross-calendar move request: target_calendar names a checked calendar other than the one
    // the server copy lives in now.
    const target = l.fields["target_calendar"];
    const toCal = target ? scope.calendarOf(target) : undefined;
    if (!s) {
      // previously synced, but this fetch has no matching uid — not a D2 concern. A move request is,
      // when the event's own calendar isn't checked: its server copy will never be fetched.
      if (toCal !== undefined && scope.calendarOf(l.fields["href"] ?? "") === undefined) {
        moveSourceUnchecked.push(fieldsToEvent(l.fields));
      }
      continue;
    }

    const localChanged = hashEvent(fieldsToEvent(l.fields)) !== (l.fields["base_hash"] ?? "");
    // Moved to another calendar on the server counts as a change; compare calendars, not raw
    // href strings (same calendar may encode the href differently, e.g. "@" vs "%40").
    const serverChanged =
      s.etag !== l.fields["etag"] || scope.calendarOf(l.fields["href"] ?? "") !== scope.calendarOf(s.href ?? "");

    const fromCal = scope.calendarOf(s.href ?? "");
    const wantsMove = toCal !== undefined && fromCal !== undefined && toCal !== fromCal;

    if (localChanged && serverChanged) {
      conflicts.push({ uid: l.uid, local: l, server: s });
    } else {
      if (localChanged) {
        pushUpdate.push(fieldsToEvent(l.fields));
      } else if (serverChanged) {
        // Keep a pending move request alive across a plain server update (the server copy has
        // no target_calendar, so applying it as-is would erase the request from the note).
        applyServer.push(target && toCal !== fromCal ? { ...s, targetCalendar: target } : s);
      }
      if (wantsMove) {
        const ev = fieldsToEvent(l.fields);
        if ((hasParticipants(ev) || hasParticipants(s)) && !policy.attendeeMoveAllowed) {
          blockedMoves.push(ev);
        } else if (scope.fetched.has(toCal)) {
          move.push({ event: ev, fromHref: s.href ?? "", etag: s.etag ?? "", toCalendar: toCal });
        } else if (scope.gone?.has(toCal)) {
          moveTargetGone.push(ev);
        }
      }
    }
  }

  for (const s of server) {
    if (!localUids.has(s.uid)) applyServer.push(s);
  }

  // D3: reconcile against the last-known-synced ledger to tell "brand-new server event"
  // apart from "event whose local block (or server copy) the user deleted since last sync".
  // Separate loop, per spec — does not replace or modify the two loops above.
  for (const trackedUid of Object.keys(tracked)) {
    const l = localByUid.get(trackedUid);
    const s = serverByUid.get(trackedUid);
    if (!l && s) {
      // local deletion: use the server's current href/etag, not the possibly-stale tracked value
      deleteRemote.push({ uid: trackedUid, href: s.href ?? "", etag: s.etag ?? "" });
    } else if (!s) {
      const cal = scope.calendarOf(tracked[trackedUid].href);
      if (cal === undefined) continue; // calendar no longer checked: drop the entry, don't mark
      if (scope.judgeDeletions && scope.fetched.has(cal)) {
        // server deletion: reconstruct the AgendaEvent from the local block so it can be flagged
        // (no local block either: both sides already gone, nothing to do)
        if (l) markServerDeleted.push({ ...fieldsToEvent(l.fields), serverDeleted: true });
      } else {
        // calendar not fetched (or another one failed): absence proves nothing, keep the entry
        // (also when the local block is gone, else the deletion is undone next round)
        carryTracked[trackedUid] = tracked[trackedUid];
      }
    }
    // else: both present (handled by the branches above)
  }

  // A local deletion must not be undone by loop 2 re-applying the still-present server copy.
  const deletedRemoteUids = new Set(deleteRemote.map((d) => d.uid));
  const reconciledApplyServer = applyServer.filter((s) => !deletedRemoteUids.has(s.uid));

  return { pushUpdate, pushCreate, applyServer: reconciledApplyServer, adopt, conflicts, deleteRemote, markServerDeleted, carryTracked, move, blockedMoves, moveSourceUnchecked, moveTargetGone };
}
