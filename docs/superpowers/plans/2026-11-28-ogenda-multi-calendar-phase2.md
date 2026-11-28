# Ogenda 日历↔分类对照(第二期)Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让勾选的 iCloud 日历当作 Ogenda 的分类使用:显示分类和颜色、表单里按日历选分类、新建事件按分类落到对应日历、在表单里改分类即把事件移到另一个日历。

**Architecture:** 设置里每个已勾选日历多存"对应分类"和颜色(服务器颜色 + 用户覆盖)。显示分类由纯函数 `displayCategory` 在展示时推导(事件自带分类 → `target_calendar` → href 所在日历),不写回笔记、不进 `hashEvent`;颜色解析器按分类名找日历颜色。表单把"选了某个日历的分类"写成同步元数据 `target_calendar`。同步时 `planSync` 识别"`target_calendar` 指向另一个已勾选日历"的事件,`syncBidirectional` 按 Task 1 实测选定的方式执行移动:**Task 8(`MOVE`)和 Task 9(先建后删 / 先删后建)只做其中一个**,由 Task 1 的结论决定。

**Tech Stack:** TypeScript、Obsidian API(`Setting.addColorPicker`,1.0.0 起可用)、ical.js、vitest(部分用例 jsdom 环境)、本地 CalDAV fixture(`tests/fixtures/caldav-fixture.ts`)、Node 18+ 原生 `fetch`(仅探针脚本)。

**Spec:** `docs/superpowers/specs/2026-11-28-ogenda-multi-calendar-design.md` 的"第二期"部分。第一期已在 1.4.0 发布。

## Global Constraints

- 显示分类只在展示时推导:不写回笔记,不参与 `hashEvent`。只有用户在表单里改了分类,才写 `category` / `target_calendar`。
- 没有配置对应分类,或同步方式不是 iCloud 时,显示、颜色、新建落点、同步与 1.4.0 完全一致,不产生任何推送。唯一有意的变化(spec §2):打开已有事件时不再预填默认分类,没改分类就保存时不写 `category`。
- `target_calendar` 是同步元数据,存为 `- target_calendar:: <日历 URL>`,不参与 `hashEvent`。只有它能触发移动,直接在 Markdown 里改 `category` 不会移动。
- 带参与者的事件(`organizer` 非空或 `attendees` 非空)永远不走"先建后删"或"先删后建";只有 `MOVE_POLICY.attendeeMoveAllowed === true` 时才能用 `MOVE` 移动。
- 移动只在源日历和目标日历本轮都拉取成功时执行。任何失败都保留 `target_calendar`,下轮重试;唯一例外是本轮出现冲突(本地和服务器都改了),这时沿用现有规则,服务器版本覆盖本地,`target_calendar` 随之丢失。
- 对应分类的比较一律忽略大小写和首尾空格(`sameCategory`)。非空对应分类在勾选的日历之间不能重名。
- 第一期的反目标仍然有效:任何情况下,不因为"这轮没拉到某个日历"而对它的事件做删除判断、推送删除或重建。
- 新增文案在 `src/i18n/zh.ts` 和 `src/i18n/en.ts` 同时加,键集必须一致(`tests/i18n/i18n.test.ts` 会检查)。`sync.*` 新文案的标点沿用现有 `sync.*` 的写法。
- 设置页的新标题用 `new Setting(containerEl).setName(...).setHeading()`,不用 `createEl("h3")`。
- 不引入新依赖,`minAppVersion`(1.7.2)和 `isDesktopOnly`(false)不变。
- 提交消息不加 `Co-Authored-By` 或任何 AI 署名 trailer。
- 现有测试除本计划明确写出的机械改动外,断言一律不改。改完后如果有旧用例失败,停下报告,不要改断言去迁就。
- 版本号、`versions.json`、CHANGELOG 不在本计划里改,发版时按项目发布流程处理。

## Review Focus

1. 从 1.4.0 升级的用户:已保存的日历没有 `category` 字段,应视为"不对应任何分类",显示、颜色、新建落点都与 1.4.0 一致。→ Task 2 测试 `keeps calendars saved by 1.4.0 unmapped`;Task 3 测试 `matches 1.4.0 colors and categories without mapped calendars`。
2. 打开一个已有事件,不碰分类直接保存:笔记里不能新增 `category` 或 `target_calendar`,下一轮也不能因此推送。→ Task 4 测试 `keeps an untouched category exactly as stored`。
3. 对应分类和预设分类只差大小写或首尾空格(`"work "` 和 `"Work"`):表单里只出现一个按钮,按日历分类处理,用日历颜色。→ Task 4 测试 `merges a preset into the calendar chip ignoring case and spaces`。
4. 手写或残留的 `target_calendar` 指向已取消勾选的日历,或者根本不是日历地址:不移动;显示退回 href 所在日历的分类;新建事件按分类或默认日历落点。→ Task 3 测试 `ignores a target_calendar that is not a mapped calendar`;Task 6 测试 `skips an unchecked or junk target_calendar`;Task 7 测试 `does not move when target_calendar is the event's own calendar, unchecked, or junk`。
5. 同一次编辑既改了内容,又换了日历(换日历会清掉事件自带分类,内容哈希也随之改变):先在原位置推送改动,再用推送返回的新 etag 移动;改动推送失败时本轮不移动。→ Task 8 测试 `pushes the edit before moving and moves with the new etag` 和 `does not move when the edit push failed`(走 Task 9 时,用 Task 9 里的同名测试)。

---

### Task 1: iCloud 实测:日历颜色与跨日历移动

**由控制者和用户一起完成,不派子代理。** Step 3 起需要用户的测试 iCloud 账号、两个测试日历和一个自己能收信的测试邮箱。凭据只放在用户自己终端的环境变量里,不写进仓库、文档或对话。

**Files:**
- Create: `src/sync/move-policy.ts`
- Create: `tests/sync/move-policy.test.ts`
- Create: `scripts/probe-icloud-phase2.mjs`
- Create: `docs/superpowers/spikes/<实测日期>-icloud-color-move-spike.md`

**Interfaces:**
- Produces:

```ts
// src/sync/move-policy.ts
export interface MovePolicy {
  /** 带参与者的事件能否跨日历移动(只能用 MOVE)。由本任务的实测决定。 */
  attendeeMoveAllowed: boolean;
}
export const MOVE_POLICY: MovePolicy; // 先写 { attendeeMoveAllowed: false },Step 5 按实测改
/** organizer 非空(trim 后)或 attendees 至少一项。 */
export function hasParticipants(ev: Pick<AgendaEvent, "organizer" | "attendees">): boolean;
```

- [ ] **Step 1: `move-policy.ts` 与测试(TDD)**

```ts
import { describe, it, expect } from "vitest";
import { hasParticipants } from "../../src/sync/move-policy";

describe("hasParticipants", () => {
  it("is true with an organizer or any attendee", () => {
    expect(hasParticipants({ organizer: "mailto:me@x" })).toBe(true);
    expect(hasParticipants({ attendees: ["a@x"] })).toBe(true);
  });
  it("is false without either, or with blanks", () => {
    expect(hasParticipants({})).toBe(false);
    expect(hasParticipants({ organizer: " ", attendees: [] })).toBe(false);
  });
});
```

Run: `npx vitest run tests/sync/move-policy.test.ts`,先 FAIL,实现后 PASS。提交:`git commit -m "feat(sync): move policy and participant check"`。

