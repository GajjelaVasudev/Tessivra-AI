import type { ExtractedClaimCandidate } from "../ai/gemini-extractor.js";
import type {
  AmendmentDetails,
  DocumentCategory,
  DocumentSectionRow,
  ExtractionClaimCategory,
} from "../db/schema.js";

const DURATION_PATTERN =
  /\b(?:within|up to|over|for|after|not exceeding)\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty|forty|fifty|sixty|ninety)[-\s]+(?:calendar\s+|business\s+|working\s+)?(?:days?|weeks?|months?|years?|hours?)\b|\b(?:\d+|seven|fourteen|thirty|forty-eight)[-\s]*(?:calendar\s+|business\s+|working\s+)?(?:day|week|month|year|hour)s?\b/i;

const GAZETTE_NOISE_LINE =
  /^(?:\[\d{1,2}(?:st|nd|rd|th)?\s+[A-Z][a-z]+,?\s+\d{4}\]|New Delhi,\s+the\s+\d|MINISTRY OF|GAZETTE OF INDIA|THE GAZETTE OF INDIA|Extraordinary|Part\s+[IVX]+|G\.S\.R\.\s*\d+\s*\(E\)\.?$|F\.\s*No\.|Short title(?:,| and)? commencement|\(\d+\)\s+These rules may be called|They shall come into force on the date of their publication|Note:\s*The principal rules|ACT NO\.|CHAPTER\s+[IVX0-9]+$)/i;

const EFFECTIVE_DATE_PATTERN =
  /\b(?:with effect from|w\.e\.f\.?|come into force on)\s+([0-9]{1,2}(?:st|nd|rd|th)?\s+[A-Z][a-z]+,?\s+\d{4}|[A-Z][a-z]+\s+\d{1,2},\s+\d{4}|\d{4}-\d{2}-\d{2})/i;

const HEADER_DATE_PATTERN =
  /\b(?:New Delhi,\s+the\s+)?(\d{1,2}(?:st|nd|rd|th)?\s+[A-Z][a-z]+,?\s+\d{4})\b/;

const AMEND_STATEMENT_PATTERN =
  /\bIn the (.{5,110}?(?:Rules|Act|Guidelines|Policy|Regulations),?\s*\d{4}),?\s+in\s+(rule\s+[^,;]+|section\s+[^,;]+|clause\s+[^,;]+),?\s+(?:for\s+sub-rule\s*\([^)]+\)|the following|shall be substituted|shall be inserted|shall be omitted)/i;

const DEFINITION_PATTERN =
  /^\s*(?:\(\d+\)|\([a-z]+\)|\d+\.)?\s*"([^"]{2,70})"\s+(?:means(?:\s+and\s+includes)?|shall mean|includes)\b/i;

const ACTOR_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  {
    pattern: /\bCentral Consumer Protection Authority\b|\bCentral Authority\b/i,
    label: "Central Consumer Protection Authority",
  },
  {
    pattern: /\bCentral Consumer Protection Council\b|\bCentral Council\b/i,
    label: "Central Consumer Protection Council",
  },
  {
    pattern: /\bState Consumer Protection Council\b|\bState Council\b/i,
    label: "State Consumer Protection Council",
  },
  {
    pattern: /\bDistrict (?:Consumer Disputes Redressal )?Commission\b/i,
    label: "District Commission",
  },
  { pattern: /\bState (?:Consumer Disputes Redressal )?Commission\b/i, label: "State Commission" },
  {
    pattern: /\bNational (?:Consumer Disputes Redressal )?Commission\b/i,
    label: "National Commission",
  },
  { pattern: /\bCentral Government\b/i, label: "Central Government" },
  { pattern: /\bState Government\b/i, label: "State Government" },
  { pattern: /\bmarketplace e-commerce entit(?:y|ies)\b/i, label: "Marketplace e-commerce entity" },
  { pattern: /\binventory e-commerce entit(?:y|ies)\b/i, label: "Inventory e-commerce entity" },
  { pattern: /\be-commerce entit(?:y|ies)\b/i, label: "E-commerce entity" },
  { pattern: /\bgrievance officer\b/i, label: "Grievance Officer" },
  { pattern: /\bnodal officer\b/i, label: "Nodal Officer" },
  { pattern: /\b(?:any )?platform\b/i, label: "Platform" },
  { pattern: /\badvertiser\b/i, label: "Advertiser" },
  { pattern: /\bseller\b/i, label: "Seller" },
  { pattern: /\bmanufacturer\b/i, label: "Manufacturer" },
  { pattern: /\bcustomer support(?:\s+team|\s+agents)?\b/i, label: "Customer Support team" },
  { pattern: /\bsupport (?:team|agents)\b/i, label: "Support team" },
  { pattern: /\bbilling (?:team|operations)\b/i, label: "Billing Operations" },
  { pattern: /\bfinance team\b/i, label: "Finance team" },
  { pattern: /\bengineering team\b/i, label: "Engineering team" },
  { pattern: /\btraining team\b/i, label: "Training & Onboarding" },
  { pattern: /\bcustomers?\b/i, label: "Customers" },
  { pattern: /\bconsumers?\b/i, label: "Consumers" },
  { pattern: /\bemployees?\b/i, label: "Employees" },
];

