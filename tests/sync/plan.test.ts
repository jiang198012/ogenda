import { describe, it, expect } from "vitest";
import { AgendaEvent, eventToFields, hashEvent } from "../../src/core/event";
import { LocalEvent } from "../../src/store/monthly-store";
import { planSync, fieldsToEvent, PlanScope } from "../../src/sync/plan";
import { calendarOf } from "../../src/sync/calendar-scope";

const serverEvent = (o: Partial<AgendaEvent> = {}): AgendaEvent => ({
  uid: "a@x",
  title: "会议",
  start: "2026-07-14T15:00:00",
  origin: "synced",
  source: "caldav/icloud",
  protocol: "caldav",
  etag: '"e1"',
  href: "https://p1.example/cal/a.ics",
  ...o,
});

/** builds a LocalEvent whose base_hash matches ev's calendar fields (i.e. "unedited since last sync") */
function mkLocal(ev: AgendaEvent): LocalEvent {
  const fields = eventToFields({ ...ev, baseHash: hashEvent(ev) });
  return { uid: ev.uid, fields, prose: "我的笔记", hasHref: Boolean(fields.href) };
}

describe("planSync", () => {
  it("no-op when local is unedited and server etag is unchanged", () => {
    const s = serverEvent();
    const l = mkLocal(s);
    const plan = planSync([s], [l]); // no third `tracked` argument — must behave exactly as before D3
    expect(plan.pushUpdate).toEqual([]);
    expect(plan.pushCreate).toEqual([]);
    expect(plan.applyServer).toEqual([]);
    expect(plan.conflicts).toEqual([]);
    expect(plan.deleteRemote).toEqual([]);
    expect(plan.markServerDeleted).toEqual([]);
  });

  it("pushes local edit when local changed but server etag is unchanged", () => {
    const s = serverEvent();
    const l = mkLocal(s);
    l.fields.title = "改过的标题";
    const plan = planSync([s], [l]);
    expect(plan.pushUpdate).toHaveLength(1);
    expect(plan.pushUpdate[0]).toMatchObject({ uid: "a@x", title: "改过的标题", href: s.href, etag: s.etag });
    expect(plan.applyServer).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("preserves origin=synced on a pushUpdate (edited-in-Obsidian event still originated on the server)", () => {
    const s = serverEvent();
    const l = mkLocal(s);
    l.fields.title = "改过的标题";
    const plan = planSync([s], [l]);
    expect(plan.pushUpdate[0].origin).toBe("synced");
  });

  it("applies server version when server etag changed but local is unedited", () => {
    const l = mkLocal(serverEvent());
    const sNew = serverEvent({ title: "服务器改的标题", etag: '"e2"' });
    const plan = planSync([sNew], [l]);
    expect(plan.applyServer).toEqual([sNew]);
    expect(plan.pushUpdate).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("flags a conflict when both local and server changed since last sync", () => {
    const l = mkLocal(serverEvent());
    l.fields.title = "本地改的标题";
    const sNew = serverEvent({ title: "服务器改的标题", etag: '"e2"' });
    const plan = planSync([sNew], [l]);
    expect(plan.conflicts).toEqual([{ uid: "a@x", local: l, server: sNew }]);
    expect(plan.pushUpdate).toEqual([]);
    expect(plan.applyServer).toEqual([]);
  });

  it("pushes a local-only block with no href as a create", () => {
    const l: LocalEvent = {
      uid: "new@x",
      fields: { uid: "new@x", title: "新建的事件", start: "2026-07-20T10:00:00" },
      prose: "",
      hasHref: false,
    };
    const plan = planSync([], [l]);
    expect(plan.pushCreate).toHaveLength(1);
    expect(plan.pushCreate[0]).toMatchObject({ uid: "new@x", title: "新建的事件" });
    expect(plan.pushCreate[0].href).toBeUndefined();
  });

  it("applies a server-only event that has no local counterpart", () => {
    const s = serverEvent({ uid: "srv@x" });
    const plan = planSync([s], []);
    expect(plan.applyServer).toEqual([s]);
  });

  it("no-ops when a previously-synced local block's uid is absent from this server fetch (deletion propagation is D3)", () => {
    const l = mkLocal(serverEvent());
    const plan = planSync([], [l]);
    expect(plan.pushUpdate).toEqual([]);
    expect(plan.pushCreate).toEqual([]);
    expect(plan.applyServer).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("detects a local deletion: uid is tracked and still on the server, but no local block exists for it", () => {
    const s = serverEvent({ etag: '"e2"' }); // server's current etag differs from the stale tracked one
    const tracked = { [s.uid]: { href: "https://p1.example/cal/stale.ics", etag: '"stale"' } };
    const plan = planSync([s], [], tracked);
    expect(plan.deleteRemote).toEqual([{ uid: s.uid, href: s.href, etag: s.etag }]);
    expect(plan.markServerDeleted).toEqual([]);
    expect(plan.pushUpdate).toEqual([]);
    expect(plan.pushCreate).toEqual([]);
    expect(plan.applyServer).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("detects a server deletion: uid is tracked and still local (unedited), but the server no longer has it", () => {
    const s = serverEvent();
    const l = mkLocal(s); // unedited since last sync — would not otherwise trigger pushUpdate/conflict
    const tracked = { [s.uid]: { href: s.href!, etag: s.etag! } };
    const plan = planSync([], [l], tracked);
    expect(plan.markServerDeleted).toHaveLength(1);
    expect(plan.markServerDeleted[0]).toMatchObject({ uid: s.uid, title: s.title, serverDeleted: true });
    expect(plan.deleteRemote).toEqual([]);
    expect(plan.pushUpdate).toEqual([]);
    expect(plan.pushCreate).toEqual([]);
    expect(plan.applyServer).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("no-ops when a tracked uid is gone from both local and server (both sides already deleted)", () => {
    const tracked = { "gone@x": { href: "https://p1.example/cal/gone.ics", etag: '"g1"' } };
    const plan = planSync([], [], tracked);
    expect(plan.deleteRemote).toEqual([]);
    expect(plan.markServerDeleted).toEqual([]);
    expect(plan.pushUpdate).toEqual([]);
    expect(plan.pushCreate).toEqual([]);
    expect(plan.applyServer).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("adopts a no-href local block whose uid already exists on the server instead of re-creating it", () => {
    const s = serverEvent();
    const l: LocalEvent = {
      uid: s.uid,
      fields: { uid: s.uid, title: s.title, start: s.start, origin: "imported" },
      prose: "我的笔记",
      hasHref: false,
    };
    const plan = planSync([s], [l]);
    expect(plan.pushCreate).toEqual([]);
    expect(plan.adopt).toHaveLength(1);
    expect(plan.adopt[0]).toMatchObject({
      uid: s.uid,
      title: s.title,
      origin: "synced",
      href: s.href,
      etag: s.etag,
      baseHash: hashEvent(s),
    });
    // adoption is purely local metadata: nothing is pulled, pushed, or deleted for this uid
    expect(plan.applyServer).toEqual([]);
    expect(plan.pushUpdate).toEqual([]);
    expect(plan.deleteRemote).toEqual([]);
    expect(plan.markServerDeleted).toEqual([]);
  });

  it("falls back to pushCreate when the matching server event carries no href", () => {
    const s = serverEvent({ href: undefined });
    const l: LocalEvent = {
      uid: s.uid,
      fields: { uid: s.uid, title: s.title, start: s.start },
      prose: "",
      hasHref: false,
    };
    const plan = planSync([s], [l]);
    expect(plan.adopt).toEqual([]);
    expect(plan.pushCreate).toHaveLength(1);
  });

  it("after adoption, an identical local block is a no-op in the next round", () => {
    const s = serverEvent();
    const l: LocalEvent = {
      uid: s.uid,
      fields: { uid: s.uid, title: s.title, start: s.start },
      prose: "",
      hasHref: false,
    };
    const adopted = planSync([s], [l]).adopt[0];
    const nextRound = planSync([s], [mkLocal(adopted)]);
    expect(nextRound.pushUpdate).toEqual([]);
    expect(nextRound.applyServer).toEqual([]);
    expect(nextRound.conflicts).toEqual([]);
    expect(nextRound.adopt).toEqual([]);
  });

  it("after adoption, a local edit surfaces as a pushUpdate (local wins) in the next round", () => {
    const s = serverEvent();
    const l: LocalEvent = {
      uid: s.uid,
      fields: { uid: s.uid, title: s.title, start: s.start },
      prose: "",
      hasHref: false,
    };
    const adopted = planSync([s], [l]).adopt[0];
    const edited = mkLocal(adopted);
    edited.fields.title = "本地才是权威标题";
    const nextRound = planSync([s], [edited]);
    expect(nextRound.pushUpdate).toHaveLength(1);
    expect(nextRound.pushUpdate[0]).toMatchObject({ uid: s.uid, title: "本地才是权威标题", href: s.href });
    expect(nextRound.applyServer).toEqual([]);
    expect(nextRound.conflicts).toEqual([]);
  });
});

describe("fieldsToEvent — extended synced fields", () => {
  it("reconstructs description (unescaped)/organizer/attendees/status/category from md fields", () => {
    const ev = fieldsToEvent({
      uid: "u", title: "会", start: "2026-07-14T15:00:00",
      description: "第一行\\n第二行", organizer: "a@x", attendees: "a@x, b@x",
      status: "confirmed", category: "工作",
    });
    expect(ev.description).toBe("第一行\n第二行");
    expect(ev.organizer).toBe("a@x");
    expect(ev.attendees).toEqual(["a@x", "b@x"]);
    expect(ev.status).toBe("confirmed");
    expect(ev.category).toBe("工作");
  });

  it("fieldsToEvent carries target_calendar", () => {
    const ev = fieldsToEvent({ uid: "u", title: "会", start: "2026-07-14T15:00:00", target_calendar: "https://h/work/" });
    expect(ev.targetCalendar).toBe("https://h/work/");
  });

  it("a pushUpdate payload carries the extended fields (they reach eventToVCalendar intact)", () => {
    const s = serverEvent({ description: "旧", organizer: "a@x", status: "confirmed", category: "工作" });
    const l = mkLocal(s);
    l.fields.description = "新备注\\n第二行";
    const plan = planSync([s], [l]);
    expect(plan.pushUpdate).toHaveLength(1);
    expect(plan.pushUpdate[0].description).toBe("新备注\n第二行");
    expect(plan.pushUpdate[0].organizer).toBe("a@x");
    expect(plan.pushUpdate[0].status).toBe("confirmed");
    expect(plan.pushUpdate[0].category).toBe("工作");
  });

  it("no-op for a fully-populated event whose base_hash matches (extended hash is consistent end-to-end)", () => {
    const s = serverEvent({
      description: "备注", organizer: "a@x", attendees: ["b@x"], status: "confirmed", category: "工作",
    });
    const plan = planSync([s], [mkLocal(s)]);
    expect(plan.pushUpdate).toEqual([]);
    expect(plan.applyServer).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });
});

describe("planSync with a multi-calendar scope", () => {
  const HOME = "https://h/home/";
  const WORK = "https://h/work/";
  const scope = (fetched: string[], judgeDeletions = true): PlanScope => ({
    calendarOf: (h) => [HOME, WORK].find((c) => h.startsWith(c)),
    fetched: new Set(fetched),
    judgeDeletions,
  });
  const inHome = serverEvent({ href: `${HOME}a.ics` });
  const tracked = { "a@x": { href: `${HOME}a.ics`, etag: '"e1"' } };

  it("treats a uid that moved to another calendar on the server as a server change", () => {
    const moved = serverEvent({ href: `${WORK}a.ics` }); // 同 etag,只是换了日历
    expect(planSync([moved], [mkLocal(inHome)], tracked, scope([HOME, WORK])).applyServer).toEqual([moved]);
    const edited = mkLocal(inHome);
    edited.fields.title = "本地改的";
    expect(planSync([moved], [edited], tracked, scope([HOME, WORK])).conflicts).toHaveLength(1);
  });

  it("skips server-deletion marking and carries the ledger entry when a calendar failed", () => {
    const plan = planSync([], [mkLocal(inHome)], tracked, scope([WORK], false));
    expect(plan.markServerDeleted).toEqual([]);
    expect(plan.carryTracked).toEqual(tracked);
  });

  it("carries the entry of a calendar that was not fetched even when deletions are judged", () => {
    const plan = planSync([], [mkLocal(inHome)], tracked, scope([WORK], true));
    expect(plan.markServerDeleted).toEqual([]);
    expect(plan.carryTracked).toEqual(tracked);
  });

  it("drops ledger entries whose calendar is no longer checked, without marking", () => {
    const old = serverEvent({ href: "https://h/old/a.ics" });
    const plan = planSync([], [mkLocal(old)], { "a@x": { href: old.href!, etag: '"e1"' } }, scope([HOME, WORK]));
    expect(plan.markServerDeleted).toEqual([]);
    expect(plan.carryTracked).toEqual({});
  });

  it("carries the entry of a locally deleted event when its calendar failed", () => {
    const plan = planSync([], [], tracked, scope([WORK], false));
    expect(plan.carryTracked).toEqual(tracked);
    expect(plan.deleteRemote).toEqual([]);
    expect(plan.markServerDeleted).toEqual([]);
  });

  it("drops nothing to carry when every calendar fetched and both sides are gone", () => {
    expect(planSync([], [], tracked, scope([HOME, WORK])).carryTracked).toEqual({});
  });

  it("still marks server-deleted when every calendar fetched and the uid is gone", () => {
    expect(planSync([], [mkLocal(inHome)], tracked, scope([HOME, WORK])).markServerDeleted).toHaveLength(1);
  });

  it("deletes remotely using the server copy found in any fetched calendar", () => {
    const moved = serverEvent({ href: `${WORK}a.ics`, etag: '"e9"' });
    const plan = planSync([moved], [], tracked, scope([HOME, WORK], false));
    expect(plan.deleteRemote).toEqual([{ uid: "a@x", href: `${WORK}a.ics`, etag: '"e9"' }]);
  });
});

describe("planSync cross-calendar moves", () => {
  const HOME = "https://h/home/";
  const WORK = "https://h/work/";
  const HEALTH = "https://h/health/";
  const urls = [HOME, WORK, HEALTH];
  const scope = (fetched = urls): PlanScope => ({ calendarOf: (h) => calendarOf(h, urls), fetched: new Set(fetched), judgeDeletions: true });
  const allow = { attendeeMoveAllowed: true };
  const deny = { attendeeMoveAllowed: false };
  const s = serverEvent({ href: `${WORK}a.ics` });

  it("plans a move when target_calendar names another checked calendar", () => {
    const plan = planSync([s], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope(), deny);
    expect(plan.move).toEqual([expect.objectContaining({ fromHref: `${WORK}a.ics`, etag: '"e1"', toCalendar: HEALTH })]);
    expect(plan.move[0].event.targetCalendar).toBe(HEALTH);
    expect([plan.pushUpdate, plan.applyServer, plan.blockedMoves]).toEqual([[], [], []]);
  });
  it("does not move when target_calendar is the event's own calendar, unchecked, or junk", () => {
    for (const t of [WORK, "https://h/old/", "junk"]) {
      expect(planSync([s], [mkLocal({ ...s, targetCalendar: t })], {}, scope(), allow).move).toEqual([]);
    }
  });
  it("waits until the target calendar is fetched", () => {
    expect(planSync([s], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope([HOME, WORK]), allow).move).toEqual([]);
  });
  it("cancels the move on a conflict", () => {
    const l = mkLocal({ ...s, targetCalendar: HEALTH });
    l.fields.title = "本地改的";
    const plan = planSync([{ ...s, etag: '"e2"' }], [l], {}, scope(), allow);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.move).toEqual([]);
  });
  it("keeps target_calendar on a plain server update and still moves", () => {
    const plan = planSync([{ ...s, etag: '"e2"' }], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope(), allow);
    expect(plan.applyServer[0].targetCalendar).toBe(HEALTH);
    expect(plan.move[0].etag).toBe('"e2"');
  });
  it("drops target_calendar once the server copy is already in the target", () => {
    const plan = planSync([{ ...s, href: `${HEALTH}a.ics` }], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope(), allow);
    expect(plan.applyServer[0].targetCalendar).toBeUndefined();
    expect(plan.move).toEqual([]);
  });
  it("moves from where the server copy is now", () => {
    const plan = planSync([{ ...s, href: `${HOME}a.ics` }], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope(), allow);
    expect(plan.move[0].fromHref).toBe(`${HOME}a.ics`);
  });
  it("blocks moving an event with participants unless the policy allows it", () => {
    const l = mkLocal({ ...s, attendees: ["a@x"], targetCalendar: HEALTH });
    const sv = { ...s, attendees: ["a@x"] };
    expect(planSync([sv], [l], {}, scope(), deny).blockedMoves.map((e) => e.uid)).toEqual(["a@x"]);
    expect(planSync([sv], [l], {}, scope(), deny).move).toEqual([]);
    expect(planSync([sv], [l], {}, scope(), allow).move).toHaveLength(1);
  });
  it("blocks a move when only the server copy has participants", () => {
    const l = mkLocal({ ...s, targetCalendar: HEALTH });
    const sv = { ...s, etag: '"e2"', attendees: ["a@x"] };
    const plan = planSync([sv], [l], {}, scope(), deny);
    expect(plan.blockedMoves.map((e) => e.uid)).toEqual(["a@x"]);
    expect(plan.move).toEqual([]);
  });
  it("never plans a move when the server copy is under no checked calendar", () => {
    const sv = { ...s, href: "https://h/gone/a.ics" };
    expect(planSync([sv], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope(), allow).move).toEqual([]);
  });
  it("flags a move request whose event sits in an unchecked calendar", () => {
    const plan = planSync([], [mkLocal({ ...s, href: "https://h/old/a.ics", targetCalendar: HEALTH })], {}, scope(), allow);
    expect(plan.moveSourceUnchecked.map((e) => [e.uid, e.targetCalendar])).toEqual([["a@x", HEALTH]]);
    expect(plan.move).toEqual([]);
  });
  it("does not flag a checked calendar that just wasn't fetched, no request, or an unchecked target", () => {
    expect(planSync([], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope([HOME, HEALTH]), allow).moveSourceUnchecked).toEqual([]);
    for (const t of [undefined, "https://h/older/"]) {
      const l = mkLocal({ ...s, href: "https://h/old/a.ics", targetCalendar: t });
      expect(planSync([], [l], {}, scope(), allow).moveSourceUnchecked).toEqual([]);
    }
  });
  it("flags a move to a calendar the server reported gone, and keeps waiting on one that just failed", () => {
    const l = mkLocal({ ...s, targetCalendar: HEALTH });
    const plan = planSync([s], [l], {}, { ...scope([HOME, WORK]), gone: new Set([HEALTH]) }, allow);
    expect(plan.moveTargetGone.map((e) => [e.uid, e.targetCalendar])).toEqual([["a@x", HEALTH]]);
    expect(plan.move).toEqual([]);
    expect(planSync([s], [l], {}, scope([HOME, WORK]), allow).moveTargetGone).toEqual([]);
  });
});