- [ ] **Step 2: 探针脚本 `scripts/probe-icloud-phase2.mjs`**

只用 Node 18+ 原生 `fetch`,不加依赖。约定:
- 读环境变量 `OGENDA_PROBE_USER`、`OGENDA_PROBE_PASS`;写操作另需 `OGENDA_PROBE_CAL_A`、`OGENDA_PROBE_CAL_B`(完整日历 URL);参与者步骤另需 `OGENDA_PROBE_ATTENDEE`(测试邮箱)。
- 绝不打印密码和 `Authorization` 头。每个请求打印:方法、URL、状态码、`ETag`/`Location` 响应头、响应体前 500 字符。
- 任何写操作前,先对 A、B 各发一次 `PROPFIND`(Depth 0,`displayname`),两者的显示名都以 `Ogenda Probe` 开头才继续,否则退出。
- 只创建资源名为 `ogenda-probe-<步骤>-<时间戳>.ics`、UID 为 `ogenda-probe-<步骤>-<时间戳>@ogenda` 的事件,也只删除这些事件。
- 子命令:
  - `colors`:按 `src/main.ts` `caldavListCalendars` 的三步 PROPFIND 发现日历,第三步的 prop 里加 `<a:calendar-color xmlns:a="http://apple.com/ns/ical/"/>`。逐个打印日历 URL、显示名、`calendar-color` 原文(没有就打印 `(none)`)。
  - `move-plain`:在 A 里 PUT 一个普通事件 → 对它发 `MOVE`(`Destination` 为 B 下同名资源的绝对 URL,`Overwrite: F`,`If-Match` 用 PUT 返回的 etag)→ GET 目标(状态码、ETag、是否含原 UID)→ GET 源(状态码)→ 删除目标。
  - `put-dup`:在 A 里 PUT 普通事件 X → 在 B 里用另一个资源名 PUT 同一 UID 的事件 → 打印状态码和响应体 → 删除 A 里那份;如果 B 那次被拒,此时再 PUT 一次 B(即"先删后建")并打印 → 删除本步创建的所有资源。
  - `attendee-create`:在 A 里 PUT 一个带 `ORGANIZER:mailto:<OGENDA_PROBE_USER>` 和 `ATTENDEE;RSVP=TRUE:mailto:<OGENDA_PROBE_ATTENDEE>` 的事件,打印 href 和 etag。
  - `attendee-move <href> <etag>`:像 `move-plain` 一样 MOVE 到 B,打印状态码、ETag,再 GET 目标并打印其中的 `ORGANIZER`、`ATTENDEE` 行。
  - `attendee-cleanup <href> <etag>`:删除。运行前打印警告:删除可能给参与者发取消邮件,这封邮件不计入实测结论。

Run: `node --check scripts/probe-icloud-phase2.mjs`,无输出即通过。提交:`git commit -m "chore(spike): iCloud color and move probe script"`。

- [ ] **Step 3: 请用户准备并运行无邮件的步骤**

请用户:在测试账号的 Apple 日历里新建 `Ogenda Probe A`、`Ogenda Probe B` 两个日历;在自己的终端里设置环境变量;依次运行 `colors`、`move-plain`、`put-dup`。控制者读取终端输出,把结果记进 spike 文档(见 Step 5 的表)。

- [ ] **Step 4: 参与者步骤(先取得用户明确同意)**

这一步会给测试邮箱发一封真实的邀请邮件。用户同意后:
1. 运行 `attendee-create`,等测试邮箱收到邀请,记下时间。
2. 运行 `attendee-move`,记下时间。之后 10 分钟,请用户同时盯测试邮箱和测试账号的邮箱,任何新邮件(更新、取消、重新邀请)都算"发了邮件"。
3. 运行 `attendee-cleanup`。

- [ ] **Step 5: 写 spike 文档并定下结论**

文档至少包含下表,每格写实际观测(状态码、头、原文),不写推测:

| 项目 | 观测 |
|---|---|
| `calendar-color` 原文(每个日历) | |
| 普通事件 MOVE:状态码、是否返回 ETag、目标 GET 结果、源 GET 结果、移动后 etag 是否变化 | |
| 同 UID 在 B 里 PUT(A 里那份还在):状态码、响应体 | |
| 先删后建:状态码 | |
| 带参与者事件 MOVE:状态码、目标里的 ORGANIZER/ATTENDEE 是否保留 | |
| MOVE 后 10 分钟内两边邮箱是否收到任何邮件 | |

按下表定结论,写进文档末尾,并修改 `MOVE_POLICY`:

| 观测 | 结论 |
|---|---|
| 普通事件 MOVE 返回 2xx,目标 GET 200 且 UID 不变,源 GET 404 | 做 Task 8,跳过 Task 9 |
| 普通事件 MOVE 不满足上一条;同 UID 在 B 里 PUT 被接受 | 跳过 Task 8,做 Task 9 方案 A(先建后删) |
| 普通事件 MOVE 不满足;同 UID 在 B 里 PUT 被拒;先删后建成功 | 跳过 Task 8,做 Task 9 方案 B(先删后建) |
| 三种方式对普通事件都不行 | 停下,和用户商量,不继续执行后面的任务 |
| 带参与者事件 MOVE 满足第一行的条件,参与者信息保留,并且两边都没收到任何邮件 | `attendeeMoveAllowed: true` |
| 其他任何情况 | `attendeeMoveAllowed: false` |
| `calendar-color` 的格式不是 `#RRGGBB` 或 `#RRGGBBAA` | 在 Task 2 的 `normalizeCalendarColor` 测试里加上实测到的格式 |

在 `src/sync/move-policy.ts` 的注释里写上 spike 文档路径。提交:`git commit -m "docs(spike): iCloud calendar color and cross-calendar move results"`。

---

### Task 2: 设置数据:对应分类、颜色,发现时读取日历颜色

**Files:**
- Modify: `src/settings/settings.ts`(`SyncedCalendar`)
- Modify: `src/settings/calendars.ts`
- Modify: `src/connectors/caldav/parse-calendar-list.ts`
- Modify: `src/main.ts:338-343`(第三步 PROPFIND 的 prop)
- Modify: `src/sync/resolve-provider.ts`、`src/sync/bidirectional.ts`(`singleCalendarTarget`)、`src/settings/settings-tab.ts`(`refreshCalendarNames` 改名后的调用;只为通过类型检查的最小改动)
- Test: `tests/settings/calendars.test.ts`、`tests/connectors/caldav/parse-calendar-list.test.ts`

**Interfaces:**
- Consumes: `normalizeCalendarUrl`、`calendarOf`(`src/sync/calendar-scope.ts`)
- Produces:

```ts
// src/settings/settings.ts
export interface SyncedCalendar {
  url: string;
  name: string;
  /** 对应分类,trim 后保存;"" = 不对应。1.4.0 存下的条目没有这个字段,读入时补 ""。 */
  category: string;
  /** 服务器颜色快照(#rrggbb 小写),获取日历时刷新。 */
  color?: string;
  /** 用户在设置页取色器选的颜色(#rrggbb 小写),优先于 color,不会被服务器值替换。 */
  colorOverride?: string;
}

// src/connectors/caldav/parse-calendar-list.ts
export interface DiscoveredCalendar { name: string; url: string; color?: string } // 没有颜色时不带 color 键
/** "#RRGGBB" 或 "#RRGGBBAA"(不区分大小写)→ "#rrggbb";其他返回 undefined。 */
export function normalizeCalendarColor(raw: string): string | undefined;

// src/settings/calendars.ts
export interface CalendarCategory { url: string; category: string; color?: string } // color = colorOverride ?? color
export function sameCategory(a: string, b: string): boolean; // trim + toLowerCase 后相等
/** category trim 后非空的条目;容忍 category 为 undefined(视为 "")。 */
export function toCalendarCategories(cals: SyncedCalendar[]): CalendarCategory[];
/** syncProvider 不是 "icloud" 时返回 []。 */
export function calendarCategories(s: Pick<OgendaSettings, "syncProvider" | "icloudCalendars">): CalendarCategory[];
/** name 为空(trim 后)时返回 undefined。 */
export function calendarForCategory(name: string | undefined, cals: CalendarCategory[]): CalendarCategory | undefined;
export function setCalendarChecked(s: CalendarSettings, cal: { url: string; name: string; color?: string }, checked: boolean): void;
/** trim 后保存;和另一个已勾选日历的非空分类重名时不改并返回 false。 */
export function setCalendarCategory(s: CalendarSettings, url: string, category: string): boolean;
/** 写 colorOverride(转小写)。 */
export function setCalendarColor(s: CalendarSettings, url: string, hex: string): void;
/** 原 refreshCalendarNames 改名:更新 name 和 color 快照;不碰 category 和 colorOverride。 */
export function refreshFromDiscovery(s: CalendarSettings, discovered: DiscoveredCalendar[]): boolean;
```

规则:
- `sanitizeCalendarSettings`:`category` 是字符串就 trim 后保留,否则 `""`;`color`、`colorOverride` 必须匹配 `/^#[0-9a-f]{6}$/i`(存小写),否则丢弃;非空分类按列表顺序去重,后面重名的清成 `""`。
- `setCalendarChecked(..., true)` 新增日历时:`category` 默认取 `name.trim()`;这个名字为空或已被其他勾选日历用作分类时,存 `""`。`color` 取传入值。已勾选时只更新非空的 `name` 和传入的 `color`。
- `setManualDefaultUrl`:替换为新地址时(第一期 `dup !== cur` 以外、地址确实变了的分支),新条目 `category` 为 `""`,不带颜色;地址没变(`dup === cur`)时保留原条目的 `category`、`color`、`colorOverride`。
- `src/main.ts` 第三步 PROPFIND 的 body 改为在 `<d:prop>` 里加 `<a:calendar-color/>`,根元素加 `xmlns:a="http://apple.com/ns/ical/"`。
- 通用 CalDAV 和 `singleCalendarTarget` 产生的条目为 `{ url, name: "", category: "" }`。
- 机械改动:`tests/settings/calendars.test.ts` 里的 `refreshCalendarNames` 改名为 `refreshFromDiscovery`,断言不变。

- [ ] **Step 1: Write the failing tests**

`tests/connectors/caldav/parse-calendar-list.test.ts` 追加:

```ts
it("reads Apple calendar-color and drops the alpha byte", () => {
  const xml = `<multistatus xmlns="DAV:"><response><href>/home/</href><propstat><prop><displayname>家</displayname><resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><calendar-color xmlns="http://apple.com/ns/ical/">#1BADF8FF</calendar-color></prop></propstat></response></multistatus>`;
  expect(parseCalendarList(xml, "https://h/")).toEqual([{ name: "家", url: "https://h/home/", color: "#1badf8" }]);
});

describe("normalizeCalendarColor", () => {
  it("accepts #RRGGBB and #RRGGBBAA in any case", () => {
    expect(normalizeCalendarColor("#1BADF8FF")).toBe("#1badf8");
    expect(normalizeCalendarColor(" #1badf8 ")).toBe("#1badf8");
  });
  it("rejects anything else", () => {
    for (const raw of ["", "1BADF8", "#1BAD", "red"]) expect(normalizeCalendarColor(raw)).toBeUndefined();
  });
});
```

`tests/settings/calendars.test.ts` 追加:

```ts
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/settings/calendars.test.ts tests/connectors/caldav/parse-calendar-list.test.ts`
Expected: FAIL(新函数未定义)。

- [ ] **Step 3: 按 Interfaces 和规则实现**

`parseCalendarList` 读取 localName 为 `calendar-color` 的元素文本,经 `normalizeCalendarColor` 处理,有值才写 `color`。

- [ ] **Step 4: Run tests and build**

Run: `npx vitest run tests/settings tests/connectors/caldav && npm run build`
Expected: PASS,构建成功。

- [ ] **Step 5: Commit**

```bash
git add src/settings src/connectors/caldav/parse-calendar-list.ts src/main.ts src/sync/resolve-provider.ts src/sync/bidirectional.ts tests/settings tests/connectors/caldav
git commit -m "feat(settings): category and color per synced calendar, read iCloud calendar-color"
```

---

### Task 3: `target_calendar` 字段 + 显示分类 + 各视图配色

**Files:**
- Create: `src/agenda-panel/display-category.ts`
- Modify: `src/core/event.ts`(`AgendaEvent.targetCalendar`、`eventToFields`)
- Modify: `src/agenda-panel/local-to-event.ts`、`src/sync/plan.ts`(`fieldsToEvent` 加一行)
- Modify: `src/agenda-panel/event-form-fields.ts`(`buildEventFromFields` 带上 `targetCalendar: existing?.targetCalendar`,否则加进 `PANEL_CLEARABLE_FIELDS` 后,每次表单保存都会把它清掉;Task 4 再加 outcome 参数)
- Modify: `src/store/monthly-store.ts`(`PANEL_CLEARABLE_FIELDS`、`SYNC_CLEARABLE_FIELDS` 都加 `"target_calendar"`)
- Modify: `src/agenda-panel/colors.ts`、`src/agenda-panel/stats.ts`
- Modify: `src/agenda-panel/views/list-view.ts`、`day-view.ts`、`week-view.ts`、`month-view.ts`、`time-grid.ts`
- Modify: `src/agenda-panel/agenda-panel-view.ts`、`src/main.ts`(`registerView` 里传新 getter)
- Test: `tests/agenda-panel/display-category.test.ts`(新建)、`tests/agenda-panel/colors.test.ts`、`tests/core/event.test.ts`、`tests/agenda-panel/local-to-event.test.ts`、`tests/agenda-panel/event-form-fields.test.ts`、`tests/sync/plan.test.ts`、`tests/store/monthly-store.test.ts`、`tests/agenda-panel/stats.test.ts`、`tests/agenda-panel/views/list-view.test.ts`

**Interfaces:**
- Consumes: `CalendarCategory`、`calendarForCategory`、`calendarCategories`(Task 2);`calendarOf`
- Produces:

```ts
// src/core/event.ts —— AgendaEvent 新增
/** 同步元数据:用户在表单里选的目标日历(md 字段 target_calendar)。不参与 hashEvent。 */
targetCalendar?: string;

// src/agenda-panel/display-category.ts
/**
 * 依次取:自带分类(trim 后非空)→ targetCalendar 所在的已对应日历的分类 → href 所在的已对应日历的分类。
 * 都没有时返回 undefined。用 calendarOf(x, cals.map(c => c.url)) 判断归属。
 */
