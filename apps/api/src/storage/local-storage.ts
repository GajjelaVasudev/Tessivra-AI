import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../middleware/error-handler.js";

const SAFE_STORAGE_KEY_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|docx|doc|txt|csv|md)$/i;

export interface DocumentStorage {
  put(storageKey: string, content: Buffer): Promise<void>;
  get(storageKey: string): Promise<Buffer>;
  delete(storageKey: string): Promise<void>;
  exists(storageKey: string): Promise<boolean>;
}

export class LocalFilesystemStorage implements DocumentStorage {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  public resolveSafePath(storageKey: string): string {
    if (!SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
      throw new AppError(400, "INVALID_STORAGE_KEY", "Invalid document storage key");
    }

    const resolved = path.resolve(this.rootDir, storageKey);
    const rootWithSep = this.rootDir.endsWith(path.sep)
      ? this.rootDir
      : `${this.rootDir}${path.sep}`;

    if (!resolved.startsWith(rootWithSep)) {
      throw new AppError(400, "PATH_TRAVERSAL_BLOCKED", "Unsafe storage path rejected");
    }

    return resolved;
  }

  async put(storageKey: string, content: Buffer): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);

    try {
      await fs.mkdir(this.rootDir, { recursive: true });
    } catch {
      throw new AppError(500, "STORAGE_WRITE_FAILED", "Failed to initialize document storage");
    }

    try {
      await fs.writeFile(targetPath, content, { flag: "wx", mode: 0o600 });
    } catch (err: unknown) {
      // Best-effort cleanup if file was partially created before failure
      try {
        await fs.unlink(targetPath);
      } catch {
        // Ignore cleanup ENOENT
      }
      if (isNodeError(err) && err.code === "EEXIST") {
        throw new AppError(409, "STORAGE_KEY_COLLISION", "Generated storage key already exists");
      }
      throw new AppError(500, "STORAGE_WRITE_FAILED", "Failed to store document on disk");
    }
  }

  async get(storageKey: string): Promise<Buffer> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      return await fs.readFile(targetPath);
    } catch (err: unknown) {
      if (isNodeError(err) && err.code === "ENOENT") {
        throw new AppError(404, "STORAGE_FILE_MISSING", "Stored document file not found");
      }
      throw new AppError(500, "STORAGE_READ_FAILED", "Failed to read stored document");
    }
  }

  async delete(storageKey: string): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      await fs.unlink(targetPath);
    } catch (err: unknown) {
      if (isNodeError(err) && err.code === "ENOENT") {
        // File already absent on disk; allow metadata cleanup to complete cleanly
        return;
      }
      throw new AppError(500, "STORAGE_DELETE_FAILED", "Failed to remove stored document");
    }
  }

  async exists(storageKey: string): Promise<boolean> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      await fs.access(targetPath);
      return true;
    } catch {
      return false;
    }
  }
}

function isNodeError(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}
