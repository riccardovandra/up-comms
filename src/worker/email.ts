import type { Env } from "./env.ts";

const RESEND_TIMEOUT_MS = 10_000;

/** Local dev only: the one place a sign-in code may be printed. */
export function isLocalRequest(request: Request): boolean {
  const { hostname } = new URL(request.url);
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

const emailSender = (env: Env) => env.EMAIL_FROM?.trim() || undefined;

export const emailEnabled = (env: Env, local: boolean) =>
  Boolean(env.RESEND_API_KEY && emailSender(env)) || local;

/**
 * Sends a sign-in code through Resend. With no key or no sender, local dev logs
 * it and anywhere else nothing is sent or logged. Failures log no part of the
 * message, because it holds the code.
 */
export async function sendLoginCode(
  env: Env,
  local: boolean,
  email: string,
  code: string,
): Promise<"sent" | "failed" | "not_configured"> {
  const subject = `Your UP Comms sign-in code: ${code}`;
  const text = `Your sign-in code is ${code}. It expires in 10 minutes.\n\nIf you did not ask for it, ignore this email.`;
  const from = emailSender(env);
  if (!env.RESEND_API_KEY || !from) {
    if (!local) {
      if (env.RESEND_API_KEY) console.error("[up-comms] RESEND_API_KEY is set but EMAIL_FROM is not");
      return "not_configured";
    }
    console.log(`[up-comms] email to ${email}: ${subject}\n${text}`);
    return "sent";
  }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to: [email], subject, text }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
    if (response.ok) return "sent";
    console.error(`[up-comms] Resend rejected an email: ${response.status}`);
  } catch {
    console.error("[up-comms] Resend could not be reached");
  }
  return "failed";
}