export function displayCategory(ev: Pick<AgendaEvent, "category" | "href" | "targetCalendar">, cals: CalendarCategory[]): string | undefined;

// src/agenda-panel/colors.ts
export interface ColorResolver {
  status(raw: string | undefined): StatusStyle;
  /** 分类名对应某个已对应日历且该日历有颜色时用日历颜色,否则 categoryColorFor。 */
  category(name: string | undefined): string;
  categoryPillBg(name: string | undefined): string; // hexToRgba(category(name), 0.15)
  /** displayCategory(ev, calendars) */
  eventCategory(ev: AgendaEvent): string | undefined;
}
export function createColorResolver(calendars?: CalendarCategory[]): ColorResolver; // 默认 []

// src/agenda-panel/stats.ts
export function computeStats(events: AgendaEvent[], local: LocalEvent[], monthAnchor: Date,
  categoryOf?: (ev: AgendaEvent) => string | undefined): AgendaStats; // 默认 (ev) => ev.category

// src/agenda-panel/agenda-panel-view.ts —— 构造函数在最后追加
private getCalendarCategories: () => CalendarCategory[] = () => [],
```

接线:
- 所有视图里 `colors.category(<event>.category)` 改为 `colors.category(colors.eventCategory(<event>))`;`list-view.ts` 的分类标签文字、颜色、底色都改用 `colors.eventCategory(ev)`(为 undefined 时不显示标签,同现在)。`stats-view.ts` 按分类名取色,不用改。
- `agenda-panel-view.ts`:`createColorResolver(this.getCalendarCategories())`;`computeStats(events, local, this.anchor, (ev) => colors.eventCategory(ev))`。
- `main.ts`:`registerView` 的构造参数末尾追加 `() => calendarCategories(this.settings)`。
- `agenda-text.ts` 不显示分类(已核对),不改。

- [ ] **Step 1: Write the failing tests**

`tests/agenda-panel/display-category.test.ts`:

```ts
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
```

`tests/agenda-panel/colors.test.ts` 追加:

```ts
describe("createColorResolver with mapped calendars", () => {
  const cals = [{ url: "https://h/work/", category: "Work", color: "#112233" }, { url: "https://h/health/", category: "Health" }];
  it("uses a mapped calendar's color for its category, any case", () => {
    const c = createColorResolver(cals);
    expect(c.category(" work")).toBe("#112233");
    expect(c.categoryPillBg("Work")).toBe("rgba(17, 34, 51, 0.15)");
  });
  it("falls back to the hash color when the mapped calendar has no color", () => {
    expect(createColorResolver(cals).category("Health")).toBe(categoryColorFor("Health"));
  });
  it("matches 1.4.0 colors and categories without mapped calendars", () => {
    const c = createColorResolver();
    expect(c.category("工作")).toBe(categoryColorFor("工作"));
    expect(c.eventCategory({ uid: "u", title: "t", start: "2026-12-01", origin: "synced", href: "https://h/work/a.ics" })).toBeUndefined();
    expect(c.eventCategory({ uid: "u", title: "t", start: "2026-12-01", origin: "synced", category: "工作" })).toBe("工作");
  });
});
```

`tests/core/event.test.ts` 追加:

```ts
it("stores target_calendar but leaves it out of the hash", () => {
  const base: AgendaEvent = { uid: "u", title: "t", start: "2026-12-01T09:00:00", origin: "local" };
  expect(eventToFields({ ...base, targetCalendar: "https://h/work/" }).target_calendar).toBe("https://h/work/");
  expect(hashEvent({ ...base, targetCalendar: "https://h/work/" })).toBe(hashEvent(base));
});
```

还要加(写法照各文件现有用例):
- `tests/agenda-panel/local-to-event.test.ts`:`carries target_calendar`,`fields.target_calendar` → `targetCalendar`。
- `tests/agenda-panel/event-form-fields.test.ts`:`keeps the existing target_calendar`,`buildEventFromFields(<任意字段>, { ...<已有事件>, targetCalendar: "https://h/health/" }, () => "new").targetCalendar` 等于 `"https://h/health/"`。
- `tests/sync/plan.test.ts`:`fieldsToEvent carries target_calendar`。
- `tests/store/monthly-store.test.ts`:`savePanelEvent removes target_calendar when the event has none` 和 `sync removes target_calendar when the event has none`,先写一个带 `targetCalendar` 的事件,再写一次不带的,文件里不再有 `target_calendar::`。
- `tests/agenda-panel/stats.test.ts`:`counts categories through categoryOf`,`computeStats(events, [], anchor, () => "Work").byCategory` 等于 `{ Work: <本月事件数> }`。
- `tests/agenda-panel/views/list-view.test.ts`:`labels an event with its display category`,用 `createColorResolver([{ url: "https://h/work/", category: "Work", color: "#112233" }])` 渲染一个 href 在 work 下、没有自带分类的事件,分类标签文字为 `Work`。

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/agenda-panel tests/core/event.test.ts tests/sync/plan.test.ts tests/store/monthly-store.test.ts`
Expected: 新增用例 FAIL。

- [ ] **Step 3: 按 Interfaces 和接线说明实现**

- [ ] **Step 4: Run tests and build**

Run: `npx vitest run tests/agenda-panel tests/core tests/sync tests/store && npm run build`
Expected: 全部 PASS(含 `tests/agenda-panel/agenda-panel-view.test.ts` 原样通过),构建成功。

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "feat(panel): show calendar-mapped categories and colors; add target_calendar field"
```

---

### Task 4: 表单:日历分类按钮、初值、换日历写入

**Files:**
- Modify: `src/agenda-panel/event-form-fields.ts`
- Modify: `src/agenda-panel/event-form-modal.ts`
- Modify: `src/agenda-panel/quick-add-modal.ts`
- Modify: `src/agenda-panel/agenda-panel-view.ts`(6 处 `new EventFormModal`)、`src/main.ts`(`new QuickAddModal`)
- Modify: `src/i18n/zh.ts`、`src/i18n/en.ts`
- Test: `tests/agenda-panel/event-form-fields.test.ts`

**Interfaces:**
- Consumes: `CalendarCategory`、`sameCategory`、`calendarForCategory`(Task 2);`displayCategory`、`getCalendarCategories`(Task 3);`MovePolicy`、`MOVE_POLICY`、`hasParticipants`(Task 1);`calendarOf`;`categoryColorFor`
- Produces:

```ts
// src/agenda-panel/event-form-fields.ts
export interface CategoryChip {
  value: string;          // 按钮文字,也是点选后填进输入框的值
  color: string;          // 日历颜色 ?? categoryColorFor(value)
  calendarUrl?: string;   // 日历分类按钮才有
  disabled: boolean;
}
export interface CategoryOutcome { category: string | undefined; targetCalendar: string | undefined }

/**
 * 先按顺序列预设分类;和某个日历分类 sameCategory 的预设,替换成该日历的按钮(文字用日历的分类)。
 * 再按日历顺序列出剩下的日历分类。
 * lockedHref 有值时,所在日历不是该 href 所在日历的日历按钮 disabled。
 */
export function categoryChips(predefined: string[], cals: CalendarCategory[], lockedHref: string | undefined): CategoryChip[];

/** 已有事件:displayCategory(existing, cals) ?? "";新事件:defaultCategory。 */
export function initialCategory(existing: AgendaEvent | null, defaultCategory: string, cals: CalendarCategory[]): string;

