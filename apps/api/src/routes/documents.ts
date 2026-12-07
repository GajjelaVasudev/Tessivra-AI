import { Router, type NextFunction, type Request, type Response } from "express";
import multer, { MulterError } from "multer";
import { z } from "zod";
import { DOCUMENT_STATUSES } from "../db/schema.js";
import { AppError } from "../middleware/error-handler.js";
import type { DocumentService } from "../services/document-service.js";
import type { ExtractionService } from "../services/extraction-service.js";

const DocumentIdParamsSchema = z.object({
  id: z.uuid("Document ID must be a valid UUID"),
});

const ListDocumentsQuerySchema = z.object({
  status: z.enum(DOCUMENT_STATUSES).optional(),
});

const TriggerExtractionBodySchema = z.object({
  force: z.boolean().optional().default(false),
});

const UploadVersionFieldsSchema = z.object({
  previousDocumentId: z.uuid("previousDocumentId must be a valid UUID").optional(),
  logicalTitle: z.string().trim().min(1).max(255).optional(),
});

const LinkVersionBodySchema = z.object({
  previousDocumentId: z.uuid("previousDocumentId must be a valid UUID"),
  logicalTitle: z.string().trim().min(1).max(255).optional(),
});

export interface DocumentsRouterOptions {
  documentService: DocumentService;
  extractionService?: ExtractionService;
  maxUploadBytes: number;
}

export function createDocumentsRouter({
  documentService,
  extractionService,
  maxUploadBytes,
}: DocumentsRouterOptions): Router {
  const router = Router();

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxUploadBytes,
      files: 1,
      parts: 5,
    },
  });

  const handleMultipartUpload = (req: Request, res: Response, next: NextFunction): void => {
    upload.single("file")(req, res, (err: unknown) => {
      if (!err) {
        next();
        return;
      }

      if (err instanceof MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          next(
            new AppError(
              413,
              "FILE_TOO_LARGE",
              `Uploaded file exceeds maximum allowed size of ${String(maxUploadBytes)} bytes`,
            ),
          );
          return;
        }
        next(new AppError(400, "INVALID_MULTIPART", "Invalid multipart file upload request"));
        return;
      }

      next(err);
    });
  };

  router.post("/", handleMultipartUpload, async (req, res) => {
    if (!req.file) {
      throw new AppError(400, "FILE_REQUIRED", "Missing multipart file field 'file'");
    }

    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    const versionFields = UploadVersionFieldsSchema.parse({
      ...(typeof rawBody.previousDocumentId === "string" && rawBody.previousDocumentId.trim()
        ? { previousDocumentId: rawBody.previousDocumentId.trim() }
        : {}),
      ...(typeof rawBody.logicalTitle === "string" && rawBody.logicalTitle.trim()
        ? { logicalTitle: rawBody.logicalTitle.trim() }
        : {}),
    });

    const document = await documentService.uploadDocument({
      originalFilename: req.file.originalname,
      declaredMimeType: req.file.mimetype,
      buffer: req.file.buffer,
      ...(versionFields.previousDocumentId
        ? { previousDocumentId: versionFields.previousDocumentId }
        : {}),
      ...(versionFields.logicalTitle ? { logicalTitle: versionFields.logicalTitle } : {}),
    });

    res.status(201).json({ document });
  });

  router.get("/", async (req, res) => {
    const query = ListDocumentsQuerySchema.parse(req.query);
    const items = await documentService.listDocuments(
      query.status ? { status: query.status } : undefined,
    );
    res.status(200).json({ items });
  });

  router.get("/logical", async (_req, res) => {
    const items = await documentService.listLogicalDocuments();
    res.status(200).json({ items });
  });

  router.get("/:id", async (req, res) => {
    const { id } = DocumentIdParamsSchema.parse(req.params);
    const document = await documentService.getDocumentById(id);
    res.status(200).json({ document });
  });

  router.post("/:id/reparse", async (req, res) => {
    const { id } = DocumentIdParamsSchema.parse(req.params);
    const document = await documentService.reparseDocument(id);
    res.status(202).json({ document });
  });

  router.post("/:id/versions/link", async (req, res) => {
    const { id } = DocumentIdParamsSchema.parse(req.params);
    const body = LinkVersionBodySchema.parse(req.body ?? {});
    const document = await documentService.linkDocumentVersion({
      documentId: id,
      previousDocumentId: body.previousDocumentId,
      ...(body.logicalTitle ? { logicalTitle: body.logicalTitle } : {}),
    });
    res.status(200).json({ document });
  });

  if (extractionService) {
    router.post("/:id/extract", async (req, res) => {
      const { id } = DocumentIdParamsSchema.parse(req.params);
      const body = TriggerExtractionBodySchema.parse(req.body ?? {});
      const result = await extractionService.triggerExtraction(id, { force: body.force });
      res.status(result.skipped ? 200 : 202).json(result);
    });

    router.get("/:id/extraction", async (req, res) => {
      const { id } = DocumentIdParamsSchema.parse(req.params);
      await documentService.getDocumentById(id);
      const summary = await extractionService.getStatusAndUsage({ documentId: id });
      res.status(200).json(summary);
    });
  }

  router.delete("/:id", async (req, res) => {
    const { id } = DocumentIdParamsSchema.parse(req.params);
    const result = await documentService.deleteDocument(id);
    res.status(200).json({ deleted: true, id: result.deletedId });
  });

  return router;
}
