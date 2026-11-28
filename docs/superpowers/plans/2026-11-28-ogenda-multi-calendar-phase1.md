# Ogenda 多日历同步(第一期)Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 iCloud 同步同时拉取、显示、双向同步多个勾选的日历;任何一轮没拉到的日历都不会被误判删除。

**Architecture:** 新增两个纯函数模块:`src/sync/calendar-scope.ts`(日历 URL 规范化、判断 href 属于哪个日历)和 `src/sync/multi-fetch.ts`(逐个拉取、失败分类、跨日历合并去重)。`planSync` 增加可选的 `PlanScope` 参数,不传时行为与现在完全一致。`syncBidirectional` 改为接收"日历列表 + 默认日历",负责门控(有日历临时失败时不标记服务器已删、不新建)和账本带入。设置新增已勾选日历列表和默认日历,`icloudCalUrl` 保留为默认日历的镜像,便于降级。

**Tech Stack:** TypeScript、Obsidian API、ical.js、vitest(部分用例 jsdom 环境)、本地 CalDAV fixture(`tests/fixtures/caldav-fixture.ts`)。

**Spec:** `docs/superpowers/specs/2026-11-28-ogenda-multi-calendar-design.md`。本计划只实现"第一期";第二期另写计划,必须先完成 spec 里的前置实测。

## Global Constraints

- 不给事件加新字段;事件属于哪个日历,只看 `href`。
- 多选只对 iCloud 开放;通用 CalDAV 继续单日历,但走同一套多日历引擎(列表里只有 `caldavUrl`)。ICS 订阅不变。
- 继续维护 `icloudCalUrl`,始终等于默认日历 URL(降级兼容)。
- 新增文案在 `src/i18n/zh.ts` 和 `src/i18n/en.ts` 同时加,键集必须一致(`tests/i18n/i18n.test.ts` 会检查)。
- 设置页的新标题用 `new Setting(containerEl).setName(...).setHeading()`,不用 `createEl("h3")`。
- 不引入新依赖,只用现有 Obsidian API(`minAppVersion` 不变,桌面端和移动端都要能用)。
- 提交消息不加 `Co-Authored-By` 或任何 AI 署名 trailer。
- 反目标:任何情况下,不因为"这轮没拉到某个日历"而对它的事件做删除判断、推送删除或重建。
- 现有测试除本计划明确写出的机械改动外,断言一律不改。改完后如果有旧用例失败,停下报告,不要改断言去迁就。

## Review Focus

1. iCloud 返回的资源 href 和本地记录的编码不同(uid 含 `@` 变成 `%40`,日历路径含空格或中文):仍应判为同一日历,不能当成"Apple 端换了日历"。→ Task 1 测试 `treats percent-encoding differences as the same calendar`。
2. 同一日历里,重复事件的例外实例共用一个 UID:不能被算成"跨日历重复"。→ Task 4 测试 `only counts a uid as duplicate when it appears in two different calendars`。
3. 老用户以前切换过日历,账本里残留指向旧日历的条目:升级后这些条目应被丢弃,不标记服务器已删。→ Task 3 测试 `drops ledger entries whose calendar is no longer checked, without marking`。
4. 离线时新建的事件,下一轮恰好有一个日历临时失败:本轮不新建、不丢失;再下一轮只建一份。→ Task 5 测试 `defers creates while a calendar fails, then creates exactly once`。
5. 同一个日历 URL 带不带结尾 `/`、主机名大小写不同:设置里勾选、取消不会产生两条,默认日历的判断也一致。→ Task 2 测试 `treats trailing slash and host case as the same calendar`。

---

### Task 1: 日历 URL 规范化与 href 归属

**Files:**
- Create: `src/sync/calendar-scope.ts`
- Test: `tests/sync/calendar-scope.test.ts`

**Interfaces:**
- Produces:
  - `normalizeCalendarUrl(url: string): string`:先 trim,再用 `new URL` 解析;主机名转小写;pathname 逐段 `decodeURIComponent`(某段解码失败就保留原样);去掉 query 和 hash;保证以 `/` 结尾。无法解析时返回 trim 后的原串并补 `/`。只用于比较,发请求时仍用原始 URL。
  - `calendarOf(href: string, calendarUrls: string[]): string | undefined`:返回 href 所属的日历,返回值是 **`calendarUrls` 里的原始字符串**。比较时两边都先规范化,要求 origin 相同、href 路径以日历路径开头;有多个匹配时取最长的。href 为空或没有匹配时返回 `undefined`。

- [ ] **Step 1: Write the failing tests**

```ts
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
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/sync/calendar-scope.test.ts`
Expected: FAIL(找不到模块 `calendar-scope`)

