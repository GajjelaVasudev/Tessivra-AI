import crypto from "node:crypto";
import type { ExtractedClaimCandidate } from "../ai/gemini-extractor.js";
import type {
  AmendmentDetails,
  ClaimCategory,
  ClaimRejectionStage,
  ClaimValidationStatus,
  DocumentCategory,
  DocumentSectionRow,
  EvidenceAnchor,
  RejectedEvidenceCheckSnapshot,
} from "../db/schema.js";
import {
  assessClaimQuality,
  findNearDuplicateIssue,
  shouldClassifyAsAmendmentChange,
} from "./claim-quality-validator.js";
import { resolveVerifiedEffectiveDate } from "./gazette-dates.js";

export interface VerifiedEvidenceInput {
  sectionId: string;
  verbatimQuote: string;
  quoteHash: string;
  matchType: "exact" | "whitespace_normalized";
  charStart: number;
  charEnd: number;
  pageNo: number | null;
  anchor: EvidenceAnchor;
}

export interface VerifiedClaimInput {
  category: ClaimCategory;
  claimStatement: string;
  subject: string;
  predicate: string;
  objectValue: string;
  conditions: string[];
  applicabilityScope: string | null;
  effectiveDate: string | null;
  deadlineOrDuration: string | null;
  sourceSection: string | null;
  sourcePage: number | null;
  amendmentDetails: AmendmentDetails | null;
  validationStatus: ClaimValidationStatus;
  validationIssues: string[];
  confidence: number | null;
  claimFingerprint: string;
  evidence: VerifiedEvidenceInput[];
}

export interface RejectedClaimDiagnostic {
  sectionId: string | null;
  chunkIndex: number;
  category: string | null;
  claimStatement: string;
  subject: string | null;
  predicate: string | null;
  objectValue: string | null;
  candidatePayload: Record<string, unknown>;
  rejectionStage: ClaimRejectionStage;
  reason: string;
  rejectionReason: string;
  validationIssues: string[];
  evidenceVerificationResult: RejectedEvidenceCheckSnapshot[];
}

export interface EvidenceValidationSummary {
  verifiedClaims: VerifiedClaimInput[];
  flaggedCount: number;
  rejectedClaims: RejectedClaimDiagnostic[];
}

interface WhitespaceNormalizedMap {
  normalizedText: string;
  /** Maps index in normalizedText -> character index in original text */
  originalIndices: number[];
}

function buildWhitespaceNormalizedMap(text: string): WhitespaceNormalizedMap {
  let normalizedText = "";
  const originalIndices: number[] = [];
  let pendingSpaceIndex: number | null = null;

  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (/\s/.test(ch)) {
      if (normalizedText.length > 0 && pendingSpaceIndex === null) {
        pendingSpaceIndex = i;
      }
      continue;
    }

    if (pendingSpaceIndex !== null) {
      normalizedText += " ";
      originalIndices.push(pendingSpaceIndex);
      pendingSpaceIndex = null;
    }

    normalizedText += ch;
    originalIndices.push(i);
  }

  return { normalizedText, originalIndices };
}

function buildPdfLineWrapNormalizedMap(text: string): WhitespaceNormalizedMap {
  const wsMap = buildWhitespaceNormalizedMap(text);
  const src = wsMap.normalizedText;
  let compactText = "";
  const originalIndices: number[] = [];

  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i);
    if (ch === " ") {
      const prevChar = i > 0 ? src.charAt(i - 1) : "";
      const nextChar = i + 1 < src.length ? src.charAt(i + 1) : "";
      const afterHyphenBeforeParen = prevChar === "-" && nextChar === "(";
      const beforeClauseMarker =
        nextChar === "(" &&
        /\b(?:or|and)$/.test(src.slice(Math.max(0, i - 6), i)) &&
        /^\((?:[ivx]{1,5}|[a-z]{1,2}|\d{1,3})\)/.test(src.slice(i + 1, i + 10));
      if (afterHyphenBeforeParen || beforeClauseMarker) {
        continue;
      }
    }
    compactText += ch;
    const origIdx = wsMap.originalIndices[i];
    if (origIdx !== undefined) {
      originalIndices.push(origIdx);
    }
  }

  return { normalizedText: compactText, originalIndices };
}

