import { AgendaEvent } from "../core/event";
import { calendarForCategory, toCalendarCategories } from "../settings/calendars";
import { calendarOf } from "./calendar-scope";
import type { SyncTarget } from "./bidirectional";

/**
 * 新建事件放进哪个日历,依次取:
 * 1. targetCalendar 所在的已勾选日历,并且本轮拉取成功;
 * 2. 事件自己的分类对应的日历,并且本轮拉取成功;
 * 3. target.defaultUrl。
 * 返回值是 target.calendars 里的原始 URL 串(第 3 步为 defaultUrl 原串)。
 */
export function createCalendarFor(
  ev: Pick<AgendaEvent, "category" | "targetCalendar">,
  target: SyncTarget,
  fetched: ReadonlySet<string>,
): string {
  if (ev.targetCalendar) {
    const hit = calendarOf(ev.targetCalendar, target.calendars.map((c) => c.url));
    if (hit && fetched.has(hit)) return hit;
  }
  const mapped = calendarForCategory(ev.category ?? "", toCalendarCategories(target.calendars))?.url;
  if (mapped && fetched.has(mapped)) return mapped;
  return target.defaultUrl;
}