- [ ] **Step 3: Implement `normalizeCalendarUrl` and `calendarOf` in `src/sync/calendar-scope.ts`**

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/sync/calendar-scope.test.ts`
Expected: PASS(5 个用例)

- [ ] **Step 5: Commit**

```bash
git add src/sync/calendar-scope.ts tests/sync/calendar-scope.test.ts
git commit -m "feat(sync): calendar url normalization and href-to-calendar lookup"
```

---

### Task 2: 设置:已勾选日历列表、默认日历、旧设置迁移

**Files:**
- Modify: `src/settings/settings.ts`(接口、`DEFAULT_SETTINGS`、`sanitizeSettings`)
- Create: `src/settings/calendars.ts`
- Test: `tests/settings/calendars.test.ts`(新建);`tests/settings/settings.test.ts`(只改第一个用例的期望对象,见 Step 1)

**Interfaces:**
- Consumes: `normalizeCalendarUrl`(Task 1)
- Produces:
  - `src/settings/settings.ts`:
    - `export interface SyncedCalendar { url: string; name: string }`
    - `OgendaSettings.icloudCalendars: SyncedCalendar[]`(只存已勾选的),默认 `[]`
    - `OgendaSettings.icloudDefaultCalendarUrl: string`,默认 `""`
    - `sanitizeSettings` 调用 `sanitizeCalendarSettings(r.icloudCalendars, r.icloudDefaultCalendarUrl, <清洗后的 icloudCalUrl>)`,用它的结果填这三个字段。
  - `src/settings/calendars.ts`。下面的函数都作用于 `export type CalendarSettings = Pick<OgendaSettings, "icloudCalendars" | "icloudDefaultCalendarUrl" | "icloudCalUrl">`;除 `sanitizeCalendarSettings` 外都**原地修改**(设置页现在就是改 `this.plugin.settings` 再保存)。所有比较都用 `normalizeCalendarUrl`;存储时保留原始串。每个函数结束时令 `icloudCalUrl = icloudDefaultCalendarUrl`(列表为空时例外,见下)。
    - `sanitizeCalendarSettings(rawCalendars: unknown, rawDefault: unknown, legacyUrl: string): CalendarSettings`:丢掉 url 不是非空字符串的项;name 不是字符串时用 `""`;按规范化 URL 去重,保留先出现的。列表为空且 `legacyUrl` 非空时,生成 `[{ url: legacyUrl, name: "" }]`。默认日历不在列表里时取第一个;列表为空时默认日历为 `""`,`icloudCalUrl` 保持 `legacyUrl` 原值。
    - `setCalendarChecked(s: CalendarSettings, cal: SyncedCalendar, checked: boolean): void`:
      - 勾选:不存在就追加,原列表为空时设为默认;已存在且 `cal.name` 非空时只更新 name。
      - 取消:移除;如果取消的是默认日历,默认改为剩下的第一个,没有剩下的就设为 `""`。
    - `setDefaultCalendar(s: CalendarSettings, url: string): void`:url 不在列表里就忽略;否则把默认日历设为列表里的那条原串。
    - `setManualDefaultUrl(s: CalendarSettings, url: string): void`:trim 后为空就忽略。列表为空时添加并设为默认。新 url 和列表里另一条相同时,移除旧的默认那条,把那条设为默认。其余情况把默认那条的 url 换成新 url,name 置 `""`。

- [ ] **Step 1: Write the failing tests**

`tests/settings/settings.test.ts`:第一个用例的期望对象里加两项(其余不动):

```ts
      icloudCalendars: [{ url: "https://p1-caldav.icloud.com/1/calendars/home/", name: "" }],
      icloudDefaultCalendarUrl: "https://p1-caldav.icloud.com/1/calendars/home/",
```

`tests/settings/calendars.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { sanitizeSettings } from "../../src/settings/settings";
import { sanitizeCalendarSettings, setCalendarChecked, setDefaultCalendar, setManualDefaultUrl, CalendarSettings } from "../../src/settings/calendars";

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
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/settings`
Expected: FAIL(`calendars` 模块不存在;`settings.test.ts` 第一个用例缺新字段)

- [ ] **Step 3: Implement the fields in `src/settings/settings.ts` and the four functions in `src/settings/calendars.ts`**

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/settings`
Expected: PASS(含 `settings.test.ts` 原有全部用例)

- [ ] **Step 5: Commit**

```bash
git add src/settings/settings.ts src/settings/calendars.ts tests/settings/settings.test.ts tests/settings/calendars.test.ts
git commit -m "feat(settings): checked iCloud calendar list with default calendar and legacy migration"
```

---

### Task 3: `planSync` 按日历作用域判断

**Files:**
- Modify: `src/sync/plan.ts`
- Test: `tests/sync/plan.test.ts`(在文件末尾追加一个 `describe`,原有用例不动)

**Interfaces:**
- Consumes: 无。作用域由调用方传入。
- Produces:

