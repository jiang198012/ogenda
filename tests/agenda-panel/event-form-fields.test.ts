import { describe, it, expect } from "vitest";
import { AgendaEvent } from "../../src/core/event";
import {
  validateEventForm,
  buildEventFromFields,
  RawFormFields,
  datetimeLocalValueToIso,
  isoToDateValue,
  dateValueToIso,
  normalizeDateInput,
  isoToTimeValue,
  formatTimeTyping,
  normalizeTimeInput,
  isValidTimeValue,
  combineDateAndTime,
  withTimeFrom,
  initialStart,
  shiftEndWithStart,
  defaultEndFor,
  RSVP_OPTIONS,
  shouldSaveOnEnter,
  getPredefinedCategories,
  getDefaultCategory,
  isValidReminderInput,
  formatReminderInput,
  splitReminderInput,
  joinReminderInputs,
} from "../../src/agenda-panel/event-form-fields";
import { setLanguage } from "../../src/i18n";
import { categoryChips, initialCategory, lockedHrefFor, resolveCategoryField, uncheckedHrefFor } from "../../src/agenda-panel/event-form-fields";
import { categoryColorFor } from "../../src/agenda-panel/colors";

const blankFields = (): RawFormFields => ({
  title: "", start: "", end: "", allDay: false,
  location: "", organizer: "", attendees: "",
  status: "", rsvp: "", category: "", description: "",
  reminder: "", rrulePreset: "none", rruleRaw: "",
});

describe("validateEventForm", () => {
  it("requires a non-empty title and start", () => {
    expect(validateEventForm({ title: "", start: "" }).valid).toBe(false);
    expect(validateEventForm({ title: "会议", start: "" }).valid).toBe(false);
    expect(validateEventForm({ title: "", start: "2026-07-20" }).valid).toBe(false);
    expect(validateEventForm({ title: "会议", start: "2026-07-20" }).valid).toBe(true);
  });

  it("rejects whitespace-only title/start", () => {
    expect(validateEventForm({ title: "   ", start: "2026-07-20" }).valid).toBe(false);
  });

  it("accepts a same-day all-day event and rejects an end date before the start", () => {
    expect(validateEventForm({ title: "x", start: "2026-07-14", end: "2026-07-14", allDay: true }).valid).toBe(true);
    expect(validateEventForm({ title: "x", start: "2026-07-14", end: "2026-07-13", allDay: true }).valid).toBe(false);
  });
  it("accepts an all-day event whose end is the next day (exclusive)", () => {
    expect(validateEventForm({ title: "x", start: "2026-07-14", end: "2026-07-15", allDay: true }).valid).toBe(true);
  });
  it("applies a timed-specific end rule to timed events (end must be > start)", () => {
    expect(
      validateEventForm({ title: "x", start: "2026-07-14T10:00:00", end: "2026-07-14T09:00:00", allDay: false }).valid,
    ).toBe(false);
  });
});

