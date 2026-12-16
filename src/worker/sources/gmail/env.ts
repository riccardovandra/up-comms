export interface GmailEnv {
  /** The Google OAuth client ("Web application"). Both unset: Gmail cannot be connected. */
  readonly GOOGLE_CLIENT_ID?: string;
  readonly GOOGLE_CLIENT_SECRET?: string;
  /**
   * Base URLs of Google's sign-in page, token endpoint and Gmail API. Only for
   * local development against `scripts/fake/google.ts`; unset means Google.
   */
  readonly GOOGLE_ACCOUNTS_URL?: string;
  readonly GOOGLE_OAUTH_URL?: string;
  readonly GOOGLE_GMAIL_URL?: string;
}

export interface GoogleUrls {
  readonly accounts: string;
  readonly oauth: string;
  readonly gmail: string;
}

const base = (value: string | undefined, fallback: string) =>
  (value?.trim() || fallback).replace(/\/+$/, "");

export const googleUrls = (env: GmailEnv): GoogleUrls => ({
  accounts: base(env.GOOGLE_ACCOUNTS_URL, "https://accounts.google.com"),
  oauth: base(env.GOOGLE_OAUTH_URL, "https://oauth2.googleapis.com"),
  gmail: base(env.GOOGLE_GMAIL_URL, "https://gmail.googleapis.com"),
});
