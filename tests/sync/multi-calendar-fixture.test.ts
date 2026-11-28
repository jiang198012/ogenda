// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createCalDavFixture, fixtureIcs } from "../fixtures/caldav-fixture";

vi.mock("obsidian", () => ({
  requestUrl: async (opts: { url: string; method?: string; headers?: Record<string, string>; body?: string }) => {
    const response = await fetch(opts.url, { method: opts.method ?? "GET", headers: opts.headers, body: opts.body });
    return { status: response.status, text: await response.text(), headers: Object.fromEntries(response.headers.entries()) };
  },
}));

import { CalDavConnector } from "../../src/connectors/caldav/caldav-connector";
import { CalDavWriter } from "../../src/connectors/caldav/caldav-writer";
import { InMemoryFileStore } from "../../src/store/file-store";
import { MonthlyStore } from "../../src/store/monthly-store";
import { CalDavSource, syncBidirectional } from "../../src/sync/bidirectional";
import { setLanguage } from "../../src/i18n";

describe("multi-collection CalDAV fixture end to end", () => {
  const fixture = createCalDavFixture();

  beforeEach(async () => {
    setLanguage("zh");
    fixture.reset();
    await fixture.start();
  });
  afterEach(async () => {
    await fixture.close();
  });

  function setup() {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const writer = new CalDavWriter({ user: "fixture", pass: "not-a-secret" });
    const source: CalDavSource = {
      fetch: (calendarUrl) => new CalDavConnector({ user: "fixture", pass: "not-a-secret", calendarUrl, label: "fixture" }).fetch(),
      putEvent: (url, ics, ifMatch) => writer.putEvent(url, ics, ifMatch),
      deleteEvent: (url, ifMatch) => writer.deleteEvent(url, ifMatch),
      moveEvent: (url, destination, ifMatch) => writer.moveEvent(url, destination, ifMatch),
    };
    const target = {
      calendars: [
        { url: fixture.calendarUrl, name: "个人" },
        { url: fixture.workCalendarUrl, name: "工作" },
      ],
      defaultUrl: fixture.calendarUrl,
    };
    const msgs: string[] = [];
    const run = () => syncBidirectional(source, target, store, (m) => msgs.push(m));
    return { fs, store, run, msgs };
  }

  const FILE = "Agenda/2026-09.md";
  const newBlock = "\n## 新事\n- uid:: n@x\n- title:: 新事\n- start:: 2026-09-25T10:00:00\n";

  it("two-way syncs the home and work collections through the real connector and writer", async () => {
    fixture.events.set("/work/w.ics", { path: "/work/w.ics", uid: "w@ogenda", title: "工作", ics: fixtureIcs("w@ogenda", "工作"), etag: '"w1"' });
    const { fs, store, run } = setup();

    await run();
    const uids = (await store.readEvents()).events.map((e) => e.uid).sort();
    expect(uids).toEqual(["fixture-1@ogenda", "w@ogenda"]);

    await fs.write(FILE, (await fs.read(FILE))!.replace(/工作/g, "改过"));
    await run();
    expect(fixture.events.get("/work/w.ics")!.title).toBe("改过");

    await fs.write(FILE, (await fs.read(FILE))! + newBlock);
    await run();
    const created = [...fixture.events.keys()].filter((p) => p.startsWith("/home/") && p !== "/home/fixture.ics");
    expect(created).toHaveLength(1);
  });

  it("a 503 on one collection leaves its events untouched and defers creates", async () => {
    fixture.events.set("/work/w.ics", { path: "/work/w.ics", uid: "w@ogenda", title: "工作", ics: fixtureIcs("w@ogenda", "工作"), etag: '"w1"' });
    const { fs, run } = setup();
    await run();

    fixture.reportStatus.set("/work/", 503);
    await fs.write(FILE, (await fs.read(FILE))! + newBlock);
    fixture.requests.length = 0;
    await run();

    expect(fixture.requests.filter((r) => r.method === "PUT")).toHaveLength(0);
    expect(await fs.read(FILE)).not.toContain("server_deleted");
    expect(fixture.events.has("/work/w.ics")).toBe(true);
  });

  it("moves an event to another collection with MOVE", async () => {
    const { fs, run } = setup();
    await run();
    const before = /- etag:: (.+)/.exec((await fs.read(FILE))!)![1];
    await fs.write(FILE, (await fs.read(FILE))!.replace("- uid:: fixture-1@ogenda", `- uid:: fixture-1@ogenda\n- target_calendar:: ${fixture.workCalendarUrl}`));
    fixture.requests.length = 0;
    await run();

    expect(fixture.events.has("/work/fixture.ics")).toBe(true);
    expect(fixture.events.has("/home/fixture.ics")).toBe(false);
    const note = (await fs.read(FILE))!;
    expect(note).toMatch(/- href:: .*\/work\/fixture\.ics/);
    expect(note).not.toContain("target_calendar::");
    const move = fixture.requests.find((r) => r.method === "MOVE")!;
    expect(move.headers["destination"]).toBe(`${fixture.workCalendarUrl}fixture.ics`);
    expect(move.headers["overwrite"]).toBe("F");
    const after = /- etag:: (.+)/.exec(note)![1];
    expect(after).toBe(fixture.events.get("/work/fixture.ics")!.etag);
    expect(after).not.toBe(before);
    const methods = fixture.requests.map((r) => `${r.method} ${r.path}`);
    expect(methods.indexOf("GET /work/fixture.ics")).toBeGreaterThan(methods.indexOf("MOVE /home/fixture.ics"));
  });
});