describe("buildEventFromFields", () => {
  it("generates a new uid when creating (existing = null)", () => {
    const fields = { ...blankFields(), title: "新事件", start: "2026-07-20T10:00:00" };
    const ev = buildEventFromFields(fields, null, () => "generated-uid@ogenda");
    expect(ev.uid).toBe("generated-uid@ogenda");
    expect(ev.origin).toBe("local");
  });

  it("preserves the existing uid/origin/href/etag/baseHash/rrule when editing", () => {
    const existing: AgendaEvent = {
      uid: "keep-me@ogenda", title: "old", start: "2026-07-01T09:00:00", origin: "synced",
      href: "https://x/a.ics", etag: '"e1"', baseHash: "abc123", rrule: "FREQ=WEEKLY",
      tz: "Asia/Shanghai", url: "https://x/event", busy: "BUSY", source: "iCloud",
      protocol: "caldav", serverDeleted: true, seq: 3, lastSynced: "2026-07-15T00:00:00Z",
    };
    // 表单层会把已有 rrule 还原成 preset=custom + 原文,这里模拟还原后的字段
    const fields = {
      ...blankFields(), title: "改过的标题", start: "2026-07-20T10:00:00",
      rrulePreset: "custom", rruleRaw: "FREQ=WEEKLY",
    };
    const ev = buildEventFromFields(fields, existing, () => "should-not-be-used");
    expect(ev.uid).toBe("keep-me@ogenda");
    expect(ev.origin).toBe("synced");
    expect(ev.href).toBe("https://x/a.ics");
    expect(ev.etag).toBe('"e1"');
    expect(ev.baseHash).toBe("abc123");
    expect(ev.rrule).toBe("FREQ=WEEKLY");
    expect(ev.title).toBe("改过的标题");
    expect(ev.tz).toBe("Asia/Shanghai");
    expect(ev.url).toBe("https://x/event");
    expect(ev.busy).toBe("BUSY");
    expect(ev.source).toBe("iCloud");
    expect(ev.protocol).toBe("caldav");
    expect(ev.serverDeleted).toBe(true);
    expect(ev.seq).toBe(3);
    expect(ev.lastSynced).toBe("2026-07-15T00:00:00Z");
  });

  it("leaves tz/url/busy/source/protocol/serverDeleted/seq/lastSynced undefined when creating (existing = null)", () => {
    const fields = { ...blankFields(), title: "新事件", start: "2026-07-20T10:00:00" };
    const ev = buildEventFromFields(fields, null, () => "generated-uid@ogenda");
    expect(ev.tz).toBeUndefined();
    expect(ev.url).toBeUndefined();
    expect(ev.busy).toBeUndefined();
    expect(ev.source).toBeUndefined();
    expect(ev.protocol).toBeUndefined();
    expect(ev.serverDeleted).toBeUndefined();
    expect(ev.seq).toBeUndefined();
    expect(ev.lastSynced).toBeUndefined();
  });

  it("keeps the existing target_calendar", () => {
    const existing: AgendaEvent = {
      uid: "u", title: "old", start: "2026-07-01T09:00:00", origin: "synced", targetCalendar: "https://h/health/",
    };
    const fields = { ...blankFields(), title: "新标题", start: "2026-07-01T09:00:00" };
    expect(buildEventFromFields(fields, existing, () => "new").targetCalendar).toBe("https://h/health/");
  });

  it("splits attendees on comma, trimming whitespace, undefined when empty", () => {
    const fields = { ...blankFields(), title: "t", start: "2026-07-20T10:00:00", attendees: "a@x, b@x ,c@x" };
    const ev = buildEventFromFields(fields, null, () => "u@ogenda");
    expect(ev.attendees).toEqual(["a@x", "b@x", "c@x"]);
    const empty = buildEventFromFields({ ...blankFields(), title: "t", start: "2026-07-20T10:00:00" }, null, () => "u@ogenda");
    expect(empty.attendees).toBeUndefined();
  });

  it("converts blank optional text fields to undefined, not empty string", () => {
    const fields = { ...blankFields(), title: "t", start: "2026-07-20T10:00:00" };
    const ev = buildEventFromFields(fields, null, () => "u@ogenda");
    expect(ev.end).toBeUndefined();
    expect(ev.location).toBeUndefined();
    expect(ev.organizer).toBeUndefined();
    expect(ev.rsvp).toBeUndefined();
    expect(ev.status).toBeUndefined();
  });

  it("builds multiple reminder offsets from comma-separated form input", () => {
    const fields = { ...blankFields(), title: "新事件", start: "2026-07-20T10:00:00", reminder: "1440, 60" };
    const ev = buildEventFromFields(fields, null, () => "u@ogenda");
    expect(ev.reminders).toEqual([1440, 60]);
    expect(ev.reminder).toBe(1440); // legacy alias
  });

  it("builds reminder offsets from values with units", () => {
    const fields = { ...blankFields(), title: "新事件", start: "2026-07-20T10:00:00", reminder: "1天, 1小时, 15分钟" };
    const ev = buildEventFromFields(fields, null, () => "u@ogenda");
    expect(ev.reminders).toEqual([1440, 60, 15]);
  });

  it("validates comma-separated reminder input", () => {
    expect(isValidReminderInput("1440, 60")).toBe(true);
    expect(isValidReminderInput("1天, 1小时")).toBe(true);
    expect(isValidReminderInput("1440, nope")).toBe(false);
    expect(validateEventForm({ title: "x", start: "2026-07-20", reminder: "1440, nope" }).valid).toBe(false);
  });

  it("formats reminder values with compact units for the form", () => {
    setLanguage("zh");
    expect(formatReminderInput(0)).toBe("0分钟");
    expect(formatReminderInput(15)).toBe("15分钟");
    expect(formatReminderInput(60)).toBe("1小时");
    expect(formatReminderInput(1440)).toBe("1天");
    setLanguage("en");
  });

  it("keeps reminder rows independently editable before joining them for storage", () => {
    expect(splitReminderInput("5分钟, 15分钟, 1天")).toEqual(["5分钟", "15分钟", "1天"]);
    expect(joinReminderInputs(["5分钟", "", " 15分钟 "])).toBe("5分钟, 15分钟");
    expect(splitReminderInput("   ")).toEqual([]);
  });
});

