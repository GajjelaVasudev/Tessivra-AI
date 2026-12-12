import type {
  AmendmentDetails,
  ClaimCategory,
  ClaimValidationStatus,
  DocumentCategory,
  DocumentSectionRow,
} from "../db/schema.js";

export interface QualityCheckSubjectInput {
  category: ClaimCategory;
  claimStatement: string;
  subject: string;
  predicate: string;
  objectValue: string;
  conditions: string[];
  verbatimQuote: string;
  matchedSection: DocumentSectionRow | undefined;
  documentCategory?: DocumentCategory | null;
  amendmentDetails?: Partial<AmendmentDetails> | null;
  precedingSourceContext?: string;
}

export interface ClaimQualityAssessment {
  validationStatus: ClaimValidationStatus;
  validationIssues: string[];
  normalizedSubject: string;
  normalizedPredicate: string;
}

const GENERIC_SUBJECTS = new Set([
  "",
  "unknown",
  "document body",
  "notification",
  "chapter",
  "section",
  "organization policy",
  "organizational rule",
  "rule",
  "policy",
  "general",
  "n/a",
  "none",
]);

const GENERIC_PREDICATES = new Set(["", "unknown", "states", "defines rule", "notes", "mentions"]);

const BOILERPLATE_METADATA_PATTERN =
  /^(?:\[\d{1,2}(?:st|nd|rd|th)?\s+[A-Z][a-z]+,?\s+\d{4}\]|New Delhi,\s+the\s+\d|G\.S\.R\.\s*\d+|S\.O\.\s*\d+|Note:\s*The principal rules|MINISTRY OF|GAZETTE OF INDIA|Short title(?:,| and)? commencement|\(\d+\)\s+These rules may be called)/i;

const SYNTHETIC_DISCLAIMER_PATTERN =
  /\b(?:fictional\s+sample\s+content|not\s+a\s+real\s+(?:company\s+)?policy|for\s+testing\s+(?:document\s+ingestion|purposes)|synthetic\s+test\s+document)\b/i;

const DOCUMENT_METADATA_STATEMENT_PATTERN =
  /^(?:document\s+ownership\s+is\s+assigned\s+to|the\s+(?:owner|author|last\s+updated\s+date|effective\s+date)\s+of\s+(?:the\s+)?(?:document|policy|sop|standard\s+operating\s+procedure|procedure|faq)\b|document\s+was\s+last\s+updated\s+on\b|(?:customer\s+refund\s+policy|support\s+standard\s+operating\s+procedure)\s+(?:is\s+owned\s+by|has\s+effective\s+date|is\s+designated\s+as)\b)/i;

const ORPHAN_FRAGMENT_START =
  /^(?:\([a-z0-9ivx]+\)\s+[a-z]|provided that\b|except that\b|and\s+[a-z]|or\s+[a-z]|shall be deemed\b|nothing in\b|whereby\b)/i;

const HEADING_ONLY_PATTERN =
  /^(?:CHAPTER\s+[IVX0-9]+|PART\s+[IVX0-9]+|SCHEDULE(?:\s+[IVX0-9]+)?|NOTIFICATION|ANNEXURE|PREAMBLE|INTRODUCTION|DEFINITIONS|EXPLANATION|ILLUSTRATION[S]?|[0-9]+(?:\.[0-9]+)*\.?\s+[A-Z][A-Za-z\s,-]{2,60}):?$/i;

const DEFINITION_SIGNAL =
  /"[^"]{2,60}"\s+(?:means?|refers to)\b|\bmeans and includes\b|\bshall (?:mean|have the same meaning as)\b|\bdefined as\b|\bfor the purposes of this (?:act|rule|clause|guideline),\s*"/i;

const AMENDMENT_SIGNAL =
  /\bin the .{3,80}(?:rules|act),?\s*\d{4}.*(?:in rule|in section|for sub-rule|shall be substituted|shall be inserted|shall be omitted)\b|\bfor sub-rule\s*\([^)]+\),\s*the following\b|\bshall be substituted\b|\bhereby amended\b/i;

