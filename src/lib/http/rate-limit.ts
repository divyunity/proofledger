import { DomainError } from "@/lib/types/domain";

interface RateBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateBucket>();

export function getRequestClientKey(request: Request, fallback = "local"): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  return realIp || fallback;
}

export function enforceRateLimit(params: {
  scope: string;
  key: string;
  maxRequests: number;
  windowMs: number;
}): void {
  if (process.env.DISABLE_RATE_LIMIT === "true" || process.env.NODE_ENV === "test") {
    return;
  }
  const now = Date.now();
  const composite = `${params.scope}:${params.key}`;
  const existing = buckets.get(composite);
  if (!existing || now >= existing.resetAt) {
    buckets.set(composite, { count: 1, resetAt: now + params.windowMs });
    return;
  }
  if (existing.count >= params.maxRequests) {
    const retrySec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    throw new DomainError(
      "RATE_LIMITED",
      429,
      `Too many requests for ${params.scope}. Retry after ${retrySec}s.`
    );
  }
  existing.count += 1;
}

export function clearRateLimitBucketsForTests(): void {
  buckets.clear();
}