```ts
export interface PlanScope {
  /** href 所属的已勾选日历(原始 URL 串);不属于任何已勾选日历时返回 undefined。 */
  calendarOf(href: string): string | undefined;
  /** 本轮拉取成功的日历,字符串与 calendarOf 的返回值同一套。 */
  fetched: ReadonlySet<string>;
  /** 本轮有日历临时失败时为 false:整轮不标记服务器已删。 */
  judgeDeletions: boolean;
}
/** 单日历的旧行为:所有 href 都属于同一个已拉取的日历。 */
export const SINGLE_CALENDAR_SCOPE: PlanScope; // calendarOf: () => "*", fetched: new Set(["*"]), judgeDeletions: true
export function planSync(server, local, tracked = {}, scope: PlanScope = SINGLE_CALENDAR_SCOPE): SyncPlan;
// SyncPlan 新增:
carryTracked: Record<string, { href: string; etag: string }>;
```

行为改动只有两处,其余分支不变:
1. 本地块有 href、服务器也有同一 uid 时:`serverChanged = s.etag !== l.fields["etag"] || scope.calendarOf(l.fields["href"] ?? "") !== scope.calendarOf(s.href ?? "")`。
   - 按"**所在日历不同**"判定 Apple 端换了日历,不比较 href 原串(见 spec 第一期 §3"按 uid 跨日历对账"):同一日历里 href 只是编码不同(例如 `@` 和 `%40`)时,不能算服务器变更。
2. 账本对账循环里,账本有、服务器没找到的 uid:
   - `cal = scope.calendarOf(tracked[uid].href)`;`cal` 为 `undefined` → 丢弃(不标记,也不放进 `carryTracked`)。
   - `scope.judgeDeletions && scope.fetched.has(cal)` → 按现有规则(本地有就标记服务器已删,本地没有就什么都不做)。
   - 否则 → `carryTracked[uid] = tracked[uid]`。

- [ ] **Step 1: Write the failing tests**(追加到 `tests/sync/plan.test.ts` 末尾,复用文件里已有的 `serverEvent` 和 `mkLocal`)

```ts
import { PlanScope } from "../../src/sync/plan"; // 合并进文件顶部的 import

describe("planSync with a multi-calendar scope", () => {
  const HOME = "https://h/home/";
  const WORK = "https://h/work/";
  const scope = (fetched: string[], judgeDeletions = true): PlanScope => ({
    calendarOf: (h) => [HOME, WORK].find((c) => h.startsWith(c)),
    fetched: new Set(fetched),
    judgeDeletions,
  });
  const inHome = serverEvent({ href: `${HOME}a.ics` });
  const tracked = { "a@x": { href: `${HOME}a.ics`, etag: '"e1"' } };

  it("treats a uid that moved to another calendar on the server as a server change", () => {
    const moved = serverEvent({ href: `${WORK}a.ics` }); // 同 etag,只是换了日历
    expect(planSync([moved], [mkLocal(inHome)], tracked, scope([HOME, WORK])).applyServer).toEqual([moved]);
    const edited = mkLocal(inHome);
    edited.fields.title = "本地改的";
    expect(planSync([moved], [edited], tracked, scope([HOME, WORK])).conflicts).toHaveLength(1);
  });

  it("skips server-deletion marking and carries the ledger entry when a calendar failed", () => {
    const plan = planSync([], [mkLocal(inHome)], tracked, scope([WORK], false));
    expect(plan.markServerDeleted).toEqual([]);
    expect(plan.carryTracked).toEqual(tracked);
  });

  it("carries the entry of a calendar that was not fetched even when deletions are judged", () => {
    const plan = planSync([], [mkLocal(inHome)], tracked, scope([WORK], true));
    expect(plan.markServerDeleted).toEqual([]);
    expect(plan.carryTracked).toEqual(tracked);
  });

  it("drops ledger entries whose calendar is no longer checked, without marking", () => {
    const old = serverEvent({ href: "https://h/old/a.ics" });
    const plan = planSync([], [mkLocal(old)], { "a@x": { href: old.href!, etag: '"e1"' } }, scope([HOME, WORK]));
    expect(plan.markServerDeleted).toEqual([]);
    expect(plan.carryTracked).toEqual({});
  });

  it("still marks server-deleted when every calendar fetched and the uid is gone", () => {
    expect(planSync([], [mkLocal(inHome)], tracked, scope([HOME, WORK])).markServerDeleted).toHaveLength(1);
  });

  it("deletes remotely using the server copy found in any fetched calendar", () => {
    const moved = serverEvent({ href: `${WORK}a.ics`, etag: '"e9"' });
    const plan = planSync([moved], [], tracked, scope([HOME, WORK], false));
    expect(plan.deleteRemote).toEqual([{ uid: "a@x", href: `${WORK}a.ics`, etag: '"e9"' }]);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/sync/plan.test.ts`
Expected: 新的 `describe` 里的用例 FAIL,原有用例 PASS

