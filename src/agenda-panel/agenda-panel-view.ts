// src/agenda-panel/agenda-panel-view.ts
import { ItemView, WorkspaceLeaf, Modal, Notice, setIcon } from "obsidian";
import { AgendaEvent } from "../core/event";
import { MonthlyStore } from "../store/monthly-store";
import { expandOccurrences, EventOccurrence, parseLocalDate } from "./occurrences";
import { startOfWeek, startOfDay, addDays, monthGridWeeks, toDateKey } from "./date-grid";
import { openEventSource } from "./navigate";
import { todayInTimezone } from "./timezone";
import { computeStats } from "./stats";
import { EventFormModal } from "./event-form-modal";
import { RecurrenceChoiceModal, RecurrenceChoice } from "./recurrence-choice-modal";
import { renderListView } from "./views/list-view";
import { renderDayView } from "./views/day-view";
import { renderWeekView } from "./views/week-view";
import { renderMonthView } from "./views/month-view";
import { renderStatsView } from "./views/stats-view";
import { renderMiniCalendar, monthsToFill, daysWithEvents } from "./mini-calendar";
import { localToEvent } from "./local-to-event";
import { createColorResolver } from "./colors";
import { CalendarCategory } from "../settings/calendars";
import { formatDate, formatWeek, formatMonth } from "./date-format";
import { getLanguage, t } from "../i18n";
import { isAtToday, shiftAnchorFor } from "./today-nav";
import { minutesToIso, shiftEventTimes, shiftEventEnd, shiftEventToDay, shiftAllDayEvent } from "./day-grid";
import { TimeSegment } from "./time-segments";

export const AGENDA_PANEL_VIEW_TYPE = "ogenda-agenda-panel";

type Tab = "list" | "day" | "week" | "month" | "stats";
export type SyncStatus = "idle" | "syncing" | "success" | "error";

export class AgendaPanelView extends ItemView {
  private tab: Tab = "list";
  private anchor: Date;
  private icsWarned = false;
  private renderId = 0;
  private renderedWeek = "";

  constructor(
    leaf: WorkspaceLeaf,
    private getStore: () => MonthlyStore,
    private getFolder: () => string,
    private timezone: string | undefined,
    private triggerSync: () => Promise<void>,
    private getSyncProvider: () => string,
    private getDefaultCategory: () => string,
    private getDefaultReminder: () => number,
    private getSegments: () => TimeSegment[],
    private getSyncStatus: () => SyncStatus = () => "idle",
    private getCalendarCategories: () => CalendarCategory[] = () => [],
    private getCheckedCalendarUrls: () => string[] = () => [],
  ) {
    super(leaf);
    this.anchor = this.safeToday();
  }

  private safeToday(): Date {
    try {
      return todayInTimezone(this.timezone);
    } catch {
      return new Date();
    }
  }

  getViewType(): string {
    return AGENDA_PANEL_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("view.title");
  }

  async onOpen(): Promise<void> {
    await this.render();
  }

  rerender(): void {
    void this.render();
  }

  private rangeForTab(): { start: Date; end: Date } {
    if (this.tab === "day") {
      const start = new Date(this.anchor.getFullYear(), this.anchor.getMonth(), this.anchor.getDate());
      return { start, end: addDays(start, 1) };
    }
    if (this.tab === "week") {
      const start = startOfWeek(this.anchor);
      return { start, end: addDays(start, 7) };
    }
    if (this.tab === "month") {
      const weeks = monthGridWeeks(this.anchor);
      return { start: weeks[0][0], end: addDays(weeks[weeks.length - 1][6], 1) };
    }
    // list: from the anchor date onward, 60-day rolling window
    const start = new Date(this.anchor.getFullYear(), this.anchor.getMonth(), this.anchor.getDate());
    return { start, end: addDays(start, 60) };
  }

