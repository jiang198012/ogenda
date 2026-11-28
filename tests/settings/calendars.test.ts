import { describe, it, expect } from "vitest";
import { sanitizeSettings } from "../../src/settings/settings";
import { sanitizeCalendarSettings, setCalendarChecked, setDefaultCalendar, setManualDefaultUrl, refreshCalendarNames, CalendarSettings } from "../../src/settings/calendars";

const A = "https://h/1/calendars/home/";
const B = "https://h/1/calendars/work/";
const empty = (): CalendarSettings => ({ icloudCalendars: [], icloudDefaultCalendarUrl: "", icloudCalUrl: "" });

describe("calendar settings", () => {
  it("migrates a legacy single calendar url", () => {
    const s = sanitizeSettings({ icloudCalUrl: A });
    expect(s.icloudCalendars).toEqual([{ url: A, name: "" }]);
    expect(s.icloudDefaultCalendarUrl).toBe(A);
    expect(s.icloudCalUrl).toBe(A);
  });
  it("keeps a saved list, drops junk, dedupes, and falls back the default to the first", () => {
    const s = sanitizeCalendarSettings([{ url: A, name: "家" }, { url: "" }, 3, { url: "https://H/1/calendars/home", name: "x" }, { url: B, name: 5 }], "https://gone/", A);
    expect(s.icloudCalendars).toEqual([{ url: A, name: "家" }, { url: B, name: "" }]);
    expect(s.icloudDefaultCalendarUrl).toBe(A);
    expect(s.icloudCalUrl).toBe(A);
  });
  it("treats trailing slash and host case as the same calendar", () => {
    const s = empty();
    setCalendarChecked(s, { url: A, name: "家" }, true);
    setCalendarChecked(s, { url: "https://H/1/calendars/home", name: "" }, true);
    expect(s.icloudCalendars).toEqual([{ url: A, name: "家" }]);
    setCalendarChecked(s, { url: "https://H/1/calendars/home", name: "" }, false);
    expect(s.icloudCalendars).toEqual([]);
  });
  it("the first checked calendar becomes the default and is mirrored to icloudCalUrl", () => {
    const s = empty();
    setCalendarChecked(s, { url: A, name: "家" }, true);
    setCalendarChecked(s, { url: B, name: "工作" }, true);
    expect(s.icloudDefaultCalendarUrl).toBe(A);
    expect(s.icloudCalUrl).toBe(A);
  });
  it("unchecking the default moves the default to the next calendar", () => {
    const s = empty();
    setCalendarChecked(s, { url: A, name: "" }, true);
    setCalendarChecked(s, { url: B, name: "" }, true);
    setCalendarChecked(s, { url: A, name: "" }, false);
    expect(s.icloudDefaultCalendarUrl).toBe(B);
    expect(s.icloudCalUrl).toBe(B);
    setCalendarChecked(s, { url: B, name: "" }, false);
    expect(s.icloudDefaultCalendarUrl).toBe("");
  });
  it("setDefaultCalendar ignores urls not in the list", () => {
    const s = empty();
    setCalendarChecked(s, { url: A, name: "" }, true);
    setDefaultCalendar(s, "https://other/");
    expect(s.icloudDefaultCalendarUrl).toBe(A);
    setCalendarChecked(s, { url: B, name: "" }, true);
    setDefaultCalendar(s, "https://H/1/calendars/work");
    expect(s.icloudDefaultCalendarUrl).toBe(B);
  });
  it("setManualDefaultUrl replaces the default entry, adds when empty, ignores blank", () => {
    const s = empty();
    setManualDefaultUrl(s, "  ");
    expect(s.icloudCalendars).toEqual([]);
    setManualDefaultUrl(s, A);
    expect(s.icloudCalendars).toEqual([{ url: A, name: "" }]);
    setCalendarChecked(s, { url: B, name: "工作" }, true);
    setManualDefaultUrl(s, "https://h/1/calendars/other/");
    expect(s.icloudCalendars).toEqual([{ url: "https://h/1/calendars/other/", name: "" }, { url: B, name: "工作" }]);
    setManualDefaultUrl(s, B);
    expect(s.icloudCalendars).toEqual([{ url: B, name: "工作" }]);
    expect(s.icloudDefaultCalendarUrl).toBe(B);
  });
  it("unchecking the last calendar clears icloudCalUrl so it is not migrated back on load", () => {
    const s = empty();
    setCalendarChecked(s, { url: A, name: "" }, true);
    setCalendarChecked(s, { url: A, name: "" }, false);
    expect(s.icloudCalUrl).toBe("");
    expect(sanitizeSettings({ ...s }).icloudCalendars).toEqual([]);
  });
});

describe("refreshCalendarNames", () => {
  it("fills in names of saved calendars from discovery and reports the change", () => {
    const s = sanitizeSettings({ icloudCalUrl: A });
    expect(refreshCalendarNames(s, [{ url: "https://H/1/calendars/home", name: "工作" }, { url: B, name: "家" }])).toBe(true);
    expect(s.icloudCalendars).toEqual([{ url: A, name: "工作" }]);
  });
  it("keeps saved names when discovery has no name and reports no change when nothing differs", () => {
    const s = empty();
    setCalendarChecked(s, { url: A, name: "工作" }, true);
    expect(refreshCalendarNames(s, [{ url: A, name: "" }])).toBe(false);
    expect(refreshCalendarNames(s, [{ url: A, name: "工作" }])).toBe(false);
    expect(s.icloudCalendars).toEqual([{ url: A, name: "工作" }]);
  });
});
