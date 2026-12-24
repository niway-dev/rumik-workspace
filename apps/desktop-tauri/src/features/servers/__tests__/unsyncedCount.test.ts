import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands } from "@/bindings";
import { writeLastProfile } from "@/features/account/account-storage";
import type { ServerProfile } from "@/lib/server-profile";
import { readUnsyncedCountOf } from "../unsynced-count";

const PROFILE = { id: "p1", convexUrl: "https://example.convex.cloud" } as ServerProfile;

describe("readUnsyncedCountOf", () => {
  beforeEach(() => {
    vi.spyOn(commands, "replicaOpen").mockResolvedValue("key");
    vi.spyOn(commands, "replicaClose").mockResolvedValue(null as never);
    vi.spyOn(commands, "replicaListOutbox").mockResolvedValue([{}, {}] as never);
    vi.spyOn(commands, "replicaListOfflineDrafts").mockResolvedValue([{}] as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("counts queued changes and the doc drafts that are only on this device", async () => {
    writeLastProfile({ userId: "u1", workspaceId: "w1" }, "p1");
    expect(await readUnsyncedCountOf(PROFILE)).toBe(3);
    expect(commands.replicaClose).toHaveBeenCalledWith("key");
  });

  it("counts one when the drafts cannot be read, so removing still asks", async () => {
    writeLastProfile({ userId: "u1", workspaceId: "w1" }, "p1");
    vi.mocked(commands.replicaListOfflineDrafts).mockRejectedValue(new Error("locked"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await readUnsyncedCountOf(PROFILE)).toBe(1);
    expect(commands.replicaClose).toHaveBeenCalledWith("key");
  });

  it("counts nothing for a server that never opened a workspace", async () => {
    expect(await readUnsyncedCountOf(PROFILE)).toBe(0);
    expect(commands.replicaOpen).not.toHaveBeenCalled();
  });
});