/** 有 href、hasParticipants、且 policy 不允许移动时返回 existing.href,否则 undefined。 */
export function lockedHrefFor(existing: AgendaEvent | null, policy: MovePolicy): string | undefined;

export function resolveCategoryField(
  typed: string,
  initial: string,
  existing: Pick<AgendaEvent, "category" | "targetCalendar" | "href"> | null,
  cals: CalendarCategory[],
  lockedHref: string | undefined,
): CategoryOutcome;

export function buildEventFromFields(fields: RawFormFields, existing: AgendaEvent | null,
  generateUid: () => string, outcome?: CategoryOutcome): AgendaEvent;
// outcome 省略时:category = fields.category.trim() || undefined,targetCalendar = existing?.targetCalendar(保持现有调用方行为)
```

`resolveCategoryField` 规则,按顺序:
1. `existing` 非空,且 `typed.trim() === initial.trim()`:原样返回 `{ category: existing.category, targetCalendar: existing.targetCalendar }`。
2. `cal = calendarForCategory(typed, cals)` 存在,并且 `lockedHref` 为空或 `calendarOf(lockedHref, [cal.url])` 有值:
   - `existing?.href` 已在 `cal` 里:`{ category: undefined, targetCalendar: undefined }`;
   - 否则:`{ category: undefined, targetCalendar: cal.url }`。
3. 其他:`{ category: typed.trim() || undefined, targetCalendar: undefined }`。

接线:
- `EventFormModal` 构造参数在 `defaultCategory` 后面插入 `private calendars: CalendarCategory[]`;构造时用 `initialCategory` 定 `fields.category`,并记住这个初值。"仅本次"覆盖(`overrideOccurrence` 非空)时,初值仍用 master 的 `initialCategory`,但保存时传给 `resolveCategoryField` 的 `existing` 为 `null`,`lockedHref` 为 `undefined`(覆盖事件是新事件)。
- 分类按钮改用 `categoryChips(getPredefinedCategories().map((p) => p.value), this.calendars, lockedHref)` 渲染。disabled 按钮不可点(加 `is-disabled` 类),只要有 disabled 按钮,就在按钮下方显示 `form.category.locked`。
- 保存时:`buildEventFromFields(fields, existingOrNull, generateUid, resolveCategoryField(...))`;`lockedHref = lockedHrefFor(existing, MOVE_POLICY)`。
- `QuickAddModal` 构造参数在 `defaultCategory` 后面插入 `private calendars: CalendarCategory[]`,原样传给 `EventFormModal`;`main.ts` 传 `calendarCategories(this.settings)`。`AgendaPanelView` 的 6 处传 `this.getCalendarCategories()`。
- 新文案 `form.category.locked`。建议 zh「带参与者的事件不能在这里换日历,请在 Apple 日历里更换」,en「Events with attendees can't change calendar here. Change it in Apple Calendar.」。

- [ ] **Step 1: Write the failing tests**

`tests/agenda-panel/event-form-fields.test.ts` 追加:

```ts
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
```

`baseFields()` 用文件里现有的表单字段构造方式;没有现成的,就在测试文件里写一个返回完整 `RawFormFields` 的小函数。

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/agenda-panel/event-form-fields.test.ts`
Expected: FAIL。

- [ ] **Step 3: 按 Interfaces、规则和接线实现,加 i18n 键**

- [ ] **Step 4: Run tests and build**

Run: `npx vitest run tests/agenda-panel tests/i18n && npm run build`
Expected: PASS,构建成功(TypeScript 会报出漏改的构造调用:新参数是数组,原位置的下一个参数是函数)。

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "feat(form): calendar category chips, display-category initial value, target_calendar on save"
```

---

### Task 5: 设置页:编辑对应分类和颜色

**Files:**
- Modify: `src/settings/settings-tab.ts`(iCloud 分区的日历行)
- Modify: `src/i18n/zh.ts`、`src/i18n/en.ts`
- Modify: `docs/manual-test-plan.md`(新增 T10 的设置部分)
- Test: `tests/i18n/i18n.test.ts`(不改,只需通过)

**Interfaces:**
- Consumes: `setCalendarCategory`、`setCalendarColor`、`refreshFromDiscovery`(Task 2);`categoryColorFor`
- Produces: 无新导出。

行为:
- 已勾选的日历行,在开关前面加一个文本框(对应分类)和一个取色器(`addColorPicker`)。未勾选的行只有开关(同现在)。
- 文本框只在 `change`(失焦或回车)时保存:`setCalendarCategory` 返回 false 时弹 `settings.icloud.category.duplicate`,并把输入框恢复成原值;成功时保存设置,并调用 `this.plugin.refreshOpenPanels()`。
- 取色器初值为 `colorOverride ?? color ?? categoryColorFor(category)`;只有用户改动时才调用 `setCalendarColor`,然后保存并刷新面板。
- 勾选一个发现到的日历时,把发现结果的 `color` 一起传给 `setCalendarChecked`。
- 改写两条已有文案的意思(措辞由实现者定):`settings.icloud.calendars.desc` 说明每个日历可以对应一个分类,对应后这个日历里的事件显示为该分类,选这个分类的新事件放进这个日历;`settings.icloud.default.desc` 说明默认日历只接收分类没有对应日历的新事件。
- 新文案:`settings.icloud.category.placeholder`(建议 zh「对应分类(留空则不对应)」)、`settings.icloud.category.duplicate`(带 `{name}`,建议 zh「分类「{name}」已对应另一个日历,未保存」)、`settings.icloud.color.tooltip`(建议 zh「日历颜色」)。
- `docs/manual-test-plan.md` 新增 T10(放在 T9 后面),设置部分至少包括:新勾选的日历分类默认等于日历名;改成和另一个日历重名会提示且不保存;改颜色后面板立即变色;重新获取日历只更新名字和服务器颜色,不动分类和自选颜色。

- [ ] **Step 1: 实现设置行和文案**

- [ ] **Step 2: Run checks**

Run: `npx vitest run tests/i18n && npm run build`
Expected: PASS,构建成功。

- [ ] **Step 3: Commit**

```bash
git add src/settings/settings-tab.ts src/i18n docs/manual-test-plan.md
git commit -m "feat(settings): edit each calendar's category and color"
```

---

### Task 6: 新建事件的落点

**Files:**
- Create: `src/sync/placement.ts`
- Modify: `src/sync/bidirectional.ts`(新建循环)
- Test: `tests/sync/placement.test.ts`(新建)、`tests/sync/bidirectional.test.ts`

**Interfaces:**
- Consumes: `SyncTarget`、`toCalendarCategories`、`calendarForCategory`、`calendarOf`
- Produces:

```ts
// src/sync/placement.ts
/**
 * 新建事件放进哪个日历,依次取:
 * 1. targetCalendar 所在的已勾选日历(calendarOf(targetCalendar, 勾选列表)),并且本轮拉取成功;
 * 2. calendarForCategory(ev.category, toCalendarCategories(target.calendars)),并且本轮拉取成功;
 * 3. target.defaultUrl。
 * 返回值是 target.calendars 里的原始 URL 串(第 3 步为 defaultUrl 原串)。
 */
