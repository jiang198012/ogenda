import { describe, it, expect } from "vitest";
import { sanitizeSettings } from "../../src/settings/settings";
import { sanitizeCalendarSettings, setCalendarChecked, setDefaultCalendar, setManualDefaultUrl, refreshFromDiscovery, setCalendarCategory, setCalendarColor, toCalendarCategories, calendarCategories, calendarForCategory, CalendarSettings } from "../../src/settings/calendars";

const A = "https://h/1/calendars/home/";
const B = "https://h/1/calendars/work/";
const empty = (): CalendarSettings => ({ icloudCalendars: [], icloudDefaultCalendarUrl: "", icloudCalUrl: "" });

describe("calendar settings", () => {
  it("migrates a legacy single calendar url", () => {
    const s = sanitizeSettings({ icloudCalUrl: A });
    expect(s.icloudCalendars).toEqual([{ url: A, name: "", category: "" }]);
    expect(s.icloudDefaultCalendarUrl).toBe(A);
    expect(s.icloudCalUrl).toBe(A);
  });
  it("keeps a saved list, drops junk, dedupes, and falls back the default to the first", () => {
    const s = sanitizeCalendarSettings([{ url: A, name: "家" }, { url: "" }, 3, { url: "https://H/1/calendars/home", name: "x" }, { url: B, name: 5 }], "https://gone/", A);
    expect(s.icloudCalendars).toEqual([{ url: A, name: "家", category: "" }, { url: B, name: "", category: "" }]);
    expect(s.icloudDefaultCalendarUrl).toBe(A);
    expect(s.icloudCalUrl).toBe(A);
  });
  it("treats trailing slash and host case as the same calendar", () => {
    const s = empty();
    setCalendarChecked(s, { url: A, name: "家" }, true);
    setCalendarChecked(s, { url: "https://H/1/calendars/home", name: "" }, true);
    expect(s.icloudCalendars).toEqual([{ url: A, name: "家", category: "家" }]);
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
    expect(s.icloudCalendars).toEqual([{ url: A, name: "", category: "" }]);
    setCalendarChecked(s, { url: B, name: "工作" }, true);
    setManualDefaultUrl(s, "https://h/1/calendars/other/");
    expect(s.icloudCalendars).toEqual([{ url: "https://h/1/calendars/other/", name: "", category: "" }, { url: B, name: "工作", category: "工作" }]);
    setManualDefaultUrl(s, B);
    expect(s.icloudCalendars).toEqual([{ url: B, name: "工作", category: "工作" }]);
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

describe("refreshFromDiscovery", () => {
  it("fills in names of saved calendars from discovery and reports the change", () => {
    const s = sanitizeSettings({ icloudCalUrl: A });
    expect(refreshFromDiscovery(s, [{ url: "https://H/1/calendars/home", name: "工作" }, { url: B, name: "家" }])).toBe(true);
    expect(s.icloudCalendars).toEqual([{ url: A, name: "工作", category: "" }]);
  });
  it("keeps saved names when discovery has no name and reports no change when nothing differs", () => {
    const s = empty();
    setCalendarChecked(s, { url: A, name: "工作" }, true);
    expect(refreshFromDiscovery(s, [{ url: A, name: "" }])).toBe(false);
    expect(refreshFromDiscovery(s, [{ url: A, name: "工作" }])).toBe(false);
    expect(s.icloudCalendars).toEqual([{ url: A, name: "工作", category: "工作" }]);
  });
});

const WORK = "https://h/work/";
const HEALTH = "https://h/health/";
const blank = (): CalendarSettings => ({ icloudCalendars: [], icloudDefaultCalendarUrl: "", icloudCalUrl: "" });

describe("calendar categories", () => {
  it("keeps calendars saved by 1.4.0 unmapped", () => {
    const s = sanitizeCalendarSettings([{ url: WORK, name: "Work" }], WORK, WORK);
    expect(s.icloudCalendars[0].category).toBe("");
    expect(toCalendarCategories(s.icloudCalendars)).toEqual([]);
  });
  it("defaults a newly checked calendar's category to its name, and to empty when the name is taken", () => {
    const s = blank();
    setCalendarChecked(s, { url: WORK, name: "Work", color: "#112233" }, true);
    setCalendarChecked(s, { url: HEALTH, name: " work ", }, true);
    expect(s.icloudCalendars.map((c) => [c.category, c.color])).toEqual([["Work", "#112233"], ["", undefined]]);
  });
  it("rejects a category another checked calendar already uses, ignoring case and spaces", () => {
    const s = blank();
    setCalendarChecked(s, { url: WORK, name: "Work" }, true);
    setCalendarChecked(s, { url: HEALTH, name: "Health" }, true);
    expect(setCalendarCategory(s, HEALTH, " WORK ")).toBe(false);
    expect(s.icloudCalendars[1].category).toBe("Health");
    expect(setCalendarCategory(s, HEALTH, "")).toBe(true);
    expect(setCalendarCategory(s, WORK, "")).toBe(true); // 空分类可以有任意多个
  });
  it("clears later duplicate categories found in saved data", () => {
    const s = sanitizeCalendarSettings([{ url: WORK, name: "", category: "Work" }, { url: HEALTH, name: "", category: "work" }], WORK, WORK);
    expect(s.icloudCalendars.map((c) => c.category)).toEqual(["Work", ""]);
  });
  it("refreshes name and server color from discovery, never category or override", () => {
    const s = blank();
    setCalendarChecked(s, { url: WORK, name: "Work" }, true);
    setCalendarColor(s, WORK, "#AABBCC");
    expect(refreshFromDiscovery(s, [{ url: WORK, name: "Office", color: "#010203" }])).toBe(true);
    expect(s.icloudCalendars[0]).toEqual({ url: WORK, name: "Office", category: "Work", color: "#010203", colorOverride: "#aabbcc" });
    expect(toCalendarCategories(s.icloudCalendars)[0].color).toBe("#aabbcc");
  });
  it("maps calendars only for the iCloud provider", () => {
    const cals = [{ url: WORK, name: "", category: "Work" }];
    expect(calendarCategories({ syncProvider: "caldav", icloudCalendars: cals })).toEqual([]);
    expect(calendarCategories({ syncProvider: "icloud", icloudCalendars: cals })).toEqual([{ url: WORK, category: "Work" }]);
  });
  it("finds a calendar by category ignoring case and spaces, never for a blank name", () => {
    const cals = [{ url: WORK, category: "Work" }];
    expect(calendarForCategory(" work", cals)?.url).toBe(WORK);
    expect(calendarForCategory(" ", cals)).toBeUndefined();
    expect(calendarForCategory(undefined, cals)).toBeUndefined();
  });
  it("keeps the mapping when the manual URL is unchanged and drops it for a new URL", () => {
    const s = blank();
    setCalendarChecked(s, { url: WORK, name: "Work" }, true);
    setManualDefaultUrl(s, WORK);
    expect(s.icloudCalendars[0].category).toBe("Work");
    setManualDefaultUrl(s, HEALTH);
    expect(s.icloudCalendars[0]).toEqual({ url: HEALTH, name: "", category: "" });
  });
});
