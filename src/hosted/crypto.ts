/** Encryption for stored API keys (AES-256-GCM) and signing for session cookies (HMAC-SHA256). */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

export class Secrets {
  private encKey: Buffer;
  private signKey: Buffer;

  /** `masterKey`: 32 random bytes, base64. Separate keys for encryption and signing are derived from it. */
  constructor(masterKey: string) {
    const master = Buffer.from(masterKey, "base64");
    if (master.length !== 32) throw new Error("encryption key must be 32 bytes, base64");
    this.encKey = Buffer.from(hkdfSync("sha256", master, "", "ronin:encrypt:v1", 32));
    this.signKey = Buffer.from(hkdfSync("sha256", master, "", "ronin:sign:v1", 32));
  }

  /** "v1.<iv>.<tag>.<ciphertext>", all base64url. */
  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.encKey, iv);
    const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return ["v1", iv, c.getAuthTag(), body].map((x) => (typeof x === "string" ? x : x.toString("base64url"))).join(".");
  }

  decrypt(sealed: string): string {
    const [v, iv, tag, body] = sealed.split(".");
    if (v !== "v1" || !iv || !tag || body === undefined) throw new Error("unrecognized encrypted value");
    const d = createDecipheriv("aes-256-gcm", this.encKey, Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
  }

  sign(data: string): string {
    return createHmac("sha256", this.signKey).update(data).digest("base64url");
  }

  /** "<payload>.<signature>", with an expiry inside the payload. */
  seal(value: unknown, ttlSeconds: number): string {
    const payload = Buffer.from(JSON.stringify({ v: value, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString("base64url");
    return `${payload}.${this.sign(payload)}`;
  }

  unseal<T>(token: string | undefined): T | undefined {
    if (!token) return undefined;
    const [payload, sig] = token.split(".");
    if (!payload || !sig) return undefined;
    const expected = Buffer.from(this.sign(payload));
    const got = Buffer.from(sig);
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) return undefined;
    try {
      const { v, exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      return typeof exp === "number" && exp > Date.now() / 1000 ? (v as T) : undefined;
    } catch {
      return undefined;
    }
  }
}

export const generateKey = () => randomBytes(32).toString("base64");
