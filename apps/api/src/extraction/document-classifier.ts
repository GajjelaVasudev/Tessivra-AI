import type {
  ClassificationEvidenceSnapshot,
  DocumentCategory,
  DocumentSectionRow,
} from "../db/schema.js";

export const DOCUMENT_CATEGORY_LABELS: Record<DocumentCategory, string> = {
  act_legislation: "Act / Legislation",
  rules_regulations: "Rules / Regulations",
  amendment: "Amendment",
  guidelines: "Guidelines",
  internal_policy: "Internal Policy",
  sop_procedure: "SOP / Procedure",
  faq: "FAQ",
  contract_agreement: "Contract / Agreement",
  training_material: "Training Material",
  report: "Report",
  other_unknown: "Other / Unknown",
};

export function formatDocumentCategoryLabel(category: string | null): string {
  if (!category) return "Unclassified";
  if (category in DOCUMENT_CATEGORY_LABELS) {
    return DOCUMENT_CATEGORY_LABELS[category as DocumentCategory];
  }
  return category;
}

export interface DocumentClassificationResult {
  documentCategory: DocumentCategory;
  displayLabel: string;
  confidence: number;
  reasoning: string;
  evidence: ClassificationEvidenceSnapshot[];
}

interface SignalScore {
  category: DocumentCategory;
  score: number;
  reasons: string[];
  evidence: ClassificationEvidenceSnapshot[];
}

function findMatchingExcerpt(
  sections: DocumentSectionRow[],
  pattern: RegExp,
): ClassificationEvidenceSnapshot | null {
  for (const section of sections) {
    const match = pattern.exec(section.content);
    if (match) {
      // Expand to surrounding sentence/line safely within section.content
      const idx = match.index;
      let start = section.content.lastIndexOf("\n", idx);
      start = start === -1 ? 0 : start + 1;
      let end = section.content.indexOf("\n", idx + match[0].length);
      if (end === -1) end = section.content.length;
      const snippet = section.content.slice(start, end).trim().slice(0, 260);
      if (snippet.length >= 4 && section.content.includes(snippet)) {
        return {
          sectionId: section.id,
          verbatimQuote: snippet,
          pageNo: section.pageNo,
        };
      }
      if (match[0].trim().length >= 4) {
        return {
          sectionId: section.id,
          verbatimQuote: match[0].trim(),
          pageNo: section.pageNo,
        };
      }
    }
  }
  return null;
}

function scoreRule(
  scores: Map<DocumentCategory, SignalScore>,
  category: DocumentCategory,
  weight: number,
  reason: string,
  evidence: ClassificationEvidenceSnapshot | null,
): void {
  const entry = scores.get(category);
  if (!entry) return;
  entry.score += weight;
  entry.reasons.push(reason);
  if (
    evidence &&
    !entry.evidence.some(
      (e) => e.sectionId === evidence.sectionId && e.verbatimQuote === evidence.verbatimQuote,
    )
  ) {
    entry.evidence.push(evidence);
  }
}

/**
 * Classifies a parsed document into one of 11 structured organizational/legal categories
 * without assuming every document is an internal company policy.
 * Always anchors evidence to verbatim slices from parsed sections.
 */
