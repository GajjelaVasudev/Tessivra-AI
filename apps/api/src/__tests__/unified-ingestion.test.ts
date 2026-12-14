import { describe, expect, it, vi } from "vitest";
import { createIntegrationResourceIngestor } from "../integrations/resource-ingestor.js";
import type { NormalizedExternalResource } from "../integrations/types.js";
import { validateUploadedFile } from "../validation/file-validation.js";

describe("Unified GitHub & Google Drive Source Ingestion", () => {
  it("validates Markdown (.md / text/markdown) uploads cleanly and rejects binary payloads spoofing .md", async () => {
    const mdContent = Buffer.from(
      "# Deployment Runbook\n\nAll production releases require two approvals.\n",
      "utf8",
    );
    const validated = await validateUploadedFile({
      originalFilename: "runbook.md",
      declaredMimeType: "text/markdown",
      buffer: mdContent,
      maxUploadBytes: 1024 * 1024,
    });
    expect(validated.extension).toBe("md");
    expect(validated.mimeType).toBe("text/markdown");
    expect(validated.sizeBytes).toBe(mdContent.length);

    await expect(
      validateUploadedFile({
        originalFilename: "spoofed.md",
        declaredMimeType: "text/markdown",
        buffer: Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]), // %PDF-1.7
        maxUploadBytes: 1024 * 1024,
      }),
    ).rejects.toThrow(/binary content/i);
  });

  it("ingests both GitHub Markdown resources and Google Drive DOCX resources through the shared pipeline preserving logicalDocumentId chains", async () => {
    const uploadSpy = vi
      .fn()
      .mockImplementation((input: { originalFilename: string; previousDocumentId?: string }) =>
        Promise.resolve({
          id: input.previousDocumentId ? "doc-v2" : "doc-v1",
          logicalDocumentId: "logical-shared-1",
        }),
      );

    const ingestor = createIntegrationResourceIngestor({
      documentService: { uploadDocument: uploadSpy } as never,
      documentRepository: {
        findIdByContentHash: vi.fn().mockResolvedValue(null),
        findById: vi.fn().mockResolvedValue(null),
      } as never,
    });

    const ghReadmeV1: NormalizedExternalResource = {
      externalResourceId: "github://acme-org/policies/README.md",
      externalResourceType: "repository_doc",
      title: "policies-README.md.md",
      canonicalUri: "https://github.com/acme-org/policies/blob/main/README.md",
      mimeType: "text/markdown",
      externalRevision: "sha-1",
      sourceModifiedAt: null,
      aclPrincipals: [],
      contentBytes: Buffer.from("# Refund Policy\n7 calendar days.\n", "utf8"),
      metadata: {
        provider: "github",
        logicalTitle: "acme-org/policies/README.md",
        commitSha: "sha-1",
      },
    };

    const res1 = await ingestor({
      organizationId: "org-1",
      connectionId: "conn-gh",
      resource: ghReadmeV1,
      existingDocumentId: null,
    });
    expect(res1.documentId).toBe("doc-v1");
    expect(uploadSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        declaredMimeType: "text/markdown",
        logicalTitle: "acme-org/policies/README.md",
      }),
    );

    const ghReadmeV2: NormalizedExternalResource = {
      ...ghReadmeV1,
      externalRevision: "sha-2",
      contentBytes: Buffer.from("# Refund Policy\n14 calendar days.\n", "utf8"),
    };
    const res2 = await ingestor({
      organizationId: "org-1",
      connectionId: "conn-gh",
      resource: ghReadmeV2,
      existingDocumentId: "doc-v1",
    });
    expect(res2.documentId).toBe("doc-v2");
    expect(uploadSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        previousDocumentId: "doc-v1",
        logicalTitle: "acme-org/policies/README.md",
      }),
    );

    const driveDoc: NormalizedExternalResource = {
      externalResourceId: "gdrive-file-99",
      externalResourceType: "google_doc",
      title: "Refund Policy.docx",
      canonicalUri: "https://docs.google.com/document/d/gdrive-file-99",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      externalRevision: "rev-1",
      sourceModifiedAt: null,
      aclPrincipals: [],
      contentBytes: Buffer.from("PK\x03\x04dummy-docx", "binary"),
      metadata: {
        driveFileName: "Refund Policy.docx",
      },
    };
    await ingestor({
      organizationId: "org-1",
      connectionId: "conn-gd",
      resource: driveDoc,
      existingDocumentId: null,
    });
    expect(uploadSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        logicalTitle: "Refund Policy.docx",
      }),
    );
  });
});
