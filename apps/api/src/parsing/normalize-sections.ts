import crypto from "node:crypto";
import type { EvidenceAnchor } from "../db/schema.js";
import type { DoclingParsedSection } from "./docling-client.js";

export interface NormalizedDocumentSection {
  ordinal: number;
  heading: string;
  headingLevel: number;
  sectionPath: string[];
  content: string;
  contentHash: string;
  pageNo: number | null;
  pageEnd?: number | null;
  anchor: EvidenceAnchor;
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\r\n/g, "\n").replaceAll("\u0000", "").trim();
}

export function normalizeParsedSections(
  sections: DoclingParsedSection[],
): NormalizedDocumentSection[] {
  const normalized: NormalizedDocumentSection[] = [];

  for (const section of sections) {
    const content = normalizeWhitespace(section.content);
    const heading = normalizeWhitespace(section.heading) || "Document Body";
    if (!content && heading === "Document Body") {
      continue;
    }

    const sectionPath = section.sectionPath
      .map((part) => normalizeWhitespace(part))
      .filter((part) => part.length > 0);

    const effectivePath = sectionPath.length > 0 ? sectionPath : [heading];
    const headingLevel = Math.max(1, Math.min(6, section.headingLevel));
    const ordinal = normalized.length;

    const anchor: EvidenceAnchor =
      section.anchor.kind === "pdf_bbox"
        ? {
            kind: "pdf_bbox",
            pageNo: section.pageNo ?? section.anchor.pageNo,
            bbox: section.anchor.bbox,
            charspan: section.anchor.charspan,
            doclingItemRef: section.anchor.doclingItemRef,
            sectionPath: effectivePath,
          }
        : {
            kind: "structured_node",
            sectionPath: effectivePath,
            itemType: section.anchor.itemType,
            doclingItemRef: section.anchor.doclingItemRef,
          };

    const pageNo = anchor.kind === "pdf_bbox" ? anchor.pageNo : null;
    const pageEnd = anchor.kind === "pdf_bbox" ? (section.pageEnd ?? pageNo) : null;
    const hashPayload = JSON.stringify({
      heading,
      headingLevel,
      sectionPath: effectivePath,
      content,
      pageNo,
    });
    const contentHash = crypto.createHash("sha256").update(hashPayload).digest("hex");

    normalized.push({
      ordinal,
      heading,
      headingLevel,
      sectionPath: effectivePath,
      content,
      contentHash,
      pageNo,
      pageEnd,
      anchor,
    });
  }

  return normalized;
}
