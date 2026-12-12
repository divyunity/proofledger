import fs from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { DomainError } from "@/lib/types/domain";

export interface PrivateStorage {
  readonly backend: "supabase_private_storage" | "local_private_fs";
  putObject(key: string, content: Buffer): string | Promise<string>;
  getObject(key: string): Buffer | Promise<Buffer>;
  deleteObject(key: string): void | Promise<void>;
  exists(key: string): boolean | Promise<boolean>;
}

export function sanitizeStorageKey(key: string): string {
  if (typeof key !== "string" || key.includes("\0")) {
    throw new DomainError("INVALID_STORAGE_KEY", 400, "Invalid storage key");
  }
  const normalized = key.replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!normalized || normalized === "." || normalized.split("/").some((seg) => !seg || seg === "." || seg === "..")) {
    throw new DomainError("INVALID_STORAGE_KEY", 400, "Invalid storage key path segment");
  }
  return normalized;
}

export class LocalPrivateStorage implements PrivateStorage {
  readonly backend = "local_private_fs" as const;
  private readonly rootDir: string;

  constructor(rootDir?: string) {
    this.rootDir = path.resolve(
      /*turbopackIgnore: true*/
      rootDir ||
        process.env.PROOFLEDGER_STORAGE_DIR?.trim() ||
        path.join(process.cwd(), ".data", "private-storage")
    );
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  private resolveSafePath(key: string): string {
    const normalized = sanitizeStorageKey(key);
    const resolved = path.resolve(/*turbopackIgnore: true*/ this.rootDir, normalized);
    if (!resolved.startsWith(this.rootDir + path.sep)) {
      throw new DomainError("INVALID_STORAGE_KEY", 403, "Storage path escape blocked");
    }
    return resolved;
  }

  putObject(key: string, content: Buffer): string {
    const target = this.resolveSafePath(key);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return key;
  }

  getObject(key: string): Buffer {
    const target = this.resolveSafePath(key);
    if (!fs.existsSync(target)) {
      throw new DomainError(
        "STORAGE_OBJECT_MISSING",
        404,
        `Private storage object missing for key ${key}`
      );
    }
    return fs.readFileSync(target);
  }

  deleteObject(key: string): void {
    const target = this.resolveSafePath(key);
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  }

  exists(key: string): boolean {
    const target = this.resolveSafePath(key);
    return fs.existsSync(target);
  }
}

export class SupabasePrivateStorage implements PrivateStorage {
  readonly backend = "supabase_private_storage" as const;
  private readonly client: SupabaseClient;
  private readonly bucket: string;

  constructor(url: string, serviceRoleKey: string, bucket = "proofledger-private") {
    this.client = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    this.bucket = bucket;
  }

  async putObject(key: string, content: Buffer): Promise<string> {
    const safeKey = sanitizeStorageKey(key);
    const { error } = await this.client.storage.from(this.bucket).upload(safeKey, content, {
      upsert: false,
      contentType: "application/octet-stream",
    });
    if (error) {
      throw new DomainError(
        "SUPABASE_STORAGE_UPLOAD_FAILED",
        502,
        `Supabase private storage upload failed: ${error.message}`
      );
    }
    return safeKey;
  }

  async getObject(key: string): Promise<Buffer> {
    const safeKey = sanitizeStorageKey(key);
    const { data, error } = await this.client.storage.from(this.bucket).download(safeKey);
    if (error || !data) {
      throw new DomainError(
        "STORAGE_OBJECT_MISSING",
        404,
        `Supabase private object missing for ${safeKey}: ${error?.message ?? "not found"}`
      );
    }
    const ab = await data.arrayBuffer();
    return Buffer.from(ab);
  }

  async deleteObject(key: string): Promise<void> {
    const safeKey = sanitizeStorageKey(key);
    const { error } = await this.client.storage.from(this.bucket).remove([safeKey]);
    if (error) {
      throw new DomainError(
        "SUPABASE_STORAGE_DELETE_FAILED",
        502,
        `Supabase private object deletion failed: ${error.message}`
      );
    }
  }

  async exists(key: string): Promise<boolean> {
    const safeKey = sanitizeStorageKey(key);
    const dir = path.posix.dirname(safeKey);
    const folder = dir === "." ? "" : dir;
    const base = path.posix.basename(safeKey);
    const { data, error } = await this.client.storage.from(this.bucket).list(folder, {
      search: base,
      limit: 1000,
    });
    if (error || !data) return false;
    return data.some((f) => f.name === base);
  }
}

export function resolvePrivateStorage(
  env: Record<string, string | undefined> = process.env
): PrivateStorage {
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "";
  const bucket = env.SUPABASE_PRIVATE_BUCKET?.trim() || "proofledger-private";
  const hasAnySupabaseStorage = Boolean(supabaseUrl || serviceKey || env.SUPABASE_PRIVATE_BUCKET?.trim());

  if (hasAnySupabaseStorage) {
    if (!supabaseUrl || !serviceKey) {
      throw new DomainError(
        "STORAGE_CONFIGURATION_ERROR",
        500,
        "Partial Supabase storage configuration detected. Both NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required."
      );
    }
    return new SupabasePrivateStorage(supabaseUrl, serviceKey, bucket);
  }

  if (env.VERCEL && !env.PROOFLEDGER_STORAGE_DIR?.trim()) {
    throw new DomainError(
      "UNSUPPORTED_EPHEMERAL_STORAGE",
      500,
      "Supabase private storage credentials are required when running on serverless Vercel deployments."
    );
  }

  return new LocalPrivateStorage(env.PROOFLEDGER_STORAGE_DIR?.trim() || undefined);
}
