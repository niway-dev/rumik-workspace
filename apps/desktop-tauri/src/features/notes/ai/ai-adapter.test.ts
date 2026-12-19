import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AiStreamChunk, AiStreamPayload } from "@/bindings";
import { createByokRun, type AiStreamApi } from "./ai-adapter";

type Fake = AiStreamApi & {
  emit(requestId: string, seq: number, payload: AiStreamPayload): void;
  started: { requestId: string; providerId: string; prompt: string }[];
  cancelled: string[];
  listeners: number;
};

/** A fake Rust core: `script` runs when a request starts and emits chunks through `emit`. */
function fakeApi(script: (f: Fake, requestId: string) => void | Promise<void>): Fake {
  const handlers = new Set<(chunk: AiStreamChunk) => void>();
  const fake: Fake = {
    started: [],
    cancelled: [],
    get listeners() {
      return handlers.size;
    },
    emit: (requestId, seq, payload) => {
      for (const handler of [...handlers]) handler({ requestId, seq, payload });
    },
    listen: async (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    start: async (requestId, providerId, prompt) => {
      fake.started.push({ requestId, providerId, prompt });
      queueMicrotask(() => void script(fake, requestId));
    },
    cancel: async (requestId) => {
      fake.cancelled.push(requestId);
    },
  };
  return fake;
}

const delta = (text: string): AiStreamPayload => ({ type: "delta", text });

describe("createByokRun", () => {
  it("streams the deltas, reports the accumulated text and returns the full answer", async () => {
    const api = fakeApi((f, id) => {
      f.emit(id, 0, delta("Hel"));
      f.emit(id, 1, delta("lo "));
      f.emit(id, 2, delta("world"));
      f.emit(id, 3, { type: "done" });
    });
    const seen: string[] = [];
    const out = await createByokRun(api, "p1")("the prompt", "noteFormalize", {
      onDelta: (text) => seen.push(text),
    });
    expect(out).toBe("Hello world");
    expect(seen).toEqual(["Hel", "Hello ", "Hello world"]);
    expect(api.started).toHaveLength(1);
    expect(api.started[0]).toMatchObject({ providerId: "p1", prompt: "the prompt" });
    expect(api.listeners).toBe(0);
    expect(api.cancelled).toEqual([]);
  });

  it("applies chunks in seq order and drops a replayed one", async () => {
    const api = fakeApi((f, id) => {
      f.emit(id, 1, delta("B"));
      f.emit(id, 0, delta("A"));
      f.emit(id, 0, delta("A"));
      f.emit(id, 2, delta("C"));
      f.emit(id, 1, delta("B"));
      f.emit(id, 3, { type: "done" });
    });
    expect(await createByokRun(api, "p1")("x", "askAi")).toBe("ABC");
  });

  it("ignores chunks of another request", async () => {
    const api = fakeApi((f, id) => {
      f.emit("someone-else", 0, delta("NOPE"));
      f.emit(id, 0, delta("mine"));
      f.emit("someone-else", 1, { type: "done" });
      f.emit(id, 1, { type: "done" });
    });
    expect(await createByokRun(api, "p1")("x", "askAi")).toBe("mine");
  });

  it("rejects with the message of a provider error, without the text received so far", async () => {
    const api = fakeApi((f, id) => {
      f.emit(id, 0, delta("part"));
      f.emit(id, 1, { type: "error", message: "The provider answered 401." });
    });
    await expect(createByokRun(api, "p1")("x", "askAi")).rejects.toThrow(
      "The provider answered 401.",
    );
    expect(api.listeners).toBe(0);
  });

  it("rejects when the start command itself fails", async () => {
    const api = fakeApi(() => {});
    api.start = async () => {
      throw "No key is stored for this provider.";
    };
    await expect(createByokRun(api, "p1")("x", "askAi")).rejects.toThrow(
      "No key is stored for this provider.",
    );
    expect(api.listeners).toBe(0);
  });

  it("cancels the request in the Rust core when the signal aborts, and stops listening", async () => {
    const controller = new AbortController();
    const api = fakeApi((f, id) => {
      f.emit(id, 0, delta("first"));
    });
    const run = createByokRun(api, "p1")("x", "askAi", {
      signal: controller.signal,
      onDelta: () => controller.abort(),
    });
    await expect(run).rejects.toThrow("The request was cancelled.");
    expect(api.cancelled).toEqual([api.started[0]?.requestId]);
    expect(api.listeners).toBe(0);
  });

  it("cancels again once a slow start returns, so an aborted request is not left running", async () => {
    const controller = new AbortController();
    const api = fakeApi(() => {});
    let finishStart: () => void = () => {};
    api.start = (requestId, providerId, prompt) => {
      api.started.push({ requestId, providerId, prompt });
      return new Promise<void>((resolve) => {
        finishStart = resolve;
      });
    };
    const run = createByokRun(api, "p1")("x", "askAi", { signal: controller.signal });
    await vi.waitFor(() => expect(api.started).toHaveLength(1));
    controller.abort();
    await expect(run).rejects.toThrow("The request was cancelled.");
    const id = api.started[0]?.requestId;
    // The Rust core had not registered the request yet, so the first cancel found nothing.
    expect(api.cancelled).toEqual([id]);
    finishStart();
    await vi.waitFor(() => expect(api.cancelled).toEqual([id, id]));
    expect(api.listeners).toBe(0);
  });

  it("does not start a request when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const api = fakeApi(() => {});
    await expect(
      createByokRun(api, "p1")("x", "askAi", { signal: controller.signal }),
    ).rejects.toThrow("The request was cancelled.");
    expect(api.started).toEqual([]);
    expect(api.listeners).toBe(0);
  });

  it("shows a cancellation that came from the Rust side as a failure", async () => {
    const api = fakeApi((f, id) => f.emit(id, 0, { type: "cancelled" }));
    await expect(createByokRun(api, "p1")("x", "askAi")).rejects.toThrow(
      "The request was cancelled.",
    );
  });

  it("uses a fresh request id for each run", async () => {
    const api = fakeApi((f, id) => f.emit(id, 0, { type: "done" }));
    const run = createByokRun(api, "p1");
    await run("a", "askAi");
    await run("b", "askAi");
    expect(new Set(api.started.map((s) => s.requestId)).size).toBe(2);
  });
});

describe("the webview has no network or key surface", () => {
  it("grants no http, shell, fs or keychain permission to the main window", () => {
    const file = resolve(__dirname, "../../../../src-tauri/capabilities/default.json");
    const text = readFileSync(file, "utf8");
    const permissions = (JSON.parse(text) as { permissions: unknown[] }).permissions.map((p) =>
      typeof p === "string" ? p : JSON.stringify(p),
    );
    for (const forbidden of [
      "http",
      "shell",
      "fs:",
      "process",
      "keychain",
      "keyring",
      "stronghold",
    ]) {
      expect(permissions.filter((p) => p.includes(forbidden))).toEqual([]);
    }
  });

  it("never exposes a command that reads a key back", () => {
    const bindings = readFileSync(resolve(__dirname, "../../../bindings.ts"), "utf8");
    expect(bindings).not.toMatch(/aiKeyGet|aiKeyRead|aiKeyReveal/);
  });
});
