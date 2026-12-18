export interface QualityContract {
  minItems?: number;
  currency?: string;
  requiredFields?: string[];
  maxAgeMinutes?: number;
  /** Inclusive threshold, an integer from 1 through 100. */
  maxDropPercent?: number;
  /** Both bounds are inclusive. A missing or nonnumeric value always fails. */
  numericRanges?: Record<string, { min?: number; max?: number }>;
}

export interface QualityCheck {
  code: "volume" | "duplicate" | "currency" | "required" | "freshness" | "drop" | "range";
  status: "pass" | "hold" | "pending";
  message: string;
  field?: string;
  /** Offending rows, when the check identifies individual rows. */
  affected?: number;
}

export interface QualityReport {
  status: "pass" | "hold";
  /** Last accepted count, or null if no earlier count is available. */
  baselineCount: number | null;
  checks: QualityCheck[];
}

export function assessQuality<T extends { id: string; data: Record<string, unknown> }>(
  items: readonly T[],
  contract?: QualityContract,
  baselineCount?: number | null,
  nowMs?: number,
): QualityReport;