function extractDocumentEffectiveDate(sections: DocumentSectionRow[]): string | null {
  for (const sec of sections) {
    const m = EFFECTIVE_DATE_PATTERN.exec(sec.content) ?? HEADER_DATE_PATTERN.exec(sec.content);
    if (m?.[1]) {
      return m[1].trim();
    }
  }
  return null;
}

function hasLatinSubstance(text: string): boolean {
  const latinWords = text.match(/[A-Za-z]{2,}/g);
  return (latinWords?.length ?? 0) >= 2;
}

function inferActorSubject(sentence: string): string {
  const defMatch = DEFINITION_PATTERN.exec(sentence);
  if (defMatch?.[1]) {
    return `Term "${defMatch[1].trim()}"`;
  }

  const amendMatch = AMEND_STATEMENT_PATTERN.exec(sentence);
  if (amendMatch?.[1]) {
    return amendMatch[1].trim();
  }

  for (const actor of ACTOR_PATTERNS) {
    if (actor.pattern.test(sentence)) {
      return actor.label;
    }
  }

  // Fallback: take explicit grammatical noun phrase before modal verb if clean
  const modalLead =
    /^(?:\([a-z0-9ivx]+\)\s*|\d+\.\s*)*(?:Every|Any|Each|No|The|A|An)?\s*([A-Z]?[a-zA-Z][a-zA-Z0-9\s-]{2,45}?)\s+(?:shall|must|may|is required to|are required to)\b/i.exec(
      sentence,
    );
  if (modalLead?.[1]) {
    const candidate = modalLead[1].trim();
    if (
      candidate.split(/\s+/).length <= 6 &&
      !/^(?:it|this|that|there|which|who)$/i.test(candidate)
    ) {
      return candidate;
    }
  }

  return "Unknown";
}

