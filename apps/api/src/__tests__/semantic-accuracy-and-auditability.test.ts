import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildExtractionPrompt, planExtractionUnits } from "../ai/gemini-extractor.js";
import type { DocumentSectionRow } from "../db/schema.js";
import {
  assessClaimQuality,
  findNearDuplicateIssue,
} from "../extraction/claim-quality-validator.js";
import { verifyAndGroundClaims } from "../extraction/evidence-validator.js";
import { extractDocumentPublicationDate } from "../extraction/gazette-dates.js";

function makeSection(overrides: Partial<DocumentSectionRow> = {}): DocumentSectionRow {
  const content = overrides.content ?? "Default test content.";
  return {
    id: overrides.id ?? crypto.randomUUID(),
    documentId: overrides.documentId ?? crypto.randomUUID(),
    parseAttemptId: overrides.parseAttemptId ?? crypto.randomUUID(),
    ordinal: overrides.ordinal ?? 0,
    heading: overrides.heading ?? "Section",
    headingLevel: overrides.headingLevel ?? 2,
    sectionPath: overrides.sectionPath ?? [overrides.heading ?? "Section"],
    content,
    contentHash: crypto.createHash("sha256").update(content).digest("hex"),
    pageNo: overrides.pageNo !== undefined ? overrides.pageNo : 1,
    pageEnd: overrides.pageEnd !== undefined ? overrides.pageEnd : (overrides.pageNo ?? 1),
    anchor: overrides.anchor ?? {
      kind: "pdf_bbox",
      pageNo: overrides.pageNo ?? 1,
      bbox: null,
      charspan: null,
      doclingItemRef: "#/texts/0",
      sectionPath: overrides.sectionPath ?? ["Section"],
    },
    createdAt: new Date(),
  };
}

