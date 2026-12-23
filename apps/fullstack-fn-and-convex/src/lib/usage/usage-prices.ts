/**
 * Public Convex Professional overage and Cloudflare R2 Standard list prices (US East, USD).
 * Providers bill in decimal GB (1 GB = 1,000,000,000 bytes), so byte math divides by 1e9, not 1024^3.
 */

export const PRICES_CHECKED_DATE = "2026-12-23";

export const PRICE_SOURCES = {
  convex: "https://www.convex.dev/pricing",
  cloudflareR2: "https://developers.cloudflare.com/r2/pricing/",
} as const;

export const DECIMAL_GB = 1_000_000_000;
export const SECONDS_PER_HOUR = 3_600;
const MILLION = 1_000_000;

export type AttachmentStore = "convex" | "r2" | null;

export type CostResourceId =
  | "functionCalls"
  | "actionCompute"
  | "databaseStorage"
  | "databaseBandwidth"
  | "fileStorage"
  | "egress"
  | "r2Storage"
  | "attachmentStorage";

export type PriceRate = {
  id: Exclude<CostResourceId, "attachmentStorage">;
  label: string;
  unitPriceUsd: number;
  unitLabel: string;
  unitDivisor: number;
};

export const USAGE_PRICE_TABLE: readonly PriceRate[] = [
  {
    id: "functionCalls",
    label: "Function calls",
    unitPriceUsd: 2.0,
    unitLabel: "$2.00 / 1,000,000",
    unitDivisor: MILLION,
  },
  {
    id: "actionCompute",
    label: "Action compute",
    unitPriceUsd: 0.3,
    unitLabel: "$0.30 / GB-hour",
    unitDivisor: SECONDS_PER_HOUR,
  },
  {
    id: "databaseStorage",
    label: "Database storage",
    unitPriceUsd: 0.2,
    unitLabel: "$0.20 / GB-month",
    unitDivisor: DECIMAL_GB,
  },
  {
    id: "databaseBandwidth",
    label: "Database bandwidth",
    unitPriceUsd: 0.2,
    unitLabel: "$0.20 / GB",
    unitDivisor: DECIMAL_GB,
  },
  {
    id: "fileStorage",
    label: "File storage",
    unitPriceUsd: 0.03,
    unitLabel: "$0.03 / GB-month",
    unitDivisor: DECIMAL_GB,
  },
  {
    id: "egress",
    label: "Egress",
    unitPriceUsd: 0.12,
    unitLabel: "$0.12 / GB",
    unitDivisor: DECIMAL_GB,
  },
  {
    id: "r2Storage",
    label: "Attachment storage (R2 Standard)",
    unitPriceUsd: 0.015,
    unitLabel: "$0.015 / GB-month",
    unitDivisor: DECIMAL_GB,
  },
] as const;

const RATE_BY_ID: Readonly<Record<PriceRate["id"], PriceRate>> = Object.fromEntries(
  USAGE_PRICE_TABLE.map((rate) => [rate.id, rate]),
) as Record<PriceRate["id"], PriceRate>;

export type CostQuantities = {
  functionCalls?: number | null;
  actionGbSeconds?: number | null;
  databaseStorageBytes?: number | null;
  databaseBandwidthBytes?: number | null;
  fileStorageBytes?: number | null;
  egressBytes?: number | null;
  attachmentStorageBytes?: number | null;
  attachmentStore?: AttachmentStore;
};

export type CostLine = {
  id: CostResourceId;
  label: string;
  unitPriceUsd: number | null;
  unitLabel: string;
  measured: boolean;
  quantity: number | null;
  /** Null when the quantity or store rate is unknown, so it is omitted from the total instead of counted as $0. */
  estimatedCostUsd: number | null;
};

export type CostEstimate = {
  lines: CostLine[];
  totalUsd: number | null;
};

const isMeasured = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

function pricedLine(id: PriceRate["id"], raw: number | null | undefined): CostLine {
  const rate = RATE_BY_ID[id];
  if (!isMeasured(raw)) {
    return {
      id: rate.id,
      label: rate.label,
      unitPriceUsd: rate.unitPriceUsd,
      unitLabel: rate.unitLabel,
      measured: false,
      quantity: null,
      estimatedCostUsd: null,
    };
  }
  return {
    id: rate.id,
    label: rate.label,
    unitPriceUsd: rate.unitPriceUsd,
    unitLabel: rate.unitLabel,
    measured: true,
    quantity: raw,
    estimatedCostUsd: (raw / rate.unitDivisor) * rate.unitPriceUsd,
  };
}

function unpricedAttachmentLine(raw: number | null | undefined): CostLine {
  return {
    id: "attachmentStorage",
    label: "Attachment storage",
    unitPriceUsd: null,
    unitLabel: "Not measured",
    measured: false,
    quantity: isMeasured(raw) ? raw : null,
    estimatedCostUsd: null,
  };
}

export function estimateCost(quantities: CostQuantities): CostEstimate {
  const lines: CostLine[] = [
    pricedLine("functionCalls", quantities.functionCalls),
    pricedLine("actionCompute", quantities.actionGbSeconds),
    pricedLine("databaseStorage", quantities.databaseStorageBytes),
    pricedLine("databaseBandwidth", quantities.databaseBandwidthBytes),
  ];

  if (quantities.attachmentStore === "convex") {
    lines.push(
      pricedLine("fileStorage", quantities.attachmentStorageBytes ?? quantities.fileStorageBytes),
      pricedLine("egress", quantities.egressBytes),
    );
  } else if (quantities.attachmentStore === "r2") {
    lines.push(
      pricedLine("fileStorage", quantities.fileStorageBytes),
      pricedLine("egress", quantities.egressBytes),
      pricedLine("r2Storage", quantities.attachmentStorageBytes),
    );
  } else if (quantities.attachmentStore === null) {
    lines.push(
      pricedLine("egress", quantities.egressBytes),
      unpricedAttachmentLine(quantities.attachmentStorageBytes),
    );
  } else if (quantities.fileStorageBytes !== undefined) {
    lines.push(
      pricedLine("fileStorage", quantities.fileStorageBytes),
      pricedLine("egress", quantities.egressBytes),
    );
  } else {
    lines.push(pricedLine("egress", quantities.egressBytes), unpricedAttachmentLine(null));
  }

  let total = 0;
  let measuredCount = 0;
  for (const line of lines) {
    if (line.measured && line.estimatedCostUsd !== null) {
      total += line.estimatedCostUsd;
      measuredCount += 1;
    }
  }

  return {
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

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.005) return "<$0.01";
  return USD_FORMATTER.format(amount);
}

const DECIMAL_UNITS = ["B", "kB", "MB", "GB", "TB"] as const;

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
  if (line.quantity === null) return "Not measured";
  if (line.id === "functionCalls") return line.quantity.toLocaleString("en-US");
  if (line.id === "actionCompute") return formatGbHours(line.quantity);
  const formatted = formatDecimalBytes(line.quantity);
  if (
    options?.attachmentFiles !== undefined &&
    (line.id === "r2Storage" || line.id === "fileStorage" || line.id === "attachmentStorage")
  ) {
    const files = options.attachmentFiles;
    return `${formatted} (${files.toLocaleString("en-US")} ${files === 1 ? "file" : "files"})`;
  }
  return formatted;
}