describe("datetime field conversions (#51)", () => {
  it("normalizeDateInput: accepts a canonical date and rejects impossible or split values", () => {
    expect(normalizeDateInput("2026-07-14")).toBe("2026-07-14");
    expect(normalizeDateInput("2026-02-29")).toBe("");
    expect(normalizeDateInput("2026-2-9")).toBe("");
    expect(normalizeDateInput("07/14/2026")).toBe("");
  });

  it("normalizeDateInput: round-trips leap-day values without timezone shifts", () => {
    expect(normalizeDateInput("2028-02-29")).toBe("2028-02-29");
    expect(dateValueToIso(normalizeDateInput("2028-02-29"))).toBe("2028-02-29");
  });

  it("datetimeLocalValueToIso: local value → ISO datetime with seconds", () => {
    expect(datetimeLocalValueToIso("2026-07-14T15:00")).toBe("2026-07-14T15:00:00");
  });
  it("isoToDateValue: datetime or date → date-only", () => {
    expect(isoToDateValue("2026-07-14T15:00:00")).toBe("2026-07-14");
    expect(isoToDateValue("2026-07-14")).toBe("2026-07-14");
  });
  it("dateValueToIso: date value → date-only ISO", () => {
    expect(dateValueToIso("2026-07-14")).toBe("2026-07-14");
  });
});

describe("24-hour time helpers (no more 12:00 AM ambiguity)", () => {
  it("isoToTimeValue: ISO datetime → 24h HH:MM (midnight = 00:00, noon = 12:00)", () => {
    expect(isoToTimeValue("2026-07-14T15:00:00")).toBe("15:00");
    expect(isoToTimeValue("2026-07-14T00:00:00")).toBe("00:00");
    expect(isoToTimeValue("2026-07-14T12:00:00")).toBe("12:00");
    expect(isoToTimeValue("2026-07-14T15:00")).toBe("15:00");
  });
  it("isoToTimeValue: date-only or empty → empty", () => {
    expect(isoToTimeValue("2026-07-14")).toBe("");
    expect(isoToTimeValue("")).toBe("");
  });

  it("formatTimeTyping: inserts a colon after two digits while typing", () => {
    expect(formatTimeTyping("1")).toBe("1");
    expect(formatTimeTyping("14")).toBe("14");
    expect(formatTimeTyping("142")).toBe("14:2");
    expect(formatTimeTyping("1423")).toBe("14:23");
  });
  it("formatTimeTyping: three digits whose first two are out of hour range read as h:mm", () => {
    expect(formatTimeTyping("900")).toBe("9:00");
    expect(formatTimeTyping("905")).toBe("9:05");
    expect(formatTimeTyping("120")).toBe("12:0");
    expect(formatTimeTyping("1200")).toBe("12:00");
  });
  it("formatTimeTyping: leaves an already-colon'd value alone", () => {
    expect(formatTimeTyping("14:23")).toBe("14:23");
    expect(formatTimeTyping("14:0")).toBe("14:0");
  });
  it("formatTimeTyping: strips stray non-digits from the digit path", () => {
    expect(formatTimeTyping("14p")).toBe("14");
  });

  it("normalizeTimeInput: completes partial input on blur", () => {
    expect(normalizeTimeInput("1423")).toBe("14:23");
    expect(normalizeTimeInput("14")).toBe("14:00");
    expect(normalizeTimeInput("9")).toBe("09:00");
    expect(normalizeTimeInput("900")).toBe("09:00");
    expect(normalizeTimeInput("905")).toBe("09:05");
    expect(normalizeTimeInput("14:2")).toBe("14:20");
    expect(normalizeTimeInput("14:")).toBe("14:00");
    expect(normalizeTimeInput("")).toBe("");
  });
  it("normalizeTimeInput: midnight is 00:00, never 12:00 AM", () => {
    expect(normalizeTimeInput("0")).toBe("00:00");
    expect(normalizeTimeInput("00")).toBe("00:00");
    expect(normalizeTimeInput("00:00")).toBe("00:00");
  });

  it("isValidTimeValue: 00:00–23:59 valid, out-of-range invalid", () => {
    expect(isValidTimeValue("00:00")).toBe(true);
    expect(isValidTimeValue("23:59")).toBe(true);
    expect(isValidTimeValue("24:00")).toBe(false);
    expect(isValidTimeValue("25:00")).toBe(false);
    expect(isValidTimeValue("14:60")).toBe(false);
    expect(isValidTimeValue("14:99")).toBe(false);
    expect(isValidTimeValue("")).toBe(true); // end time is optional
  });

  it("combineDateAndTime: date + 24h time → ISO datetime", () => {
    expect(combineDateAndTime("2026-07-14", "15:00")).toBe("2026-07-14T15:00:00");
    expect(combineDateAndTime("2026-07-14", "00:00")).toBe("2026-07-14T00:00:00");
    expect(combineDateAndTime("2026-07-14", "1423")).toBe("2026-07-14T14:23:00");
  });
  it("combineDateAndTime: empty date or empty/invalid time → empty", () => {
    expect(combineDateAndTime("", "15:00")).toBe("");
    expect(combineDateAndTime("2026-07-14", "")).toBe("");
    expect(combineDateAndTime("2026-07-14", "25:00")).toBe("");
  });
});