export function createCalendarFor(ev: Pick<AgendaEvent, "category" | "targetCalendar">, target: SyncTarget, fetched: ReadonlySet<string>): string;
```

接线:新建循环里 `resourceUrl(createCalendarFor(ev, target, fetched), ev.uid)`;成功后写回本地的事件是 `{ ...ev, origin: "synced", href: url, etag: res.etag, targetCalendar: undefined }`。"有日历临时失败就整轮不新建"的门控不变。

- [ ] **Step 1: Write the failing tests**

`tests/sync/placement.test.ts`:

```ts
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
```

`tests/sync/bidirectional.test.ts` 的 `syncBidirectional across calendars` 里追加 `creates a new event in its mapped calendar and clears target_calendar`:目标里给 WORK 配分类 `工作`,本地写一个无 href、带 `- target_calendar:: https://cal.example/work/` 的块;同步后 PUT 的 URL 以 `https://cal.example/work/` 开头,笔记里有 `href::`,没有 `target_calendar::`。再加 `creates into the default calendar when nothing is mapped`,`TWO` 原样(日历没有 category),事件带 `category:: 工作`,PUT 的 URL 以 HOME 开头。

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/sync/placement.test.ts tests/sync/bidirectional.test.ts`
Expected: 新增用例 FAIL。

- [ ] **Step 3: 实现 `createCalendarFor` 并接进新建循环**

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/sync`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add src/sync/placement.ts src/sync/bidirectional.ts tests/sync
git commit -m "feat(sync): create new events in the calendar their category maps to"
```

---

### Task 7: `planSync` 识别跨日历移动

**Files:**
- Modify: `src/sync/plan.ts`
- Test: `tests/sync/plan.test.ts`

**Interfaces:**
- Consumes: `MovePolicy`、`MOVE_POLICY`、`hasParticipants`(Task 1);`fieldsToEvent` 已带 `targetCalendar`(Task 3)
- Produces:

```ts
export interface PlannedMove {
  event: AgendaEvent;  // fieldsToEvent(本地块),带 targetCalendar
  fromHref: string;    // 本轮服务器那份的 href(事件现在实际所在的位置)
  etag: string;        // 本轮服务器那份的 etag
  toCalendar: string;  // scope.calendarOf(targetCalendar) 的返回值(勾选列表里的原始串)
}
export interface SyncPlan {
  // ...现有字段
  move: PlannedMove[];
  /** 带参与者、target_calendar 指向另一个勾选日历,但 policy 不允许移动的事件。 */
  blockedMoves: AgendaEvent[];
}
export function planSync(server, local, tracked = {}, scope = SINGLE_CALENDAR_SCOPE, policy: MovePolicy = MOVE_POLICY): SyncPlan;
```

规则(只在第一个循环里,本地有 href 且本轮找到服务器那份 `s` 时判断):
- 记 `target = l.fields.target_calendar`、`toCal = target ? scope.calendarOf(target) : undefined`、`fromCal = scope.calendarOf(s.href ?? "")`、`wantsMove = toCal !== undefined && toCal !== fromCal`。
- 冲突(本地、服务器都改了):照旧进 `conflicts`,不进 `move`。`target_calendar` 随服务器版本丢失。
- 进 `applyServer` 的服务器事件:`target && toCal !== fromCal` 时带上 `targetCalendar: target`(保留未完成的移动请求),否则不带(已经在目标日历里了,清掉)。`pushUpdate` 照旧用 `fieldsToEvent`,本来就带。
- `wantsMove` 且不是冲突时:`hasParticipants(fieldsToEvent(l.fields)) && !policy.attendeeMoveAllowed` → 进 `blockedMoves`;否则 `scope.fetched.has(toCal)` 时进 `move`;目标日历本轮没拉到,什么都不做。
- 本地没有 href、或本轮没找到服务器那份的事件,不进 `move`。

- [ ] **Step 1: Write the failing tests**

在 `tests/sync/plan.test.ts` 末尾追加(`mkLocal` 用文件里现有的;Task 3 之后 `eventToFields` 会写出 `target_calendar`):

```ts
describe("planSync cross-calendar moves", () => {
  const HOME = "https://h/home/";
  const WORK = "https://h/work/";
  const HEALTH = "https://h/health/";
  const urls = [HOME, WORK, HEALTH];
  const scope = (fetched = urls): PlanScope => ({ calendarOf: (h) => calendarOf(h, urls), fetched: new Set(fetched), judgeDeletions: true });
  const allow = { attendeeMoveAllowed: true };
  const deny = { attendeeMoveAllowed: false };
  const s = serverEvent({ href: `${WORK}a.ics` });

  it("plans a move when target_calendar names another checked calendar", () => {
    const plan = planSync([s], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope(), deny);
    expect(plan.move).toEqual([expect.objectContaining({ fromHref: `${WORK}a.ics`, etag: '"e1"', toCalendar: HEALTH })]);
    expect(plan.move[0].event.targetCalendar).toBe(HEALTH);
    expect([plan.pushUpdate, plan.applyServer, plan.blockedMoves]).toEqual([[], [], []]);
  });
  it("does not move when target_calendar is the event's own calendar, unchecked, or junk", () => {
    for (const t of [WORK, "https://h/old/", "junk"]) {
      expect(planSync([s], [mkLocal({ ...s, targetCalendar: t })], {}, scope(), allow).move).toEqual([]);
    }
  });
  it("waits until the target calendar is fetched", () => {
    expect(planSync([s], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope([HOME, WORK]), allow).move).toEqual([]);
  });
  it("cancels the move on a conflict", () => {
    const l = mkLocal({ ...s, targetCalendar: HEALTH });
    l.fields.title = "本地改的";
    const plan = planSync([{ ...s, etag: '"e2"' }], [l], {}, scope(), allow);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.move).toEqual([]);
  });
  it("keeps target_calendar on a plain server update and still moves", () => {
    const plan = planSync([{ ...s, etag: '"e2"' }], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope(), allow);
    expect(plan.applyServer[0].targetCalendar).toBe(HEALTH);
    expect(plan.move[0].etag).toBe('"e2"');
  });
  it("drops target_calendar once the server copy is already in the target", () => {
    const plan = planSync([{ ...s, href: `${HEALTH}a.ics` }], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope(), allow);
    expect(plan.applyServer[0].targetCalendar).toBeUndefined();
    expect(plan.move).toEqual([]);
  });
  it("moves from where the server copy is now", () => {
    const plan = planSync([{ ...s, href: `${HOME}a.ics` }], [mkLocal({ ...s, targetCalendar: HEALTH })], {}, scope(), allow);
    expect(plan.move[0].fromHref).toBe(`${HOME}a.ics`);
  });
  it("blocks moving an event with participants unless the policy allows it", () => {
    const l = mkLocal({ ...s, attendees: ["a@x"], targetCalendar: HEALTH });
    const sv = { ...s, attendees: ["a@x"] };
    expect(planSync([sv], [l], {}, scope(), deny).blockedMoves.map((e) => e.uid)).toEqual(["a@x"]);
    expect(planSync([sv], [l], {}, scope(), deny).move).toEqual([]);
    expect(planSync([sv], [l], {}, scope(), allow).move).toHaveLength(1);
  });
});
```

文件顶部加 `import { calendarOf } from "../../src/sync/calendar-scope";`。

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/sync/plan.test.ts`
Expected: 新增用例 FAIL,旧用例 PASS。

