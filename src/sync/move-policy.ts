import type { AgendaEvent } from "../core/event";

export interface MovePolicy {
  /** 带参与者的事件能否跨日历移动(只能用 MOVE)。由 iCloud 实测决定。 */
  attendeeMoveAllowed: boolean;
}

// Set from the iCloud spike: docs/superpowers/spikes/2026-11-28-icloud-color-move-spike.md
// (the attendee MOVE was never tested with an external invitee — the test mailbox turned out
// to be the account's own Apple ID — so it stays false).
export const MOVE_POLICY: MovePolicy = { attendeeMoveAllowed: false };

/** organizer 非空(trim 后)或 attendees 至少一项。 */
export function hasParticipants(
  ev: Pick<AgendaEvent, "organizer" | "attendees">,
): boolean {
  return (
    (ev.organizer ?? "").trim() !== "" || (ev.attendees?.length ?? 0) > 0
  );
}