- [ ] **Step 3: Implement `PlanScope`, `SINGLE_CALENDAR_SCOPE`, the `scope` parameter and `carryTracked` in `src/sync/plan.ts`**

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/sync/plan.test.ts tests/sync/bidirectional.test.ts`
Expected: 全部 PASS(`bidirectional` 还在走默认作用域,必须不受影响)

- [ ] **Step 5: Commit**

```bash
git add src/sync/plan.ts tests/sync/plan.test.ts
git commit -m "feat(sync): scope deletion judgement and ledger carry-over per calendar"
```

---

### Task 4: 逐个拉取、失败分类与跨日历合并

**Files:**
- Create: `src/sync/multi-fetch.ts`
- Modify: `src/connectors/caldav/caldav-connector.ts`(HTTP 失败改为抛 `CalDavHttpError`)
- Test: `tests/sync/multi-fetch.test.ts`(新建);`tests/connectors/caldav/caldav-fixture.test.ts`(追加一个用例)

**Interfaces:**
- Consumes: `calendarOf`(Task 1),`SyncedCalendar`(Task 2)
- Produces:

```ts
// src/connectors/caldav/caldav-connector.ts
export class CalDavHttpError extends Error {
  constructor(readonly status: number) { super(`CalDAV query failed: HTTP ${status}`); } // 文案保持不变
}