const SUBSTITUTION_CONTEXT_LEAD =
  /(?:for\s+(?:sub-rule|rule|clause|sub-section|section)\s*\([^)]+\)\s*,?\s*the\s+following\s+(?:sub-rule|rule|clause|sub-section|section)?\s*shall\s+be\s+(?:substituted|inserted)|following\s+(?:sub-rule|rule|clause|sub-section|section)\s+shall\s+be\s+(?:substituted|inserted)|in\s+(?:rule|section)\s+[^,\n]{1,40},\s*(?:for|after)\s+[^,\n]{1,40},\s*(?:the\s+following|shall\s+be\s+(?:substituted|inserted|omitted)))\s*,?\s*(?:namely\s*[-:—]*)?\s*["“]?$/i;

function hasMeaningfulAmendmentValue(value: string | null | undefined): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && !/^(?:unknown|n\/a|none|null)$/i.test(trimmed);
}

/**
 * Determines whether a claim is semantically an amending provision (substituting, inserting,
 * or omitting a provision in a target instrument) rather than a standalone requirement inside
 * an amendment document.
 */
export function shouldClassifyAsAmendmentChange(input: {
  category: ClaimCategory;
  claimStatement: string;
  amendmentDetails?: Partial<AmendmentDetails> | null;
  matchedSection?: DocumentSectionRow;
  precedingSourceContext?: string;
}): boolean {
  if (
    input.category === "definition" ||
    input.category === "informational_statement" ||
    input.category === "deadline" ||
    input.category === "penalty_consequence"
  ) {
    return false;
  }

  if (AMENDMENT_SIGNAL.test(input.claimStatement)) {
    return true;
  }

  if (
    input.precedingSourceContext &&
    SUBSTITUTION_CONTEXT_LEAD.test(input.precedingSourceContext.trim())
  ) {
    return true;
  }

  const hasTargetInstrument = hasMeaningfulAmendmentValue(input.amendmentDetails?.targetInstrument);
  const hasAmendedTargetPart =
    hasMeaningfulAmendmentValue(input.amendmentDetails?.amendedProvision) ||
    hasMeaningfulAmendmentValue(input.amendmentDetails?.replacementOrInsertedText);
  if (hasTargetInstrument && hasAmendedTargetPart) {
    const sectionContent = input.matchedSection?.content ?? "";
    if (!sectionContent || AMENDMENT_SIGNAL.test(sectionContent)) {
      return true;
    }
  }

  return false;
}

const PROHIBITION_SIGNAL =
  /\bshall not\b(?!\s+(?:be\s+(?:deemed|considered|construed|liable|responsible|invalid|less\s+than|more\s+than|called\s+in\s+question)|apply\b))|\bmust not\b|\bno (?:person|platform|entity|seller|advertiser|enterprise) shall\b(?!\s+be\s+(?:liable|held\s+liable))|\bprohibited from\b|\bbarred from\b/i;

const PENALTY_NON_LIABILITY_GUARD =
  /\b(?:not|no\s+(?:endorser|person|entity|party|manufacturer|seller))\s+(?:be\s+|is\s+)?liable\s+to\s+(?:a|such|any)?\s*penalty\b/i;

const PENALTY_SIGNAL =
  /\bpunishable with\b|\bimprisonment\b|\bliable to (?:a )?penalty\b|\bpenalty (?:of|extending to|not less than)\b|\bfine which may extend to\b/i;

const STATUTORY_EXCLUSION_SIGNAL =
  /\b(?:shall|is|are)\s+not\s+(?:be\s+)?(?:liable|considered|deemed|construed|invalid)\b|\bshall\s+not\s+apply\b/i;

const DEEMING_OR_FINALITY_SIGNAL =
  /\b(?:shall\s+be\s+deemed\s+(?:to\s+be|to\s+amount\s+to|to\s+have\s+been)|decision[^.]{0,80}\bshall\s+be\s+final|shall\s+be\s+final\b)\b/i;

const TENURE_DURATION_SIGNAL =
  /\b(?:hold\s+office\s+for\s+a\s+term|term\s+of\s+office|tenure\s+of)\b/i;

const CONDITION_EXCEPTION_LEAD = /^(?:provided that\b|unless\b|except where\b|nothing in this\b)/i;

const JURISDICTION_THRESHOLD_SIGNAL =
  /\b(?:pecuniary\s+jurisdiction|entertain\s+complaints?\s+where\s+(?:the\s+)?value)\b|\b(?:district|state|national)\s+commission\b.*\b(?:does\s+not\s+exceed|exceeds)\b/i;

const COMMENCEMENT_CLAUSE_SIGNAL =
  /\b(?:shall\s+come\s+into\s+force|comes?\s+into\s+force\s+on|appointed\s+date)\b/i;

const MULTIPLE_OBLIGATIONS_PATTERN =
  /(?:;\s*\([a-z0-9ivx]+\)\s+.*){2,}|\bshall\b[^.;]{10,}\band\s+shall\b/i;

