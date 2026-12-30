import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { S3Client, PutObjectCommand, GetObjectCommand, HeadBucketCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createDiagnostic } from "../observability.mjs";

const SLUG_RE = /^[a-z0-9_-]{1,64}$/;
const EXPORT_KEY_RE = /^exports\/[a-z0-9_-]{1,64}\/[a-zA-Z0-9._-]{1,96}$/;

function deriveAesKey(isS3Live) {
  const secret = (process.env.ORBIT_ENCRYPTION_KEY || "").trim();
  if (secret.length >= 32) {
    return crypto.scryptSync(secret, "orbit.snapshot.aes256gcm.v1", 32);
  }
  if (process.env.NODE_ENV === "production" || isS3Live) {
    throw createDiagnostic({
      code: "ORBIT_ENCRYPTION_KEY_MISSING",
      severity: "fatal",
      subsystem: "s3",
      sourceFile: "server/services/s3.mjs",
      summary: "ORBIT_ENCRYPTION_KEY must be set (>= 32 chars) in production or when S3_BUCKET is enabled.",
      rootCause: "Refusing to encrypt snapshots with a weak or fallback key.",
      remediation: [
        "Generate a 32+ byte secret (`openssl rand -hex 32`) and set ORBIT_ENCRYPTION_KEY in .env.",
      ],
    });
  }
  // Ephemeral random key per dev process — never a hardcoded constant
  return crypto.randomBytes(32);
}

function encryptSnapshot(buffer, aadString, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aadString, "utf8"));
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Format: [12-byte IV][16-byte GCM auth tag][ciphertext]
  return Buffer.concat([iv, tag, encrypted]);
}

function decryptSnapshot(payload, aadString, key) {
  if (!Buffer.isBuffer(payload) || payload.length < 28) {
    throw new Error("Malformed encrypted snapshot payload");
  }
  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(12, 28);
  const ciphertext = payload.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(aadString, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export async function createS3Service({ bucket, region, localDir, obs } = {}) {
  const s3Bucket = (bucket || process.env.S3_BUCKET || "").trim();
  const s3Region = (region || process.env.AWS_REGION || "ap-south-1").trim();
  const fallbackRoot = path.resolve(
    localDir || path.join(process.cwd(), ".orbit-data", "snapshots")
  );
  const aesKey = deriveAesKey(Boolean(s3Bucket));

  let client = null;
  let mode = "fallback";

  if (s3Bucket) {
    try {
      client = new S3Client({ region: s3Region });
      await client.send(new HeadBucketCommand({ Bucket: s3Bucket }));
      mode = "live";
      obs?.logEvent("info", "s3.ready", { bucket: s3Bucket, region: s3Region });
    } catch (err) {
      obs?.recordDiagnostic(
        createDiagnostic({
          code: "ORBIT_S3_FALLBACK",
          severity: "warn",
          subsystem: "s3",
          sourceFile: "server/services/s3.mjs",
          summary: `S3 bucket "${s3Bucket}" unreachable; using encrypted local snapshot store.`,
          rootCause: err instanceof Error ? err.message : "S3 HeadBucket failed",
          remediation: [
            "Verify S3_BUCKET, AWS_REGION, and EC2 IAM Instance Profile permissions (s3:GetObject, s3:PutObject, s3:ListBucket).",
          ],
          context: { bucket: s3Bucket, region: s3Region },
        })
      );
      client = null;
      mode = "fallback";
    }
  }

  if (mode === "fallback") {
    fs.mkdirSync(fallbackRoot, { recursive: true });
  }

  function safeLocalFilePath(slug, version) {
    if (!SLUG_RE.test(slug)) {
      throw new Error("Invalid slug");
    }
    const ver = Math.max(1, Math.floor(Number(version) || 1));
    const file = path.resolve(fallbackRoot, `${slug}.v${ver}.orbit.enc`);
    if (!file.startsWith(fallbackRoot + path.sep)) {
      throw new Error("Path traversal blocked");
    }
    return file;
  }

  return {
    mode,
    bucket: s3Bucket || null,

    async putEncryptedSnapshot(slug, version, rawBuffer) {
      if (!SLUG_RE.test(slug)) {
        throw createDiagnostic({
          code: "ORBIT_INVALID_SNAPSHOT_SLUG",
          severity: "warn",
          subsystem: "s3",
          sourceFile: "server/services/s3.mjs",
          summary: "Rejected invalid snapshot slug.",
          rootCause: "Slug failed ^[a-z0-9_-]{1,64}$ validation.",
          remediation: ["Validate slug before calling putEncryptedSnapshot."],
          statusCode: 400,
        });
      }
      const ver = Math.max(1, Math.floor(Number(version) || 1));
      const key = `snapshots/${slug}/v${ver}.orbit.enc`;
      const aad = `orbit:snapshot:${slug}:v${ver}`;
      const encrypted = encryptSnapshot(Buffer.from(rawBuffer), aad, aesKey);

      if (mode === "live" && client) {
        await client.send(
          new PutObjectCommand({
            Bucket: s3Bucket,
            Key: key,
            Body: encrypted,
            ContentType: "application/octet-stream",
            ServerSideEncryption: "AES256",
          })
        );
        return { s3Key: key, byteSize: encrypted.length, mode: "live" };
      }

      const filePath = safeLocalFilePath(slug, ver);
      fs.writeFileSync(filePath, encrypted, { mode: 0o600 });
      return { s3Key: key, byteSize: encrypted.length, mode: "fallback" };
    },

    async getEncryptedSnapshot(slug, version) {
      if (!SLUG_RE.test(slug)) return null;
      const ver = Math.max(1, Math.floor(Number(version) || 1));
      const key = `snapshots/${slug}/v${ver}.orbit.enc`;
      const aad = `orbit:snapshot:${slug}:v${ver}`;

      if (mode === "live" && client) {
        try {
          const out = await client.send(
            new GetObjectCommand({
              Bucket: s3Bucket,
              Key: key,
            })
          );
          const bytes = await out.Body?.transformToByteArray();
          if (!bytes) return null;
          return decryptSnapshot(Buffer.from(bytes), aad, aesKey);
        } catch {
          return null;
        }
      }

      const filePath = safeLocalFilePath(slug, ver);
      if (!fs.existsSync(filePath)) return null;
      return decryptSnapshot(fs.readFileSync(filePath), aad, aesKey);
    },

    async createPresignedExportUrl(objectKey, expiresInSec = 900) {
      if (!EXPORT_KEY_RE.test(String(objectKey || ""))) {
        throw new Error("Invalid export object key");
      }
      if (mode !== "live" || !client) return null;
      return getSignedUrl(
        client,
        new GetObjectCommand({ Bucket: s3Bucket, Key: objectKey }),
        { expiresIn: Math.min(3600, Math.max(60, expiresInSec)) }
      );
    },

    async healthCheck() {
      if (mode === "live" && client) {
        await client.send(new HeadBucketCommand({ Bucket: s3Bucket }));
        return { status: "ok", mode: "live", details: { bucket: s3Bucket, region: s3Region } };
      }
      return {
        status: "ok",
        mode: "fallback",
        details: { encryption: "AES-256-GCM", localFallback: true },
      };
    },
  };
}