describe("withTimeFrom — restoring the clock time when leaving all-day mode", () => {
  it("puts the previous clock time back onto a date-only value", () => {
    expect(withTimeFrom("2026-07-28", "2026-07-28T09:00:00", "00:00:00")).toBe("2026-07-28T09:00:00");
  });
  it("keeps the new date when the user changed it while in all-day mode", () => {
    expect(withTimeFrom("2026-08-03", "2026-07-28T09:30:00", "00:00:00")).toBe("2026-08-03T09:30:00");
  });
  it("uses the fallback when the previous value carries no time", () => {
    expect(withTimeFrom("2026-07-28", "2026-07-28", "09:00:00")).toBe("2026-07-28T09:00:00");
  });
  it("pads a minute-precision previous value out to seconds", () => {
    expect(withTimeFrom("2026-07-28", "2026-07-28T09:00", "00:00:00")).toBe("2026-07-28T09:00:00");
  });
  it("tolerates a lowercase t separator in the previous value", () => {
    expect(withTimeFrom("2026-07-28", "2026-07-28t14:15:00", "00:00:00")).toBe("2026-07-28T14:15:00");
  });
  it("reads only the date part when given a full datetime", () => {
    expect(withTimeFrom("2026-07-28T00:00:00", "2026-07-28T09:00:00", "00:00:00")).toBe("2026-07-28T09:00:00");
  });
  it("returns empty when there is no date to work with", () => {
    expect(withTimeFrom("", "2026-07-28T09:00:00", "09:00:00")).toBe("");
  });
});

describe("initialStart (#52)", () => {
  it("all-day → date-only", () => {
    expect(initialStart("2026-07-14", true)).toBe("2026-07-14");
  });
  it("timed with a date-only prefill → injects a 09:00 default", () => {
    expect(initialStart("2026-07-14", false)).toBe("2026-07-14T09:00:00");
  });
  it("timed with a datetime prefill → keeps the time", () => {
    expect(initialStart("2026-07-14T15:30:00", false)).toBe("2026-07-14T15:30:00");
  });
  it("empty prefill → empty", () => {
    expect(initialStart("", false)).toBe("");
  });
});

