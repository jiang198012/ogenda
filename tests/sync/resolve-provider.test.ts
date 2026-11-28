import { describe, it, expect } from "vitest";
import { resolveSyncProvider } from "../../src/sync/resolve-provider";

const base = {
  syncProvider: "none" as const,
  icloudUser: "", icloudAppPassword: "", icloudCalUrl: "",
  icloudCalendars: [] as { url: string; name: string }[], icloudDefaultCalendarUrl: "",
  caldavUrl: "", caldavUser: "", caldavPass: "", icsUrl: "",
};

describe("resolveSyncProvider", () => {
  it("none", () => {
    expect(resolveSyncProvider({ ...base })).toEqual({ provider: "none" });
  });
  it("icloud complete -> creds", () => {
    expect(
      resolveSyncProvider({ ...base, syncProvider: "icloud", icloudUser: "u", icloudAppPassword: "p", icloudCalendars: [{ url: "https://c", name: "" }], icloudDefaultCalendarUrl: "https://c" }),
    ).toEqual({ provider: "icloud", user: "u", pass: "p", calendars: [{ url: "https://c", name: "" }], defaultUrl: "https://c" });
  });
  it("icloud missing url -> incomplete", () => {
    expect(resolveSyncProvider({ ...base, syncProvider: "icloud", icloudUser: "u", icloudAppPassword: "p" })).toEqual({
      provider: "incomplete",
      which: "icloud",
    });
  });
  it("icloud with no checked calendars -> incomplete", () => {
    expect(
      resolveSyncProvider({ ...base, syncProvider: "icloud", icloudUser: "u", icloudAppPassword: "p", icloudCalUrl: "https://c", icloudCalendars: [] }),
    ).toEqual({ provider: "incomplete", which: "icloud" });
  });
  it("caldav complete -> creds", () => {
    expect(
      resolveSyncProvider({ ...base, syncProvider: "caldav", caldavUrl: "https://c", caldavUser: "u", caldavPass: "p" }),
    ).toEqual({ provider: "caldav", user: "u", pass: "p", calendars: [{ url: "https://c", name: "", category: "" }], defaultUrl: "https://c" });
  });
  it("caldav missing pass -> incomplete", () => {
    expect(resolveSyncProvider({ ...base, syncProvider: "caldav", caldavUrl: "https://c", caldavUser: "u" })).toEqual({
      provider: "incomplete",
      which: "caldav",
    });
  });
  it("ics complete -> url", () => {
    expect(resolveSyncProvider({ ...base, syncProvider: "ics", icsUrl: "https://x.ics" })).toEqual({
      provider: "ics",
      url: "https://x.ics",
    });
  });
  it("ics missing url -> incomplete", () => {
    expect(resolveSyncProvider({ ...base, syncProvider: "ics" })).toEqual({ provider: "incomplete", which: "ics" });
  });
  it("icloud calendars are a snapshot, unaffected by settings edits during a sync", () => {
    const icloudCalendars = [{ url: "https://c", name: "家" }];
    const r = resolveSyncProvider({ ...base, syncProvider: "icloud", icloudUser: "u", icloudAppPassword: "p", icloudCalendars, icloudDefaultCalendarUrl: "https://c" });
    icloudCalendars.push({ url: "https://d", name: "工作" });
    icloudCalendars[0].name = "改名";
    expect(r).toMatchObject({ calendars: [{ url: "https://c", name: "家" }] });
  });
});
