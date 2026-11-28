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
