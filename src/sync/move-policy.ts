import type { AgendaEvent } from "../core/event";

export interface MovePolicy {
  /** 带参与者的事件能否跨日历移动(只能用 MOVE)。由 iCloud 实测决定。 */
  attendeeMoveAllowed: boolean;
}

// Updated after the iCloud spike (Task 1, Step 5).
export const MOVE_POLICY: MovePolicy = { attendeeMoveAllowed: false };

/** organizer 非空(trim 后)或 attendees 至少一项。 */
export function hasParticipants(
  ev: Pick<AgendaEvent, "organizer" | "attendees">,
): boolean {
  return (
    (ev.organizer ?? "").trim() !== "" || (ev.attendees?.length ?? 0) > 0
  );
}