describe("validateEventForm — timed end", () => {
  it("flags a timed event whose end is not after start", () => {
    const r = validateEventForm({ title: "x", start: "2026-07-19T14:00:00", end: "2026-07-19T13:00:00", allDay: false });
    expect(r.valid).toBe(false);
  });
  it("accepts a timed event whose end is after start", () => {
    const r = validateEventForm({ title: "x", start: "2026-07-19T14:00:00", end: "2026-07-19T15:00:00", allDay: false });
    expect(r.valid).toBe(true);
  });
  it("timed event with empty end is valid", () => {
    const r = validateEventForm({ title: "x", start: "2026-07-19T14:00:00", end: "", allDay: false });
    expect(r.valid).toBe(true);
  });
  it("9:00 → 12:00 (morning meeting) is valid — noon is 12:00, not 00:00", () => {
    const r = validateEventForm({ title: "x", start: "2026-07-19T09:00:00", end: "2026-07-19T12:00:00", allDay: false });
    expect(r.valid).toBe(true);
    expect(r.errors).toEqual([]);
  });
});

describe("shiftEndWithStart", () => {
  it("timed: preserves duration when start moves", () => {
    expect(shiftEndWithStart("2026-07-19T09:00:00", "2026-07-19T10:00:00", "2026-07-19T14:00:00")).toBe("2026-07-19T15:00:00");
  });
  it("timed: preserves a cross-midnight duration", () => {
    expect(shiftEndWithStart("2026-07-19T23:00:00", "2026-07-20T01:00:00", "2026-07-25T23:00:00")).toBe("2026-07-26T01:00:00");
  });
  it("all-day (date-only): preserves day span and stays date-only", () => {
    expect(shiftEndWithStart("2026-07-19", "2026-07-21", "2026-07-25")).toBe("2026-07-27");
  });
  it("empty end → unchanged empty", () => {
    expect(shiftEndWithStart("2026-07-19T09:00:00", "", "2026-07-20T09:00:00")).toBe("");
  });
});

describe("defaultEndFor", () => {
  it("timed new event → start + 1h", () => {
    expect(defaultEndFor("2026-07-19T09:00:00", false)).toBe("2026-07-19T10:00:00");
  });
  it("all-day → empty", () => {
    expect(defaultEndFor("2026-07-19", true)).toBe("");
  });
  it("empty start → empty", () => {
    expect(defaultEndFor("", false)).toBe("");
  });
});

describe("RSVP_OPTIONS", () => {
  it("lists the 4 PARTSTAT values in order", () => {
    expect(RSVP_OPTIONS.map((o) => o.value)).toEqual(["NEEDS-ACTION", "ACCEPTED", "DECLINED", "TENTATIVE"]);
  });
});

describe("category helpers", () => {
  it("getPredefinedCategories returns language-aware values and labels", () => {
    setLanguage("zh");
    const zhCats = getPredefinedCategories();
    expect(zhCats.map((c) => c.value)).toEqual(["工作", "个人", "学习", "会议", "旅行", "健康"]);
    expect(zhCats[0].label).toBe("工作");
    setLanguage("en");
    const enCats = getPredefinedCategories();
    expect(enCats.map((c) => c.value)).toEqual(["Work", "Personal", "Study", "Meeting", "Travel", "Health"]);
    expect(enCats[0].label).toBe("Work");
  });

  it("getDefaultCategory follows the current language", () => {
    setLanguage("zh");
    expect(getDefaultCategory()).toBe("工作");
    setLanguage("en");
    expect(getDefaultCategory()).toBe("Work");
  });
});

const baseFields = (over: Partial<RawFormFields> = {}): RawFormFields => ({
  title: "会", start: "2026-07-19T09:00:00", end: "", allDay: false,
  location: "", organizer: "", attendees: "", status: "", rsvp: "",
  category: "", description: "", ...over,
});

describe("buildEventFromFields — merged category + rsvp", () => {
  it("uses the single category field", () => {
    const ev = buildEventFromFields(baseFields({ category: "工作" }), null, () => "uid1");
    expect(ev.category).toBe("工作");
  });
  it("empty category → undefined", () => {
    const ev = buildEventFromFields(baseFields({ category: "  " }), null, () => "uid1");
    expect(ev.category).toBeUndefined();
  });
  it("stores the raw RSVP enum value", () => {
    const ev = buildEventFromFields(baseFields({ rsvp: "ACCEPTED" }), null, () => "uid1");
    expect(ev.rsvp).toBe("ACCEPTED");
  });
});

