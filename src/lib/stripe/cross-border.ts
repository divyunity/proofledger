import { DomainError } from "@/lib/types/domain";

/**
 * Stripe Separate Charges and Transfers cross-border self-serve eligible regions
 * documented at https://docs.stripe.com/connect/cross-border-payouts
 * Supported platform countries and cross-border destination regions:
 * US, UK (GB), EEA countries, Canada (CA), Switzerland (CH).
 */
export const CROSS_BORDER_SUPPORTED_COUNTRIES = new Set<string>([
  "US",
  "GB",
  "CA",
  "CH",
  // EEA countries
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IS",
  "IE",
  "IT",
  "LV",
  "LI",
  "LT",
  "LU",
  "MT",
  "NL",
  "NO",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
]);

export const SUPPORTED_COUNTRY_DEFAULT_CURRENCY: Record<string, string> = {
  US: "usd",
  GB: "gbp",
  CA: "cad",
  CH: "chf",
  AT: "eur",
  BE: "eur",
  DE: "eur",
  ES: "eur",
  FR: "eur",
  IE: "eur",
  IT: "eur",
  NL: "eur",
  PT: "eur",
  FI: "eur",
  DK: "dkk",
  NO: "nok",
  SE: "sek",
  PL: "pln",
  CZ: "czk",
  RO: "ron",
  HU: "huf",
  BG: "bgn",
  CH_ALT: "chf",
};

export interface CrossBorderEligibilityResult {
  eligible: boolean;
  platformCountry: string;
  vendorCountry: string;
  sourceCurrency: string;
  targetCurrency: string;
  isCrossBorder: boolean;
  sameCurrencyTransfer: boolean;
  fxQuotesSupported: boolean;
  mode: "SAME_COUNTRY" | "CROSS_BORDER_CONNECT_ELIGIBLE" | "CROSS_BORDER_BLOCKED";
  warnings: string[];
  blockerReason: string | null;
}

export function normalizeCountryCode(raw: string | null | undefined): string {
  const c = (raw || "US").trim().toUpperCase();
  if (c === "UK") return "GB";
  return c;
}

export function normalizeCurrency(raw: string | null | undefined): string {
  return (raw || "usd").trim().toLowerCase();
}

export function checkCrossBorderEligibility(input: {
  platformCountry?: string | null;
  vendorCountry?: string | null;
  sourceCurrency?: string | null;
  targetCurrency?: string | null;
  connectEnabled: boolean;
  fxQuotesSupported?: boolean;
}): CrossBorderEligibilityResult {
  const platformCountry = normalizeCountryCode(input.platformCountry);
  const vendorCountry = normalizeCountryCode(input.vendorCountry);
  const sourceCurrency = normalizeCurrency(input.sourceCurrency);
  const targetCurrency = normalizeCurrency(input.targetCurrency);
  const isCrossBorder = platformCountry !== vendorCountry;
  const sameCurrencyTransfer = sourceCurrency === targetCurrency;
  const fxQuotesSupported = Boolean(input.fxQuotesSupported);
  const warnings: string[] = [];

  if (!input.connectEnabled) {
    return {
      eligible: false,
      platformCountry,
      vendorCountry,
      sourceCurrency,
      targetCurrency,
      isCrossBorder,
      sameCurrencyTransfer,
      fxQuotesSupported,
      mode: "CROSS_BORDER_BLOCKED",
      warnings: [
        "Stripe Connect is not enabled on the platform account; transfers cannot execute.",
      ],
      blockerReason:
        "Stripe Connect platform capability is disabled or unsupported on the configured Stripe account.",
    };
  }

  if (!CROSS_BORDER_SUPPORTED_COUNTRIES.has(platformCountry)) {
    return {
      eligible: false,
      platformCountry,
      vendorCountry,
      sourceCurrency,
      targetCurrency,
      isCrossBorder,
      sameCurrencyTransfer,
      fxQuotesSupported,
      mode: "CROSS_BORDER_BLOCKED",
      warnings: [
        `Platform country ${platformCountry} is outside self-serve US/UK/EEA/CA/CH Separate Charges & Transfers support.`,
      ],
      blockerReason: `Unsupported platform country ${platformCountry} for cross-border Connect payouts.`,
    };
  }

  if (isCrossBorder && !CROSS_BORDER_SUPPORTED_COUNTRIES.has(vendorCountry)) {
    return {
      eligible: false,
      platformCountry,
      vendorCountry,
      sourceCurrency,
      targetCurrency,
      isCrossBorder,
      sameCurrencyTransfer,
      fxQuotesSupported,
      mode: "CROSS_BORDER_BLOCKED",
      warnings: [
        `Destination country ${vendorCountry} is outside US/UK/EEA/CA/CH cross-border transfer corridor.`,
      ],
      blockerReason: `Cross-border transfers to ${vendorCountry} require manual Stripe Global Payouts / Treasury eligibility (not verified).`,
    };
  }

  if (!sameCurrencyTransfer && !fxQuotesSupported) {
    warnings.push(
      `Stripe FX Quotes API is not enabled/available in SDK 23.3.0; transfers must settle in charge presentment currency (${sourceCurrency.toUpperCase()}) or rely on platform account FX BalanceTransaction settlement.`
    );
  }

  if (isCrossBorder) {
    warnings.push(
      `Cross-border transfer corridor ${platformCountry} -> ${vendorCountry} requires recipient recipient_tax_id / cross-border transfers agreement acceptance in Connect onboarding.`
    );
  }

  return {
    eligible: true,
    platformCountry,
    vendorCountry,
    sourceCurrency,
    targetCurrency,
    isCrossBorder,
    sameCurrencyTransfer,
    fxQuotesSupported,
    mode: isCrossBorder ? "CROSS_BORDER_CONNECT_ELIGIBLE" : "SAME_COUNTRY",
    warnings,
    blockerReason: null,
  };
}

/**
 * Deterministic rational integer FX minor-unit converter (round-half-up via BigInt).
 * Never uses floating-point dollar math.
 */
export function convertCurrencyMinorExact(
  amountMinor: number,
  numerator: string | bigint,
  denominator: string | bigint
): number {
  if (!Number.isInteger(amountMinor) || amountMinor < 0) {
    throw new DomainError(
      "INVALID_MONETARY_AMOUNT",
      400,
      "Amount in minor units must be a non-negative integer."
    );
  }
  const num = typeof numerator === "bigint" ? numerator : BigInt(numerator);
  const den = typeof denominator === "bigint" ? denominator : BigInt(denominator);
  if (den <= BigInt(0) || num <= BigInt(0)) {
    throw new DomainError(
      "INVALID_FX_RATIO",
      400,
      "FX conversion ratio must use strictly positive integer numerator and denominator."
    );
  }
  const scaled = BigInt(amountMinor) * num;
  const quotient = scaled / den;
  const remainder = scaled % den;
  const rounded = remainder * BigInt(2) >= den ? quotient + BigInt(1) : quotient;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new DomainError("MONETARY_OVERFLOW", 400, "Converted minor amount exceeds safe integer bounds.");
  }
  return Number(rounded);
}
