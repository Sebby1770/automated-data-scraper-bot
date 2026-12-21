/** All prices and totals use integer minor units. A missing cost is distinct from a confirmed zero. */
export interface Quote {
  /** Price of one complete pack. */
  unit: number | null;
  /** Units per pack. Omitted means one. */
  pack?: number;
  /** Delivery charge for the entire order. */
  freight: number | null;
  currency: string;
  available: boolean;
  product: string;
}

export interface OutcomeInput {
  quantity: number;
  baseline: Quote;
  offer: Quote;
  /** Final delivered charge, inclusive of fees and adjustments. */
  invoiceTotal?: number | null;
  cancelled?: boolean;
}

export interface Outcome {
  status: "estimated" | "verified" | "held" | "cancelled";
  /** Empty if there is no supported shared currency. */
  currency: string;
  baselineTotal: number | null;
  offerTotal: number | null;
  baselinePacks: number | null;
  offerPacks: number | null;
  estimated: number | null;
  verified: number | null;
  issues: string[];
}

export type OutcomeResult = Outcome;
/** Price a complete order for one quote. Availability is checked separately. */
export function quoteCost(
  terms: Pick<Quote, "unit" | "freight" | "currency"> & { pack?: number | null },
  quantity: number,
): { packs: number | null; total: number | null; issues: string[] };
export function calculateOutcome(input: OutcomeInput): Outcome;
export function parseMoney(value: string): number | null;
export function formatMoney(minor: number | null, currency: string): string;
