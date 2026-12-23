import { describe, expect, it } from "vitest";
import {
  DECIMAL_GB,
  PRICES_CHECKED_DATE,
  PRICE_SOURCES,
  USAGE_PRICE_TABLE,
  estimateCost,
  formatDecimalBytes,
  formatUsd,
} from "./usage-prices";

describe("USAGE_PRICE_TABLE", () => {
  it("records the public Convex and Cloudflare price sources and checked date", () => {
    expect(PRICES_CHECKED_DATE).toBe("2026-12-23");
    expect(PRICE_SOURCES.convex).toBe("https://www.convex.dev/pricing");
    expect(PRICE_SOURCES.cloudflareR2).toBe("https://developers.cloudflare.com/r2/pricing/");
    expect(USAGE_PRICE_TABLE.map((entry) => entry.id)).toEqual([
      "functionCalls",
      "actionCompute",
      "databaseStorage",
      "databaseBandwidth",
      "fileStorage",
      "egress",
      "r2Storage",
    ]);
  });
});

describe("estimateCost", () => {
  it("returns $0 for measured zero quantities", () => {
    const result = estimateCost({
      functionCalls: 0,
      actionGbSeconds: 0,
      databaseStorageBytes: 0,
      databaseBandwidthBytes: 0,
      fileStorageBytes: 0,
      egressBytes: 0,
      r2StorageBytes: 0,
    });
    expect(result.totalUsd).toBe(0);
    expect(result.lines.every((line) => line.measured && line.estimatedCostUsd === 0)).toBe(true);
  });

  it("leaves unknown quantities as Not measured and omits them from the total (never $0)", () => {
    const empty = estimateCost({});
    expect(empty.totalUsd).toBeNull();
    expect(
      empty.lines.every(
        (line) => !line.measured && line.quantity === null && line.estimatedCostUsd === null,
      ),
    ).toBe(true);

    const invalid = estimateCost({
      functionCalls: null,
      actionGbSeconds: undefined,
      databaseStorageBytes: Number.NaN,
      databaseBandwidthBytes: -100,
      fileStorageBytes: Number.POSITIVE_INFINITY,
      egressBytes: null,
      r2StorageBytes: undefined,
    });
    expect(invalid.totalUsd).toBeNull();
    expect(invalid.lines.every((line) => !line.measured && line.estimatedCostUsd === null)).toBe(
      true,
    );
  });

  it("computes partial quantities and excludes unmeasured lines from the total", () => {
    const result = estimateCost({
      functionCalls: 1_000_000,
      actionGbSeconds: 3_600,
      databaseBandwidthBytes: 5 * DECIMAL_GB,
      egressBytes: 10 * DECIMAL_GB,
      r2StorageBytes: 100 * DECIMAL_GB,
      databaseStorageBytes: null,
      fileStorageBytes: null,
    });
    const byId = Object.fromEntries(result.lines.map((line) => [line.id, line]));
    expect(byId.functionCalls?.estimatedCostUsd).toBeCloseTo(2.0, 10);
    expect(byId.actionCompute?.estimatedCostUsd).toBeCloseTo(0.3, 10);
    expect(byId.databaseBandwidth?.estimatedCostUsd).toBeCloseTo(1.0, 10);
    expect(byId.egress?.estimatedCostUsd).toBeCloseTo(1.2, 10);
    expect(byId.r2Storage?.estimatedCostUsd).toBeCloseTo(1.5, 10);
    expect(byId.databaseStorage?.measured).toBe(false);
    expect(byId.databaseStorage?.estimatedCostUsd).toBeNull();
    expect(byId.fileStorage?.measured).toBe(false);
    expect(byId.fileStorage?.estimatedCostUsd).toBeNull();
    // Attachment storage (R2) is counted once, never duplicated into Convex file storage.
    expect(result.totalUsd).toBeCloseTo(6.0, 10);
  });

  it("uses decimal GB (1e9 bytes), not binary GiB (1024^3)", () => {
    const decimal = estimateCost({ databaseBandwidthBytes: 1_000_000_000 });
    const binary = estimateCost({ databaseBandwidthBytes: 1024 ** 3 });
    expect(decimal.totalUsd).toBeCloseTo(0.2, 10);
    expect(binary.totalUsd).toBeCloseTo((1024 ** 3 / 1e9) * 0.2, 10);
    expect(binary.totalUsd).toBeGreaterThan(0.21);
  });

  it("handles large and fractional quantities accurately", () => {
    const large = estimateCost({
      functionCalls: 250_000_000,
      actionGbSeconds: 1_000 * 3_600,
      databaseStorageBytes: 500 * DECIMAL_GB,
      databaseBandwidthBytes: 2_000 * DECIMAL_GB,
      fileStorageBytes: 1_000 * DECIMAL_GB,
      egressBytes: 500 * DECIMAL_GB,
      r2StorageBytes: 1_000 * DECIMAL_GB,
    });
    // 500 + 300 + 100 + 400 + 30 + 60 + 15 = 1405
    expect(large.totalUsd).toBeCloseTo(1405, 8);

    const fractional = estimateCost({
      functionCalls: 500, // $0.001
      actionGbSeconds: 180, // 0.05 GB-h => $0.015
      databaseStorageBytes: 250_000_000, // 0.25 GB => $0.05
    });
    expect(fractional.totalUsd).toBeCloseTo(0.066, 10);
  });

  it("rounds only at display, keeping full precision in intermediate line totals", () => {
    // Four lines each costing $0.004 -> each individually displays below half a cent (<$0.01),
    // yet their unrounded sum is $0.016, which displays as $0.02 (never $0.00).
    const result = estimateCost({
      functionCalls: 2_000, // 2,000 / 1e6 * 2.00 = 0.004
      actionGbSeconds: 48, // 48 / 3600 * 0.30 = 0.004
      databaseBandwidthBytes: 20_000_000, // 0.02 GB * 0.20 = 0.004
      egressBytes: (0.004 / 0.12) * 1e9, // 0.004
    });
    for (const id of ["functionCalls", "actionCompute", "databaseBandwidth", "egress"] as const) {
      const line = result.lines.find((entry) => entry.id === id);
      expect(line?.estimatedCostUsd).toBeCloseTo(0.004, 10);
      expect(formatUsd(line!.estimatedCostUsd!)).toBe("<$0.01");
    }
    expect(result.totalUsd).toBeCloseTo(0.016, 10);
    expect(formatUsd(result.totalUsd!)).toBe("$0.02");
  });
});

describe("display formatters", () => {
  it("formats USD with rounding only at display", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.001)).toBe("<$0.01");
    expect(formatUsd(0.0049)).toBe("<$0.01");
    expect(formatUsd(0.005)).toBe("$0.01");
    expect(formatUsd(1.234)).toBe("$1.23");
    expect(formatUsd(1234.567)).toBe("$1,234.57");
  });

  it("formats decimal bytes using powers of 1,000", () => {
    expect(formatDecimalBytes(0)).toBe("0 B");
    expect(formatDecimalBytes(500)).toBe("500 B");
    expect(formatDecimalBytes(1_500)).toBe("1.50 kB");
    expect(formatDecimalBytes(512_000_000)).toBe("512.00 MB");
    expect(formatDecimalBytes(1_000_000_000)).toBe("1.00 GB");
    expect(formatDecimalBytes(2_500_000_000_000)).toBe("2.50 TB");
  });
});
