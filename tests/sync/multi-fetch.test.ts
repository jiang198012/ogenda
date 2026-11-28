import { describe, it, expect } from "vitest";
import { AgendaEvent } from "../../src/core/event";
import { CalDavHttpError } from "../../src/connectors/caldav/caldav-connector";
import { fetchAllCalendars, calendarDisplayName } from "../../src/sync/multi-fetch";

const HOME = { url: "https://h/home/", name: "家" };
const WORK = { url: "https://h/work/", name: "工作" };
const ev = (uid: string, href: string, title = "会议"): AgendaEvent => ({ uid, title, start: "2026-12-01T09:00:00", origin: "synced", href, etag: '"e1"' });
const by = (m: Record<string, AgendaEvent[] | Error>) => async (url: string) => {
  const v = m[url];
  if (v instanceof Error) throw v;
  return v ?? [];
};

describe("fetchAllCalendars", () => {
  it("merges events from every calendar that fetched", async () => {
    const r = await fetchAllCalendars(by({ [HOME.url]: [ev("a", `${HOME.url}a.ics`)], [WORK.url]: [ev("b", `${WORK.url}b.ics`)] }), [HOME, WORK], HOME.url, new Map());
    expect(r.server.map((e) => e.uid).sort()).toEqual(["a", "b"]);
    expect([...r.fetched]).toEqual([HOME.url, WORK.url]);
  });
  it("classifies 404/410 as missing and every other error as failed", async () => {
    const GONE = { url: "https://h/gone/", name: "" };
    const r = await fetchAllCalendars(
      by({ [HOME.url]: new CalDavHttpError(404), [GONE.url]: new CalDavHttpError(410), [WORK.url]: new CalDavHttpError(503) }),
      [HOME, GONE, WORK], HOME.url, new Map());
    expect(r.missing.map((f) => f.calendar.url)).toEqual([HOME.url, GONE.url]);
    expect(r.failed.map((f) => f.calendar.url)).toEqual([WORK.url]);
    const net = await fetchAllCalendars(by({ [HOME.url]: new Error("network down") }), [HOME], HOME.url, new Map());
    expect(net.failed).toHaveLength(1);
    expect(net.fetched.size).toBe(0);
  });
  it("picks the copy in the local event's calendar for a uid found in two calendars", async () => {
    const fetch = by({ [HOME.url]: [ev("a", `${HOME.url}a.ics`)], [WORK.url]: [ev("a", `${WORK.url}a.ics`)] });
    const r = await fetchAllCalendars(fetch, [HOME, WORK], HOME.url, new Map([["a", `${WORK.url}a.ics`]]));
    expect(r.server).toEqual([ev("a", `${WORK.url}a.ics`)]);
    expect(r.duplicateTitles).toEqual(["会议"]);
  });
  it("falls back to the default calendar copy, then list order", async () => {
    const fetch = by({ [HOME.url]: [ev("a", `${HOME.url}a.ics`)], [WORK.url]: [ev("a", `${WORK.url}a.ics`)] });
    expect((await fetchAllCalendars(fetch, [HOME, WORK], WORK.url, new Map())).server[0].href).toBe(`${WORK.url}a.ics`);
    expect((await fetchAllCalendars(fetch, [HOME, WORK], "https://h/none/", new Map())).server[0].href).toBe(`${HOME.url}a.ics`);
  });
  it("only counts a uid as duplicate when it appears in two different calendars", async () => {
    const r = await fetchAllCalendars(by({ [HOME.url]: [ev("r", `${HOME.url}r.ics`), ev("r", `${HOME.url}r.ics`, "例外")] }), [HOME], HOME.url, new Map());
    expect(r.duplicateTitles).toEqual([]);
    expect(r.server).toHaveLength(2);
  });
  it("names a calendar by its url when it has no name", () => {
    expect(calendarDisplayName({ url: "https://h/1/calendars/%E5%AE%B6/", name: "" })).toBe("家");
    expect(calendarDisplayName(HOME)).toBe("家");
  });
});
