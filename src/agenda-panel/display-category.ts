import { AgendaEvent } from "../core/event";
import { CalendarCategory } from "../settings/calendars";
import { calendarOf } from "../sync/calendar-scope";

/**
 * 依次取:自带分类(trim 后非空)→ targetCalendar 所在的已对应日历的分类 → href 所在的已对应日历的分类。
 * 都没有时返回 undefined。只在展示时推导,不写回笔记。
 */
export function displayCategory(
  ev: Pick<AgendaEvent, "category" | "href" | "targetCalendar">,
  cals: CalendarCategory[],
): string | undefined {
  if (ev.category && ev.category.trim() !== "") return ev.category;
  const urls = cals.map((c) => c.url);
  for (const x of [ev.targetCalendar, ev.href]) {
    if (!x) continue;
    const url = calendarOf(x, urls);
    const cal = url === undefined ? undefined : cals.find((c) => c.url === url);
    if (cal) return cal.category;
  }
  return undefined;
}