// src/sync/multi-fetch.ts
export interface CalendarFetchFailure { calendar: SyncedCalendar; error: unknown }
export interface MultiFetchResult {
  server: AgendaEvent[];            // 合并去重后的服务器事件
  fetched: Set<string>;             // 拉取成功的日历(SyncedCalendar.url 原串)
  missing: CalendarFetchFailure[];  // 404 / 410
  failed: CalendarFetchFailure[];   // 其他所有错误
  duplicateTitles: string[];        // 跨日历重复的 uid,每个 uid 一条标题
}
/** name 非空用 name,否则用 URL 最后一段(解码后)。 */
export function calendarDisplayName(cal: SyncedCalendar): string;
export async function fetchAllCalendars(
  fetchOne: (calendarUrl: string) => Promise<AgendaEvent[]>,
  calendars: SyncedCalendar[],
  defaultUrl: string,
  localHrefByUid: Map<string, string>,
): Promise<MultiFetchResult>;
```

规则:
- 按 `calendars` 顺序**串行**拉取(iCloud 有限流,现有写入也有节流)。
- 抛出的是 `CalDavHttpError` 且 `status` 为 404 或 410 → `missing`;其他所有错误 → `failed`。
- 同一个 uid 出现在两个以上**不同**日历时只保留一份,优先级:`calendarOf(localHrefByUid.get(uid), urls)` 指向的那个日历 → 默认日历 → `calendars` 里靠前的。被丢弃副本的标题记进 `duplicateTitles`(每个 uid 只记一次)。同一日历内同 uid 的多条原样保留,不算重复。

- [ ] **Step 1: Write the failing tests**

`tests/sync/multi-fetch.test.ts`:

```ts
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
```

`tests/connectors/caldav/caldav-fixture.test.ts` 末尾追加(放在同一个 `describe` 里):

```ts
  it("rejects with CalDavHttpError 404 for a calendar that does not exist", async () => {
    const connector = new CalDavConnector({ user: "fixture", pass: "not-a-secret", calendarUrl: `${fixture.baseUrl}/gone/`, label: "fixture" });
    await expect(connector.fetch()).rejects.toMatchObject({ status: 404, message: "CalDAV query failed: HTTP 404" });
  });
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/sync/multi-fetch.test.ts tests/connectors/caldav/caldav-fixture.test.ts`
Expected: FAIL(`multi-fetch` 不存在;`CalDavHttpError` 未导出)

- [ ] **Step 3: Implement `CalDavHttpError` in `caldav-connector.ts` and `fetchAllCalendars` / `calendarDisplayName` in `src/sync/multi-fetch.ts`**

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/sync/multi-fetch.test.ts tests/connectors/caldav`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/sync/multi-fetch.ts src/connectors/caldav/caldav-connector.ts tests/sync/multi-fetch.test.ts tests/connectors/caldav/caldav-fixture.test.ts
git commit -m "feat(sync): per-calendar fetch with missing/failed classification and cross-calendar dedupe"
```

---

### Task 5: `syncBidirectional` 接入多日历

**Files:**
- Modify: `src/sync/bidirectional.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`
- Test: `tests/sync/bidirectional.test.ts`

**Interfaces:**
- Consumes: `calendarOf`(Task 1);`SyncedCalendar`(Task 2);`PlanScope` 和 `SyncPlan.carryTracked`(Task 3);`fetchAllCalendars` 和 `calendarDisplayName`(Task 4)
- Produces:

```ts
export interface CalDavSource {
  fetch(calendarUrl: string): Promise<AgendaEvent[]>; // 原来没有参数
  putEvent(url: string, ics: string, ifMatch?: string): Promise<{ status: number; etag?: string; text?: string }>; // 不变
  deleteEvent(url: string, ifMatch: string): Promise<{ status: number }>; // 不变
}
export interface SyncTarget { calendars: SyncedCalendar[]; defaultUrl: string }
export function singleCalendarTarget(url: string): SyncTarget; // { calendars: [{ url, name: "" }], defaultUrl: url }
export async function syncBidirectional(source: CalDavSource, target: SyncTarget, store: MonthlyStore, notify: Notify, opts?: SyncOptions): Promise<BidirectionalSummary>;
// BidirectionalSummary 新增:
failedCalendars: number; missingCalendars: number; duplicates: number; createsDeferred: number;
```

流程改动:
1. 拉取改为 `fetchAllCalendars((url) => source.fetch(url), target.calendars, target.defaultUrl, localHrefByUid)`,其中 `localHrefByUid` 来自 `read.events` 里带 `href` 的块。读本地和拉取仍并行。
2. `fetched` 为空时,抛出第一个失败的**原始** error(先取 `failed`,没有再取 `missing`),不写任何文件。这和现在单日历拉取失败时的表现一致。
3. `scope = { calendarOf: (h) => calendarOf(h, target.calendars.map((c) => c.url)), fetched, judgeDeletions: failed.length === 0 }`,传给 `planSync`。
4. `failed.length > 0` 时跳过全部 `plan.pushCreate`,数量计入 `createsDeferred`,并提示 `sync.createsDeferred`。否则照旧,落点为 `resourceUrl(target.defaultUrl, uid)`。认领(adopt)不受影响。
5. 账本:`newTracked` 先放入 `plan.carryTracked`,之后的逻辑不变。
6. 提示:每个 missing 日历提示 `sync.calendarMissing { name, status }`;每个 failed 日历提示 `sync.calendarFailed { name, msg }`;`duplicateTitles` 非空时提示 `sync.duplicateUid { titles }`(用 `、` 连接)。汇总 `sync.complete` 不变。

新增文案(zh / en):

| 键 | zh | en |
| --- | --- | --- |
| `sync.calendarMissing` | 日历「{name}」在服务器上不存在(HTTP {status}),请在设置里取消勾选 | Calendar "{name}" no longer exists on the server (HTTP {status}). Uncheck it in settings. |
| `sync.calendarFailed` | 日历「{name}」本轮同步失败:{msg} | Calendar "{name}" failed to sync this round: {msg} |
| `sync.createsDeferred` | 有日历未能同步,{count} 个新事件留到下次再上传 | A calendar failed to sync; {count} new event(s) will be uploaded next time |
| `sync.duplicateUid` | 以下事件同时出现在多个日历,只同步了其中一份:{titles} | These events appear in more than one calendar; only one copy is synced: {titles} |

- [ ] **Step 1: 机械适配现有测试**

把 `tests/sync/bidirectional.test.ts` 第 8 行改为 `const CAL_URL = singleCalendarTarget("https://cal.example/home");`,并从 `../../src/sync/bidirectional` 一并导入 `singleCalendarTarget`。`CAL_URL` 在文件里只作为调用参数出现,其他行都不用改。

- [ ] **Step 2: Write the failing tests**(追加到文件末尾。用一个按 URL 返回的假 source,其余辅助函数复用文件已有的 `mkSynced`、`PutCall`)

```ts
describe("syncBidirectional across calendars", () => {
  const HOME = { url: "https://cal.example/home/", name: "家" };
  const WORK = { url: "https://cal.example/work/", name: "工作" };
  const TWO = { calendars: [HOME, WORK], defaultUrl: HOME.url };
  const multiSource = (byUrl: Record<string, AgendaEvent[] | Error>, calls: PutCall[] = []): CalDavSource => ({
    fetch: async (url) => { const v = byUrl[url]; if (v instanceof Error) throw v; return v ?? []; },
    putEvent: async (url, ics, ifMatch) => { calls.push({ url, ics, ifMatch }); return { status: 201, etag: '"n1"' }; },
    deleteEvent: async () => ({ status: 204 }),
  });
  const homeEv = mkSynced({ uid: "h@x", title: "家里的事", href: `${HOME.url}h.ics` });
  const workEv = mkSynced({ uid: "w@x", title: "工作的事", href: `${WORK.url}w.ics` });

  it("syncs two calendars and writes edits back to each event's own calendar", async () => { /* 两个日历都拉进本地;改 workEv 标题后再同步,PUT 的 url === `${WORK.url}w.ics` */ });

  it("defers creates while a calendar fails, then creates exactly once", async () => {
    /* 第 1 轮:本地有一个无 href 的块 n@x,WORK 抛 new Error("network down")
         → 没有发往 n@x 的 PUT;summary.createsDeferred === 1;本地块仍在且没有 href
       第 2 轮:两个日历都正常 → 发往 `${HOME.url}n%40x.ics` 的 PUT 恰好 1 次
       第 3 轮:服务器返回这个新事件 → 不再有 PUT */
  });

  it("marks nothing and keeps the ledger when one calendar fails", async () => {
    /* 先用 TWO 正常同步一轮(homeEv、workEv 都进账本);
       第 2 轮 WORK 抛错、HOME 正常 → summary.markedServerDeleted === 0;
       本地文件不含 "server_deleted";store.readSyncState() 的 tracked 仍有 "w@x" */
  });

  it("does not block other calendars when one calendar is missing (404)", async () => {
    /* 先用 TWO 正常同步一轮(workEv 进账本);
       第 2 轮 WORK 抛 new CalDavHttpError(404),本地另写一个无 href 的新块 → 新块照常 PUT 到 HOME;
       msgs 里有一条包含 "工作" 和 "404";tracked 里 w@x 仍保留 */
  });

  it("updates the local href when the server moved an event to another checked calendar", async () => {
    /* 先同步 homeEv;第 2 轮服务器只在 WORK 返回同 uid、同 etag 的事件(href 为 `${WORK.url}h.ics`)
       → 没有 PUT;本地文件含 `${WORK.url}h.ics`;summary.markedServerDeleted === 0 */
  });

  it("throws the original error without touching files when every calendar fails", async () => {
    /* HOME、WORK 都抛 new Error("network down") → rejects.toThrow("network down");同步前后本地文件内容相同 */
  });

  it("drops tracked entries of unchecked calendars without marking them", async () => {
    /* 先用 TWO 同步;再只用 { calendars: [HOME], defaultUrl: HOME.url } 同步
       → tracked 里没有 "w@x";本地 w@x 块仍在,且不含 "server_deleted" */
  });

  it("reports a uid found in two calendars once", async () => {
    /* HOME 和 WORK 都返回 uid d@x(标题"重复") → msgs 里恰好一条包含"重复";summary.duplicates === 1 */
  });
});
```

注释里写明的步骤和断言就是每个用例要实现的内容;写法沿用文件里已有用例的风格(`InMemoryFileStore` + `MonthlyStore`,`msgs` 收集提示)。需要 `CalDavHttpError` 的地方从 `../../src/connectors/caldav/caldav-connector` 导入。

- [ ] **Step 3: Run to verify they fail**

Run: `npx vitest run tests/sync/bidirectional.test.ts`
Expected: 新 `describe` 里的用例 FAIL(签名还是旧的)

- [ ] **Step 4: Implement the new signature, `singleCalendarTarget`, the six flow changes and the four i18n keys**

- [ ] **Step 5: Run to verify they pass**

Run: `npx vitest run tests/sync tests/i18n`
Expected: 全部 PASS(含 `bidirectional.test.ts` 原有 16 个用例)

- [ ] **Step 6: Commit**

```bash
git add src/sync/bidirectional.ts src/i18n/zh.ts src/i18n/en.ts tests/sync/bidirectional.test.ts
git commit -m "feat(sync): two-way sync across multiple calendars with per-calendar failure isolation"
```

---

### Task 6: 同步方式解析与 `main.ts` 接线 + fixture 端到端

**Files:**
- Modify: `src/sync/resolve-provider.ts`、`src/main.ts`、`tests/fixtures/caldav-fixture.ts`
- Test: `tests/sync/resolve-provider.test.ts`、`tests/sync/provider-fixture.test.ts`(更新期望);`tests/sync/multi-calendar-fixture.test.ts`(新建)

**Interfaces:**
- Consumes: `SyncedCalendar`(Task 2);`syncBidirectional`、`CalDavSource`、`SyncTarget`(Task 5)
- Produces:
  - `SyncResolution` 里的 `{ provider: "icloud" | "caldav"; user: string; pass: string; calendars: SyncedCalendar[]; defaultUrl: string }`(去掉 `calUrl`)。`SyncSettings` 的 Pick 增加 `"icloudCalendars" | "icloudDefaultCalendarUrl"`。
    - iCloud 完整的条件:`icloudUser && icloudAppPassword && icloudCalendars.length > 0 && icloudDefaultCalendarUrl`,返回 `{ calendars: icloudCalendars, defaultUrl: icloudDefaultCalendarUrl }`。
    - 通用 CalDAV:`calendars: [{ url: caldavUrl, name: "" }]`,`defaultUrl: caldavUrl`,完整条件不变。
  - fixture:collection 扩展为 `["/home/", "/work/"]`。对任一 collection 的 REPORT 返回 path 以它开头的事件;PUT、DELETE 允许发往任一 collection。新增 getter `workCalendarUrl`,新增 `reportStatus: Map<string, number>`(collection path → 强制返回的 HTTP 状态,`reset()` 时清空)。PROPFIND 响应**不变**(现有发现用例断言只有"个人")。
  - `main.ts` 中 `syncCalendarNow` 的 icloud / caldav 分支改为:

```ts
const writer = new CalDavWriter({ user: r.user, pass: r.pass });
const onRetry = (attempt: number, delay: number) =>
  new Notice(t("notice.syncRetry", { attempt, seconds: Math.ceil(delay / 1000) }), 10000);