function inferCategory(
  sentence: string,
  documentCategory: DocumentCategory,
): ExtractionClaimCategory | null {
  const lower = sentence.toLowerCase();

  if (
    AMEND_STATEMENT_PATTERN.test(sentence) ||
    /\bfollowing sub-rule shall be substituted\b/i.test(sentence)
  ) {
    return "amendment_change";
  }

  if (DEFINITION_PATTERN.test(sentence) || /\bmeans and includes\b|\bshall mean\b/.test(lower)) {
    return "definition";
  }

  if (
    /\bpunishable with\b|\bimprisonment\b|\bliable to (?:a )?penalty\b|\bfine which may extend to\b/i.test(
      sentence,
    )
  ) {
    return "penalty_consequence";
  }

  if (/^(?:provided that\b|unless\b|except where\b)/i.test(sentence.trim())) {
    return "condition_exception";
  }

  if (
    /\bshall not\b|\bmust not\b|\bno\s+(?:person|platform|e-commerce entity|entity|seller|advertiser)(?:,?\s+(?:or\s+)?(?:advertiser|seller|platform|entity|person))*\s+shall\b|\bprohibited\b/i.test(
      sentence,
    )
  ) {
    return "prohibition";
  }

  if (/\bunless\b|\bexcept when\b|\bonly if\b/i.test(lower)) {
    return "condition_exception";
  }

  if (
    DURATION_PATTERN.test(sentence) ||
    /\bno later than\b|\bwithin \d+ hours\b|\bwithin \d+ days\b/i.test(lower)
  ) {
    return "deadline";
  }

  if (
    /\bgrievance\b|\backnowledge receipt\b|\bredress the complaint\b|\bstep\s*\d+\b|\bescalat|\bverify\b/i.test(
      lower,
    )
  ) {
    return "procedure";
  }

  if (/\bshall\b|\bmust\b|\brequired to\b|\bmandatory\b|\bappoint a nodal\b/i.test(lower)) {
    return "requirement";
  }

  if (/\bmay\b|\bcan request\b|\beligible\b|\bpermitted\b/i.test(lower)) {
    return lower.includes("refund") || lower.includes("policy") ? "policy" : "permission";
  }

  if (
    documentCategory === "guidelines" &&
    /\bshall be construed\b|\badvisory\b|\bguidance only\b/i.test(lower)
  ) {
    return "informational_statement";
  }

  if (/\brefund\b|\bpolicy\b/.test(lower)) {
    return "policy";
  }

  if (/\bobjects of\b|\bestablish\b/.test(lower)) {
    return "informational_statement";
  }

  return null;
}

function inferPredicate(category: ExtractionClaimCategory, sentence: string): string {
  const lower = sentence.toLowerCase();
  switch (category) {
    case "definition":
      return "defines";
    case "amendment_change":
      return "amends and substitutes";
    case "prohibition":
      return "prohibits";
    case "penalty_consequence":
      return "prescribes penalty";
    case "deadline":
      return "specifies window/deadline";
    case "condition_exception":
      return "establishes exception/condition";
    case "permission":
      return "permits";
    case "procedure":
      return "specifies procedure";
    case "requirement":
      return "requires";
    case "policy":
      return lower.includes("refund") ? "governs refund rule" : "establishes policy";
    case "informational_statement":
      return "states";
    default:
      return "states";
  }
}

function extractApplicabilityScope(
  sentence: string,
  documentCategory: DocumentCategory,
): string | null {
  if (/e-commerce entit/i.test(sentence)) return "E-commerce entities";
  if (/marketplace e-commerce/i.test(sentence)) return "Marketplace e-commerce entities";
  if (/inventory e-commerce/i.test(sentence)) return "Inventory e-commerce entities";
  if (/dark patterns?/i.test(sentence) || documentCategory === "guidelines") {
    return "All platforms offering goods or services in India, advertisers, and sellers";
  }
  if (/customers?/i.test(sentence) && /refund/i.test(sentence)) return "Customer refund requests";
  if (/employees?/i.test(sentence)) return "Internal employees";
  return null;
}

function extractAmendmentMetadata(
  sentence: string,
  section: DocumentSectionRow,
  docEffectiveDate: string | null,
): AmendmentDetails | null {
  const amendMatch = AMEND_STATEMENT_PATTERN.exec(sentence);
  const quoteSubMatch = /"([^"]{10,400})"/.exec(sentence);
  if (!amendMatch && !/\bfollowing sub-rule shall be substituted\b/i.test(sentence)) {
    return null;
  }

  return {
    targetInstrument: amendMatch?.[1]?.trim() ?? "Consumer Protection (E-Commerce) Rules, 2020",
    amendedProvision: amendMatch?.[2]?.trim() ?? "Principal rule provision",
    replacementOrInsertedText: quoteSubMatch?.[1]?.trim() ?? null,
    effectiveDate: EFFECTIVE_DATE_PATTERN.exec(sentence)?.[1]?.trim() ?? docEffectiveDate,
    sourceReference: `${section.sectionPath.join(" > ") || section.heading}${section.pageNo ? ` (Page ${String(section.pageNo)})` : ""}`,
  };
}

function extractConditions(sentence: string): string[] {
  const matches: string[] = [];
  const clauseMatch = /\b(?:if|unless|when|provided that|except when|except where)\b[^.;]*/i.exec(
    sentence,
  );
  if (clauseMatch) {
    matches.push(clauseMatch[0].trim());
  }
  return matches;
}

