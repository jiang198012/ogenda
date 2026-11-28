import { describe, it, expect } from "vitest";
import { displayCategory } from "../../src/agenda-panel/display-category";

const cals = [
  { url: "https://h/work/", category: "Work", color: "#112233" },
  { url: "https://h/health/", category: "Health" },
];

describe("displayCategory", () => {
  it("prefers the event's own category", () => {
    expect(displayCategory({ category: "家庭", href: "https://h/work/a.ics" }, cals)).toBe("家庭");
  });
  it("treats a blank own category as none", () => {
    expect(displayCategory({ category: "  ", href: "https://h/work/a.ics" }, cals)).toBe("Work");
  });
  it("uses target_calendar before the href's calendar", () => {
    expect(displayCategory({ targetCalendar: "https://h/health/", href: "https://h/work/a.ics" }, cals)).toBe("Health");
  });
  it("falls back to the href's calendar, whatever the encoding", () => {
    expect(displayCategory({ href: "https://H/work/a%40x.ics" }, cals)).toBe("Work");
  });
  it("ignores a target_calendar that is not a mapped calendar", () => {
    expect(displayCategory({ targetCalendar: "https://h/old/", href: "https://h/work/a.ics" }, cals)).toBe("Work");
    expect(displayCategory({ targetCalendar: "junk", href: "https://h/work/a.ics" }, cals)).toBe("Work");
  });
  it("returns undefined without an own category or a mapped calendar", () => {
    expect(displayCategory({ href: "https://h/home/a.ics" }, cals)).toBeUndefined();
    expect(displayCategory({}, cals)).toBeUndefined();
  });
});
