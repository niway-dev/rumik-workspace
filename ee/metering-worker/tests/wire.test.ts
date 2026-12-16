import { describe, expect, test } from "vitest";
import { normalizeEvent, parseMeterMessage } from "../src/wire";
import { DEPLOYMENT, functionExecution, meterConsole, NOW, WS_A } from "./helpers/fixtures";

describe("parseMeterMessage", () => {
  test("parses a meter tag", () => {
    expect(parseMeterMessage(`{"_m":1,"ws":"${WS_A}","act":"agent","op":"write"}`)).toEqual({
      ws: WS_A,
      act: "agent",
      op: "write",
    });
  });

  test.each([
    ["a plain log line", "hello world"],
    ["a JSON line without the tag prefix", '{"ws":"x","act":"member","op":"read"}'],
    ["a tag with a wrong version", '{"_m":2,"ws":"x","act":"member","op":"read"}'],
    ["a truncated tag", '{"_m":1,"ws":"x"'],
    ["a tag missing a field", '{"_m":1,"ws":"x","act":"member"}'],
    ["a non-string message", 42],
    [
      "a workspace id that is not a UUID",
      `{"_m":1,"ws":"alice@example.com","act":"member","op":"read"}`,
    ],
    [
      "the unattributed sentinel as a workspace",
      `{"_m":1,"ws":"__unattributed__","act":"member","op":"read"}`,
    ],
    ["an unknown actor", `{"_m":1,"ws":"${WS_A}","act":"root","op":"read"}`],
    ["an unknown operation", `{"_m":1,"ws":"${WS_A}","act":"member","op":"export"}`],
    ["an extra key", `{"_m":1,"ws":"${WS_A}","act":"member","op":"read","u":"x"}`],
    ["a line over 99 bytes", `{"_m":1,"ws":"${WS_A}","act":"member","op":"read"}${" ".repeat(60)}`],
  ])("ignores %s", (_name, message) => {
    expect(parseMeterMessage(message)).toBeNull();
  });
});

describe("normalizeEvent", () => {
  test("normalizes a function_execution with every usage counter", () => {
    const raw = functionExecution("req-1", {
      function: { type: "action", path: "a:b", request_id: "req-1", cached: false },
      execution_time_ms: 2000,
      usage: {
        database_read_bytes: 10,
        database_write_bytes: 20,
        database_read_documents: 3,
        database_write_documents: 4,
        file_storage_read_bytes: 5,
        file_storage_write_bytes: 6,
        network_egress_bytes: 7,
        action_memory_used_mb: 512,
      },
    });
    expect(normalizeEvent(raw)).toMatchObject({
      kind: "function_execution",
      deployment: DEPLOYMENT,
      requestId: "req-1",
      cached: false,
      failed: false,
      dbReadBytes: 10,
      dbWriteBytes: 20,
      dbReadDocs: 3,
      dbWriteDocs: 4,
      fileReadBytes: 5,
      fileWriteBytes: 6,
      egressBytes: 7,
      execTimeMs: 2000,
      // 512 MB = 0.5 GB for 2 s
      actionGbSeconds: 1,
    });
  });

  test("accepts the database_io_* aliases", () => {
    const raw = functionExecution("req-2", {
      usage: { database_io_read_bytes: 111, database_io_write_bytes: 222 },
    });
    expect(normalizeEvent(raw)).toMatchObject({ dbReadBytes: 111, dbWriteBytes: 222 });
  });

  test("flags cached queries and failures", () => {
    const raw = functionExecution("req-3", {
      function: { type: "query", path: "x:y", request_id: "req-3", cached: true },
      status: "failure",
    });
    expect(normalizeEvent(raw)).toMatchObject({ cached: true, failed: true });
  });

  test("normalizes a console meter tag and drops every other console line", () => {
    expect(normalizeEvent(meterConsole("req-4"))).toEqual({
      kind: "meter",
      deployment: DEPLOYMENT,
      requestId: "req-4",
      ws: WS_A,
      act: "member",
      op: "read",
    });
    const plain = { ...meterConsole("req-4"), message: "alice@example.com opened a doc" };
    expect(normalizeEvent(plain)).toBeNull();
  });

  test.each([
    ["null", null],
    ["a number", 7],
    ["an array", []],
    ["an event without a request id", { topic: "function_execution", function: {} }],
    ["another topic", { topic: "audit_log", function: { request_id: "r" } }],
  ])("returns null for %s", (_name, raw) => {
    expect(normalizeEvent(raw)).toBeNull();
  });

  test("treats missing, negative and non-finite counters as zero", () => {
    const raw = functionExecution("req-5", {
      execution_time_ms: -5,
      usage: {
        database_read_bytes: -1,
        database_write_bytes: Number.NaN,
        file_storage_read_bytes: "9",
      },
    });
    expect(normalizeEvent(raw)).toMatchObject({
      dbReadBytes: 0,
      dbWriteBytes: 0,
      fileReadBytes: 0,
      execTimeMs: 0,
    });
  });

  test("never carries the function path or any console text into the event", () => {
    const event = normalizeEvent(functionExecution("req-6"));
    expect(JSON.stringify(event)).not.toContain("syncPull");
  });
});

describe("normalizeEvent field tolerance", () => {
  test("accepts memory_used_mb as the action memory key", () => {
    const raw = functionExecution("r1", {
      execution_time_ms: 2000,
      usage: { memory_used_mb: 512 },
    });
    expect(normalizeEvent(raw)).toMatchObject({ actionGbSeconds: 1 });
  });

  test("reads a timestamp in unix seconds as milliseconds", () => {
    const seconds = Math.floor(NOW / 1000);
    expect(normalizeEvent(functionExecution("r1", { timestamp: seconds }))).toMatchObject({
      timestampMs: seconds * 1000,
    });
  });

  test.each([5, 1e15, -1, "x"])("ignores the implausible timestamp %s", (timestamp) => {
    expect(normalizeEvent(functionExecution("r1", { timestamp }))).not.toHaveProperty(
      "timestampMs",
    );
  });

  test("never lets an overflowing counter product reach D1 as Infinity", () => {
    const raw = functionExecution("r1", {
      execution_time_ms: 1e308,
      usage: { action_memory_used_mb: 1e308 },
    });
    expect(
      Number.isFinite((normalizeEvent(raw) as { actionGbSeconds: number }).actionGbSeconds),
    ).toBe(true);
  });
});
