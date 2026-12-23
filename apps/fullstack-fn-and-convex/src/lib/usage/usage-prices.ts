/**
 * Public list prices used to estimate infrastructure cost on Settings → Usage & Quotas.
 * Self-contained MIT module.
 *
 * Prices are US dollars, US East (1.0x region), overage rates of the Convex Professional plan and
 * Cloudflare R2 Standard storage. Providers bill in decimal GB (1 GB = 1,000,000,000 bytes), so
 * every byte-based calculation here divides by `DECIMAL_GB` (1e9), not 1024^3.
 */

export const PRICES_CHECKED_DATE = "2026-12-23";

export const PRICE_SOURCES = {
  convex: "https://www.convex.dev/pricing",
  cloudflareR2: "https://developers.cloudflare.com/r2/pricing/",
} as const;

export const DECIMAL_GB = 1_000_000_000;
export const SECONDS_PER_HOUR = 3_600;
const MILLION = 1_000_000;

export type CostResourceId =
  | "functionCalls"
  | "actionCompute"
  | "databaseStorage"
  | "databaseBandwidth"
  | "fileStorage"
  | "egress"
  | "r2Storage";

export type PriceRate = {
  id: CostResourceId;
  label: string;
  provider: "Convex" | "Cloudflare R2";
  /** List price in USD per billing unit (`unitLabel`). */
  unitPriceUsd: number;
  unitLabel: string;
  /** Divisor that converts the raw input quantity into billing units. */
  unitDivisor: number;
  note?: string;
};

export const USAGE_PRICE_TABLE: readonly PriceRate[] = [
  {
    id: "functionCalls",
    label: "Function calls",
    provider: "Convex",
    unitPriceUsd: 2.0,
    unitLabel: "$2.00 / 1,000,000",
    unitDivisor: MILLION,
  },
  {
    id: "actionCompute",
    label: "Action compute",
    provider: "Convex",
    unitPriceUsd: 0.3,
    unitLabel: "$0.30 / GB-hour",
    unitDivisor: SECONDS_PER_HOUR,
  },
  {
    id: "databaseStorage",
    label: "Database storage",
    provider: "Convex",
    unitPriceUsd: 0.2,
    unitLabel: "$0.20 / GB-month",
    unitDivisor: DECIMAL_GB,
  },
  {
    id: "databaseBandwidth",
    label: "Database bandwidth",
    provider: "Convex",
    unitPriceUsd: 0.2,
    unitLabel: "$0.20 / GB",
    unitDivisor: DECIMAL_GB,
  },
  {
    id: "fileStorage",
    label: "File storage",
    provider: "Convex",
    unitPriceUsd: 0.03,
    unitLabel: "$0.03 / GB-month",
    unitDivisor: DECIMAL_GB,
  },
  {
    id: "egress",
    label: "Egress",
    provider: "Convex",
    unitPriceUsd: 0.12,
    unitLabel: "$0.12 / GB",
    unitDivisor: DECIMAL_GB,
  },
  {
    id: "r2Storage",
    label: "Attachment storage (R2 Standard)",
    provider: "Cloudflare R2",
    unitPriceUsd: 0.015,
    unitLabel: "$0.015 / GB-month",
    unitDivisor: DECIMAL_GB,
    note: "Changes to $0.0185 / GB-month on 2027-01-01 for new subscriptions and 2027-03-15 for existing ones.",
  },
] as const;

export type CostQuantities = {
  functionCalls?: number | null;
  actionGbSeconds?: number | null;
  databaseStorageBytes?: number | null;
  databaseBandwidthBytes?: number | null;
  fileStorageBytes?: number | null;
  egressBytes?: number | null;
  r2StorageBytes?: number | null;
};

export type CostLine = {
  id: CostResourceId;
  label: string;
  provider: "Convex" | "Cloudflare R2";
  unitPriceUsd: number;
  unitLabel: string;
  note?: string;
  measured: boolean;
  /** Raw quantity in the input unit (`calls`, `GB-seconds`, or `bytes`), or `null` when unknown. */
  quantity: number | null;
  /** Unrounded cost in USD, or `null` when unknown (never treated as $0). */
  estimatedCostUsd: number | null;
};