  /** Under an ICS (read-only) subscription, warn once that local edits won't sync back. */
  private maybeWarnIcsReadonly(): void {
    if (this.getSyncProvider() === "ics" && !this.icsWarned) {
      this.icsWarned = true;
      new Notice(t("notice.icsReadonly"), 10000);
    }
  }

  private async saveEvent(event: AgendaEvent): Promise<void> {
    await this.getStore().savePanelEvent(event);
    this.maybeWarnIcsReadonly();
    void this.triggerSync();
    await this.render();
  }

  /** 把两个事件(如重复事件 master + 单次覆盖)一起落盘并同步。 */
  private async saveEvents(events: AgendaEvent[]): Promise<void> {
    for (const ev of events) await this.getStore().savePanelEvent(ev);
    this.maybeWarnIcsReadonly();
    void this.triggerSync();
    await this.render();
  }

  private confirmDelete(event: AgendaEvent): void {
    // Plain Modal, not ConfirmationModal — that API needs Obsidian 1.13.0+ and
    // silently throws (no dialog, no error) on older installs.
    const modal = new Modal(this.app);
    modal.setTitle(t("confirm.delete.title"));
    modal.contentEl.createEl("p", { text: t("confirm.delete.body", { title: event.title }) });
    const buttonRow = modal.contentEl.createDiv({ cls: "ogenda-form-buttons" });
    const cancelBtn = buttonRow.createEl("button", { text: t("common.cancel") });
    cancelBtn.addEventListener("click", () => modal.close());
    const deleteBtn = buttonRow.createEl("button", { text: t("common.delete"), cls: "mod-warning" });
    deleteBtn.addEventListener("click", () => {
      modal.close();
      void (async () => {
        await this.getStore().removeByUid([event.uid]);
        this.maybeWarnIcsReadonly();
        void this.triggerSync();
        await this.render();
      })();
    });
    modal.open();
  }

  // --- 重复事件(功能2)--- 

  /** 编辑某个 occurrence:重复事件先问「仅本次/全部」,普通事件直接开表单。 */
  private openOccurrenceEditor(occ: EventOccurrence): void {
    if (!occ.event.rrule) {
      this.openFormForEvent(occ.event);
      return;
    }
    new RecurrenceChoiceModal(this.app, occ, (choice) => this.handleRecurrenceChoice(occ, choice)).open();
  }

  private handleRecurrenceChoice(occ: EventOccurrence, choice: RecurrenceChoice): void {
    if (choice === "all") {
      this.openFormForEvent(occ.event);
      return;
    }
    if (choice === "deleteThisOccurrence") {
      this.excludeOccurrence(occ);
      return;
    }
    // 仅本次:表单预填本次时间,保存时生成独立覆盖事件 + 给 master 加 EXDATE
    new EventFormModal(
      this.app,
      occ.event,
      undefined,
      false,
      this.getDefaultCategory(),
      this.getCalendarCategories(),
      (override) => void this.createOccurrenceOverride(occ, override),
      undefined,
      undefined,
      this.getDefaultReminder(),
      occ,
    ).open();
  }

  /** 保存「仅本次」覆盖:master 增加 EXDATE,override 作为新本地事件落盘。 */
  private async createOccurrenceOverride(occ: EventOccurrence, override: AgendaEvent): Promise<void> {
    const master: AgendaEvent = {
      ...occ.event,
      exdates: [...(occ.event.exdates ?? []), occ.start],
    };
    await this.saveEvents([master, override]);
    new Notice(t("recur.overrideCreated"));
  }

  /** 「跳过本次」:只给 master 加 EXDATE。 */
  private async excludeOccurrence(occ: EventOccurrence): Promise<void> {
    const master: AgendaEvent = {
      ...occ.event,
      exdates: [...(occ.event.exdates ?? []), occ.start],
    };
    await this.saveEvents([master]);
    new Notice(t("recur.excluded"));
  }

