import { AgendaEvent } from "../../core/event";
import { EventOccurrence, parseLocalDate } from "../occurrences";
import { ColorResolver, createColorResolver, statusStyle } from "../colors";
import { formatDayShort } from "../date-format";
import { getLanguage, t } from "../../i18n";

const STATUS_ORDER = ["confirmed", "tentative", "cancelled"];

interface StatusGroup {
  key: string;
  items: EventOccurrence[];
}

function groupByStatus(occurrences: EventOccurrence[]): StatusGroup[] {
  const buckets = new Map<string, EventOccurrence[]>();
  for (const occ of occurrences) {
    const key = occ.event.status?.trim() || "";
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(occ);
  }
  for (const items of buckets.values()) {
    items.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  }
  const knownKeys = STATUS_ORDER.filter((s) => buckets.has(s));
  const otherKeys = [...buckets.keys()].filter((k) => k !== "" && !STATUS_ORDER.includes(k)).sort();
  const orderedKeys = [...knownKeys, ...otherKeys];
  if (buckets.has("")) orderedKeys.push("");
  return orderedKeys.map((key) => ({ key, items: buckets.get(key)! }));
}

function formatTime(occ: EventOccurrence): string {
  if (occ.event.allDay) return t("view.allDay");
  const hhmm = (iso?: string) => (iso ? iso.slice(11, 16) : "");
  const s = hhmm(occ.start);
  const e = hhmm(occ.end);
  return e ? `${s}–${e}` : s;
}

export function renderListView(
  container: HTMLElement,
  occurrences: EventOccurrence[],
  onEventClick: (occ: EventOccurrence) => void,
  colors: ColorResolver = createColorResolver(),
): void {
  container.innerHTML = "";
  for (const group of groupByStatus(occurrences)) {
    const st = statusStyle(group.key);
    const groupEl = document.createElement("div");
    groupEl.className = "ogenda-list-statusgroup";

    const header = document.createElement("div");
    header.className = "ogenda-list-statusheader";
    header.textContent = `${st.label} · ${group.items.length}`;

    const itemsEl = document.createElement("div");
    itemsEl.className = "ogenda-list-statusitems";
    header.addEventListener("click", () => itemsEl.classList.toggle("collapsed"));
    groupEl.appendChild(header);

    for (const occ of group.items) {
      const ev = occ.event;
      const row = document.createElement("div");
      row.className = "ogenda-event-row";
      row.style.borderLeftColor = colors.category(colors.eventCategory(ev));
      row.addEventListener("click", () => onEventClick(occ));

      const when = document.createElement("div");
      when.className = "ogenda-event-when";
      const date = document.createElement("span");
      date.className = "ogenda-event-date";
      date.textContent = formatDayShort(parseLocalDate(occ.start), getLanguage());
      when.appendChild(date);
      const time = document.createElement("span");
      time.className = "ogenda-event-time";
      time.textContent = formatTime(occ);
      when.appendChild(time);
      row.appendChild(when);

      const main = document.createElement("div");
      main.className = "ogenda-event-main";
      const title = document.createElement("div");
      title.className = "ogenda-event-title";
      title.textContent = ev.title;
      main.appendChild(title);
      if (ev.location) {
        const loc = document.createElement("div");
        loc.className = "ogenda-event-loc";
        loc.textContent = ev.location;
        main.appendChild(loc);
      }
      row.appendChild(main);

      if ((ev.status ?? "").trim() !== "") {
        const pill = document.createElement("span");
        pill.className = "ogenda-status-pill";
        pill.textContent = st.label;
        pill.style.color = st.text;
        pill.style.background = st.bg;
        row.appendChild(pill);
      }
      const displayCat = colors.eventCategory(ev);
      if (displayCat) {
        const cat = document.createElement("span");
        cat.className = "ogenda-cat-pill";
        cat.textContent = displayCat;
        cat.style.color = colors.category(displayCat);
        cat.style.background = colors.categoryPillBg(displayCat);
        row.appendChild(cat);
      }

      itemsEl.appendChild(row);
    }
    groupEl.appendChild(itemsEl);
    container.appendChild(groupEl);
  }
}
