import type { DocumentSectionRow } from "../db/schema.js";

const MONTHS: Record<string, string> = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
};

const DATE_PATTERN =
  /\b(\d{1,2})(?:st|nd|rd|th)?\s+(January|February|March|April|May|June|July|August|September|October|November|December),?\s+(\d{4})\b/gi;

const HEADER_LINE_DATE_HINT =
  /(?:New Delhi,\s+(?:the\s+)?|PUBLISHED BY AUTHORITY|NOTIFICATION|NO\.\s*\d+\s+OF\s+\d{4})/i;

const COMMENCEMENT_ON_PUBLICATION_PATTERN =
  /\b(?:shall\s+)?come\s+into\s+force\s+(?:on\s+the\s+date\s+of|from\s+the\s+date\s+of)\s+(?:their|its)\s+publication\s+in\s+the\s+Official\s+Gazette\b/i;

export interface VerifiedPublicationDate {
  isoDate: string;
  rawText: string;
  sectionId: string;
}

function parseMonthDayYear(match: RegExpExecArray): string | null {
  const dayNum = Number(match[1]);
  const monthName = (match[2] ?? "").toLowerCase();
  const yearStr = match[3] ?? "";
  const monthStr = MONTHS[monthName];
  if (!monthStr || !Number.isInteger(dayNum) || dayNum < 1 || dayNum > 31) {
    return null;
  }
  const dayStr = String(dayNum).padStart(2, "0");
  return `${yearStr}-${monthStr}-${dayStr}`;
}

/**
 * Extracts a verified document publication date directly from parsed document text.
 * Prioritizes official Gazette/Notification header lines and excludes footnote citations ("Note: The principal rules...").
 */
export function extractDocumentPublicationDate(
  sections: DocumentSectionRow[],
): VerifiedPublicationDate | null {
  // Pass 1: Match explicitly anchored Notification / New Delhi publication header dates (excluding "Note:" footnotes)
  for (const section of sections) {
    const lines = section.content.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || /^note\s*:/i.test(trimmed)) {
        continue;
      }
      if (!HEADER_LINE_DATE_HINT.test(trimmed)) {
        continue;
      }
      DATE_PATTERN.lastIndex = 0;
      const match = DATE_PATTERN.exec(trimmed);
      if (match) {
        const isoDate = parseMonthDayYear(match);
        if (isoDate) {
          return { isoDate, rawText: match[0], sectionId: section.id };
        }
      }
    }
  }

  // Pass 2: Match explicit bracketed/dated enactment headers on first 4 English-bearing sections (ignoring "Note:")
  for (const section of sections.slice(0, 6)) {
    const cleaned = section.content.replace(/Note:\s*The principal rules[\s\S]*$/i, "");
    DATE_PATTERN.lastIndex = 0;
    const match = DATE_PATTERN.exec(cleaned);
    if (match) {
      const isoDate = parseMonthDayYear(match);
      if (isoDate) {
        return { isoDate, rawText: match[0], sectionId: section.id };
      }
    }
  }

  return null;
}

export function hasPublicationCommencementClause(sections: DocumentSectionRow[]): boolean {
  return sections.some((section) => COMMENCEMENT_ON_PUBLICATION_PATTERN.test(section.content));
}

export function normalizeReadableDateToIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  DATE_PATTERN.lastIndex = 0;
  const match = DATE_PATTERN.exec(trimmed);
  if (match) {
    return parseMonthDayYear(match);
  }
  return trimmed;
}

/**
 * Resolves verified effective dates strictly from document text without inventing dates externally.
 * Supports statutory Gazette commencement language ("come into force on the date of their/its publication").
 */
export function resolveVerifiedEffectiveDate(input: {
  existingEffectiveDate: string | null;
  category: string;
  claimStatement: string;
  verbatimQuote: string;
  sections: DocumentSectionRow[];
}): string | null {
  const rawExisting = input.existingEffectiveDate?.trim() ?? "";
  if (
    rawExisting.length > 0 &&
    !/^(?:null|unknown|n\/a)$/i.test(rawExisting) &&
    !/official gazette|date of (?:their|its )?publication/i.test(rawExisting)
  ) {
    return rawExisting;
  }

  const verifiedPubDate = extractDocumentPublicationDate(input.sections);
  if (!verifiedPubDate) {
    return rawExisting.length > 0 ? rawExisting : null;
  }

  const mentionsPublicationCommencement =
    COMMENCEMENT_ON_PUBLICATION_PATTERN.test(input.claimStatement) ||
    COMMENCEMENT_ON_PUBLICATION_PATTERN.test(input.verbatimQuote);

  if (mentionsPublicationCommencement) {
    return verifiedPubDate.isoDate;
  }

  if (input.category === "amendment_change" && hasPublicationCommencementClause(input.sections)) {
    return verifiedPubDate.isoDate;
  }

  return null;
}
