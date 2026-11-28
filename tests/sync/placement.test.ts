import { describe, it, expect } from "vitest";
import { createCalendarFor } from "../../src/sync/placement";

const HOME = "https://h/home/";
const WORK = "https://h/work/";
const HEALTH = "https://h/health/";
const target = {
  calendars: [{ url: HOME, name: "", category: "" }, { url: WORK, name: "", category: "工作" }, { url: HEALTH, name: "", category: "Health" }],
  defaultUrl: HOME,
};
const all = new Set([HOME, WORK, HEALTH]);

describe("createCalendarFor", () => {
  it("uses target_calendar first", () => {
    expect(createCalendarFor({ targetCalendar: HEALTH, category: "工作" }, target, all)).toBe(HEALTH);
  });
  it("then the calendar mapped to the event's own category, any case", () => {
    expect(createCalendarFor({ category: " 工作" }, target, all)).toBe(WORK);
  });
  it("then the default calendar", () => {
    expect(createCalendarFor({ category: "学习" }, target, all)).toBe(HOME);
    expect(createCalendarFor({}, target, all)).toBe(HOME);
  });
  it("skips an unchecked or junk target_calendar", () => {
    expect(createCalendarFor({ targetCalendar: "https://h/old/" }, target, all)).toBe(HOME);
    expect(createCalendarFor({ targetCalendar: "junk", category: "Health" }, target, all)).toBe(HEALTH);
  });
  it("skips a calendar that was not fetched this round", () => {
    expect(createCalendarFor({ targetCalendar: HEALTH, category: "工作" }, target, new Set([HOME]))).toBe(HOME);
  });
});