- [ ] **Step 3: 按规则实现**

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/sync`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add src/sync/plan.ts tests/sync/plan.test.ts
git commit -m "feat(sync): plan cross-calendar moves from target_calendar"
```

---

### Task 8: 用 `MOVE` 执行移动(仅当 Task 1 结论为"做 Task 8")

**Files:**
- Modify: `src/net/dav-request.ts`(`destination`、`overwrite` 选项)
- Modify: `src/connectors/caldav/caldav-writer.ts`(`moveEvent`)
- Modify: `src/sync/bidirectional.ts`(`CalDavSource.moveEvent`、移动阶段、`SyncOptions.movePolicy`、摘要字段、提示)
- Modify: `src/main.ts`(source 接 `moveEvent`)
- Modify: `src/i18n/zh.ts`、`src/i18n/en.ts`
- Modify: `tests/fixtures/caldav-fixture.ts`(支持 `MOVE`)
- Test: `tests/sync/bidirectional.test.ts`、`tests/sync/multi-calendar-fixture.test.ts`

**Interfaces:**
- Consumes: `SyncPlan.move`、`SyncPlan.blockedMoves`(Task 7);`MOVE_POLICY`(Task 1)
- Produces:

```ts
// src/net/dav-request.ts —— opts 新增
destination?: string;      // → Destination 头
overwrite?: "T" | "F";     // → Overwrite 头

// src/connectors/caldav/caldav-writer.ts
async moveEvent(url: string, destination: string, ifMatch: string): Promise<{ status: number; etag?: string }>;
// davRequest({ url, method: "MOVE", destination, overwrite: "F", ifMatch, user, pass })

// src/sync/bidirectional.ts
export interface CalDavSource {
  // ...现有
  moveEvent(url: string, destination: string, ifMatch: string): Promise<{ status: number; etag?: string }>;
}
export interface SyncOptions { /* ...现有 */ movePolicy?: MovePolicy } // 默认 MOVE_POLICY,传给 planSync
export interface BidirectionalSummary { /* ...现有 */ moved: number; moveBlocked: number }
```

移动阶段(放在 pushUpdate 循环之后、新建循环之前),对每个 `plan.move`:
- 本轮这个 uid 的 pushUpdate 失败了(412、其他状态码或抛错):跳过,保留 `target_calendar`。
- `latest` = 本轮 `toApply` 里这个 uid 的最后一条,没有就用 `m.event`;`ifMatch = latest.etag ?? m.etag`。
- `destination = m.toCalendar.replace(/\/?$/, "/") + m.fromHref 的最后一段`(原样,不重新编码)。
- 先 `pace()`,再 `source.moveEvent(m.fromHref, destination, ifMatch)`,只试一次,失败留到下轮:
  - 2xx:`toApply.push(withBaseHash({ ...latest, href: destination, etag: res.etag ?? ifMatch, targetCalendar: undefined }))`,`moved++`,`flushIfDue()`。
  - 412:提示 `sync.moveSkipped`(`{title}`)。
  - 其他状态码:提示 `sync.moveFailed`(`{title, status}`),`console.error` 记 URL 和目标。
  - 抛错:提示 `sync.moveFailedNet`(`{title, msg}`)。
- `plan.blockedMoves` 非空时,每轮提示一次 `sync.moveBlocked`(`{titles}`,用 `、` 连接)。不修改这些事件。
- `moved > 0` 时另起一条提示 `sync.moved`(`{count}`)。`sync.complete` 的文案不改。
- 账本:移动成功的事件已在 `toApply` 里,现有的"toApply 覆盖账本"逻辑会记下新 href,不需要额外处理。

fixture 的 `MOVE`:源路径不存在 → 404;`If-Match` 不等于源 etag → 412;`Destination` 头的 pathname 必须在某个 collection 下,否则 404;目标已存在 → 412;成功时把事件挪到目标路径,etag 不变,回 201,不带 `ETag` 头。

新文案建议(zh):`sync.moved`「已把 {count} 个事件移到新日历」;`sync.moveSkipped`「未移动({title}):服务器版本已变,下次同步重试」;`sync.moveFailed`「移动失败({title}):HTTP {status},下次同步重试」;`sync.moveFailedNet`「移动失败({title}):{msg},下次同步重试」;`sync.moveBlocked`「带参与者的事件不会换日历,已忽略:{titles}。请在 Apple 日历里更换」。

机械改动:`tests/sync/bidirectional.test.ts` 里的 `fakeSource`、`multiSource`,以及 `tests/sync/multi-calendar-fixture.test.ts`、`tests/sync/provider-fixture.test.ts` 里的 source,补上 `moveEvent`(只在新用例里被调用)。

- [ ] **Step 1: Write the failing tests**

在 `tests/sync/bidirectional.test.ts` 的 `syncBidirectional across calendars` 里追加。在文件顶部 `DeleteCall` 旁边加 `interface MoveCall { url: string; destination: string; ifMatch: string }`,再给 `multiSource` 加可选的第三个参数 `moves: MoveCall[] = []` 和第四个参数 `moveStatus = { status: 201, etag: '"m1"' }`,`moveEvent` 把 `{ url, destination, ifMatch }` 记进 `moves` 并返回 `moveStatus`。

```ts
const HEALTH = { url: "https://cal.example/health/", name: "健康", category: "Health" };
const THREE = { calendars: [HOME, WORK, HEALTH], defaultUrl: HOME.url };
const allow = { ...fast, movePolicy: { attendeeMoveAllowed: true } };
const deny = { ...fast, movePolicy: { attendeeMoveAllowed: false } };
const addTarget = async (fs: InMemoryFileStore, url: string) =>
  fs.write(p, (await fs.read(p))!.replace("- uid:: w@x", `- uid:: w@x\n- target_calendar:: ${url}`));
const byUrl = (w = workEv) => ({ [HOME.url]: [homeEv], [WORK.url]: [w], [HEALTH.url]: [] });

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
  expect(JSON.parse((await fs.read("Agenda/.ogenda-sync-state.json"))!).tracked["w@x"].href).toBe(`${HEALTH.url}w.ics`);
});

it("uses the pre-move etag when MOVE returns none", async () => { /* moveStatus = { status: 201 },笔记里 etag 仍为 "e1" */ });

it("keeps target_calendar when MOVE fails", async () => {
  /* 分别用 { status: 412 }、{ status: 500 }、moveEvent 抛错 跑一轮:
     笔记仍有 target_calendar:: 和原 href;msgs 分别含 sync.moveSkipped / moveFailed / moveFailedNet 的中文 */
});

it("pushes the edit before moving and moves with the new etag", async () => {
  /* 加 target 的同时把标题改成「改过的工作」;putEvent 返回 { status: 204, etag: '"e2"' }。
     期望:先 PUT 到 WORK/w.ics,再 MOVE 且 ifMatch 为 "e2";笔记标题为「改过的工作」,href 在 HEALTH 下 */
});

it("does not move when the edit push failed", async () => {
  /* 同上,但 putEvent 返回 { status: 412 }:moves 为空,笔记仍有 target_calendar:: */
});

it("notifies once per round about participant events it will not move", async () => {
  /* workEv 带 attendees: ["a@x"],用 deny:moves 为空;msgs 里恰好一条含「工作的事」的 moveBlocked 提示;summary.moveBlocked 为 1 */
});
```

