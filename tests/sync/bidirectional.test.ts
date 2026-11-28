import { describe, it, expect, beforeEach } from "vitest";
import { AgendaEvent, hashEvent } from "../../src/core/event";
import { InMemoryFileStore } from "../../src/store/file-store";
import { MonthlyStore } from "../../src/store/monthly-store";
import { CalDavSource, singleCalendarTarget, syncBidirectional } from "../../src/sync/bidirectional";
import { setLanguage } from "../../src/i18n";
import { CalDavHttpError } from "../../src/connectors/caldav/caldav-connector";

const CAL_URL = singleCalendarTarget("https://cal.example/home");

beforeEach(() => setLanguage("zh"));

const mkSynced = (o: Partial<AgendaEvent> = {}): AgendaEvent => {
  const ev: AgendaEvent = {
    uid: "a@x",
    title: "会议",
    start: "2026-07-14T15:00:00",
    origin: "synced",
    source: "caldav/icloud",
    protocol: "caldav",
    href: "https://cal.example/home/a-x.ics",
    etag: '"e1"',
    ...o,
  };
  return { ...ev, baseHash: hashEvent(ev) };
};

interface PutCall {
  url: string;
  ics: string;
  ifMatch?: string;
}

interface MoveCall {
  url: string;
  destination: string;
  ifMatch: string;
}

interface DeleteCall {
  url: string;
  ifMatch: string;
}

function fakeSource(
  server: AgendaEvent[],
  putStatus: { status: number; etag?: string },
  calls: PutCall[],
  deleteStatus: { status: number } = { status: 204 },
  deleteCalls: DeleteCall[] = [],
): CalDavSource {
  return {
    fetch: async () => server,
    putEvent: async (url, ics, ifMatch) => {
      calls.push({ url, ics, ifMatch });
      return putStatus;
    },
    deleteEvent: async (url, ifMatch) => {
      deleteCalls.push({ url, ifMatch });
      return deleteStatus;
    },
    moveEvent: async () => ({ status: 201 }),
  };
}

const TRACKED_A_X = { href: "https://cal.example/home/a-x.ics", etag: '"e1"' };

