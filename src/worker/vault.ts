import { base64UrlDecode, base64UrlEncode } from "./crypto.ts";

export const ENCRYPTION_KEY_MIN_LENGTH = 32;

/**
 * Seals credentials before they reach D1: AES-256-GCM under a key derived from
 * the ENCRYPTION_KEY secret. `purpose` names the row and column, and is
 * authenticated, so a sealed value copied to another row does not open there.
 */
export interface Vault {
  seal(plaintext: string, purpose: string): Promise<string>;
  /** Throws when the value was not sealed for this purpose with this key. */
  open(sealed: string, purpose: string): Promise<string>;
}

/** Too short counts as missing, so a weak key never protects anything. */
export const isUsableEncryptionKey = (key: string | undefined): key is string =>
  key !== undefined && key.trim().length >= ENCRYPTION_KEY_MIN_LENGTH;

const VERSION = "v1";
const IV_BYTES = 12;
const encoder = new TextEncoder();

/** Null when ENCRYPTION_KEY is missing or too short. */
export async function openVault(encryptionKey: string | undefined): Promise<Vault | null> {
  if (!isUsableEncryptionKey(encryptionKey)) return null;
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(encryptionKey.trim()),
    "HKDF",
    false,
    ["deriveKey"],
  );
  const key = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("up-comms"),
      info: encoder.encode("account-secrets/v1"),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  return {
    async seal(plaintext, purpose) {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: encoder.encode(purpose) },
        key,
        encoder.encode(plaintext),
      );
      return `${VERSION}.${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(sealed))}`;
    },
    async open(sealed, purpose) {
      const [version, iv, data] = sealed.split(".");
      if (version !== VERSION || !iv || !data) throw new Error("not a sealed value");
      const plain = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: base64UrlDecode(iv),
          additionalData: encoder.encode(purpose),
        },
        key,
        base64UrlDecode(data),
      );
      return new TextDecoder().decode(plain);
    },
  };
}