`tests/sync/multi-calendar-fixture.test.ts` 追加 `moves an event to another collection with MOVE`:先 `run()` 拉到 `/home/fixture.ics`;在笔记里给它加 `- target_calendar:: ${fixture.workCalendarUrl}`;再 `run()`。期望 `fixture.events` 里有 `/work/fixture.ics`、没有 `/home/fixture.ics`;笔记 href 以 `/work/fixture.ics` 结尾、没有 `target_calendar::`;`fixture.requests` 里有一条 `MOVE`,其 `destination` 头等于 `${fixture.workCalendarUrl}fixture.ics`、`overwrite` 头为 `F`。setup 里的 source 补 `moveEvent: (url, d, m) => writer.moveEvent(url, d, m)`。

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/sync`
Expected: 新增用例 FAIL,旧用例 PASS。

- [ ] **Step 3: 按 Interfaces 和移动阶段规则实现,接 `main.ts`,改 fixture,加 i18n 键**

- [ ] **Step 4: Run tests and build**

Run: `npx vitest run tests/sync tests/connectors tests/i18n && npm run build`
Expected: PASS,构建成功。

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "feat(sync): move events between calendars with WebDAV MOVE"
```

---

### Task 9: 用"先建后删"或"先删后建"执行移动(仅当 Task 1 结论为"做 Task 9")

和 Task 8 互斥。Interfaces、i18n 键、`SyncOptions.movePolicy`、摘要字段、`blockedMoves` 提示、"先推送改动再移动"的顺序、Task 8 Step 1 里除 MOVE 专属断言外的全部用例,都与 Task 8 相同,只是 `CalDavSource` 不加 `moveEvent`,改用现有的 `putEvent`/`deleteEvent`。带参与者的事件此时一律进 `blockedMoves`(Task 1 结论保证 `attendeeMoveAllowed` 为 false;移动阶段再加一道保险:`hasParticipants` 的事件跳过,不建不删)。

**Files:** 同 Task 8,但不改 `dav-request.ts`、`caldav-writer.ts`;另改 `src/store/sync-state.ts`(仅方案 A)、`src/sync/multi-fetch.ts`(仅方案 A)、`src/store/monthly-store.ts`(仅方案 B)。

**方案 A:先建后删**
- `SyncState` 增加 `pendingDeletes?: { uid: string; href: string; etag: string }[]`;`writeSyncState` 写回本轮剩下的列表。
- 移动:`putEvent(resourceUrl(m.toCalendar, uid), ics)`。失败:保留 `target_calendar`,提示 `sync.moveFailed` / `sync.moveFailedNet`。成功:本地写新 href/etag,清 `target_calendar`,`moved++`;然后 `deleteEvent(m.fromHref, ifMatch)`。2xx 或 404 算删掉;其他情况把 `{ uid, href: m.fromHref, etag: ifMatch }` 加进 `pendingDeletes`。
- `fetchAllCalendars` 增加参数 `ignoreHrefs: ReadonlySet<string>`(规范化后比较)。命中的事件不进 `server`,不参与重复判断,单独放进返回值的 `ignored: AgendaEvent[]`。
- 每轮在删除循环之后,重试 `pendingDeletes`:`If-Match` 用本轮 `ignored` 里同 href 的 etag,没有就用记录的 etag;2xx 或 404 从列表移除;其他情况保留,提示一次 `sync.moveCleanupFailed`(新键,带 `{title}`)。
- 额外测试:`keeps the new copy and retries deleting the old one`(第一轮 PUT 成功、DELETE 返回 500;第二轮服务器两个日历都有这个 uid,不提示重复,不产生新的移动,并重试 DELETE 成功后 `pendingDeletes` 为空)。

**方案 B:先删后建**
- 移动:`deleteEvent(m.fromHref, ifMatch)`。失败:保留 `target_calendar`,提示。成功:`putEvent(resourceUrl(m.toCalendar, uid), ics)`;成功则本地写新 href/etag,清 `target_calendar`,`moved++`。
- PUT 失败:`MonthlyStore` 新增 `detach(uids: string[]): Promise<void>`,删掉这些块的 `href`、`etag`、`base_hash` 字段,`origin` 改为 `local`;`target_calendar` 保留。这个 uid 从本轮新账本里删掉,否则下一轮会被判成"服务器已删"。下一轮它作为新建事件,按 `target_calendar` 落到目标日历。
- 额外测试:`recreates the event next round when the new copy could not be created`(第一轮 DELETE 成功、PUT 返回 500:笔记没有 `href::`,仍有 `target_calendar::`,账本没有这个 uid;第二轮 PUT 到目标日历,只有一份)。

**fixture 端到端(两个方案都要):** `tests/sync/multi-calendar-fixture.test.ts` 追加 `moves an event to another collection by re-creating it`:步骤同 Task 8 的 fixture 用例,期望 `fixture.events` 里只有 `/work/` 下的一份、`/home/fixture.ics` 已不在,笔记 href 在 `/work/` 下、没有 `target_calendar::`,`fixture.requests` 里没有 `MOVE`。fixture 的 PUT 不检查跨 collection 的 UID 重复,方案 A 能直接跑通;方案 B 不需要改 fixture。

- [ ] **Step 1: 按所选方案写失败的测试(Task 8 的通用用例 + 本方案的额外测试 + fixture 端到端)**
- [ ] **Step 2: Run `npx vitest run tests/sync`,确认新增用例 FAIL**
- [ ] **Step 3: 实现所选方案,接 `main.ts`,加 i18n 键**
- [ ] **Step 4: Run `npx vitest run tests/sync tests/store tests/i18n && npm run build`,确认 PASS**
- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "feat(sync): move events between calendars by re-creating them"
```

---

### Task 10: 文档、全量验证与真机验收

**Files:**
- Modify: `README.md`、`README.en.md`(iCloud 部分)
- Modify: `docs/manual-test-plan.md`(T10 补上表单和移动部分)

- [ ] **Step 1: README**

中英文 README 的 iCloud 部分各加一小节:日历可以对应分类;对应后事件按日历显示分类和颜色;表单里选日历分类会把事件移到那个日历;带参与者的事件能否移动按 Task 1 结论写(不能时写明"请在 Apple 日历里更换");默认日历只接收分类没有对应日历的新事件。

- [ ] **Step 2: 手动测试计划**

T10 补上:表单里出现日历分类按钮且带颜色;和预设同名只出现一个;已有事件打开时分类显示为日历分类,不改直接保存,笔记不变;选另一个日历的分类保存后,同步一次事件换了日历且只有一份;带参与者的事件按钮不可选并显示提示(或按 Task 1 结论可移动)。

- [ ] **Step 3: 全量验证**

Run: `npm test && npm run build`
Expected: 全部 PASS,构建成功。把测试文件数和用例数写进交付说明。

- [ ] **Step 4: 提交**

```bash
git add README.md README.en.md docs/manual-test-plan.md
git commit -m "docs: calendar-category mapping"
```

- [ ] **Step 5: 真机验收(用户参与)**

按 spec §5:在测试账号的 Apple 日历里建 Work、Health 两个日历,在 Ogenda 里勾选并对应分类;确认面板显示正确的分类和颜色;在表单里把一个事件从 Work 改到 Health,同步后 Apple 端事件换了日历,并且只有一份;再按 `docs/manual-test-plan.md` T10 走一遍。结果记进交付说明,未做的项写明。
