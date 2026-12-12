import nodemailer from "nodemailer";
import type { EmailOutboxRecord } from "@/lib/types/v2";

export interface EmailDeliveryResult {
  status: "SENT" | "FAILED" | "BLOCKED_NO_PROVIDER";
  provider: string | null;
  providerMessageId: string | null;
  error: string | null;
}

export function resolveEmailProviderConfig(
  env: Record<string, string | undefined> = process.env
): {
  configured: boolean;
  provider: "resend" | "smtp" | null;
  fromAddress: string;
} {
  const fromAddress = env.EMAIL_FROM?.trim() || "no-reply@proofledger.app";
  if (env.RESEND_API_KEY?.trim()) {
    return { configured: true, provider: "resend", fromAddress };
  }
  if (env.SMTP_HOST?.trim() && env.SMTP_USER?.trim() && env.SMTP_PASS?.trim()) {
    if (env.SMTP_PORT?.trim()) {
      const parsedPort = Number(env.SMTP_PORT.trim());
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        return { configured: false, provider: null, fromAddress };
      }
    }
    return { configured: true, provider: "smtp", fromAddress };
  }
  return { configured: false, provider: null, fromAddress };
}

export async function dispatchOutboxEmail(
  email: Pick<EmailOutboxRecord, "recipientEmail" | "subject" | "bodyText">,
  env: Record<string, string | undefined> = process.env
): Promise<EmailDeliveryResult> {
  const cfg = resolveEmailProviderConfig(env);
  if (!cfg.configured || !cfg.provider) {
    return {
      status: "BLOCKED_NO_PROVIDER",
      provider: null,
      providerMessageId: null,
      error:
        "No transactional email provider configured (set RESEND_API_KEY or SMTP_HOST/SMTP_USER/SMTP_PASS).",
    };
  }

  if (cfg.provider === "resend") {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY!.trim()}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          from: cfg.fromAddress,
          to: [email.recipientEmail],
          subject: email.subject,
          text: email.bodyText,
        }),
      });
      const json = (await res.json().catch(() => null)) as { id?: string; message?: string } | null;
      if (!res.ok) {
        return {
          status: "FAILED",
          provider: "resend",
          providerMessageId: null,
          error: json?.message || `Resend HTTP ${res.status}`,
        };
      }
      return {
        status: "SENT",
        provider: "resend",
        providerMessageId: json?.id ?? null,
        error: null,
      };
    } catch (err) {
      return {
        status: "FAILED",
        provider: "resend",
        providerMessageId: null,
        error: err instanceof Error ? err.message : "Resend delivery failed",
      };
    }
  }

  try {
    const parsedPort = Number(env.SMTP_PORT || 587);
    const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 587;
    const transporter = nodemailer.createTransport({
      host: env.SMTP_HOST!.trim(),
      port,
      secure: port === 465,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      auth: {
        user: env.SMTP_USER!.trim(),
        pass: env.SMTP_PASS!.trim(),
      },
    });
    const info = await transporter.sendMail({
      from: cfg.fromAddress,
      to: email.recipientEmail,
      subject: email.subject,
      text: email.bodyText,
    });
    return {
      status: "SENT",
      provider: "smtp",
      providerMessageId: info.messageId || null,
      error: null,
    };
  } catch (err) {
    return {
      status: "FAILED",
      provider: "smtp",
      providerMessageId: null,
      error: err instanceof Error ? err.message : "SMTP delivery failed",
    };
  }
}
