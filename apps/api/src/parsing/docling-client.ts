import { z } from "zod";
import type { DocumentMimeType, EvidenceAnchor } from "../db/schema.js";

const PdfBoundingBoxSchema = z.object({
  l: z.number(),
  t: z.number(),
  r: z.number(),
  b: z.number(),
  coordOrigin: z.string().min(1),
});

const EvidenceAnchorSchema: z.ZodType<EvidenceAnchor> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pdf_bbox"),
    pageNo: z.number().int().min(1),
    bbox: PdfBoundingBoxSchema.nullable(),
    charspan: z.tuple([z.number().int().min(0), z.number().int().min(0)]).nullable(),
    doclingItemRef: z.string().nullable(),
    sectionPath: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("structured_node"),
    sectionPath: z.array(z.string()),
    itemType: z.string().min(1),
    doclingItemRef: z.string().nullable(),
  }),
]);

export const PageCoverageSchema = z.object({
  totalPages: z.number().int().min(0),
  parsedPages: z.array(z.number().int().min(1)),
  failedPages: z.array(z.number().int().min(1)),
  coverageRatio: z.number().min(0).max(1),
});

export const DoclingParsedSectionSchema = z.object({
  ordinal: z.number().int().min(0),
  heading: z.string(),
  headingLevel: z.number().int().min(1).max(6),
  sectionPath: z.array(z.string()),
  content: z.string(),
  pageNo: z.number().int().min(1).nullable(),
  pageEnd: z.number().int().min(1).nullable().optional(),
  anchor: EvidenceAnchorSchema,
});

export const DoclingParseResponseSchema = z.object({
  parserVersion: z.string().min(1),
  doclingStatus: z.enum(["success", "partial_success"]),
  pageCount: z.number().int().min(0).nullable(),
  warnings: z.array(z.string()).default([]),
  sections: z.array(DoclingParsedSectionSchema),
  pageCoverage: PageCoverageSchema.nullable().optional(),
});

export type DoclingParsedSection = z.infer<typeof DoclingParsedSectionSchema>;
export type DoclingParseResponse = z.infer<typeof DoclingParseResponseSchema>;

export class DoclingParseError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly statusCode: number | null;

  constructor(options: {
    code: string;
    message: string;
    retryable: boolean;
    statusCode?: number | null;
  }) {
    super(options.message);
    this.name = "DoclingParseError";
    this.code = options.code;
    this.retryable = options.retryable;
    this.statusCode = options.statusCode ?? null;
  }
}

export interface DoclingParserClient {
  parseDocument(input: {
    filename: string;
    mimeType: DocumentMimeType;
    buffer: Buffer;
  }): Promise<DoclingParseResponse>;
}

export interface HttpDoclingClientOptions {
  baseUrl: string;
  internalToken: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

const SidecarErrorBodySchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  detail: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
});

export class HttpDoclingClient implements DoclingParserClient {
  private readonly baseUrl: string;
  private readonly internalToken: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor({ baseUrl, internalToken, timeoutMs, fetchImpl = fetch }: HttpDoclingClientOptions) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.internalToken = internalToken;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  async parseDocument(input: {
    filename: string;
    mimeType: DocumentMimeType;
    buffer: Buffer;
  }): Promise<DoclingParseResponse> {
    const formData = new FormData();
    const fileBytes = Uint8Array.from(input.buffer);
    const blob = new Blob([fileBytes], { type: input.mimeType });
    formData.append("file", blob, input.filename);
    formData.append("mime_type", input.mimeType);

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/internal/parse`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.internalToken}`,
        },
        body: formData,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err: unknown) {
      if (
        err instanceof DOMException &&
        (err.name === "TimeoutError" || err.name === "AbortError")
      ) {
        throw new DoclingParseError({
          code: "DOCLING_TIMEOUT",
          message: `Docling sidecar request timed out after ${String(this.timeoutMs)}ms`,
          retryable: true,
        });
      }
      const message = err instanceof Error ? err.message : "Unknown network error";
      throw new DoclingParseError({
        code: "DOCLING_UNAVAILABLE",
        message: `Docling sidecar unavailable: ${message}`,
        retryable: true,
      });
    }

    if (!response.ok) {
      const rawBody: unknown = await response.json().catch(() => ({}));
      const parsedErr = SidecarErrorBodySchema.safeParse(rawBody);
      const detailObj =
        parsedErr.success && typeof parsedErr.data.detail === "object"
          ? parsedErr.data.detail
          : null;

      const code =
        (parsedErr.success && parsedErr.data.code) ||
        (detailObj && typeof detailObj.code === "string" ? detailObj.code : undefined) ||
        `DOCLING_HTTP_${String(response.status)}`;
      const message =
        (parsedErr.success && parsedErr.data.message) ||
        (detailObj && typeof detailObj.message === "string" ? detailObj.message : undefined) ||
        (parsedErr.success && typeof parsedErr.data.detail === "string"
          ? parsedErr.data.detail
          : undefined) ||
        `Docling sidecar returned HTTP ${String(response.status)}`;

      const retryable = response.status === 429 || response.status >= 500;
      throw new DoclingParseError({
        code,
        message,
        retryable,
        statusCode: response.status,
      });
    }

    const jsonBody: unknown = await response.json().catch(() => {
      throw new DoclingParseError({
        code: "DOCLING_INVALID_JSON",
        message: "Docling sidecar returned invalid JSON response",
        retryable: false,
        statusCode: response.status,
      });
    });

    const parsed = DoclingParseResponseSchema.safeParse(jsonBody);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .slice(0, 3)
        .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
        .join("; ");
      throw new DoclingParseError({
        code: "DOCLING_RESPONSE_SCHEMA_ERROR",
        message: `Docling response failed validation: ${issues}`,
        retryable: false,
        statusCode: response.status,
      });
    }

    return parsed.data;
  }
}