  private openFormForEvent(event: AgendaEvent): void {
    new EventFormModal(
      this.app,
      event,
      undefined,
      false,
      this.getDefaultCategory(),
      this.getCalendarCategories(),
      (updated) => void this.saveEvent(updated),
      () => void openEventSource(this.app, this.getFolder(), event),
      () => this.confirmDelete(event),
      this.getDefaultReminder(),
      null,
      undefined,
      undefined,
      this.getCheckedCalendarUrls(),
    ).open();
  }

  private openNewEventForm(day: Date, startMin?: number, endMin?: number): void {
    const start = startMin !== undefined ? minutesToIso(day, startMin) : undefined;
    const end = startMin !== undefined && endMin !== undefined ? minutesToIso(day, endMin) : undefined;
    new EventFormModal(
      this.app,
      null,
      start,
      false,
      this.getDefaultCategory(),
      this.getCalendarCategories(),
      (created) => void this.saveEvent(created),
      undefined,
      undefined,
      this.getDefaultReminder(),
      null,
      end,
    ).open();
  }

  /** 拖动/改时长/跨日移动后的保存入口:重复事件先问「仅本次/全部」。 */
  private applyTimeChange(
    occ: EventOccurrence,
    shifted: { start: string; end?: string },
    mode: "move" | "resize",
  ): void {
    if (!occ.event.rrule) {
      const updated: AgendaEvent = { ...occ.event, start: shifted.start, end: shifted.end };
      void this.saveEvent(updated);
      return;
    }
    new RecurrenceChoiceModal(this.app, occ, (choice) => {
      if (choice === "all") {
        const updated: AgendaEvent = { ...occ.event, start: shifted.start, end: shifted.end };
        void this.saveEvent(updated);
        return;
      }
      if (choice === "deleteThisOccurrence") {
        this.excludeOccurrence(occ);
        return;
      }
      // 仅本次:用平移后的 master 时间合成一个"假 occurrence"预填表单;
      // EXDATE 排除的仍是原实例(occ.start),覆盖事件用表单里的新时间。
      const syntheticOcc: EventOccurrence = { event: occ.event, start: shifted.start, end: shifted.end };
      new EventFormModal(
        this.app,
        occ.event,
        undefined,
        false,
        this.getDefaultCategory(),
        this.getCalendarCategories(),
        (override) => void this.createOccurrenceOverride(occ, override),
        undefined,
        undefined,
        this.getDefaultReminder(),
        syntheticOcc,
      ).open();
    }).open();
  }

