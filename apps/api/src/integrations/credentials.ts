import crypto from "node:crypto";
import { AppError } from "../middleware/error-handler.js";
import type { DecryptedCredentialPayload } from "./types.js";

const CIPHER_PREFIX = "tessivra-enc";
const FORMAT_VERSION = 1;
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;

export interface CredentialAadContext {
  organizationId: string;
  connectionId: string;
  authType: string;
}

export interface EncryptedCredentialEnvelope {
  encryptedPayload: string;
  encryptionKeyId: string;
  encryptionVersion: number;
}

export interface KeyRingConfig {
  activeKeyId: string;
  primaryKey: string;
  additionalKeysJson?: string;
}

function parseKeyMaterial(raw: string, keyId: string): Buffer {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`Encryption key '${keyId}' must not be empty`);
  }

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }

  const base64Buf = Buffer.from(trimmed, "base64");
  if (base64Buf.length === KEY_BYTES) {
    return base64Buf;
  }

  if (Buffer.byteLength(trimmed, "utf-8") === KEY_BYTES) {
    return Buffer.from(trimmed, "utf-8");
  }

  throw new Error(
    `Encryption key '${keyId}' must be 32 raw bytes, 64 hex chars, or 32-byte base64`,
  );
}

function buildAad(ctx: CredentialAadContext): Buffer {
  return Buffer.from(`${ctx.organizationId}:${ctx.connectionId}:${ctx.authType}`, "utf-8");
}

const SENSITIVE_KEY_PATTERN =
  /^(access_?token|refresh_?token|id_?token|client_?secret|api_?key|secret|password|private_?key|encrypted_?payload|authorization|cookie)$/i;

/**
 * Redacts credentials, bearer tokens, and secret keys from diagnostic strings before logging or storage.
 */
export function redactSecretText(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(
      /((?:access_token|refresh_token|client_secret|code|token)=)([^&\s]+)/gi,
      "$1[REDACTED]",
    )
    .replace(/(tessivra-enc:v\d+:)[^\s"']+/gi, "$1[REDACTED]");
}

/**
 * Deeply redacts any sensitive key names inside structured diagnostic objects.
 */
export function redactSensitiveObject(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactSecretText(value);
  if (Array.isArray(value)) return value.map((item) => redactSensitiveObject(item));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitiveObject(v);
      }
    }
    return out;
  }
  return value;
}

export class CredentialVault {
  private readonly activeKeyId: string;
  private readonly keys = new Map<string, Buffer>();

  constructor(config: KeyRingConfig) {
    this.activeKeyId = config.activeKeyId.trim() || "v1";
    this.keys.set(this.activeKeyId, parseKeyMaterial(config.primaryKey, this.activeKeyId));

    if (config.additionalKeysJson?.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(config.additionalKeysJson);
      } catch {
        throw new Error("INTEGRATION_ENCRYPTION_KEYS_JSON must be valid JSON");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("INTEGRATION_ENCRYPTION_KEYS_JSON must be a keyId->key string map");
      }
      for (const [keyId, material] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof material !== "string") {
          throw new Error(`Invalid key material type for keyId '${keyId}'`);
        }
        this.keys.set(keyId, parseKeyMaterial(material, keyId));
      }
    }
  }

  getActiveKeyId(): string {
    return this.activeKeyId;
  }

  encrypt(
    payload: DecryptedCredentialPayload,
    ctx: CredentialAadContext,
  ): EncryptedCredentialEnvelope {
    const key = this.keys.get(this.activeKeyId);
    if (!key) {
      throw new AppError(500, "CREDENTIAL_KEY_UNAVAILABLE", "Active encryption key is missing");
    }

    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    cipher.setAAD(buildAad(ctx));

    const plaintext = Buffer.from(JSON.stringify(payload), "utf-8");
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const envelopeString = [
      CIPHER_PREFIX,
      `v${String(FORMAT_VERSION)}`,
      this.activeKeyId,
      iv.toString("base64url"),
      authTag.toString("base64url"),
      encrypted.toString("base64url"),
    ].join(":");

    return {
      encryptedPayload: envelopeString,
      encryptionKeyId: this.activeKeyId,
      encryptionVersion: FORMAT_VERSION,
    };
  }

  decrypt(encryptedPayload: string, ctx: CredentialAadContext): DecryptedCredentialPayload {
    const parts = encryptedPayload.split(":");
    if (
      parts.length !== 6 ||
      parts[0] !== CIPHER_PREFIX ||
      parts[1] !== `v${String(FORMAT_VERSION)}`
    ) {
      throw new AppError(
        500,
        "INVALID_CREDENTIAL_ENVELOPE",
        "Encrypted credential format is unrecognized",
      );
    }

    const keyId = parts[2] ?? "";
    const ivB64 = parts[3] ?? "";
    const tagB64 = parts[4] ?? "";
    const cipherB64 = parts[5] ?? "";

    const key = this.keys.get(keyId);
    if (!key) {
      throw new AppError(
        500,
        "CREDENTIAL_KEY_NOT_FOUND",
        `Decryption key '${keyId}' is not configured in key ring`,
      );
    }

    try {
      const iv = Buffer.from(ivB64, "base64url");
      const authTag = Buffer.from(tagB64, "base64url");
      const ciphertext = Buffer.from(cipherB64, "base64url");

      const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
      decipher.setAAD(buildAad(ctx));
      decipher.setAuthTag(authTag);

      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
        "utf-8",
      );
      return JSON.parse(plaintext) as DecryptedCredentialPayload;
    } catch {
      throw new AppError(
        500,
        "CREDENTIAL_DECRYPTION_FAILED",
        "Unable to decrypt or authenticate stored integration credentials",
      );
    }
  }

  reEncrypt(encryptedPayload: string, ctx: CredentialAadContext): EncryptedCredentialEnvelope {
    const decrypted = this.decrypt(encryptedPayload, ctx);
    return this.encrypt(decrypted, ctx);
  }
}