describe("syncBidirectional", () => {
  it("pushes a local edit to the server (PUT If-Match) and updates the local etag/base_hash", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await store.sync([mkSynced()]);
    const p = "Agenda/2026-07.md";
    await fs.write(p, (await fs.read(p))!.replace(/会议/g, "改过的会议"));

    const calls: PutCall[] = [];
    const source = fakeSource([mkSynced()], { status: 204, etag: '"e2"' }, calls);
    const msgs: string[] = [];

    const summary = await syncBidirectional(source, CAL_URL, store, (m) => msgs.push(m));

    expect(summary.pushed).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://cal.example/home/a-x.ics");
    expect(calls[0].ifMatch).toBe('"e1"');
    expect(calls[0].ics).toContain("改过的会议");

    const text = (await fs.read(p))!;
    expect(text).toContain("改过的会议");
    expect(text).toContain('etag:: "e2"');

    // backward compatibility: no SyncState was ever written for this store, so D3 deletion
    // propagation must be a no-op alongside the D2 push behavior asserted above.
    expect(summary.deleted).toBe(0);
    expect(summary.markedServerDeleted).toBe(0);
  });

  it("creates a hand-written local block (no href) on the server and records the new href/etag", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const p = "Agenda/2026-07.md";
    await fs.write(
      p,
      "# 2026-07\n\n## 15:00 新会议\n- uid:: new1\n- title:: 新会议\n- start:: 2026-07-15T15:00:00\n",
    );

    const calls: PutCall[] = [];
    const source = fakeSource([], { status: 201, etag: '"c1"' }, calls);
    const msgs: string[] = [];

    const summary = await syncBidirectional(source, CAL_URL, store, (m) => msgs.push(m));

    expect(summary.created).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://cal.example/home/new1.ics");
    expect(calls[0].ifMatch).toBeUndefined();
    expect(calls[0].ics).toContain("新会议");

    const text = (await fs.read(p))!;
    expect(text).toContain("href:: https://cal.example/home/new1.ics");
    expect(text).toContain('etag:: "c1"');
    expect(text).toMatch(/base_hash:: \w+/);
  });

  it("pulls a server-side edit into the local file when local was not edited (no PUT)", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await store.sync([mkSynced()]);
    const p = "Agenda/2026-07.md";

    const serverNew = mkSynced({ title: "服务器改的标题", etag: '"e2"' });
    const calls: PutCall[] = [];
    const source = fakeSource([serverNew], { status: 204, etag: '"unused"' }, calls);
    const msgs: string[] = [];

    const summary = await syncBidirectional(source, CAL_URL, store, (m) => msgs.push(m));

    expect(summary.pulled).toBe(1);
    expect(calls).toHaveLength(0);
    const text = (await fs.read(p))!;
    expect(text).toContain("服务器改的标题");
    expect(text).toContain('etag:: "e2"');
  });

  it("resolves a conflict (both sides changed) as server-wins, without attempting a PUT", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await store.sync([mkSynced()]);
    const p = "Agenda/2026-07.md";
    await fs.write(p, (await fs.read(p))!.replace(/会议/g, "本地改的会议"));

    const serverNew = mkSynced({ title: "服务器改的标题", etag: '"e2"' });
    const calls: PutCall[] = [];
    const source = fakeSource([serverNew], { status: 204, etag: '"unused"' }, calls);
    const msgs: string[] = [];

    const summary = await syncBidirectional(source, CAL_URL, store, (m) => msgs.push(m));

    expect(summary.conflicts).toBe(1);
    expect(calls).toHaveLength(0);
    const text = (await fs.read(p))!;
    expect(text).toContain("服务器改的标题");
    expect(text).not.toContain("本地改的会议");
    expect(msgs.some((m) => m.includes("冲突"))).toBe(true);
  });

  it("skips a local push on 412 (server-wins) without touching the local etag/base_hash", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await store.sync([mkSynced()]);
    const p = "Agenda/2026-07.md";
    await fs.write(p, (await fs.read(p))!.replace(/会议/g, "改过的会议"));
    const before = await fs.read(p);

    const calls: PutCall[] = [];
    const source = fakeSource([mkSynced()], { status: 412 }, calls);
    const msgs: string[] = [];

    const summary = await syncBidirectional(source, CAL_URL, store, (m) => msgs.push(m));

    expect(summary.pushed).toBe(0);
    expect(calls).toHaveLength(1);
    expect(await fs.read(p)).toBe(before);
    expect(msgs.some((m) => m.includes("跳过"))).toBe(true);
  });

  it("deletes the server copy when the local block was removed, and drops the local block/tracked state", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await store.sync([mkSynced()]);
    await store.writeSyncState({ tracked: { "a@x": TRACKED_A_X } });
    const p = "Agenda/2026-07.md";
    // simulate the user deleting the whole block in Obsidian, leaving just the month heading
    const original = (await fs.read(p))!;
    await fs.write(p, original.replace(/\n\n## [\s\S]*/, "\n"));

    const calls: PutCall[] = [];
    const deleteCalls: DeleteCall[] = [];
    const source = fakeSource([mkSynced()], { status: 204, etag: '"e2"' }, calls, { status: 204 }, deleteCalls);
    const msgs: string[] = [];

    const summary = await syncBidirectional(source, CAL_URL, store, (m) => msgs.push(m));

    expect(summary.deleted).toBe(1);
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0].url).toBe("https://cal.example/home/a-x.ics");
    expect(deleteCalls[0].ifMatch).toBe('"e1"');
    expect(await fs.read(p)).not.toContain("uid:: a@x");
  });

  it("marks a server-deleted event without deleting it locally or losing prose", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await store.sync([mkSynced()]);
    await store.writeSyncState({ tracked: { "a@x": TRACKED_A_X } });
    const p = "Agenda/2026-07.md";
    await fs.write(p, (await fs.read(p))!.replace(/\n$/, "") + "\n\n我的会前笔记\n");

    const calls: PutCall[] = [];
    const deleteCalls: DeleteCall[] = [];
    // server no longer has the event
    const source = fakeSource([], { status: 204, etag: '"e2"' }, calls, { status: 204 }, deleteCalls);
    const msgs: string[] = [];

    const summary = await syncBidirectional(source, CAL_URL, store, (m) => msgs.push(m));

    expect(summary.markedServerDeleted).toBe(1);
    expect(deleteCalls).toHaveLength(0);
    const text = (await fs.read(p))!;
    expect(text).toContain("uid:: a@x");
    expect(text).toContain("server_deleted:: true");
    expect(text).toContain("我的会前笔记");
  });

  it("seeds tracked state for an already-synced, unchanged event on its first D3 sync (no prior SyncState)", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await store.sync([mkSynced()]);
    // no SyncState has ever been written for this store — mirrors a vault that was
    // already synced under pre-D3 code, running its first sync after upgrading.

    const calls: PutCall[] = [];
    const source = fakeSource([mkSynced()], { status: 204, etag: '"unused"' }, calls);
    const msgs: string[] = [];

    const summary = await syncBidirectional(source, CAL_URL, store, (m) => msgs.push(m));

    // a true no-op round: nothing pushed, pulled, created, or conflicted
    expect(summary.pushed).toBe(0);
    expect(summary.pulled).toBe(0);
    expect(summary.created).toBe(0);
    expect(summary.conflicts).toBe(0);
    expect(calls).toHaveLength(0);

    const state = await store.readSyncState();
    expect(state.tracked["a@x"]).toEqual(TRACKED_A_X);
  });

  it("skips a delete on 412 (server-wins) without deleting the confirmed-gone uid or touching the file", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await store.sync([mkSynced()]);
    await store.writeSyncState({ tracked: { "a@x": TRACKED_A_X } });
    const p = "Agenda/2026-07.md";
    const original = (await fs.read(p))!;
    await fs.write(p, original.replace(/\n\n## [\s\S]*/, "\n"));
    const before = await fs.read(p);

    const calls: PutCall[] = [];
    const deleteCalls: DeleteCall[] = [];
    const source = fakeSource([mkSynced()], { status: 204, etag: '"e2"' }, calls, { status: 412 }, deleteCalls);
    const msgs: string[] = [];

    const summary = await syncBidirectional(source, CAL_URL, store, (m) => msgs.push(m));

    expect(summary.deleted).toBe(0);
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0].ifMatch).toBe('"e1"');
    expect(await fs.read(p)).toBe(before);
    expect(msgs.some((m) => m.includes("跳过"))).toBe(true);
  });

  it("retries a delete on the next sync after a 412, and never resurrects the locally-deleted event", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await store.sync([mkSynced()]);
    await store.writeSyncState({ tracked: { "a@x": TRACKED_A_X } });
    const p = "Agenda/2026-07.md";
    await fs.write(p, (await fs.read(p))!.replace(/\n\n## [\s\S]*/, "\n"));

    // round 1: delete attempt gets 412 (server-wins skip-and-retry)
    const round1Deletes: DeleteCall[] = [];
    const round1 = fakeSource([mkSynced()], { status: 204 }, [], { status: 412 }, round1Deletes);
    await syncBidirectional(round1, CAL_URL, store, () => {});
    expect(round1Deletes).toHaveLength(1);

    // round 2: server still has it (delete never actually happened); the sync must retry
    // the delete, not treat the still-untracked-locally uid as a brand-new server event.
    const round2Deletes: DeleteCall[] = [];
    const round2 = fakeSource([mkSynced()], { status: 204 }, [], { status: 204 }, round2Deletes);
    const summary2 = await syncBidirectional(round2, CAL_URL, store, () => {});

    expect(round2Deletes).toHaveLength(1);
    expect(summary2.deleted).toBe(1);
    expect(summary2.pulled).toBe(0);
    expect(await fs.read(p)).not.toContain("uid:: a@x");
  });

  it("isolates a throwing PUT and still persists the round's other successes", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const p = "Agenda/2026-07.md";
    await fs.write(
      p,
      "# 2026-07\n\n## 甲\n- uid:: ok1\n- title:: 甲\n- start:: 2026-07-15T10:00:00\n\n## 炸\n- uid:: boom\n- title:: 炸\n- start:: 2026-07-15T11:00:00\n\n## 乙\n- uid:: ok2\n- title:: 乙\n- start:: 2026-07-15T12:00:00\n",
    );

    // old behavior: the throw aborted the whole round and ok1's href was never written.
    const source: CalDavSource = {
      fetch: async () => [],
      putEvent: async (url) => {
        if (url.includes("boom")) throw new Error("network down");
        return { status: 201, etag: '"c1"' };
      },
      deleteEvent: async () => ({ status: 204 }),
      moveEvent: async () => ({ status: 201 }),
    };
    const msgs: string[] = [];
    const summary = await syncBidirectional(source, CAL_URL, store, (m) => msgs.push(m), {
      sleep: async () => {},
      flushEvery: 1,
    });

    expect(summary.created).toBe(2);
    const text = (await fs.read(p))!;
    expect(text).toContain("href:: https://cal.example/home/ok1.ics");
    expect(text).toContain("href:: https://cal.example/home/ok2.ics");
    expect(text).not.toContain("href:: https://cal.example/home/boom.ics");
    expect(text).toContain("uid:: boom"); // untouched block — retried next round
    expect(msgs.some((m) => m.includes("network down"))).toBe(true);
  });

  it("caps creates per round and reports the backlog for later rounds", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const p = "Agenda/2026-07.md";
    const block = (i: number) =>
      `## 会${i}\n- uid:: cap${i}\n- title:: 会${i}\n- start:: 2026-07-15T1${i}:00:00\n`;
    await fs.write(p, "# 2026-07\n\n" + [0, 1, 2, 3, 4].map(block).join("\n"));

    const calls: PutCall[] = [];
    const source = fakeSource([], { status: 201, etag: '"c1"' }, calls);
    const msgs: string[] = [];
    const summary = await syncBidirectional(source, CAL_URL, store, (m) => msgs.push(m), {
      sleep: async () => {},
      maxCreatesPerRound: 2,
    });

    expect(summary.created).toBe(2);
    expect(summary.createBacklog).toBe(3);
    expect(calls).toHaveLength(2);
    expect(msgs.some((m) => m.includes("剩余 3"))).toBe(true);

    const text = (await fs.read(p))!;
    expect(text).toContain("href:: https://cal.example/home/cap0.ics");
    expect(text).toContain("href:: https://cal.example/home/cap1.ics");
    expect(text).not.toContain("href:: https://cal.example/home/cap2.ics");
  });

  it("retries a 503 create with backoff and records the success", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const p = "Agenda/2026-07.md";
    await fs.write(p, "# 2026-07\n\n## 会\n- uid:: r1\n- title:: 会\n- start:: 2026-07-15T10:00:00\n");

    let attempts = 0;
    const source: CalDavSource = {
      fetch: async () => [],
      putEvent: async () => (++attempts === 1 ? { status: 503 } : { status: 201, etag: '"c1"' }),
      deleteEvent: async () => ({ status: 204 }),
      moveEvent: async () => ({ status: 201 }),
    };
    const sleeps: number[] = [];
    const summary = await syncBidirectional(source, CAL_URL, store, () => {}, {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(summary.created).toBe(1);
    expect(attempts).toBe(2);
    expect(sleeps).toContain(2000); // first backoff delay
    expect((await fs.read(p))!).toContain("href:: https://cal.example/home/r1.ics");
  });

  it("paces server writes (sleep between requests, none before the first)", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const p = "Agenda/2026-07.md";
    const block = (i: number) => `## 会${i}\n- uid:: pace${i}\n- title:: 会${i}\n- start:: 2026-07-15T1${i}:00:00\n`;
    await fs.write(p, "# 2026-07\n\n" + [0, 1, 2].map(block).join("\n"));

    const calls: PutCall[] = [];
    const source = fakeSource([], { status: 201, etag: '"c1"' }, calls);
    const sleeps: number[] = [];
    await syncBidirectional(source, CAL_URL, store, () => {}, {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      paceMs: 250,
      retry503Delays: [],
    });

    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([250, 250]); // before writes 2 and 3 only
  });

  it("adopts server href/etag for a no-href block already on the server (no PUT, prose kept, no-op next round)", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const p = "Agenda/2026-07.md";
    await fs.write(
      p,
      "# 2026-07\n\n## 老会\n- uid:: old1\n- title:: 老会\n- start:: 2026-07-15T15:00:00\n- origin:: imported\n\n我手写的备注\n",
    );

    const s = mkSynced({
      uid: "old1",
      title: "老会",
      start: "2026-07-15T15:00:00",
      href: "https://cal.example/home/old1.ics",
      etag: '"srv1"',
    });
    const calls: PutCall[] = [];
    const source = fakeSource([s], { status: 201, etag: '"unused"' }, calls);
    const summary = await syncBidirectional(source, CAL_URL, store, () => {}, { sleep: async () => {} });

    expect(summary.adopted).toBe(1);
    expect(summary.created).toBe(0);
    expect(summary.pushed).toBe(0);
    expect(calls).toHaveLength(0); // adoption writes nothing to the server

    const text = (await fs.read(p))!;
    expect(text).toContain("href:: https://cal.example/home/old1.ics");
    expect(text).toContain('etag:: "srv1"');
    expect(text).toContain("origin:: synced");
    expect(text).toContain("我手写的备注"); // prose survives

    const state = await store.readSyncState();
    expect(state.tracked["old1"]).toEqual({ href: "https://cal.example/home/old1.ics", etag: '"srv1"' });

    // base_hash is the server event's hash and content matches → next round is a true no-op
    const calls2: PutCall[] = [];
    const summary2 = await syncBidirectional(
      fakeSource([s], { status: 201 }, calls2),
      CAL_URL,
      store,
      () => {},
      { sleep: async () => {} },
    );
    expect(summary2.pushed).toBe(0);
    expect(summary2.pulled).toBe(0);
    expect(summary2.adopted).toBe(0);
    expect(summary2.conflicts).toBe(0);
    expect(calls2).toHaveLength(0);
  });

  it("after adoption, a divergent local block pushes its content over the server's (local wins)", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const p = "Agenda/2026-07.md";
    // local block title differs from the server copy of the same uid
    await fs.write(
      p,
      "# 2026-07\n\n## 本地权威标题\n- uid:: old2\n- title:: 本地权威标题\n- start:: 2026-07-15T15:00:00\n",
    );

    const s = mkSynced({
      uid: "old2",
      title: "服务器旧标题",
      start: "2026-07-15T15:00:00",
      href: "https://cal.example/home/old2.ics",
      etag: '"srv1"',
    });

    // round 1: adopt only — no write to the server
    const round1Calls: PutCall[] = [];
    const r1 = await syncBidirectional(
      fakeSource([s], { status: 204, etag: '"srv2"' }, round1Calls),
      CAL_URL,
      store,
      () => {},
      { sleep: async () => {} },
    );
    expect(r1.adopted).toBe(1);
    expect(round1Calls).toHaveLength(0);

    // round 2: local content differs from the server-hash baseline → pushUpdate, local wins
    const round2Calls: PutCall[] = [];
    const r2 = await syncBidirectional(
      fakeSource([s], { status: 204, etag: '"srv2"' }, round2Calls),
      CAL_URL,
      store,
      () => {},
      { sleep: async () => {} },
    );
    expect(r2.pushed).toBe(1);
    expect(round2Calls).toHaveLength(1);
    expect(round2Calls[0].ics).toContain("本地权威标题");
    expect(round2Calls[0].ifMatch).toBe('"srv1"');
  });
});