export function classifyDocumentDeterministic(input: {
  filename: string;
  sections: DocumentSectionRow[];
  modeLabel?: "mock" | "deterministic";
}): DocumentClassificationResult {
  const lowerName = input.filename.toLowerCase();
  const headingsText = input.sections.map((s) => s.heading).join("\n");
  const fullText = input.sections.map((s) => s.content).join("\n\n");
  const combined = `${headingsText}\n${fullText}`;

  const scores = new Map<DocumentCategory, SignalScore>();
  for (const cat of Object.keys(DOCUMENT_CATEGORY_LABELS) as DocumentCategory[]) {
    scores.set(cat, { category: cat, score: 0, reasons: [], evidence: [] });
  }

  // 1. Amendment signals (checked strongly so amending rules aren't collapsed into base rules)
  if (/\bamendment\b|\bamending\b/i.test(lowerName)) {
    scoreRule(
      scores,
      "amendment",
      45,
      "filename references an amendment instrument",
      findMatchingExcerpt(input.sections, /\bAmendment\b/i),
    );
  }
  const amendContentMatch =
    /\bhereby makes the following rules further to amend\b|\bshall be substituted\b|\bin rule \d+,\s*for sub-rule\b|\bfollowing sub-rule shall be substituted\b|\bamendment rules\b/i;
  if (amendContentMatch.test(combined)) {
    scoreRule(
      scores,
      "amendment",
      60,
      "section text contains explicit statutory/rule substitution or amendment clauses",
      findMatchingExcerpt(input.sections, amendContentMatch),
    );
  }

  // 2. Act / Legislation
  if (/\bact\b/i.test(lowerName) && !/\bcontract\b/i.test(lowerName)) {
    scoreRule(
      scores,
      "act_legislation",
      40,
      "filename indicates statutory Act / Legislation",
      findMatchingExcerpt(input.sections, /\bAct,\s*\d{4}\b/i),
    );
  }
  const actMatch =
    /\bBE it enacted by Parliament\b|\bAn Act to provide for\b|\bCHAPTER\s+[IVX]+\b|\bshort title,\s*extent,\s*commencement\b|\bCentral Consumer Protection Authority\b|\bDistrict Commission\b/i;
  if (actMatch.test(combined)) {
    scoreRule(
      scores,
      "act_legislation",
      55,
      "text contains enacting statutory structure, chapters, or legislative definitions",
      findMatchingExcerpt(input.sections, actMatch),
    );
  }

  // 3. Rules / Regulations
  if (
    (/\brules\b|\bregulations\b/i.test(lowerName) ||
      /\be[\s_-]*commerce rules\b/i.test(lowerName)) &&
    !/\bamendment\b/i.test(lowerName)
  ) {
    scoreRule(
      scores,
      "rules_regulations",
      42,
      "filename indicates subordinate rules or regulations",
      findMatchingExcerpt(input.sections, /\bRules,\s*\d{4}\b|\bRegulations,\s*\d{4}\b/i),
    );
  }
  const rulesMatch =
    /\bIn exercise of the powers conferred by\b|\be-commerce entity shall\b|\bmarketplace e-commerce entity\b|\binventory e-commerce entity\b|\bDuties of e-commerce entities\b/i;
  if (rulesMatch.test(combined)) {
    scoreRule(
      scores,
      "rules_regulations",
      52,
      "text invokes statutory rule-making powers or numbered regulatory rules",
      findMatchingExcerpt(input.sections, rulesMatch),
    );
  }

  // 4. Guidelines
  if (/\bguideline/i.test(lowerName)) {
    scoreRule(
      scores,
      "guidelines",
      45,
      "filename identifies regulatory or advisory guidelines",
      findMatchingExcerpt(input.sections, /\bGuidelines\b/i),
    );
  }
  const guidelinesMatch =
    /\bDark Patterns\b|\bprovide guidance only\b|\bmerely guidelines\b|\brecommendatory\b|\bGuidelines for Prevention and Regulation\b|\bbasket sneaking\b|\bfalse urgency\b|\bconfirm shaming\b/i;
  if (guidelinesMatch.test(combined)) {
    scoreRule(
      scores,
      "guidelines",
      55,
      "text contains guidance framing or illustrative regulatory guidelines",
      findMatchingExcerpt(input.sections, guidelinesMatch),
    );
  }

  // 5. SOP / Procedure
  if (/\bsop\b|\bprocedure\b|\bplaybook\b|\brunbook\b/i.test(lowerName)) {
    scoreRule(
      scores,
      "sop_procedure",
      45,
      "filename indicates an SOP or operational procedure",
      findMatchingExcerpt(input.sections, /\bSOP\b|\bprocedure\b|\bstep\s+\d+\b/i),
    );
  }
  const sopMatch =
    /\bStandard Operating Procedure\b|\bAgents must\b|\bCustomer Support agents\b|\bStep\s*[1-9]\b|\bescalation workflow\b|\bbefore approving\b/i;
  if (sopMatch.test(combined)) {
    scoreRule(
      scores,
      "sop_procedure",
      48,
      "text describes operational agent workflow steps or SOP verification instructions",
      findMatchingExcerpt(input.sections, sopMatch),
    );
  }

  // 6. FAQ
  if (/\bfaq\b|frequently\s+asked/i.test(lowerName)) {
    scoreRule(
      scores,
      "faq",
      50,
      "filename indicates a Frequently Asked Questions (FAQ) document",
      findMatchingExcerpt(input.sections, /\?/i),
    );
  }
  const faqMatch =
    /\bFrequently Asked Questions\b|^(?:Q:|Question:|How do I\b|How long\b|Can I\b)/im;
  if (faqMatch.test(combined)) {
    scoreRule(
      scores,
      "faq",
      46,
      "text uses customer Q&A structure",
      findMatchingExcerpt(input.sections, faqMatch),
    );
  }

  // 7. Contract / Agreement
  if (/\bcontract\b|\bagreement\b|\bmsa\b|\bsla\b|\bnda\b|\bterms of service\b/i.test(lowerName)) {
    scoreRule(
      scores,
      "contract_agreement",
      48,
      "filename indicates a legal contract or service agreement",
      findMatchingExcerpt(input.sections, /\bAgreement\b|\bContract\b|\bParty\b|\bParties\b/i),
    );
  }
  const contractMatch =
    /\bhereinafter referred to as\b|\bIN WITNESS WHEREOF\b|\bindemnify and hold harmless\b|\bgoverning law\b|\beffective date of this Agreement\b/i;
  if (contractMatch.test(combined)) {
    scoreRule(
      scores,
      "contract_agreement",
      55,
      "text uses bilateral contractual execution clauses",
      findMatchingExcerpt(input.sections, contractMatch),
    );
  }

  // 8. Training Material
  if (/\btraining\b|\bonboarding\b|\bhandbook\b|\bcurriculum\b|\bmodule\b/i.test(lowerName)) {
    scoreRule(
      scores,
      "training_material",
      48,
      "filename indicates employee training or onboarding material",
      findMatchingExcerpt(input.sections, /\bTraining\b|\bOnboarding\b|\breps learn\b/i),
    );
  }
  const trainingMatch =
    /\bTraining team\b|\bonboarding manual\b|\blearning objective\b|\bnew hires\b|\breps learn\b|\bmodule\s+\d+\b/i;
  if (trainingMatch.test(combined)) {
    scoreRule(
      scores,
      "training_material",
      50,
      "text focuses on onboarding, staff instruction, or training modules",
      findMatchingExcerpt(input.sections, trainingMatch),
    );
  }

  // 9. Report
  if (/\breport\b|\baudit\b|\bsummary\b|\banalysis\b/i.test(lowerName)) {
    scoreRule(
      scores,
      "report",
      42,
      "filename indicates an audit, summary, or analytical report",
      findMatchingExcerpt(input.sections, /\bExecutive Summary\b|\bFindings\b|\bReport\b/i),
    );
  }
  const reportMatch =
    /\bExecutive Summary\b|\bAudit Findings\b|\bQuarter(?:ly)?\s+Report\b|\bMethodology\b/i;
  if (reportMatch.test(combined)) {
    scoreRule(
      scores,
      "report",
      48,
      "text follows analytical/executive report structure",
      findMatchingExcerpt(input.sections, reportMatch),
    );
  }

  // 10. Internal Policy
  if (/\bpolicy\b|\bcompliance\b/i.test(lowerName)) {
    scoreRule(
      scores,
      "internal_policy",
      40,
      "filename identifies an internal organizational policy",
      findMatchingExcerpt(input.sections, /\bPolicy\b|\brefunds?\b|\bemployees?\b/i),
    );
  }
  const internalPolicyMatch =
    /\bCustomers can request refunds\b|\bEmployees must\b|\bCompany Policy\b|\binternal policy\b|\bEligibility\b|\brestocking fee\b/i;
  if (internalPolicyMatch.test(combined)) {
    scoreRule(
      scores,
      "internal_policy",
      42,
      "text defines internal company customer/employee rules",
      findMatchingExcerpt(input.sections, internalPolicyMatch),
    );
  }

  const ranked = [...scores.values()].sort((a, b) => b.score - a.score);
  const top = ranked[0];

  const prefix =
    input.modeLabel === "mock"
      ? "Mock deterministic classification: "
      : "Deterministic pre-classification: ";

  if (!top || top.score < 25) {
    const firstSection = input.sections[0];
    const fallbackQuote = firstSection ? firstSection.content.slice(0, 180).trim() : "";
    return {
      documentCategory: "other_unknown",
      displayLabel: DOCUMENT_CATEGORY_LABELS.other_unknown,
      confidence: 0.35,
      reasoning: `${prefix}No strong statutory, regulatory, SOP, FAQ, contractual, training, report, or internal policy markers were found; classified as Other / Unknown.`,
      evidence:
        firstSection && fallbackQuote.length >= 4
          ? [
              {
                sectionId: firstSection.id,
                verbatimQuote: fallbackQuote,
                pageNo: firstSection.pageNo,
              },
            ]
          : [],
    };
  }

  const secondScore = ranked[1]?.score ?? 0;
  const margin = top.score - secondScore;
  const rawConf = Math.min(0.97, 0.55 + top.score / 180 + Math.min(0.15, margin / 100));
  const confidence = Math.round(rawConf * 100) / 100;

  return {
    documentCategory: top.category,
    displayLabel: DOCUMENT_CATEGORY_LABELS[top.category],
    confidence,
    reasoning: `${prefix}${top.reasons.join("; ")}.`,
    evidence: top.evidence.slice(0, 3),
  };
}