const source: CalDavSource = {
  fetch: (calendarUrl) =>
    withRetry(() => new CalDavConnector({ user: r.user, pass: r.pass, calendarUrl, label: r.provider }).fetch(), { onRetry }),
  putEvent: (url, ics, ifMatch) => writer.putEvent(url, ics, ifMatch),
  deleteEvent: (url, ifMatch) => writer.deleteEvent(url, ifMatch),
};
await syncBidirectional(source, { calendars: r.calendars, defaultUrl: r.defaultUrl }, this.store(), (m) => new Notice(m, 10000));
```

去掉原来包在 `syncBidirectional` 外面的 `withRetry`:重试已经下沉到每个日历的拉取,外层再重试会让整轮重跑。`syncStatus` 的设置、`catch`、`finally` 保持原样。

- [ ] **Step 1: Write the failing tests**
  - `resolve-provider.test.ts`:`base` 增加 `icloudCalendars: [] as { url: string; name: string }[], icloudDefaultCalendarUrl: ""`。"icloud complete" 改为传 `icloudCalendars: [{ url: "https://c", name: "" }], icloudDefaultCalendarUrl: "https://c"`,期望 `{ provider: "icloud", user: "u", pass: "p", calendars: [{ url: "https://c", name: "" }], defaultUrl: "https://c" }`。"caldav complete" 的期望改为 `{ provider: "caldav", user: "u", pass: "p", calendars: [{ url: "https://c", name: "" }], defaultUrl: "https://c" }`。新增 `it("icloud with no checked calendars -> incomplete")`:有用户名和密码、`icloudCalUrl: "https://c"`、`icloudCalendars: []` → `{ provider: "incomplete", which: "icloud" }`。
  - `provider-fixture.test.ts`:`base` 同样加这两个字段;iCloud 那行改为传 `icloudCalendars: [{ url: fixture.calendarUrl, name: "个人" }], icloudDefaultCalendarUrl: fixture.calendarUrl`。
  - `tests/sync/multi-calendar-fixture.test.ts`:文件头用 `// @vitest-environment jsdom`,`vi.mock("obsidian", ...)` 照抄 `caldav-fixture.test.ts`;用真实的 `CalDavConnector` + `CalDavWriter` 组装 `CalDavSource`(和 `main.ts` 一样,只是不套 `withRetry`)。
    - `it("two-way syncs the home and work collections through the real connector and writer")`:往 `fixture.events` 放入 `/work/w.ics`(用 `fixtureIcs`)→ 用 `{ calendars: [home, work], defaultUrl: home }` 同步 → 本地有 `fixture-1@ogenda` 和 w 两个事件;把本地 w 的标题改为"改过" → 再同步 → `fixture.events.get("/work/w.ics")!.title === "改过"`;再写一个无 href 的本地块 → 同步 → `fixture.events` 里出现一个 path 以 `/home/` 开头的新事件。
    - `it("a 503 on one collection leaves its events untouched and defers creates")`:先正常同步一轮;`fixture.reportStatus.set("/work/", 503)`,写一个无 href 的本地块 → 同步 → 没有 PUT 请求(`fixture.requests` 里过滤 method);本地文件不含 `server_deleted`。

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/sync/resolve-provider.test.ts tests/sync/provider-fixture.test.ts tests/sync/multi-calendar-fixture.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement the resolver change, the fixture generalization and the `main.ts` wiring**