describe("buildEventFromFields — description", () => {
  it("carries description, trimmed", () => {
    const ev = buildEventFromFields(baseFields({ description: "  备注内容\n第二行  " }), null, () => "uid1");
    expect(ev.description).toBe("备注内容\n第二行");
  });
  it("empty/blank description → undefined", () => {
    expect(buildEventFromFields(baseFields({ description: "   " }), null, () => "uid1").description).toBeUndefined();
    expect(buildEventFromFields(baseFields({}), null, () => "uid1").description).toBeUndefined();
  });
  it("editing an event whose fields keep a description does not lose it", () => {
    const existing = buildEventFromFields(baseFields({ description: "旧备注" }), null, () => "uid1");
    const saved = buildEventFromFields(baseFields({ description: existing.description! }), existing, () => "uid2");
    expect(saved.description).toBe("旧备注");
  });
});

describe("shouldSaveOnEnter", () => {
  it("saves on Enter when not composing, not in a textarea, and save is enabled", () => {
    expect(shouldSaveOnEnter("Enter", false, false, false)).toBe(true);
  });
  it("does not save on a non-Enter key", () => {
    expect(shouldSaveOnEnter("a", false, false, false)).toBe(false);
  });
  it("does not save while IME-composing", () => {
    expect(shouldSaveOnEnter("Enter", true, false, false)).toBe(false);
  });
  it("does not save inside the description textarea (Enter = newline there)", () => {
    expect(shouldSaveOnEnter("Enter", false, true, false)).toBe(false);
  });
  it("does not save while the save button is disabled", () => {
    expect(shouldSaveOnEnter("Enter", false, false, true)).toBe(false);
  });
});

const WORK = { url: "https://h/work/", category: "工作", color: "#112233" };
const HEALTH = { url: "https://h/health/", category: "Health" };
const synced = (o: Partial<AgendaEvent> = {}): AgendaEvent => ({ uid: "u", title: "t", start: "2026-12-01T09:00:00", origin: "synced", href: "https://h/work/a.ics", ...o });

describe("categoryChips", () => {
  it("merges a preset into the calendar chip ignoring case and spaces", () => {
    const chips = categoryChips(["工作 ", "个人"], [WORK, HEALTH], undefined);
    expect(chips.map((c) => [c.value, c.calendarUrl, c.disabled])).toEqual([
      ["工作", WORK.url, false], ["个人", undefined, false], ["Health", HEALTH.url, false],
    ]);
    expect(chips[0].color).toBe("#112233");
    expect(chips[2].color).toBe(categoryColorFor("Health"));
  });
  it("disables other calendars' chips for a locked event", () => {
    const chips = categoryChips(["个人"], [WORK, HEALTH], "https://h/work/a.ics");
    expect(chips.map((c) => c.disabled)).toEqual([false, false, true]);
  });
});

describe("initialCategory", () => {
  it("shows the display category for an existing event and the default for a new one", () => {
    expect(initialCategory(synced(), "个人", [WORK])).toBe("工作");
    expect(initialCategory(synced({ href: "https://h/home/a.ics" }), "个人", [WORK])).toBe("");
    expect(initialCategory(null, "个人", [WORK])).toBe("个人");
  });
});

describe("lockedHrefFor", () => {
  it("locks only synced events with participants when the policy forbids moving them", () => {
    const ev = synced({ attendees: ["a@x"] });
    expect(lockedHrefFor(ev, { attendeeMoveAllowed: false })).toBe(ev.href);
    expect(lockedHrefFor(ev, { attendeeMoveAllowed: true })).toBeUndefined();
    expect(lockedHrefFor(synced(), { attendeeMoveAllowed: false })).toBeUndefined();
    expect(lockedHrefFor(synced({ attendees: ["a@x"], href: undefined }), { attendeeMoveAllowed: false })).toBeUndefined();
    expect(lockedHrefFor(null, { attendeeMoveAllowed: false })).toBeUndefined();
  });
});