function normalizePdfLineWrapQuote(quote: string): string {
  return quote
    .replace(/\s+/g, " ")
    .trim()
    .replace(/-\s+\(/g, "-(")
    .replace(/\b(or|and)\s+(\((?:[ivx]{1,5}|[a-z]{1,2}|\d{1,3})\))/g, "$1$2");
}

function findQuoteInSection(
  sectionContent: string,
  quote: string,
): {
  matchType: "exact" | "whitespace_normalized";
  charStart: number;
  charEnd: number;
  matchedSlice: string;
} | null {
  const trimmedQuote = quote.trim();
  if (trimmedQuote.length < 4) {
    return null;
  }

  const exactIdx = sectionContent.indexOf(trimmedQuote);
  if (exactIdx !== -1) {
    return {
      matchType: "exact",
      charStart: exactIdx,
      charEnd: exactIdx + trimmedQuote.length,
      matchedSlice: trimmedQuote,
    };
  }

  const normQuote = trimmedQuote.replace(/\s+/g, " ").trim();
  if (normQuote.length < 4) {
    return null;
  }

  const mapped = buildWhitespaceNormalizedMap(sectionContent);
  const normIdx = mapped.normalizedText.indexOf(normQuote);
  if (normIdx !== -1) {
    const startOrig = mapped.originalIndices[normIdx];
    const endOrig = mapped.originalIndices[normIdx + normQuote.length - 1];
    if (startOrig !== undefined && endOrig !== undefined && endOrig >= startOrig) {
      const charEnd = endOrig + 1;
      return {
        matchType: "whitespace_normalized",
        charStart: startOrig,
        charEnd,
        matchedSlice: sectionContent.slice(startOrig, charEnd),
      };
    }
  }

  // Fallback for Docling PDF line-wrap spacing after hyphens ("whereby-\n(i)") or
  // conjunctions before clause markers ("or\n(ii)") without relaxing word or structure checks.
  const wrapQuote = normalizePdfLineWrapQuote(trimmedQuote);
  if (wrapQuote.length >= 4) {
    const wrapMapped = buildPdfLineWrapNormalizedMap(sectionContent);
    const wrapIdx = wrapMapped.normalizedText.indexOf(wrapQuote);
    if (wrapIdx !== -1) {
      const startOrig = wrapMapped.originalIndices[wrapIdx];
      const endOrig = wrapMapped.originalIndices[wrapIdx + wrapQuote.length - 1];
      if (startOrig !== undefined && endOrig !== undefined && endOrig >= startOrig) {
        const charEnd = endOrig + 1;
        return {
          matchType: "whitespace_normalized",
          charStart: startOrig,
          charEnd,
          matchedSlice: sectionContent.slice(startOrig, charEnd),
        };
      }
    }
  }

  return null;
}

const UUID_STRING_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeOptionalString(val: string | null | undefined): string | null {
  if (!val) return null;
  const trimmed = val.trim();
  if (
    trimmed.length === 0 ||
    trimmed.toLowerCase() === "unknown" ||
    trimmed.toLowerCase() === "n/a"
  ) {
    return null;
  }
  return trimmed;
}

function normalizeAmendmentDetails(
  raw: ExtractedClaimCandidate["amendmentDetails"],
  category: ClaimCategory,
): AmendmentDetails | null {
  if (!raw && category !== "amendment_change") {
    return null;
  }
  const targetInstrument = normalizeOptionalString(raw?.targetInstrument);
  const amendedProvision = normalizeOptionalString(raw?.amendedProvision);
  const replacementOrInsertedText = normalizeOptionalString(raw?.replacementOrInsertedText);
  const effectiveDate = normalizeOptionalString(raw?.effectiveDate);
  const sourceReference = normalizeOptionalString(raw?.sourceReference);

  if (
    !targetInstrument &&
    !amendedProvision &&
    !replacementOrInsertedText &&
    !effectiveDate &&
    !sourceReference
  ) {
    return null;
  }

  return {
    targetInstrument,
    amendedProvision,
    replacementOrInsertedText,
    effectiveDate,
    sourceReference,
  };
}

export function computeClaimFingerprint(input: {
  category: ClaimCategory;
  subject: string;
  predicate: string;
  objectValue: string;
  conditions: string[];
  provisionScopeKey?: string | null;
}): string {
  const norm = (val: string) => val.trim().replace(/\s+/g, " ").toLowerCase();
  const scopeNorm = input.provisionScopeKey ? norm(input.provisionScopeKey) : "";
  const payload = JSON.stringify({
    category: input.category,
    subject: norm(input.subject),
    predicate: norm(input.predicate),
    objectValue: norm(input.objectValue),
    conditions: [...input.conditions].map(norm).sort(),
    ...(scopeNorm ? { provisionScopeKey: scopeNorm } : {}),
  });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

function extractStatutoryProvisionScopeKey(
  section: DocumentSectionRow,
  allSections: DocumentSectionRow[],
  charStart: number,
  claimStatement: string,
  verbatimQuote: string,
): string | null {
  const combined = `${claimStatement} ${verbatimQuote}`;
  const isAnaphoric =
    /\b(?:under\s+sub-section|in\s+that\s+sub-section|this\s+section|this\s+rule|this\s+sub-rule|such\s+order|clauses?\s+\([a-z0-9]+\))\b/i.test(
      combined,
    );
  const directEntityMatch = combined
    .toLowerCase()
    .match(
      /\b(adulterant|adulterated|spurious goods|district commission|state commission|national commission|supreme court|central government|state government|central authority)\b/g,
    );

  if (!isAnaphoric && (!directEntityMatch || directEntityMatch.length === 0)) {
    return null;
  }

  let precedingContext = section.content.slice(Math.max(0, charStart - 2500), charStart);
  if (charStart < 600) {
    const idx = allSections.findIndex((s) => s.id === section.id);
    if (idx > 0) {
      const prev = allSections[idx - 1];
      if (prev) {
        precedingContext = `${prev.content.slice(-1500)}\n${precedingContext}`;
      }
    }
  }

  const parts: string[] = [];
  if (isAnaphoric) {
    // Match nearest numbered section/rule intro in preceding context (e.g. "90. (1)" vs "91. (1)")
    const secNums = [...precedingContext.matchAll(/(?:^|\n)\s*(\d{1,3})\.\s*(?:\(\d+\)|[A-Z])/g)];
    const lastSecNum = secNums[secNums.length - 1]?.[1];
    if (lastSecNum) {
      parts.push(`sec:${lastSecNum}`);
    }

    const topicContext = `${precedingContext} ${combined}`.toLowerCase();
    if (/\badulterant\b|\badulterated\b/.test(topicContext)) {
      parts.push("topic:adulterant");
    } else if (/\bspurious goods\b|\bspurious\b/.test(topicContext)) {
      parts.push("topic:spurious");
    }
  }

  if (directEntityMatch && directEntityMatch.length > 0) {
    const uniq = [...new Set(directEntityMatch)].sort();
    parts.push(`entities:${uniq.join(",")}`);
  }

  if (parts.length === 0 && isAnaphoric) {
    parts.push(`sectionId:${section.id}`);
  }

  return parts.length > 0 ? parts.join("|") : null;
}

export function verifyAndGroundClaims(
  candidates: ExtractedClaimCandidate[],
  sections: DocumentSectionRow[],
  options?: { documentCategory?: DocumentCategory | null },
): EvidenceValidationSummary {
  const sectionById = new Map<string, DocumentSectionRow>();
  for (const section of sections) {
    sectionById.set(section.id, section);
  }

  const keptByFingerprint = new Map<string, VerifiedClaimInput>();
  const priorStatements: string[] = [];
  const rejectedClaims: RejectedClaimDiagnostic[] = [];

  for (const candidate of candidates) {
    const verifiedEvidence: VerifiedEvidenceInput[] = [];
    const seenEvidenceKeys = new Set<string>();
    const rejectionReasons: string[] = [];
    const evidenceChecks: RejectedEvidenceCheckSnapshot[] = [];
    let firstMatchedSection: DocumentSectionRow | undefined;
    let firstValidSubmittedSectionId: string | null = null;

    for (const evRef of candidate.evidence) {
      const section = sectionById.get(evRef.sectionId);
      if (!section) {
        const msg = `Referenced sectionId "${evRef.sectionId}" not found in document`;
        rejectionReasons.push(msg);
        evidenceChecks.push({
          sectionId: evRef.sectionId,
          verbatimQuote: evRef.verbatimQuote,
          matched: false,
          reason: msg,
        });
        continue;
      }

      firstValidSubmittedSectionId ??= section.id;
      const matched = findQuoteInSection(section.content, evRef.verbatimQuote);
      if (!matched) {
        const msg = `Verbatim quotation not found in section "${section.heading}" (${section.id})`;
        rejectionReasons.push(msg);
        evidenceChecks.push({
          sectionId: section.id,
          verbatimQuote: evRef.verbatimQuote,
          matched: false,
          reason: msg,
        });
        continue;
      }

      evidenceChecks.push({
        sectionId: section.id,
        verbatimQuote: matched.matchedSlice,
        matched: true,
        reason: null,
      });

      const quoteHash = crypto.createHash("sha256").update(matched.matchedSlice).digest("hex");
      const evKey = `${section.id}:${quoteHash}`;
      if (seenEvidenceKeys.has(evKey)) {
        continue;
      }
      seenEvidenceKeys.add(evKey);
      firstMatchedSection ??= section;

      // Copy Docling pageNo and EvidenceAnchor directly from the verified section; never fabricate
      verifiedEvidence.push({
        sectionId: section.id,
        verbatimQuote: matched.matchedSlice,
        quoteHash,
        matchType: matched.matchType,
        charStart: matched.charStart,
        charEnd: matched.charEnd,
        pageNo: section.pageNo,
        anchor: section.anchor,
      });
    }

    if (verifiedEvidence.length === 0 || !firstMatchedSection) {
      const reasonText = rejectionReasons.join("; ") || "No valid source evidence matched";
      rejectedClaims.push({
        sectionId: firstValidSubmittedSectionId,
        chunkIndex: 0,
        category: candidate.category,
        claimStatement: candidate.claimStatement,
        subject: normalizeOptionalString(candidate.subject),
        predicate: normalizeOptionalString(candidate.predicate),
        objectValue: normalizeOptionalString(candidate.objectValue),
        candidatePayload: { ...candidate },
        rejectionStage: "evidence_verification",
        reason: reasonText,
        rejectionReason: reasonText,
        validationIssues: [],
        evidenceVerificationResult: evidenceChecks,
      });
      continue;
    }

    const firstEvidence = verifiedEvidence[0];
    if (!firstEvidence) {
      continue;
    }

    const precedingSourceContext = firstMatchedSection.content.slice(
      Math.max(0, firstEvidence.charStart - 450),
      firstEvidence.charStart,
    );
    const normalizedCategory: ClaimCategory =
      candidate.category !== "amendment_change" &&
      shouldClassifyAsAmendmentChange({
        category: candidate.category,
        claimStatement: candidate.claimStatement,
        amendmentDetails: candidate.amendmentDetails,
        matchedSection: firstMatchedSection,
        precedingSourceContext,
      })
        ? "amendment_change"
        : candidate.category;

    const quality = assessClaimQuality({
      category: normalizedCategory,
      claimStatement: candidate.claimStatement,
      subject: candidate.subject,
      predicate: candidate.predicate,
      objectValue: candidate.objectValue,
      conditions: candidate.conditions,
      verbatimQuote: firstEvidence.verbatimQuote,
      matchedSection: firstMatchedSection,
      documentCategory: options?.documentCategory ?? null,
      amendmentDetails: candidate.amendmentDetails,
      precedingSourceContext,
    });

    if (quality.validationStatus === "rejected") {
      const reasonText =
        quality.validationIssues.join("; ") || "Claim failed deterministic quality validation";
      rejectedClaims.push({
        sectionId: firstMatchedSection.id,
        chunkIndex: 0,
        category: normalizedCategory,
        claimStatement: candidate.claimStatement,
        subject: quality.normalizedSubject,
        predicate: quality.normalizedPredicate,
        objectValue: normalizeOptionalString(candidate.objectValue),
        candidatePayload: { ...candidate },
        rejectionStage: "quality_validation",
        reason: reasonText,
        rejectionReason: reasonText,
        validationIssues: quality.validationIssues,
        evidenceVerificationResult: evidenceChecks,
      });
      continue;
    }

    const conditions = candidate.conditions.map((c) => c.trim()).filter((c) => c.length > 0);
    const subject = quality.normalizedSubject;
    const predicate = quality.normalizedPredicate;
    const provisionScopeKey = extractStatutoryProvisionScopeKey(
      firstMatchedSection,
      sections,
      firstEvidence.charStart,
      candidate.claimStatement,
      firstEvidence.verbatimQuote,
    );

    const fingerprint = computeClaimFingerprint({
      category: normalizedCategory,
      subject,
      predicate,
      objectValue: candidate.objectValue,
      conditions,
      provisionScopeKey,
    });

    const existing = keptByFingerprint.get(fingerprint);
    if (existing) {
      // Merge distinct verified evidence references onto the deduplicated claim
      const existingEvKeys = new Set(existing.evidence.map((e) => `${e.sectionId}:${e.quoteHash}`));
      for (const ev of verifiedEvidence) {
        if (!existingEvKeys.has(`${ev.sectionId}:${ev.quoteHash}`)) {
          existing.evidence.push(ev);
          existingEvKeys.add(`${ev.sectionId}:${ev.quoteHash}`);
        }
      }
      continue;
    }

    const validationIssues = [...quality.validationIssues];
    const nearDupIssue = findNearDuplicateIssue(candidate.claimStatement, priorStatements);
    if (nearDupIssue) {
      validationIssues.push(nearDupIssue);
    }
    const validationStatus: ClaimValidationStatus =
      validationIssues.length > 0 ? "flagged" : "accepted";

    const sectionPathStr =
      firstMatchedSection.sectionPath.length > 0
        ? firstMatchedSection.sectionPath.join(" > ")
        : firstMatchedSection.heading;

    const rawSourceSection = normalizeOptionalString(candidate.sourceSection);
    let resolvedSourceSection: string | null = null;
    if (rawSourceSection && UUID_STRING_PATTERN.test(rawSourceSection)) {
      const referenced = sectionById.get(rawSourceSection);
      resolvedSourceSection = referenced
        ? normalizeOptionalString(
            referenced.sectionPath.length > 0
              ? referenced.sectionPath.join(" > ")
              : referenced.heading,
          )
        : normalizeOptionalString(sectionPathStr);
    } else {
      resolvedSourceSection = rawSourceSection ?? normalizeOptionalString(sectionPathStr);
    }

    const resolvedEffectiveDate = resolveVerifiedEffectiveDate({
      existingEffectiveDate: normalizeOptionalString(candidate.effectiveDate),
      category: normalizedCategory,
      claimStatement: candidate.claimStatement,
      verbatimQuote: firstEvidence.verbatimQuote,
      sections,
    });

    const normalizedAmendment = normalizeAmendmentDetails(
      candidate.amendmentDetails,
      normalizedCategory,
    );
    if (normalizedAmendment && !normalizedAmendment.effectiveDate && resolvedEffectiveDate) {
      normalizedAmendment.effectiveDate = resolvedEffectiveDate;
    }

    const verifiedItem: VerifiedClaimInput = {
      category: normalizedCategory,
      claimStatement: candidate.claimStatement.trim(),
      subject,
      predicate,
      objectValue: candidate.objectValue.trim() || "Unknown",
      conditions,
      applicabilityScope: normalizeOptionalString(candidate.applicabilityScope),
      effectiveDate: resolvedEffectiveDate,
      deadlineOrDuration: normalizeOptionalString(candidate.deadlineOrDuration),
      sourceSection: resolvedSourceSection,
      // Strict provenance: only trust verified Docling section pageNo
      sourcePage: firstMatchedSection.pageNo,
      amendmentDetails: normalizedAmendment,
      validationStatus,
      validationIssues,
      confidence: typeof candidate.confidence === "number" ? candidate.confidence : null,
      claimFingerprint: fingerprint,
      evidence: verifiedEvidence,
    };

    keptByFingerprint.set(fingerprint, verifiedItem);
    priorStatements.push(verifiedItem.claimStatement);
  }

  const verifiedClaims = [...keptByFingerprint.values()];
  const flaggedCount = verifiedClaims.filter((c) => c.validationStatus === "flagged").length;

  return {
    verifiedClaims,
    flaggedCount,
    rejectedClaims,
  };
}