const FINITE_VERB_HINT =
  /\b(?:is|are|was|were|be|been|shall|must|may|can|will|should|could|would|mean|means|refers|includes|requires|require|prohibits|prohibit|allows|allow|permits|permit|applies|apply|provides|provide|specifies|specify|establishes|establish|consists|entitles|received|liable|substitute|substitutes|substituted|amend|amends|amended|insert|inserts|inserted|omit|omits|omitted|replace|replaces|replaced|repeal|repeals|repealed|extends|extended|comes|commence|commences|constitute|constitutes|deemed|imposed|forbids|bans|defines|define|defined|checks|check|checked|records|record|recorded|confirms|confirm|confirmed|verifies|verify|verified|escalates|escalate|escalated|contacts|contact|contacted|handles|handle|handled|explains|explain|explained|uses|use|used|determines|determine|determined|submits|submit|submitted|approves|approve|approved|rejects|reject|rejected|reviews|review|reviewed|implements|implement|implemented|governs|govern|governed|collects|collect|collected|promises|promise|promised|requests|request|requested|falls|fall|ensures|ensure|maintains|maintain|notifies|notify|reports|report|restricts|restrict|grants|grant|assigns|assign|states|state|describes|describe)\b/i;

export function assessClaimQuality(input: QualityCheckSubjectInput): ClaimQualityAssessment {
  const issues: string[] = [];
  const statement = input.claimStatement.trim();
  const quote = input.verbatimQuote.trim();
  const rawSubject = input.subject.trim();
  const rawPredicate = input.predicate.trim();

  const normalizedSubject = rawSubject.length > 0 ? rawSubject : "Unknown";
  const normalizedPredicate = rawPredicate.length > 0 ? rawPredicate : "Unknown";

  const wordCount = statement.split(/\s+/).filter(Boolean).length;

  // 1. Heading extracted as obligation / operational rule
  const headingMatch =
    input.matchedSection &&
    statement.toLowerCase() === input.matchedSection.heading.trim().toLowerCase();
  const isPureHeading =
    Boolean(headingMatch) ||
    HEADING_ONLY_PATTERN.test(statement) ||
    (statement === statement.toUpperCase() && wordCount <= 8 && !FINITE_VERB_HINT.test(statement));

  if (isPureHeading && input.category !== "informational_statement") {
    issues.push("HEADING_AS_OBLIGATION: Heading text extracted without an actionable rule.");
  }

  if (SYNTHETIC_DISCLAIMER_PATTERN.test(statement) || SYNTHETIC_DISCLAIMER_PATTERN.test(quote)) {
    issues.push(
      "SYNTHETIC_DISCLAIMER: Non-substantive testing disclaimer is not an organizational rule.",
    );
  }

  // 2. Generic document metadata mistaken for operational requirement or substantive rule
  const operationalCategories = new Set<ClaimCategory>([
    "requirement",
    "prohibition",
    "permission",
    "procedure",
    "policy",
    "deadline",
    "business_rule",
  ]);
  if (
    (BOILERPLATE_METADATA_PATTERN.test(statement) && operationalCategories.has(input.category)) ||
    DOCUMENT_METADATA_STATEMENT_PATTERN.test(statement)
  ) {
    issues.push(
      "METADATA_NOT_OPERATIONAL: Document header, Gazette citation, or document-level metadata is not an operational rule.",
    );
  }

  // 3. Incomplete sentence fragment
  const endsCleanly = /[.!?")\]']$/.test(statement);
  const lacksVerb = !FINITE_VERB_HINT.test(statement);
  if (
    ORPHAN_FRAGMENT_START.test(statement) ||
    wordCount < 5 ||
    (!endsCleanly && /[,;:-]$/.test(statement)) ||
    (lacksVerb && input.category !== "definition")
  ) {
    issues.push(
      "INCOMPLETE_FRAGMENT: Statement appears to be a truncated or dependent clause fragment missing full standalone sentence structure.",
    );
  }

  // 4. Missing or generic heading-derived subjects or vague actions
  const lowerSubj = normalizedSubject.toLowerCase();
  const matchesUppercaseSectionHeading =
    input.matchedSection !== undefined &&
    lowerSubj === input.matchedSection.heading.trim().toLowerCase() &&
    input.matchedSection.heading === input.matchedSection.heading.toUpperCase();

  const isDefinedNotificationTerm = input.category === "definition" && lowerSubj === "notification";
  if (
    (GENERIC_SUBJECTS.has(lowerSubj) && !isDefinedNotificationTerm) ||
    matchesUppercaseSectionHeading
  ) {
    issues.push(
      `MISSING_SUBJECT: Subject "${normalizedSubject}" is missing or derived from structural headings rather than the responsible actor/entity.`,
    );
  }

  const lowerPred = normalizedPredicate.toLowerCase();
  if (GENERIC_PREDICATES.has(lowerPred) && lacksVerb) {
    issues.push(
      `MISSING_ACTION: Predicate "${normalizedPredicate}" does not capture a concrete action or obligation.`,
    );
  }

  // 5. Incorrect claim classification
  if (DEFINITION_SIGNAL.test(statement) && input.category !== "definition") {
    issues.push(
      `INCORRECT_CLASSIFICATION: Text defines a term ("means"/"defined as") but was classified as "${input.category}" instead of "definition".`,
    );
  } else if (
    input.category === "definition" &&
    !DEFINITION_SIGNAL.test(statement) &&
    DEEMING_OR_FINALITY_SIGNAL.test(statement)
  ) {
    issues.push(
      'INCORRECT_CLASSIFICATION: Legal deeming or statutory finality clause classified as "definition" instead of "informational_statement" or "condition_exception".',
    );
  } else if (
    input.category === "definition" &&
    !DEFINITION_SIGNAL.test(statement) &&
    JURISDICTION_THRESHOLD_SIGNAL.test(statement)
  ) {
    issues.push(
      'INCORRECT_CLASSIFICATION: Monetary or pecuniary jurisdiction threshold rule classified as "definition" instead of "business_rule" or "requirement".',
    );
  } else if (
    input.category === "deadline" &&
    (COMMENCEMENT_CLAUSE_SIGNAL.test(statement) || TENURE_DURATION_SIGNAL.test(statement)) &&
    !/\b(?:within\s+\d+|no\s+later\s+than)\b/i.test(statement)
  ) {
    issues.push(
      'INCORRECT_CLASSIFICATION: Statutory commencement or office tenure clause classified as "deadline" instead of "informational_statement" or "requirement".',
    );
  } else if (
    input.category !== "amendment_change" &&
    shouldClassifyAsAmendmentChange({
      category: input.category,
      claimStatement: statement,
      amendmentDetails: input.amendmentDetails,
      matchedSection: input.matchedSection,
      precedingSourceContext: input.precedingSourceContext,
    })
  ) {
    issues.push(
      `INCORRECT_CLASSIFICATION: Text amends/substitutes an existing instrument provision but was classified as "${input.category}" instead of "amendment_change".`,
    );
  } else if (
    input.category === "prohibition" &&
    STATUTORY_EXCLUSION_SIGNAL.test(statement) &&
    !PROHIBITION_SIGNAL.test(statement)
  ) {
    issues.push(
      'INCORRECT_CLASSIFICATION: Statutory non-liability defence or exclusion classified as "prohibition" instead of "condition_exception".',
    );
  } else if (
    PROHIBITION_SIGNAL.test(statement) &&
    input.category !== "prohibition" &&
    input.category !== "penalty_consequence"
  ) {
    issues.push(
      `INCORRECT_CLASSIFICATION: Prohibitive statement ("shall not"/"no ... shall") classified as "${input.category}" instead of "prohibition".`,
    );
  } else if (
    PENALTY_SIGNAL.test(statement) &&
    !PENALTY_NON_LIABILITY_GUARD.test(statement) &&
    input.category !== "penalty_consequence"
  ) {
    issues.push(
      `INCORRECT_CLASSIFICATION: Penalty/sanction provision classified as "${input.category}" instead of "penalty_consequence".`,
    );
  } else if (CONDITION_EXCEPTION_LEAD.test(statement) && input.category !== "condition_exception") {
    issues.push(
      `INCORRECT_CLASSIFICATION: Proviso or exception clause classified as "${input.category}" instead of "condition_exception".`,
    );
  } else if (
    /\bmay\b/i.test(statement) &&
    !/\b(?:shall|must|may not|prohibited|penalty|punishable)\b/i.test(statement) &&
    input.category === "requirement"
  ) {
    issues.push(
      'INCORRECT_CLASSIFICATION: Permissive clause ("may") classified as a mandatory "requirement".',
    );
  }

  // 6. Compound claim combining multiple independent obligations
  if (MULTIPLE_OBLIGATIONS_PATTERN.test(statement)) {
    issues.push(
      "MULTIPLE_OBLIGATIONS: Claim combines multiple distinct obligations that should ideally be split into atomic claims.",
    );
  }

  // 7. Insufficient source context
  const quoteWords = quote.split(/\s+/).filter(Boolean).length;
  if (
    quoteWords < 5 ||
    (/^\([a-z0-9ivx]+\)/i.test(quote) && lacksVerb) ||
    (ORPHAN_FRAGMENT_START.test(quote) && quote.length < 60)
  ) {
    issues.push(
      "INSUFFICIENT_SOURCE_CONTEXT: Supporting quotation lacks sufficient surrounding clause context to verify semantic meaning independently.",
    );
  }

  // Determine explicit validation outcome without silently discarding potentially meaningful claims
  let validationStatus: ClaimValidationStatus = "accepted";
  const isNonSubstantiveJunk =
    isPureHeading &&
    (issues.some((i) => i.startsWith("HEADING_AS_OBLIGATION")) ||
      issues.some((i) => i.startsWith("METADATA_NOT_OPERATIONAL"))) &&
    wordCount <= 8;

  const isSyntheticDisclaimer = issues.some((i) => i.startsWith("SYNTHETIC_DISCLAIMER"));
  const isMetadataOnly =
    issues.some((i) => i.startsWith("METADATA_NOT_OPERATIONAL")) &&
    DOCUMENT_METADATA_STATEMENT_PATTERN.test(statement);

  if (isNonSubstantiveJunk || isSyntheticDisclaimer || isMetadataOnly || wordCount < 3) {
    validationStatus = "rejected";
  } else if (issues.length > 0) {
    validationStatus = "flagged";
  }

  return {
    validationStatus,
    validationIssues: issues,
    normalizedSubject,
    normalizedPredicate,
  };
}

const DISTINCT_LEGAL_ENTITY_MARKERS = [
  "district commission",
  "state commission",
  "national commission",
  "district council",
  "state council",
  "central council",
  "central government",
  "state government",
  "central authority",
  "supreme court",
  "high court",
  "marketplace e-commerce entity",
  "inventory e-commerce entity",
  "product manufacturer",
  "product seller",
  "product service provider",
  "adulterant",
  "adulterated",
  "spurious goods",
];

function extractMarkerSet(text: string): Set<string> {
  const lower = text.toLowerCase();
  const out = new Set<string>();
  for (const marker of DISTINCT_LEGAL_ENTITY_MARKERS) {
    if (lower.includes(marker)) {
      out.add(marker);
    }
  }
  const numMatches = lower.match(
    /\b(?:section\s+\d+|one crore|ten crore|fifty lakh|twenty lakh|five lakh|three lakh|forty-five days|thirty days|twenty-one days|twenty days|seven days|forty-eight hours|one month|six months|one year|two years|three years|five years|seven years)\b/g,
  );
  if (numMatches) {
    for (const m of numMatches) {
      out.add(m.replace(/\s+/g, " "));
    }
  }
  return out;
}

function markerSetsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

/**
 * Checks whether a candidate claim is a near-duplicate of previously accepted/flagged claims
 * even when wording or punctuation slightly differs, while keeping distinct statutory entities
 * (e.g. District vs State vs National Commission, adulterants vs spurious goods) separate.
 */
export function findNearDuplicateIssue(
  candidateStatement: string,
  priorStatements: string[],
): string | null {
  const tokenize = (text: string): Set<string> =>
    new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3),
    );

  const candTokens = tokenize(candidateStatement);
  if (candTokens.size < 4) return null;
  const candMarkers = extractMarkerSet(candidateStatement);

  for (const prev of priorStatements) {
    const prevMarkers = extractMarkerSet(prev);
    if (
      (candMarkers.size > 0 || prevMarkers.size > 0) &&
      !markerSetsEqual(candMarkers, prevMarkers)
    ) {
      continue;
    }

    const prevTokens = tokenize(prev);
    if (prevTokens.size < 4) continue;

    let intersection = 0;
    for (const tok of candTokens) {
      if (prevTokens.has(tok)) intersection++;
    }
    const union = candTokens.size + prevTokens.size - intersection;
    const jaccard = union === 0 ? 0 : intersection / union;
    if (jaccard >= 0.8) {
      return `DUPLICATE_CLAIM: Near-duplicate of an already extracted claim (${String(Math.round(jaccard * 100))}% token overlap).`;
    }
  }

  return null;
}