describe("uncheckedHrefFor", () => {
  const checked = [WORK.url, HEALTH.url];
  it("returns the href of a synced event whose calendar is not checked", () => {
    expect(uncheckedHrefFor(synced({ href: "https://h/old/a.ics" }), checked)).toBe("https://h/old/a.ics");
    expect(uncheckedHrefFor(synced(), checked)).toBeUndefined();
    expect(uncheckedHrefFor(synced({ href: undefined }), checked)).toBeUndefined();
    expect(uncheckedHrefFor(null, checked)).toBeUndefined();
  });
  it("locks every calendar chip, and a typed calendar category stays plain text", () => {
    const href = uncheckedHrefFor(synced({ href: "https://h/old/a.ics" }), checked);
    expect(categoryChips(["个人"], [WORK, HEALTH], href).map((c) => c.disabled)).toEqual([false, true, true]);
    const ev = { category: undefined, targetCalendar: undefined, href: "https://h/old/a.ics" };
    expect(resolveCategoryField("Health", "", ev, [WORK, HEALTH], href, true)).toEqual({ category: "Health", targetCalendar: undefined });
  });
});

describe("resolveCategoryField", () => {
  const inWork = { category: undefined, targetCalendar: undefined, href: "https://h/work/a.ics" };
  it("keeps an untouched category exactly as stored", () => {
    expect(resolveCategoryField("工作", "工作", inWork, [WORK], undefined)).toEqual({ category: undefined, targetCalendar: undefined });
    const ownInHome = { category: "工作", targetCalendar: undefined, href: "https://h/home/a.ics" };
    expect(resolveCategoryField(" 工作", "工作", ownInHome, [WORK], undefined)).toEqual({ category: "工作", targetCalendar: undefined });
  });
  it("turns a picked calendar category into target_calendar and drops the own category", () => {
    expect(resolveCategoryField("health", "家庭", { ...inWork, category: "家庭" }, [WORK, HEALTH], undefined))
      .toEqual({ category: undefined, targetCalendar: HEALTH.url });
  });
  it("clears target_calendar when the picked calendar is the one the event is in", () => {
    expect(resolveCategoryField("工作", "Health", { ...inWork, targetCalendar: HEALTH.url }, [WORK, HEALTH], undefined))
      .toEqual({ category: undefined, targetCalendar: undefined });
  });
  it("writes any other category as the event's own and clears target_calendar", () => {
    expect(resolveCategoryField("学习", "Health", { ...inWork, targetCalendar: HEALTH.url }, [WORK, HEALTH], undefined))
      .toEqual({ category: "学习", targetCalendar: undefined });
  });
  it("sends a new event to the picked calendar", () => {
    expect(resolveCategoryField("工作", "工作", null, [WORK], undefined)).toEqual({ category: undefined, targetCalendar: WORK.url });
  });
  it("never targets another calendar for a locked event", () => {
    expect(resolveCategoryField("Health", "工作", inWork, [WORK, HEALTH], inWork.href)).toEqual({ category: "Health", targetCalendar: undefined });
  });
  it("treats clicking the already-selected chip as a choice when touched", () => {
    const ownInHome = { category: "工作", targetCalendar: undefined, href: "https://h/home/a.ics" };
    expect(resolveCategoryField("工作", "工作", ownInHome, [WORK], undefined, true)).toEqual({ category: undefined, targetCalendar: WORK.url });
    expect(resolveCategoryField("工作", "工作", ownInHome, [WORK], undefined)).toEqual({ category: "工作", targetCalendar: undefined });
  });
  it("does not move a locked event even when touched", () => {
    const lockedHome = { category: "工作", targetCalendar: undefined, href: "https://h/home/a.ics" };
    expect(resolveCategoryField("Health", "工作", lockedHome, [WORK, HEALTH], lockedHome.href, true))
      .toEqual({ category: "Health", targetCalendar: undefined });
  });
  it("behaves as 1.4.0 without mapped calendars", () => {
    expect(resolveCategoryField("工作", "个人", null, [], undefined)).toEqual({ category: "工作", targetCalendar: undefined });
    expect(resolveCategoryField(" ", "个人", null, [], undefined)).toEqual({ category: undefined, targetCalendar: undefined });
  });
});

describe("buildEventFromFields with a category outcome", () => {
  it("takes category and target_calendar from the outcome", () => {
    const ev = buildEventFromFields({ ...baseFields(), category: "Health" }, synced({ category: "家庭" }), () => "new", { category: undefined, targetCalendar: HEALTH.url });
    expect(ev.category).toBeUndefined();
    expect(ev.targetCalendar).toBe(HEALTH.url);
  });
});