describe("syncBidirectional across calendars", () => {
  const HOME = { url: "https://cal.example/home/", name: "家" };
  const WORK = { url: "https://cal.example/work/", name: "工作" };
  const TWO = { calendars: [HOME, WORK], defaultUrl: HOME.url };
  const multiSource = (
    byUrl: Record<string, AgendaEvent[] | Error>,
    calls: PutCall[] = [],
    moves: MoveCall[] = [],
    moveStatus: { status: number; etag?: string } | Error = { status: 201, etag: '"m1"' },
    putStatus: { status: number; etag?: string } = { status: 201, etag: '"n1"' },
  ): CalDavSource => ({
    fetch: async (url) => {
      const v = byUrl[url];
      if (v instanceof Error) throw v;
      return v ?? [];
    },
    putEvent: async (url, ics, ifMatch) => {
      calls.push({ url, ics, ifMatch });
      return putStatus;
    },
    deleteEvent: async () => ({ status: 204 }),
    moveEvent: async (url, destination, ifMatch) => {
      moves.push({ url, destination, ifMatch });
      if (moveStatus instanceof Error) throw moveStatus;
      return moveStatus;
    },
  });
  const homeEv = mkSynced({ uid: "h@x", title: "家里的事", href: `${HOME.url}h.ics` });
  const workEv = mkSynced({ uid: "w@x", title: "工作的事", href: `${WORK.url}w.ics` });
  const fast = { sleep: async () => {} };
  const p = "Agenda/2026-07.md";

  it("syncs two calendars and writes edits back to each event's own calendar", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const msgs: string[] = [];

    await syncBidirectional(multiSource({ [HOME.url]: [homeEv], [WORK.url]: [workEv] }), TWO, store, (m) => msgs.push(m), fast);
    const pulled = (await fs.read(p))!;
    expect(pulled).toContain("家里的事");
    expect(pulled).toContain("工作的事");

    await fs.write(p, pulled.replace(/工作的事/g, "改过的工作"));
    const calls: PutCall[] = [];
    await syncBidirectional(
      multiSource({ [HOME.url]: [homeEv], [WORK.url]: [workEv] }, calls),
      TWO,
      store,
      (m) => msgs.push(m),
      fast,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${WORK.url}w.ics`);
    expect(calls[0].ics).toContain("改过的工作");
  });

  it("pushes a local edit when the server returns the same calendar's href with different encoding", async () => {
    // Ogenda 新建时写的是 encodeURIComponent 后的 href(%40),服务器 REPORT 可能回 @。
    // 同一日历内只是编码不同,不能算"换了日历",否则本地改动会在冲突处理中被服务器版本覆盖。
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const mine = mkSynced({ uid: "a@x", title: "原标题", href: `${HOME.url}a%40x.ics` });
    await syncBidirectional(multiSource({ [HOME.url]: [mine] }), TWO, store, () => {}, fast);
    await fs.write(p, (await fs.read(p))!.replace(/原标题/g, "本地改的"));

    const theirs = { ...mine, href: `${HOME.url}a@x.ics` };
    const calls: PutCall[] = [];
    const msgs: string[] = [];
    const summary = await syncBidirectional(multiSource({ [HOME.url]: [theirs] }, calls), TWO, store, (m) => msgs.push(m), fast);

    expect(summary.conflicts).toBe(0);
    expect(summary.pushed).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].ics).toContain("本地改的");
    expect((await fs.read(p))!).toContain("本地改的");
  });

  it("creates a new event in its mapped calendar and clears target_calendar", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await fs.write(
      p,
      "# 2026-07\n\n## 新事\n- uid:: m1\n- title:: 新事\n- start:: 2026-07-15T10:00:00\n- target_calendar:: https://cal.example/work/\n",
    );
    const calls: PutCall[] = [];
    const mapped = { calendars: [HOME, { ...WORK, category: "工作" }], defaultUrl: HOME.url };
    await syncBidirectional(multiSource({ [HOME.url]: [], [WORK.url]: [] }, calls), mapped, store, () => {}, fast);
    expect(calls).toHaveLength(1);
    expect(calls[0].url.startsWith(WORK.url)).toBe(true);
    const text = (await fs.read(p))!;
    expect(text).toContain("href::");
    expect(text).not.toContain("target_calendar::");
  });

  it("creates into the default calendar when nothing is mapped", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await fs.write(p, "# 2026-07\n\n## 新事\n- uid:: m2\n- title:: 新事\n- start:: 2026-07-15T10:00:00\n- category:: 工作\n");
    const calls: PutCall[] = [];
    await syncBidirectional(multiSource({ [HOME.url]: [], [WORK.url]: [] }, calls), TWO, store, () => {}, fast);
    expect(calls).toHaveLength(1);
    expect(calls[0].url.startsWith(HOME.url)).toBe(true);
  });

  it("defers creates while a calendar fails, then creates exactly once", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await fs.write(p, "# 2026-07\n\n## 新事\n- uid:: n@x\n- title:: 新事\n- start:: 2026-07-15T10:00:00\n");
    const msgs: string[] = [];

    // round 1: WORK fails → the create waits
    const calls1: PutCall[] = [];
    const r1 = await syncBidirectional(
      multiSource({ [HOME.url]: [], [WORK.url]: new Error("network down") }, calls1),
      TWO,
      store,
      (m) => msgs.push(m),
      fast,
    );
    expect(calls1.filter((c) => c.url.includes("n%40x"))).toHaveLength(0);
    expect(r1.createsDeferred).toBe(1);
    const text1 = (await fs.read(p))!;
    expect(text1).toContain("uid:: n@x");
    expect(text1).not.toContain("href::");

    // round 2: both calendars fine → created once, in the default calendar
    const calls2: PutCall[] = [];
    await syncBidirectional(multiSource({ [HOME.url]: [], [WORK.url]: [] }, calls2), TWO, store, (m) => msgs.push(m), fast);
    expect(calls2.filter((c) => c.url === `${HOME.url}n%40x.ics`)).toHaveLength(1);

    // round 3: the server now returns the new event → nothing more to write
    const created = mkSynced({ uid: "n@x", title: "新事", start: "2026-07-15T10:00:00", href: `${HOME.url}n%40x.ics`, etag: '"n1"' });
    const calls3: PutCall[] = [];
    await syncBidirectional(
      multiSource({ [HOME.url]: [created], [WORK.url]: [] }, calls3),
      TWO,
      store,
      (m) => msgs.push(m),
      fast,
    );
    expect(calls3).toHaveLength(0);
  });

  it("marks nothing and keeps the ledger when one calendar fails", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const msgs: string[] = [];
    await syncBidirectional(multiSource({ [HOME.url]: [homeEv], [WORK.url]: [workEv] }), TWO, store, (m) => msgs.push(m), fast);

    const summary = await syncBidirectional(
      multiSource({ [HOME.url]: [homeEv], [WORK.url]: new Error("network down") }),
      TWO,
      store,
      (m) => msgs.push(m),
      fast,
    );

    expect(summary.markedServerDeleted).toBe(0);
    expect((await fs.read(p))!).not.toContain("server_deleted");
    expect((await store.readSyncState()).tracked["w@x"]).toBeDefined();
  });

  it("does not mark an event of a fetched calendar while another calendar fails", async () => {
    // e.g. Apple moved h@x from HOME into WORK, and WORK fails this round
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await syncBidirectional(multiSource({ [HOME.url]: [homeEv], [WORK.url]: [] }), TWO, store, () => {}, fast);

    const summary = await syncBidirectional(
      multiSource({ [HOME.url]: [], [WORK.url]: new Error("network down") }),
      TWO,
      store,
      () => {},
      fast,
    );

    expect(summary.markedServerDeleted).toBe(0);
    expect((await fs.read(p))!).not.toContain("server_deleted");
    expect((await store.readSyncState()).tracked["h@x"]).toBeDefined();
  });

  it("does not block other calendars when one calendar is missing (404)", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await syncBidirectional(multiSource({ [HOME.url]: [homeEv], [WORK.url]: [workEv] }), TWO, store, () => {}, fast);
    await fs.write(
      "Agenda/2026-08.md",
      "# 2026-08\n\n## 新块\n- uid:: n2@x\n- title:: 新块\n- start:: 2026-08-01T10:00:00\n",
    );

    const calls: PutCall[] = [];
    const msgs: string[] = [];
    await syncBidirectional(
      multiSource({ [HOME.url]: [homeEv], [WORK.url]: new CalDavHttpError(404) }, calls),
      TWO,
      store,
      (m) => msgs.push(m),
      fast,
    );

    expect(calls.filter((c) => c.url === `${HOME.url}n2%40x.ics`)).toHaveLength(1);
    expect(msgs.some((m) => m.includes("工作") && m.includes("404"))).toBe(true);
    expect((await store.readSyncState()).tracked["w@x"]).toBeDefined();
  });

  it("updates the local href when the server moved an event to another checked calendar", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await syncBidirectional(multiSource({ [HOME.url]: [homeEv], [WORK.url]: [] }), TWO, store, () => {}, fast);

    const moved = mkSynced({ uid: "h@x", title: "家里的事", href: `${WORK.url}h.ics` });
    const calls: PutCall[] = [];
    const summary = await syncBidirectional(
      multiSource({ [HOME.url]: [], [WORK.url]: [moved] }, calls),
      TWO,
      store,
      () => {},
      fast,
    );

    expect(calls).toHaveLength(0);
    expect((await fs.read(p))!).toContain(`${WORK.url}h.ics`);
    expect(summary.markedServerDeleted).toBe(0);
  });

  it("throws the original error without touching files when every calendar fails", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await store.sync([homeEv]);
    await fs.write(p, (await fs.read(p))!.replace(/家里的事/g, "本地改过"));
    const before = new Map(fs.files);

    await expect(
      syncBidirectional(
        multiSource({ [HOME.url]: new Error("network down"), [WORK.url]: new Error("network down") }),
        TWO,
        store,
        () => {},
        fast,
      ),
    ).rejects.toThrow("network down");
    expect(fs.files).toEqual(before);
  });

  it("drops tracked entries of unchecked calendars without marking them", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await syncBidirectional(multiSource({ [HOME.url]: [homeEv], [WORK.url]: [workEv] }), TWO, store, () => {}, fast);

    await syncBidirectional(
      multiSource({ [HOME.url]: [homeEv] }),
      { calendars: [HOME], defaultUrl: HOME.url },
      store,
      () => {},
      fast,
    );

    expect((await store.readSyncState()).tracked["w@x"]).toBeUndefined();
    const text = (await fs.read(p))!;
    expect(text).toContain("uid:: w@x");
    expect(text).not.toContain("server_deleted");
  });

  it("reports a uid found in two calendars once", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const inHome = mkSynced({ uid: "d@x", title: "重复", href: `${HOME.url}d.ics` });
    const inWork = mkSynced({ uid: "d@x", title: "重复", href: `${WORK.url}d.ics` });
    const msgs: string[] = [];

    const summary = await syncBidirectional(
      multiSource({ [HOME.url]: [inHome], [WORK.url]: [inWork] }),
      TWO,
      store,
      (m) => msgs.push(m),
      fast,
    );

    expect(msgs.filter((m) => m.includes("重复"))).toHaveLength(1);
    expect(summary.duplicates).toBe(1);
  });
  const HEALTH = { url: "https://cal.example/health/", name: "健康", category: "Health" };
  const THREE = { calendars: [HOME, WORK, HEALTH], defaultUrl: HOME.url };
  const allow = { ...fast, movePolicy: { attendeeMoveAllowed: true } };
  const deny = { ...fast, movePolicy: { attendeeMoveAllowed: false } };
  const addTarget = async (fs: InMemoryFileStore, url: string) =>
    fs.write(p, (await fs.read(p))!.replace("- uid:: w@x", `- uid:: w@x\n- target_calendar:: ${url}`));
  const byUrl = (w = workEv) => ({ [HOME.url]: [homeEv], [WORK.url]: [w], [HEALTH.url]: [] });

  async function moveRound(
    opts: { moveStatus?: { status: number; etag?: string } | Error; putStatus?: { status: number; etag?: string }; edit?: boolean; policy?: typeof allow } = {},
  ) {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await syncBidirectional(multiSource(byUrl()), THREE, store, () => {}, allow);
    await addTarget(fs, HEALTH.url);
    if (opts.edit) await fs.write(p, (await fs.read(p))!.replace(/工作的事/g, "改过的工作"));
    const moves: MoveCall[] = [];
    const calls: PutCall[] = [];
    const msgs: string[] = [];
    const summary = await syncBidirectional(
      multiSource(byUrl(), calls, moves, opts.moveStatus, opts.putStatus),
      THREE,
      store,
      (m) => msgs.push(m),
      opts.policy ?? allow,
    );
    return { fs, moves, calls, msgs, summary };
  }

  it("moves an event with MOVE and clears target_calendar", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await syncBidirectional(multiSource(byUrl()), THREE, store, () => {}, allow);
    await addTarget(fs, HEALTH.url);
    const moves: MoveCall[] = [];
    const msgs: string[] = [];
    const summary = await syncBidirectional(multiSource(byUrl(), [], moves), THREE, store, (m) => msgs.push(m), allow);
    expect(moves).toEqual([{ url: `${WORK.url}w.ics`, destination: `${HEALTH.url}w.ics`, ifMatch: '"e1"' }]);
    const note = (await fs.read(p))!;
    expect(note).toContain(`- href:: ${HEALTH.url}w.ics`);
    expect(note).toContain('- etag:: "m1"');
    expect(note).not.toContain("target_calendar::");
    expect(summary.moved).toBe(1);
    expect(msgs.some((m) => m.includes("1") && m.includes("移到新日历"))).toBe(true);
    expect(JSON.parse((await fs.read("Agenda/.ogenda-sync-state.json"))!).tracked["w@x"].href).toBe(`${HEALTH.url}w.ics`);
  });

  it("uses the pre-move etag when MOVE returns none", async () => {
    const { fs, summary } = await moveRound({ moveStatus: { status: 201 } });
    expect(summary.moved).toBe(1);
    expect((await fs.read(p))!).toContain('- etag:: "e1"');
  });

  it("keeps target_calendar when MOVE fails", async () => {
    const cases: [{ status: number } | Error, string][] = [
      [{ status: 412 }, "未移动"],
      [{ status: 500 }, "移动失败"],
      [new Error("network down"), "network down"],
    ];
    for (const [moveStatus, text] of cases) {
      const { fs, msgs, summary } = await moveRound({ moveStatus });
      const note = (await fs.read(p))!;
      expect(note).toContain(`target_calendar:: ${HEALTH.url}`);
      expect(note).toContain(`- href:: ${WORK.url}w.ics`);
      expect(msgs.some((m) => m.includes(text))).toBe(true);
      expect(summary.moved).toBe(0);
    }
  });

  it("drops target_calendar when MOVE says the event or the target is gone (404/410)", async () => {
    for (const status of [404, 410]) {
      const { fs, msgs, summary } = await moveRound({ moveStatus: { status } });
      const note = (await fs.read(p))!;
      expect(note).not.toContain("target_calendar::");
      expect(note).toContain(`- href:: ${WORK.url}w.ics`);
      expect(msgs.filter((m) => m.includes("工作的事") && m.includes(String(status)) && m.includes("已取消"))).toHaveLength(1);
      expect(summary.moved).toBe(0);
    }
  });

  it("tells once and drops target_calendar when the event's own calendar is unchecked", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await syncBidirectional(multiSource(byUrl()), THREE, store, () => {}, allow);
    await addTarget(fs, HEALTH.url);
    await fs.write(p, (await fs.read(p))!.replace(/工作的事/g, "改过的工作"));
    const baseHash = (t: string) => t.match(/- uid:: w@x[\s\S]*?- base_hash:: (.*)/)?.[1];
    const before = baseHash((await fs.read(p))!);
    expect(before).toBeDefined();
    const withoutWork = { calendars: [HOME, HEALTH], defaultUrl: HOME.url };
    const moves: MoveCall[] = [];
    const src = multiSource({ [HOME.url]: [homeEv], [HEALTH.url]: [] }, [], moves);
    const msgs: string[] = [];
    await syncBidirectional(src, withoutWork, store, (m) => msgs.push(m), allow);
    expect(moves).toEqual([]);
    expect(msgs.filter((m) => m.includes("改过的工作") && m.includes("未勾选"))).toHaveLength(1);
    const note = (await fs.read(p))!;
    expect(note).not.toContain("target_calendar::");
    expect(note).toContain(`- href:: ${WORK.url}w.ics`);
    expect(baseHash(note)).toBe(before);
    const msgs2: string[] = [];
    await syncBidirectional(src, withoutWork, store, (m) => msgs2.push(m), allow);
    expect(msgs2.filter((m) => m.includes("未勾选"))).toHaveLength(0);
  });

  it("tells once and drops target_calendar when the server says the target calendar is gone", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await syncBidirectional(multiSource(byUrl()), THREE, store, () => {}, allow);
    await addTarget(fs, HEALTH.url);
    const moves: MoveCall[] = [];
    const src = multiSource({ [HOME.url]: [homeEv], [WORK.url]: [workEv], [HEALTH.url]: new CalDavHttpError(404) }, [], moves);
    const msgs: string[] = [];
    await syncBidirectional(src, THREE, store, (m) => msgs.push(m), allow);
    expect(moves).toEqual([]);
    expect(msgs.filter((m) => m.includes("工作的事") && m.includes("已取消"))).toHaveLength(1);
    const note = (await fs.read(p))!;
    expect(note).not.toContain("target_calendar::");
    expect(note).toContain(`- href:: ${WORK.url}w.ics`);
    const msgs2: string[] = [];
    await syncBidirectional(src, THREE, store, (m) => msgs2.push(m), allow);
    expect(msgs2.filter((m) => m.includes("工作的事"))).toHaveLength(0);
  });

  it("keeps target_calendar while the target calendar only fails temporarily", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    await syncBidirectional(multiSource(byUrl()), THREE, store, () => {}, allow);
    await addTarget(fs, HEALTH.url);
    const msgs: string[] = [];
    const src = multiSource({ [HOME.url]: [homeEv], [WORK.url]: [workEv], [HEALTH.url]: new Error("timeout") });
    await syncBidirectional(src, THREE, store, (m) => msgs.push(m), allow);
    expect((await fs.read(p))!).toContain(`target_calendar:: ${HEALTH.url}`);
    expect(msgs.filter((m) => m.includes("工作的事"))).toHaveLength(0);
  });

  it("pushes the edit before moving and moves with the new etag", async () => {
    const { fs, moves, calls } = await moveRound({ edit: true, putStatus: { status: 204, etag: '"e2"' } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${WORK.url}w.ics`);
    expect(moves).toEqual([{ url: `${WORK.url}w.ics`, destination: `${HEALTH.url}w.ics`, ifMatch: '"e2"' }]);
    const note = (await fs.read(p))!;
    expect(note).toContain("改过的工作");
    expect(note).toContain(`- href:: ${HEALTH.url}w.ics`);
  });

  it("does not move when the edit push failed", async () => {
    const { fs, moves } = await moveRound({ edit: true, putStatus: { status: 412 } });
    expect(moves).toEqual([]);
    expect((await fs.read(p))!).toContain("target_calendar::");
  });

  it("notifies once per round about participant events it will not move", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const withGuest = mkSynced({ uid: "w@x", title: "工作的事", href: `${WORK.url}w.ics`, attendees: ["a@x"] });
    await syncBidirectional(multiSource(byUrl(withGuest)), THREE, store, () => {}, deny);
    await addTarget(fs, HEALTH.url);
    const moves: MoveCall[] = [];
    const msgs: string[] = [];
    const summary = await syncBidirectional(multiSource(byUrl(withGuest), [], moves), THREE, store, (m) => msgs.push(m), deny);
    expect(moves).toEqual([]);
    expect(msgs.filter((m) => m.includes("工作的事") && m.includes("参与者"))).toHaveLength(1);
    expect(summary.moveBlocked).toBe(1);
    // the ignored request is removed from the note, everything else stays
    const note = (await fs.read(p))!;
    expect(note).not.toContain("target_calendar::");
    expect(note).toContain("attendees::");
    expect(note).toContain(`- href:: ${WORK.url}w.ics`);
    // and a second round stays quiet
    const msgs2: string[] = [];
    const summary2 = await syncBidirectional(multiSource(byUrl(withGuest), [], moves), THREE, store, (m) => msgs2.push(m), deny);
    expect(summary2.moveBlocked).toBe(0);
    expect(msgs2.filter((m) => m.includes("参与者"))).toHaveLength(0);
  });

  it("keeps target_calendar and base_hash when the blocked event's edit push failed", async () => {
    const fs = new InMemoryFileStore();
    const store = new MonthlyStore(fs, "Agenda");
    const withGuest = mkSynced({ uid: "w@x", title: "工作的事", href: `${WORK.url}w.ics`, attendees: ["a@x"] });
    await syncBidirectional(multiSource(byUrl(withGuest)), THREE, store, () => {}, deny);
    await addTarget(fs, HEALTH.url);
    await fs.write(p, (await fs.read(p))!.replace(/工作的事/g, "改过的工作"));
    const baseHash = (t: string) => t.match(/- base_hash:: (.*)/)?.[1];
    const before = baseHash((await fs.read(p))!);
    expect(before).toBeDefined();
    const moves: MoveCall[] = [];
    await syncBidirectional(multiSource(byUrl(withGuest), [], moves, undefined, { status: 412 }), THREE, store, () => {}, deny);
    const note = (await fs.read(p))!;
    expect(moves).toEqual([]);
    expect(note).toContain(`target_calendar:: ${HEALTH.url}`);
    expect(baseHash(note)).toBe(before);
  });
});
