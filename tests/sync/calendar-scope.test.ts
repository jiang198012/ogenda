import { describe, it, expect } from "vitest";
import { normalizeCalendarUrl, calendarOf } from "../../src/sync/calendar-scope";

describe("normalizeCalendarUrl", () => {
  it("adds trailing slash, lowercases host, decodes path", () => {
    expect(normalizeCalendarUrl(" https://P1-CalDAV.icloud.com/123/calendars/home ")).toBe("https://p1-caldav.icloud.com/123/calendars/home/");
    expect(normalizeCalendarUrl("https://h/a%20b/")).toBe("https://h/a b/");
  });
});

describe("calendarOf", () => {
  const cals = ["https://h/123/calendars/home/", "https://h/123/calendars/work"];
  it("finds the calendar an href lives in, returning the original string", () => {
    expect(calendarOf("https://h/123/calendars/work/x.ics", cals)).toBe("https://h/123/calendars/work");
  });
  it("treats percent-encoding differences as the same calendar", () => {
    expect(calendarOf("https://H/123/calendars/home/abc%40x.ics", cals)).toBe("https://h/123/calendars/home/");
    expect(calendarOf("https://h/c/%E5%B7%A5%E4%BD%9C/e.ics", ["https://h/c/工作/"])).toBe("https://h/c/工作/");
  });
  it("does not match a sibling whose name shares a prefix", () => {
    expect(calendarOf("https://h/123/calendars/homework/x.ics", cals)).toBeUndefined();
  });
  it("returns undefined for an empty href or another host", () => {
    expect(calendarOf("", cals)).toBeUndefined();
    expect(calendarOf("https://other/123/calendars/home/x.ics", cals)).toBeUndefined();
  });
});