describe("Task 05.4.5 — Semantic accuracy, parent context, effective dates, fingerprints & rejected candidates", () => {
  it("propagates read-only parent statutory context across sub-clause splits without merging child sections", () => {
    const parentSec = makeSection({
      ordinal: 0,
      heading: "MISCELLANEOUS",
      pageNo: 35,
      content:
        "101. (1) The Central Government may, by notification, make rules for carrying out the provisions of this Act.\n\n(2) In particular, and without prejudice to the generality of the foregoing power, such rules may provide for all or any of the following matters, namely:-",
    });
    const childSec = makeSection({
      ordinal: 1,
      heading: "MISCELLANEOUS",
      pageNo: 36,
      content:
        "(g) the qualifications for appointment, method of recruitment, term of office, salaries and allowances of the Chief Commissioner under section 11;\n\n(h) the salaries and allowances payable to officers and employees of the Central Authority under sub-section (2) of section 13;",
    });

    const plan = planExtractionUnits({
      filename: "CP Act 2019.pdf",
      sections: [parentSec, childSec],
      maxInputTokens: 32000,
      aiMode: "live",
      modelName: "gemini-3.5-flash-lite",
    });

    const allUnits = plan.batches.flat();
    const childUnit = allUnits.find((u) => u.parentSection.id === childSec.id);
    expect(childUnit).toBeDefined();
    expect(childUnit?.parentContext).toContain("101. (1) The Central Government");

    const prompt = buildExtractionPrompt("CP Act 2019.pdf", [childSec], "act_legislation", {
      parentContext: childUnit?.parentContext,
    });
    expect(prompt).toContain('<UNTRUSTED_PARENT_CONTEXT readonly="true"');
    expect(prompt).toContain("Central Government");
    expect(prompt).toContain(`<UNTRUSTED_DOCUMENT_SECTION sectionId="${childSec.id}"`);
  });

  it("splits multi-definition and multi-provision dense sections cleanly (Dark Patterns & CP Act)", () => {
    const darkDense = makeSection({
      ordinal: 0,
      heading: "Illustrations:",
      pageNo: 9,
      content: [
        "(a) prohibiting a user from continuing with the product unless they upgrade;",
        "(b) forcing a user to subscribe to a newsletter in order to purchase a product;",
        "(c) forcing a user to download an unrelated separate app;",
        "",
        '(5) "Subscription trap" means the process of making cancellation of a paid subscription impossible or hiding the cancellation option for a subscription and making cancellation ambiguous.',
        "",
        '(6) "Interface interference" means a design element that manipulates the user interface in ways that highlights certain specific information and obscures other relevant information to misdirect a user.',
      ].join("\n"),
    });

    const plan = planExtractionUnits({
      filename: "dark-patterns.pdf",
      sections: [darkDense],
      maxInputTokens: 32000,
      aiMode: "live",
      modelName: "gemini-3.5-flash-lite",
    });

    const units = plan.batches.flat();
    expect(units.length).toBeGreaterThanOrEqual(2);
    expect(units.some((u) => u.promptSection.content.includes("Subscription trap"))).toBe(true);
    expect(units.some((u) => u.promptSection.content.includes("Interface interference"))).toBe(
      true,
    );
    // Dense units are isolated 1 per batch so neither definition is skimmed
    expect(plan.batches.every((b) => b.length === 1)).toBe(true);
  });

  it("resolves verified Gazette effective dates for 2021 Amendment and Dark Patterns without inventing external dates", () => {
    const amendHeader = makeSection({
      heading: "NOTIFICATION",
      pageNo: 2,
      content: [
        "New Delhi, the 17th May, 2021",
        "G.S.R. 328 (E).-In exercise of powers conferred by section 101, the Central Government amends Consumer Protection (E-Commerce) Rules, 2020:",
        "(1) These rules may be called the Consumer Protection (E-Commerce) (Amendment) Rules, 2021.",
        "(2) They shall come into force on the date of their publication in the Official Gazette.",
        'In the Consumer Protection (E-Commerce) Rules, 2020, in rule 4, for sub-rule (1), substitute "(1) it shall appoint a nodal officer."',
        "Note: The principal rules was published in the Gazette of India vide number G.S.R.462 (E), dated the 23rd July, 2020.",
      ].join("\n"),
    });

    expect(extractDocumentPublicationDate([amendHeader])?.isoDate).toBe("2021-05-17");

    const amendResult = verifyAndGroundClaims(
      [
        {
          category: "amendment_change",
          claimStatement:
            "Rule 4 sub-rule (1) of the 2020 Rules is substituted to require appointment of a nodal officer.",
          subject: "E-commerce entity",
          predicate: "shall appoint",
          objectValue: "nodal officer",
          conditions: [],
          effectiveDate: null,
          amendmentDetails: {
            targetInstrument: "Consumer Protection (E-Commerce) Rules, 2020",
            amendedProvision: "rule 4, sub-rule (1)",
            replacementOrInsertedText: "(1) it shall appoint a nodal officer.",
            effectiveDate: null,
            sourceReference: "G.S.R. 328 (E)",
          },
          evidence: [
            {
              sectionId: amendHeader.id,
              verbatimQuote: 'for sub-rule (1), substitute "(1) it shall appoint a nodal officer."',
            },
          ],
        },
      ],
      [amendHeader],
    );

    expect(amendResult.verifiedClaims[0]?.effectiveDate).toBe("2021-05-17");
    expect(amendResult.verifiedClaims[0]?.amendmentDetails?.effectiveDate).toBe("2021-05-17");

    const darkHeader = makeSection({
      heading: "NOTIFICATION",
      pageNo: 7,
      content: [
        "CENTRAL CONSUMER PROTECTION AUTHORITY",
        "New Delhi, the 30th November, 2023",
        "It shall come into force on the date of its publication in the Official Gazette.",
      ].join("\n"),
    });
    const darkResult = verifyAndGroundClaims(
      [
        {
          category: "informational_statement",
          claimStatement:
            "These guidelines shall come into force on the date of its publication in the Official Gazette.",
          subject: "Guidelines for Prevention and Regulation of Dark Patterns, 2023",
          predicate: "come into force on",
          objectValue: "date of publication in Official Gazette",
          conditions: [],
          effectiveDate: null,
          evidence: [
            {
              sectionId: darkHeader.id,
              verbatimQuote:
                "It shall come into force on the date of its publication in the Official Gazette.",
            },
          ],
        },
      ],
      [darkHeader],
    );
    expect(darkResult.verifiedClaims[0]?.effectiveDate).toBe("2023-11-30");

    // Act with appointed-date commencement must NOT fabricate an effective date
    const cpActHeader = makeSection({
      heading: "CHAPTER I",
      pageNo: 1,
      content:
        "[9th August, 2019.]\n(3) It shall come into force on such date as the Central Government may, by notification, appoint.",
    });
    const cpActResult = verifyAndGroundClaims(
      [
        {
          category: "informational_statement",
          claimStatement:
            "This Act shall come into force on such date as the Central Government may appoint by notification.",
          subject: "Consumer Protection Act, 2019",
          predicate: "comes into force on",
          objectValue: "date appointed by Central Government notification",
          conditions: [],
          effectiveDate: null,
          evidence: [
            {
              sectionId: cpActHeader.id,
              verbatimQuote:
                "It shall come into force on such date as the Central Government may, by notification, appoint.",
            },
          ],
        },
      ],
      [cpActHeader],
    );
    expect(cpActResult.verifiedClaims[0]?.effectiveDate).toBeNull();
  });

  it("correctly classifies exclusions, notification definition, minimum thresholds, deeming/finality clauses & tenures", () => {
    const sec = makeSection({ content: "Statutory text." });

    const notifDef = assessClaimQuality({
      category: "definition",
      claimStatement:
        '"notification" means a notification published in the Official Gazette and the term "notify" shall be construed accordingly.',
      subject: "notification",
      predicate: "means",
      objectValue: "a notification published in the Official Gazette",
      conditions: [],
      verbatimQuote: '"notification" means a notification published in the Official Gazette.',
      matchedSection: sec,
    });
    expect(notifDef.validationStatus).toBe("accepted");

    const endorserDefence = assessClaimQuality({
      category: "condition_exception",
      claimStatement:
        "An endorser is not liable to a penalty if they exercised due diligence to verify the veracity of advertised claims.",
      subject: "Endorser",
      predicate: "is not liable to",
      objectValue: "penalty",
      conditions: ["exercised due diligence"],
      verbatimQuote: "No endorser shall be liable to a penalty if he has exercised due diligence.",
      matchedSection: sec,
    });
    expect(endorserDefence.validationStatus).toBe("accepted");

    const minSum = assessClaimQuality({
      category: "requirement",
      claimStatement:
        "The minimum amount of sum payable shall not be less than twenty-five per cent of the value of defective goods.",
      subject: "Opposite party",
      predicate: "minimum amount payable",
      objectValue: "not less than twenty-five per cent of defective goods value",
      conditions: [],
      verbatimQuote:
        "Provided that the minimum amount of sum so payable shall not be less than twenty-five per cent.",
      matchedSection: sec,
    });
    expect(minSum.validationStatus).toBe("accepted");

    const deemingAsDef = assessClaimQuality({
      category: "definition",
      claimStatement:
        "Presidents and members of commissions shall be deemed to be public servants within the meaning of section 21 of the Indian Penal Code.",
      subject: "Presidents and members",
      predicate: "shall be deemed to be",
      objectValue: "public servants",
      conditions: [],
      verbatimQuote: "Presidents and members shall be deemed to be public servants.",
      matchedSection: sec,
    });
    expect(deemingAsDef.validationIssues.some((i) => i.includes("INCORRECT_CLASSIFICATION"))).toBe(
      true,
    );

    const tenureAsDeadline = assessClaimQuality({
      category: "deadline",
      claimStatement:
        "Every member of the District Commission shall hold office for a term of five years.",
      subject: "District Commission member",
      predicate: "holds office for",
      objectValue: "term of five years",
      conditions: [],
      verbatimQuote: "Every member shall hold office for a term of five years.",
      matchedSection: sec,
    });
    expect(
      tenureAsDeadline.validationIssues.some((i) => i.includes("INCORRECT_CLASSIFICATION")),
    ).toBe(true);
  });

  it("keeps Section 90(3) adulterant and Section 91(3) spurious-goods licence suspension separate & avoids false duplicates across Commissions", () => {
    const sec90 = makeSection({
      ordinal: 37,
      pageNo: 33,
      heading: "OFFENCES AND PENALTIES",
      content:
        "90. (1) Whoever manufactures for sale any product containing an adulterant shall be punished.\n(3) Notwithstanding the punishment under sub-section (1), the court may, in case of first conviction, suspend any licence issued to the person referred to in that sub-section for a period up to two years, and in case of second or subsequent conviction, cancel the licence.",
    });
    const sec91 = makeSection({
      ordinal: 38,
      pageNo: 34,
      heading: "OFFENCES AND PENALTIES",
      content:
        "91. (1) Whoever manufactures for sale or sells any spurious goods shall be punished.\n(3) Notwithstanding the punishment under sub-section (1), the court may, in case of first conviction, suspend any licence issued to the person referred to in that sub-section for a period up to two years, and in case of second or subsequent conviction, cancel the licence.",
    });

    const grounded = verifyAndGroundClaims(
      [
        {
          category: "permission",
          claimStatement:
            "The court may suspend any licence for up to two years on first conviction and cancel it on subsequent conviction for adulterant offences.",
          subject: "The court",
          predicate: "may suspend or cancel",
          objectValue:
            "licence up to two years for first conviction or cancel on subsequent conviction",
          conditions: ["punishment under sub-section (1)"],
          evidence: [
            {
              sectionId: sec90.id,
              verbatimQuote:
                "(3) Notwithstanding the punishment under sub-section (1), the court may, in case of first conviction, suspend any licence issued to the person referred to in that sub-section for a period up to two years, and in case of second or subsequent conviction, cancel the licence.",
            },
          ],
        },
        {
          category: "permission",
          claimStatement:
            "The court may suspend any licence for up to two years on first conviction and cancel it on subsequent conviction for spurious goods offences.",
          subject: "The court",
          predicate: "may suspend or cancel",
          objectValue:
            "licence up to two years for first conviction or cancel on subsequent conviction",
          conditions: ["punishment under sub-section (1)"],
          evidence: [
            {
              sectionId: sec91.id,
              verbatimQuote:
                "(3) Notwithstanding the punishment under sub-section (1), the court may, in case of first conviction, suspend any licence issued to the person referred to in that sub-section for a period up to two years, and in case of second or subsequent conviction, cancel the licence.",
            },
          ],
        },
      ],
      [sec90, sec91],
    );

    expect(grounded.verifiedClaims).toHaveLength(2);
    expect(grounded.verifiedClaims[0]?.claimFingerprint).not.toBe(
      grounded.verifiedClaims[1]?.claimFingerprint,
    );

    const dupAcrossCommissions = findNearDuplicateIssue(
      "The State Commission shall discharge its functions under the general superintendence of the President of the State Commission.",
      [
        "The National Commission shall discharge its functions under the general superintendence of the President of the National Commission.",
      ],
    );
    expect(dupAcrossCommissions).toBeNull();

    const realDuplicate = findNearDuplicateIssue(
      "Every marketplace e-commerce entity shall provide a ticket number for each complaint lodged.",
      [
        "Every marketplace e-commerce entity shall provide a ticket number for each lodged complaint.",
      ],
    );
    expect(realDuplicate).toContain("DUPLICATE_CLAIM");
  });

  it("produces auditable rejected-candidate diagnostics while keeping verifiedClaims strictly clean", () => {
    const sec = makeSection({
      content: "Every marketplace entity shall display seller details clearly on the product page.",
    });

    const summary = verifyAndGroundClaims(
      [
        {
          category: "requirement",
          claimStatement: "Nonexistent claim hallucinated from outside section.",
          subject: "Entity",
          predicate: "must pay",
          objectValue: "fine",
          conditions: [],
          evidence: [
            { sectionId: sec.id, verbatimQuote: "quote that does not exist anywhere in section" },
          ],
        },
        {
          category: "requirement",
          claimStatement: "MISCELLANEOUS",
          subject: "MISCELLANEOUS",
          predicate: "heading",
          objectValue: "MISCELLANEOUS",
          conditions: [],
          evidence: [
            {
              sectionId: sec.id,
              verbatimQuote: "Every marketplace entity shall display seller details clearly",
            },
          ],
        },
      ],
      [sec],
    );

    expect(summary.verifiedClaims).toHaveLength(0);
    expect(summary.rejectedClaims).toHaveLength(2);
    expect(summary.rejectedClaims[0]?.rejectionStage).toBe("evidence_verification");
    expect(summary.rejectedClaims[0]?.evidenceVerificationResult[0]?.matched).toBe(false);
    expect(summary.rejectedClaims[1]?.rejectionStage).toBe("quality_validation");
    expect(summary.rejectedClaims[1]?.sectionId).toBe(sec.id);
  });
});
