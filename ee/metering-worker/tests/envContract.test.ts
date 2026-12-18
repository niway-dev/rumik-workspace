import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const SCHEMA_FILE = ".env.schema";
const DEV_VARS_FILE = ".dev.vars";

describe("env contract (AC9)", () => {
  test("declares its secret in a Varlock schema and commits the generated types", () => {
    expect(existsSync(join(ROOT, SCHEMA_FILE))).toBe(true);
    for (const key of [
      "METERING_LOG_STREAM_SECRETS",
      "METERING_OPERATOR_TOKEN",
      "METERING_USAGE_READ_TOKEN",
    ]) {
      expect(read(SCHEMA_FILE)).toMatch(new RegExp(`^${key}=`, "m"));
      expect(read("src/env.generated.ts")).toContain(key);
    }
  });

  test("has no vars block in wrangler.jsonc and no dev-vars file", () => {
    const wrangler = read("wrangler.jsonc")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    expect(wrangler).not.toMatch(/"vars"\s*:/);
    expect(wrangler).not.toMatch(/\[vars\]|"env"\s*:/);
    expect(existsSync(join(ROOT, DEV_VARS_FILE))).toBe(false);
  });

  test("binds D1, R2 and the 5-minute cron", () => {
    const wrangler = read("wrangler.jsonc");
    expect(wrangler).toContain('"binding": "METERING_DB"');
    expect(wrangler).toContain('"binding": "METERING_ARCHIVE"');
    expect(wrangler).toContain('"*/5 * * * *"');
  });
});