/**
 * Splits a section's content into coherent candidate spans while avoiding pure Gazette headers,
 * non-Latin boilerplate lines, or standalone section headings.
 */
function buildCandidateSpans(content: string): string[] {
  const spans: string[] = [];
  const blocks = content
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (!block || !hasLatinSubstance(block)) continue;
    if (GAZETTE_NOISE_LINE.test(block)) continue;

    // If an introductory lead ends with a colon ("An e-commerce entity shall:"), join with the immediately following contiguous block if present in content
    if (block.endsWith(":") && i + 1 < blocks.length) {
      const nextBlock = blocks[i + 1];
      if (nextBlock && hasLatinSubstance(nextBlock)) {
        const startIdx = content.indexOf(block);
        const nextIdx = startIdx !== -1 ? content.indexOf(nextBlock, startIdx + block.length) : -1;
        if (startIdx !== -1 && nextIdx !== -1) {
          const combinedSpan = content.slice(startIdx, nextIdx + nextBlock.length).trim();
          if (combinedSpan.length <= 700) {
            spans.push(combinedSpan);
            i++;
            continue;
          }
        }
      }
    }

    // Split multi-sentence paragraphs on terminal punctuation outside abbreviation noise
    const sentences = block
      .split(/(?<=[.!?])\s+(?=[A-Z"(])/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 16 && hasLatinSubstance(s) && !GAZETTE_NOISE_LINE.test(s));

    for (const s of sentences) {
      spans.push(s);
    }
  }

  return spans;
}

/**
 * Deterministic mock extractor used exclusively when `GEMINI_MODE=mock`.
 * Produces document-aware, grounded candidates with explicit nullability for unknown fields
 * and realistic coverage across statutes, rules, amendments, guidelines, and internal policies.
 */
export function extractDeterministicMockClaimsForDocument(input: {
  sections: DocumentSectionRow[];
  documentCategory: DocumentCategory;
}): ExtractedClaimCandidate[] {
  const docEffectiveDate = extractDocumentEffectiveDate(input.sections);
  const candidates: ExtractedClaimCandidate[] = [];

  for (const section of input.sections) {
    const spans = buildCandidateSpans(section.content);
    let sectionCount = 0;

    for (const span of spans) {
      if (sectionCount >= 12) break;
      const category = inferCategory(span, input.documentCategory);
      if (!category) continue;

      const durationMatch = DURATION_PATTERN.exec(span);
      const numericMatch = /(?:\$\s?\d+(?:,\d{3})*(?:\.\d+)?|\b\d+(?:\.\d+)?%)/.exec(span);
      const defMatch = DEFINITION_PATTERN.exec(span);
      const defTerm = defMatch?.[1];
      const extractedValue =
        defMatch && defTerm
          ? span
              .slice(span.indexOf(defMatch[0]) + defTerm.length)
              .slice(0, 180)
              .trim()
          : (durationMatch?.[0] ?? numericMatch?.[0] ?? span.slice(0, 180));

      const subject = inferActorSubject(span);
      const predicate = inferPredicate(category, span);
      const conditions = extractConditions(span);
      const applicabilityScope = extractApplicabilityScope(span, input.documentCategory);
      const amendmentDetails =
        category === "amendment_change"
          ? extractAmendmentMetadata(span, section, docEffectiveDate)
          : null;
      const effectiveDate =
        EFFECTIVE_DATE_PATTERN.exec(span)?.[1]?.trim() ??
        (category === "amendment_change" ? docEffectiveDate : null);

      candidates.push({
        category,
        claimStatement: span,
        subject,
        predicate,
        objectValue: extractedValue,
        conditions,
        applicabilityScope,
        effectiveDate,
        deadlineOrDuration: durationMatch?.[0]?.trim() ?? null,
        sourceSection:
          section.sectionPath.length > 0 ? section.sectionPath.join(" > ") : section.heading,
        sourcePage: section.pageNo,
        amendmentDetails,
        confidence: 0.85,
        evidence: [
          {
            sectionId: section.id,
            verbatimQuote: span,
          },
        ],
      });
      sectionCount++;
    }
  }

  return candidates;
}
