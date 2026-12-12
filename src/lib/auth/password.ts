import crypto from "node:crypto";
import { sha256Hex } from "@/lib/crypto/hash";

const SCRYPT_KEYLEN = 64;
const DUMMY_SALT = "00112233445566778899aabbccddeeff";

export function hashPassword(plainText: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(plainText, salt, SCRYPT_KEYLEN).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export async function hashPasswordAsync(plainText: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(plainText, salt, SCRYPT_KEYLEN, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

export function verifyPassword(plainText: string, storedHash: string | null): boolean {
  if (!storedHash || !storedHash.startsWith("scrypt:")) return false;
  const parts = storedHash.split(":");
  if (parts.length !== 3) return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(plainText, salt, SCRYPT_KEYLEN);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (derived.length === 0 || derived.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expectedBuf);
}

export async function verifyPasswordAsync(
  plainText: string,
  storedHash: string | null
): Promise<boolean> {
  if (!storedHash || !storedHash.startsWith("scrypt:")) {
    // Timing equalization on unknown accounts
    await new Promise<void>((resolve) => {
      crypto.scrypt(plainText, DUMMY_SALT, SCRYPT_KEYLEN, () => resolve());
    });
    return false;
  }
  const parts = storedHash.split(":");
  if (parts.length !== 3) return false;
  const [, salt, expectedHex] = parts;
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(plainText, salt, SCRYPT_KEYLEN, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (derived.length === 0 || derived.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expectedBuf);
}

export function generateOpaqueToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(rawToken);
  return { rawToken, tokenHash };
}

export function hashOpaqueToken(rawToken: string): string {
  return sha256Hex(rawToken);
}