export type CostEstimate = {
  checkedDate: string;
  sources: typeof PRICE_SOURCES;
  lines: CostLine[];
  /** Unrounded sum of measured lines in USD, or `null` when no resource is measured. */
  totalUsd: number | null;
};

const QUANTITY_KEYS: Readonly<Record<CostResourceId, keyof CostQuantities>> = {
  functionCalls: "functionCalls",
  actionCompute: "actionGbSeconds",
  databaseStorage: "databaseStorageBytes",
  databaseBandwidth: "databaseBandwidthBytes",
  fileStorage: "fileStorageBytes",
  egress: "egressBytes",
  r2Storage: "r2StorageBytes",
};

const isMeasured = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * Pure. Computes per-resource and total estimated cost at public list prices.
 * Unknown or invalid quantities stay `measured: false` (`estimatedCostUsd: null`) and are excluded
 * from `totalUsd`. Intermediate values are never rounded; round only when formatting for display.
 */
export function estimateCost(quantities: CostQuantities): CostEstimate {
  let total = 0;
  let measuredCount = 0;

  const lines: CostLine[] = USAGE_PRICE_TABLE.map((rate) => {
    const raw = quantities[QUANTITY_KEYS[rate.id]];
    if (!isMeasured(raw)) {
      return {
        id: rate.id,
        label: rate.label,
        provider: rate.provider,
        unitPriceUsd: rate.unitPriceUsd,
        unitLabel: rate.unitLabel,
        ...(rate.note === undefined ? {} : { note: rate.note }),
        measured: false,
        quantity: null,
        estimatedCostUsd: null,
      };
    }
    const estimatedCostUsd = (raw / rate.unitDivisor) * rate.unitPriceUsd;
    total += estimatedCostUsd;
    measuredCount += 1;
    return {
      id: rate.id,
      label: rate.label,
      provider: rate.provider,
      unitPriceUsd: rate.unitPriceUsd,
      unitLabel: rate.unitLabel,
      ...(rate.note === undefined ? {} : { note: rate.note }),
      measured: true,
      quantity: raw,
      estimatedCostUsd,
    };
  });

  return {
    checkedDate: PRICES_CHECKED_DATE,
    sources: PRICE_SOURCES,
    lines,
    totalUsd: measuredCount === 0 ? null : total,
  };
}

const USD_FORMATTER = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Pure. Rounds only at display. Positive amounts below half a cent render as `<$0.01`. */
export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.005) return "<$0.01";
  return USD_FORMATTER.format(amount);
}

const DECIMAL_UNITS = ["B", "kB", "MB", "GB", "TB"] as const;

/** Pure. Decimal byte units (powers of 1,000), matching Convex and Cloudflare billing. */
export function formatDecimalBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  let value = bytes;
  let unit = 0;
  while (value >= 1_000 && unit < DECIMAL_UNITS.length - 1) {
    value /= 1_000;
    unit += 1;
  }
  return unit === 0 ? `${Math.round(value)} B` : `${value.toFixed(2)} ${DECIMAL_UNITS[unit]}`;
}

export function formatGbHours(gbSeconds: number): string {
  const hours = !Number.isFinite(gbSeconds) || gbSeconds <= 0 ? 0 : gbSeconds / SECONDS_PER_HOUR;
  return `${hours.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} GB-hours`;
}

export function formatCostQuantity(line: CostLine, options?: { attachmentFiles?: number }): string {
  if (!line.measured || line.quantity === null) return "Not measured";
  if (line.id === "functionCalls") return line.quantity.toLocaleString("en-US");
  if (line.id === "actionCompute") return formatGbHours(line.quantity);
  const formatted = formatDecimalBytes(line.quantity);
  if (line.id === "r2Storage" && options?.attachmentFiles !== undefined) {
    const files = options.attachmentFiles;
    return `${formatted} (${files.toLocaleString("en-US")} ${files === 1 ? "file" : "files"})`;
  }
  return formatted;
}