  private async render(): Promise<void> {
    const renderId = ++this.renderId;
    const weekKey = this.tab === "week" ? toDateKey(startOfWeek(this.anchor)) : "";
    // Keep the visible DOM (and its scroll position) intact while reading events.
    const container = document.createElement("div");

    const head = container.createDiv({ cls: "ogenda-panel-head" });
    const tabs = head.createDiv({ cls: "ogenda-panel-tabs" });
    const tabDefs: { key: Tab; label: string }[] = [
      { key: "list", label: t("view.tab.list") },
      { key: "day", label: t("view.tab.day") },
      { key: "week", label: t("view.tab.week") },
      { key: "month", label: t("view.tab.month") },
      { key: "stats", label: t("view.tab.stats") },
    ];
    for (const t of tabDefs) {
      const el = tabs.createDiv({ cls: "ogenda-panel-tab" + (this.tab === t.key ? " active" : ""), text: t.label });
      el.addEventListener("click", () => {
        this.tab = t.key;
        void this.render();
      });
    }

    const nav = head.createDiv({ cls: "ogenda-panel-nav" });
    const prev = nav.createSpan({ cls: "ogenda-navbtn", text: "‹" });
    prev.addEventListener("click", () => {
      this.anchor = this.shiftAnchor(-1);
      void this.render();
    });
    const lang = getLanguage();
    let navLabel: string;
    if (this.tab === "week") navLabel = formatWeek(this.anchor, lang);
    else if (this.tab === "month") navLabel = formatMonth(this.anchor, lang);
    else {
      const isToday = startOfDay(this.anchor).getTime() === startOfDay(this.safeToday()).getTime();
      navLabel = isToday ? `${t("panel.today")} · ${formatDate(this.anchor, lang)}` : formatDate(this.anchor, lang);
    }
    const todayBtn = nav.createSpan({ cls: "ogenda-navbtn ogenda-navtoday", text: navLabel });
    todayBtn.addEventListener("click", () => {
      this.anchor = this.safeToday();
      void this.render();
    });
    const next = nav.createSpan({ cls: "ogenda-navbtn", text: "›" });
    next.addEventListener("click", () => {
      this.anchor = this.shiftAnchor(1);
      void this.render();
    });
    if (!isAtToday(this.tab, this.anchor, this.safeToday())) {
      const todayJump = nav.createSpan({ cls: "ogenda-navtoday-btn", text: t("panel.today") });
      todayJump.addEventListener("click", () => {
        this.anchor = this.safeToday();
        void this.render();
      });
    }

    const body = container.createDiv({ cls: "ogenda-panel-body" });
    try {
      const { events: local, skipped } = await this.getStore().readEvents();
      if (renderId !== this.renderId) return;
      if (skipped > 0) new Notice(t("notice.unreadableBlocks", { count: skipped }), 10000);
      const events: AgendaEvent[] = local.map(localToEvent);
      const colors = createColorResolver(this.getCalendarCategories());
      const newBtn = head.createDiv({ cls: "ogenda-panel-newbtn", text: t("panel.newEvent") });
      newBtn.addEventListener("click", () => {
        new EventFormModal(
          this.app,
          null,
          toDateKey(this.anchor),
          false,
          this.getDefaultCategory(),
          this.getCalendarCategories(),
          (created) => void this.saveEvent(created),
          undefined,
          undefined,
          this.getDefaultReminder(),
        ).open();
      });

      const syncBtn = head.createDiv({ cls: "ogenda-panel-syncbtn" });
      setIcon(syncBtn, "refresh-cw");
      const syncStatus = this.getSyncStatus();
      const syncLabel =
        syncStatus === "syncing"
          ? t("panel.syncing")
          : syncStatus === "success"
            ? t("panel.syncSuccess")
            : syncStatus === "error"
              ? t("panel.syncError")
              : t("panel.sync");
      syncBtn.createSpan({ text: syncLabel });
      syncBtn.setAttr("aria-label", syncLabel);
      if (this.getSyncProvider() === "none") {
        syncBtn.addClass("ogenda-disabled");
      } else {
        syncBtn.addEventListener("click", () => void this.triggerSync());
      }

      const onEmptyClick = (day: Date) => {
        new EventFormModal(
          this.app,
          null,
          toDateKey(day),
          false,
          this.getDefaultCategory(),
          this.getCalendarCategories(),
          (created) => void this.saveEvent(created),
          undefined,
          undefined,
          this.getDefaultReminder(),
        ).open();
      };
      const onMoveToDay = (occ: EventOccurrence, toDay: Date) => {
        const fromDay = startOfDay(parseLocalDate(occ.event.start));
        const shifted = occ.event.allDay
          ? shiftAllDayEvent(occ.event, fromDay, toDay)
          : shiftEventToDay(occ.event, fromDay, toDay);
        this.applyTimeChange(occ, shifted, "move");
      };
      const timeGridHandlers = {
        onSlotClick: (day: Date, minutes: number) => this.openNewEventForm(day, minutes),
        onRangeCreate: (day: Date, startMin: number, endMin: number) => this.openNewEventForm(day, startMin, endMin),
        onMoveEvent: (occ: EventOccurrence, delta: number) => this.applyTimeChange(occ, shiftEventTimes(occ.event, delta), "move"),
        onResizeEvent: (occ: EventOccurrence, delta: number) => this.applyTimeChange(occ, shiftEventEnd(occ.event, delta), "resize"),
      };
      // 时间线分区(设置里配置;空 = 不显示)
      const segments = this.getSegments();

      if (this.tab === "stats") {
        // Anchor stats on the shown month via this.anchor — NOT rangeForTab().start, which is
        // the month grid's first cell and sits in the PREVIOUS month whenever the 1st isn't a
        // Monday, silently reporting the wrong month.
        renderStatsView(body, computeStats(events, local, this.anchor, (ev) => colors.eventCategory(ev)), colors);
      } else {
        const { start, end } = this.rangeForTab();
        const occurrences = expandOccurrences(events, start, end);
        if (this.tab === "list") renderListView(body, occurrences, (occ) => this.openOccurrenceEditor(occ), colors);
        else if (this.tab === "day") {
          const dayWrap = body.createDiv({ cls: "ogenda-day-layout" });
          const dayMain = dayWrap.createDiv({ cls: "ogenda-day-main" });
          const daySide = dayWrap.createDiv({ cls: "ogenda-day-side" });
          renderDayView(
            dayMain,
            occurrences,
            (occ) => this.openOccurrenceEditor(occ),
            colors,
            timeGridHandlers,
            this.anchor,
            segments,
          );
          // Measure the panel's scroll viewport (.view-content = this.contentEl, height-constrained
          // by the leaf), NOT daySide — daySide sits in a stretch flex row and reports the day's
          // event-stack height, which would tie the month count to how many events the day has.
          const monthCount = monthsToFill(this.contentEl.clientHeight);
          const shift = monthCount >= 2 ? 1 : 0;
          const miniStart = new Date(this.anchor.getFullYear(), this.anchor.getMonth() - shift, 1);
          const miniEnd = new Date(this.anchor.getFullYear(), this.anchor.getMonth() - shift + monthCount, 1);
          const miniOccs = expandOccurrences(events, miniStart, miniEnd);
          renderMiniCalendar(
            daySide,
            this.anchor,
            (day) => {
              this.anchor = day;
              void this.render();
            },
            { monthCount, eventDays: daysWithEvents(miniOccs), today: this.safeToday() },
          );
        } else if (this.tab === "week")
          renderWeekView(
            body,
            occurrences,
            this.anchor,
            (occ) => this.openOccurrenceEditor(occ),
            timeGridHandlers,
            colors,
            onMoveToDay,
            segments,
          );
        else
          renderMonthView(
            body,
            occurrences,
            this.anchor,
            (occ) => this.openOccurrenceEditor(occ),
            onEmptyClick,
            colors,
            onMoveToDay,
          );
      }
      // Read the latest position just before replacement: the user may have
      // scrolled again while save/sync was pending. Navigation to another week resets it.
      const previousWeek = this.renderedWeek === weekKey
        ? this.contentEl.querySelector<HTMLElement>(".ogenda-week-scroll") : null;
      const scrollLeft = previousWeek?.scrollLeft ?? 0;
      const scrollTop = previousWeek ? this.contentEl.scrollTop : 0;
      this.contentEl.addClass("ogenda-panel");
      this.contentEl.replaceChildren(...Array.from(container.childNodes));
      this.renderedWeek = weekKey;
      const weekScroll = this.contentEl.querySelector<HTMLElement>(".ogenda-week-scroll");
      if (weekScroll) {
        weekScroll.scrollLeft = scrollLeft;
        this.contentEl.scrollTop = scrollTop;
      }
    } catch (e) {
      new Notice(t("notice.panelLoadError", { msg: (e as Error).message }));
      console.error("[ogenda] agenda panel render error", e);
    }
  }

  private shiftAnchor(dir: 1 | -1): Date {
    return shiftAnchorFor(this.tab, this.anchor, dir);
  }

}