- [ ] **Step 4: Run to verify they pass, then type-check**

Run: `npx vitest run tests/sync tests/connectors`
Expected: PASS
Run: `npm run build`
Expected: exit 0(`tsc -noEmit` 无报错,说明 `main.ts` 里不再有对 `r.calUrl` 的引用)

- [ ] **Step 5: Commit**

```bash
git add src/sync/resolve-provider.ts src/main.ts tests/fixtures/caldav-fixture.ts tests/sync/resolve-provider.test.ts tests/sync/provider-fixture.test.ts tests/sync/multi-calendar-fixture.test.ts
git commit -m "feat(sync): wire multi-calendar iCloud sync into the plugin with per-calendar retry"
```

---

### Task 7: 设置页勾选列表 + README

**Files:**
- Modify: `src/settings/settings-tab.ts`(iCloud 分区)、`src/i18n/zh.ts`、`src/i18n/en.ts`、`README.md`(约第 197 行)、`README.en.md`(约第 118 行)

**Interfaces:**
- Consumes: `setCalendarChecked`、`setDefaultCalendar`、`setManualDefaultUrl`(Task 2);`normalizeCalendarUrl`(Task 1)

界面(替换现有的 "Pick a calendar" 下拉框,其余设置不动):
1. 日历 URL 文本框:语义改为"默认日历地址"。不再每按一个键保存一次,改为监听 `inputEl` 的 `change` 事件(失焦或回车时触发),在里面调用 `setManualDefaultUrl` → `saveSettings()` → `this.display()`。搜索按钮不变。
2. 文本框下方逐行列出 `rows`:`this.discovered` 和 `s.icloudCalendars` 按规范化 URL 合并,发现结果优先提供 name;已保存但这次没发现的也要列出。每行是 `new Setting(containerEl).setName(calendarLabel(row, rows)).addToggle(...)`(`calendarLabel` 现有的入参类型和 `SyncedCalendar` 结构相同,直接复用)。切换开关 → `setCalendarChecked` → 保存 → `display()`;取消勾选时 `new Notice(t("settings.icloud.calendars.unchecked", { name }))`。
3. `s.icloudCalendars` 非空时显示"默认日历"下拉框,选项是已勾选的日历 → `setDefaultCalendar` → 保存。

