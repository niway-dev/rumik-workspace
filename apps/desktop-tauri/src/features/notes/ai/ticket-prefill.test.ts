import { describe, expect, it, vi } from "vitest";
import {
  hasTicketPrefill,
  onTicketPrefill,
  setTicketPrefill,
  takeTicketPrefill,
} from "./ticket-prefill";

const value = (teamId: string) => ({
  teamId,
  title: "Export notes",
  description: { type: "doc", content: [] },
  priority: 2 as const,
  noteId: "n1",
});

describe("ticket prefill", () => {
  it("hands a proposal to its own team once and keeps it from another team", () => {
    setTicketPrefill(value("t1"));
    expect(hasTicketPrefill("t2")).toBe(false);
    expect(takeTicketPrefill("t2")).toBeNull();
    expect(hasTicketPrefill("t1")).toBe(true);
    expect(takeTicketPrefill("t1")?.title).toBe("Export notes");
    expect(takeTicketPrefill("t1")).toBeNull();
  });

  it("tells a listening issue screen when a proposal arrives and stops after unsubscribe", () => {
    const listener = vi.fn();
    const off = onTicketPrefill(listener);
    setTicketPrefill(value("t1"));
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    setTicketPrefill(value("t1"));
    expect(listener).toHaveBeenCalledTimes(1);
    takeTicketPrefill("t1");
  });
});
