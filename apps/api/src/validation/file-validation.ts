import crypto from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import type { DocumentMimeType } from "../db/schema.js";
import { AppError } from "../middleware/error-handler.js";

export type AllowedExtension = "pdf" | "docx" | "doc" | "txt" | "csv" | "md";

const EXTENSION_TO_MIME: Record<AllowedExtension, DocumentMimeType> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/markdown",
};

// Reject directory separators, traversal tokens, Windows reserved chars, and ASCII control chars
// eslint-disable-next-line no-control-regex
const DISALLOWED_FILENAME_CHARS = /[/\\<>:"|?*\x00-\x1f\x7f]/;
const ZIP_LOCAL_FILE_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE2_COMPOUND_FILE_HEADER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

export interface ValidatedUpload {
  filename: string;
  extension: AllowedExtension;
  mimeType: DocumentMimeType;
  sizeBytes: number;
  contentHash: string;
}

export function sanitizeAndValidateFilename(rawName: string): {
  filename: string;
  extension: AllowedExtension;
} {
  const trimmed = rawName.trim();
  if (!trimmed || trimmed.length > 255) {
    throw new AppError(400, "INVALID_FILENAME", "Filename must be between 1 and 255 characters");
  }

  if (trimmed.includes("..") || DISALLOWED_FILENAME_CHARS.test(trimmed)) {
    throw new AppError(
      400,
      "INVALID_FILENAME",
      "Filename contains invalid path or control characters",
    );
  }

  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === trimmed.length - 1) {
    throw new AppError(
      400,
      "UNSUPPORTED_FILE_TYPE",
      "File must have a supported extension (.pdf, .docx, .doc, .txt, .csv, .md)",
    );
  }

  const ext = trimmed.slice(lastDot + 1).toLowerCase();
  if (
    ext !== "pdf" &&
    ext !== "docx" &&
    ext !== "doc" &&
    ext !== "txt" &&
    ext !== "csv" &&
    ext !== "md"
  ) {
    throw new AppError(
      400,
      "UNSUPPORTED_FILE_TYPE",
      "Unsupported file extension. Allowed formats: PDF, DOCX, DOC, TXT, CSV, MD",
    );
  }

  return { filename: trimmed, extension: ext };
}

function normalizeDeclaredMime(rawMime: string): string {
  return rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
}

function containsDisallowedTextControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // Allow TAB (9), LF (10), CR (13); reject NUL and other C0 control bytes
    if ((code >= 0 && code <= 8) || code === 11 || code === 12 || (code >= 14 && code <= 31)) {
      return true;
    }
  }
  return false;
}

export async function validateUploadedFile(input: {
  originalFilename: string;
  declaredMimeType: string;
  buffer: Buffer;
  maxUploadBytes: number;
}): Promise<ValidatedUpload> {
  const { filename, extension } = sanitizeAndValidateFilename(input.originalFilename);
  const expectedMime = EXTENSION_TO_MIME[extension];
  const declaredMime = normalizeDeclaredMime(input.declaredMimeType);

  if (declaredMime !== expectedMime) {
    throw new AppError(
      400,
      "UNSUPPORTED_FILE_TYPE",
      `Declared MIME type does not match .${extension} document format`,
    );
  }

  const sizeBytes = input.buffer.length;
  if (sizeBytes === 0) {
    throw new AppError(400, "EMPTY_FILE", "Uploaded file must not be empty");
  }
  if (sizeBytes > input.maxUploadBytes) {
    throw new AppError(
      413,
      "FILE_TOO_LARGE",
      `Uploaded file exceeds maximum allowed size of ${String(input.maxUploadBytes)} bytes`,
    );
  }

  const detected = await fileTypeFromBuffer(input.buffer);

  if (extension === "pdf") {
    const headerSlice = input.buffer.subarray(0, Math.min(1024, input.buffer.length));
    const hasPdfMarker = headerSlice.includes("%PDF-");
    if (detected?.mime !== "application/pdf" || !hasPdfMarker) {
      throw new AppError(
        400,
        "INVALID_FILE_SIGNATURE",
        "File content does not match a valid PDF signature",
      );
    }
  } else if (extension === "docx") {
    const hasZipSignature =
      input.buffer.length >= 4 && input.buffer.subarray(0, 4).equals(ZIP_LOCAL_FILE_HEADER);
    if (
      !hasZipSignature ||
      detected?.mime !== "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ) {
      throw new AppError(
        400,
        "INVALID_FILE_SIGNATURE",
        "File content does not match a valid DOCX signature",
      );
    }
  } else if (extension === "doc") {
    const hasOle2Signature =
      input.buffer.length >= 8 && input.buffer.subarray(0, 8).equals(OLE2_COMPOUND_FILE_HEADER);
    const mimeStr: string | undefined = detected?.mime;
    const validOle2Mime =
      !mimeStr || mimeStr === "application/x-cfb" || mimeStr === "application/msword";
    if (!hasOle2Signature || !validOle2Mime) {
      throw new AppError(
        400,
        "INVALID_FILE_SIGNATURE",
        "File content does not match a valid DOC signature",
      );
    }
  } else {
    // Plain text / CSV must not carry any binary magic signature and must decode as clean UTF-8 text
    if (detected !== undefined) {
      throw new AppError(
        400,
        "INVALID_FILE_SIGNATURE",
        "Plain text file appears to contain binary content",
      );
    }

    let decoded: string;
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(input.buffer);
    } catch {
      throw new AppError(
        400,
        "INVALID_FILE_SIGNATURE",
        "Plain text file must be valid UTF-8 encoded text",
      );
    }

    if (containsDisallowedTextControlChars(decoded)) {
      throw new AppError(
        400,
        "INVALID_FILE_SIGNATURE",
        "Plain text file contains disallowed binary control bytes",
      );
    }
  }

  const contentHash = crypto.createHash("sha256").update(input.buffer).digest("hex");

  return {
    filename,
    extension,
    mimeType: expectedMime,
    sizeBytes,
    contentHash,
  };
}