文案:
- 修改 `settings.icloud.calUrl.name`:默认日历 URL / Default calendar URL。
- 修改 `settings.icloud.calUrl.desc`:点右侧按钮获取全部日历后在下方勾选;这里手填只设置默认日历。格式提示保留现有示例。
- 修改 `notice.discoveryDone`:找到 {count} 个日历,请在下方勾选要同步的日历 / Found {count} calendar(s) — check the ones to sync below。
- 删除 `settings.icloud.calUrl.pick.name`、`settings.icloud.calUrl.pick.placeholder`(本任务改完后不再使用)。
- 新增:`settings.icloud.calendars.desc`(勾选要同步的日历,新建的事件会放进默认日历 / Check the calendars to sync. New events go to the default calendar.)、`settings.icloud.default.name`(默认日历 / Default calendar)、`settings.icloud.default.desc`(在 Ogenda 里新建的事件放进这个日历 / Events created in Ogenda go to this calendar.)、`settings.icloud.calendars.unchecked`(已取消勾选「{name}」:它的事件会留在笔记里,不再同步 / Unchecked "{name}": its events stay in your notes but no longer sync.)。

README:把"从下拉菜单选中即可"那句改成"勾选要同步的日历(可多选),并指定一个默认日历";英文版对应修改。

- [ ] **Step 1: Implement the UI, the i18n changes and the README edits**

- [ ] **Step 2: Run checks**

Run: `npx vitest run tests/i18n tests/settings`
Expected: PASS(中英键集一致)
Run: `npm run build`
Expected: exit 0
Run: `grep -rn "calUrl.pick" src`
Expected: 无输出

- [ ] **Step 3: Manual check in Obsidian**

按 `docs/manual-test-runbook.md` 在测试 vault 里加载构建产物,不用生产 vault。在设置里用 iCloud 测试账号,或者把日历 URL 指向本地 fixture,确认:
- 获取日历后出现勾选列表;勾选两个后出现"默认日历"下拉框。
- 取消勾选默认日历后,默认日历自动换成剩下的那个,并弹出提示。
- 手填 URL 只在失焦或回车后生效。
- 把窗口缩到 480px 以下,列表仍然可用。

需要 iCloud 测试账号时,先问用户,不要用用户的真实账号做增删改。

- [ ] **Step 4: Commit**

```bash
git add src/settings/settings-tab.ts src/i18n/zh.ts src/i18n/en.ts README.md README.en.md
git commit -m "feat(settings): multi-select iCloud calendar list with default calendar"
```

---

### Task 8: 全量验证与真机验收

**Files:** 无代码改动。

- [ ] **Step 1: Full test suite and build**

Run: `npm test`
Expected: 全部 PASS,退出码 0。输出保存到 scratchpad 下的日志后再检查。
Run: `npm run build`
Expected: exit 0

- [ ] **Step 2: 真机 iCloud 验收(spec 第一期 §4 最后一条)**

需要用户提供 iCloud 测试账号,并由用户确认后再执行;不在用户的真实日历上做增删改。
- 勾选两个以上日历同步;在 Apple 端和 Obsidian 端各增、改、删一次,两边结果一致。
- 在 Apple 端把一个事件换到另一个已勾选的日历,同步后 Obsidian 里没有 `server_deleted`,事件的 `href` 指向新日历。
- 把一个日历的 URL 改成不存在的地址(404),确认有提示,其他日历照常同步。断网同步一次,确认所有事件都没有出现 `server_deleted`。

- [ ] **Step 3: 收尾**

本计划不包括 CHANGELOG、版本号和发布,这些按项目发版流程另做。完成后向用户报告:各项测试结果、真机验收结果(或未做的原因),以及第二期计划的前置实测还没开始。
