import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  FailedExtractionWithUsageError,
  GeminiExtractionResponseSchema,
  GeminiKnowledgeExtractor,
  planExtractionUnits,
} from "../ai/gemini-extractor.js";
import type { DocumentSectionRow } from "../db/schema.js";
import { shouldClassifyAsAmendmentChange } from "../extraction/claim-quality-validator.js";
import { verifyAndGroundClaims } from "../extraction/evidence-validator.js";
import { summarizeSectionCoverageCounts } from "../jobs/extract-worker.js";
import { computeSectionCoverageBreakdown } from "../services/extraction-service.js";

function makeSection(overrides: Partial<DocumentSectionRow> = {}): DocumentSectionRow {
  const content = overrides.content ?? "Default statutory test content.";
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

describe("Task 05.4.6 — Closure of oversized outputs, Drip Pricing, amendment classification & coverage accounting", () => {
  it("Issue A: splits qualifier-bearing CP Act definitions cleanly and preserves >600 char statutory objectValue without silent truncation", () => {
    const chapterISection = makeSection({
      heading: "CHAPTER I",
      pageNo: 7,
      content: [
        '(38) "product service provider", in relation to a product, means a person who provides any service in respect of such product;',
        "",
        '(42) "service" means service of any description which is made available to potential users and includes, but not limited to, the provision of facilities in connection with banking, financing, insurance, transport, processing, supply of electrical or other energy, telecom, boarding or lodging or both, housing construction, entertainment, amusement or the purveying of news or other information, but does not include the rendering of any service free of charge or under a contract of personal service;',
        "",
        '(45) "trader", in relation to any goods, means a person who sells or distributes any goods for sale and includes the manufacturer thereof, and where such goods are sold or distributed in package form, includes the packer thereof;',
      ].join("\n"),
    });

    const plan = planExtractionUnits({
      filename: "CP Act 2019.pdf",
      sections: [chapterISection],
      maxInputTokens: 32000,
      aiMode: "live",
      modelName: "gemini-3.5-flash-lite",
    });

    const units = plan.batches.flat();
    expect(units.length).toBeGreaterThanOrEqual(3);
    expect(units.some((u) => u.promptSection.content.includes('"product service provider"'))).toBe(
      true,
    );
    expect(units.some((u) => u.promptSection.content.includes('"trader"'))).toBe(true);

    const longLegalObjectValue =
      "service of any description which is made available to potential users and includes, but not limited to, the provision of facilities in connection with banking, financing, insurance, transport, processing, supply of electrical or other energy, telecom, boarding or lodging or both, housing construction, entertainment, amusement or the purveying of news or other information, plus allied financial, custodial, maintenance and incidental commercial facilities excluding services rendered free of charge or under a contract of personal service where selection, possession, maintenance and operation remain controlled by another party";
    expect(longLegalObjectValue.length).toBeGreaterThan(600);

    const parsed = GeminiExtractionResponseSchema.safeParse({
      claims: [
        {
          category: "definition",
          claimStatement:
            '"service" means service of any description made available to potential users and excludes free services or personal service contracts.',
          subject: "service",
          predicate: "means",
          objectValue: longLegalObjectValue,
          conditions: [
            "does not include rendering of any service free of charge or under a contract of personal service",
          ],
          evidence: [
            {
              sectionId: chapterISection.id,
              verbatimQuote:
                '(42) "service" means service of any description which is made available to potential users',
            },
          ],
        },
      ],
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.claims[0]?.objectValue).toBe(longLegalObjectValue);
    }
  });

  it("Issue A: fails schema-violating oversized outputs without partial claims and records useful diagnostics", async () => {
    const oversizedSection = makeSection({
      heading: "CHAPTER I",
      pageNo: 7,
      content: [
        '(38) "product service provider" means a person who provides any service in respect of such product.',
        "",
        '(42) "service" means service of any description which is made available to potential users and includes banking, financing, insurance, transport, processing, telecom, housing construction, entertainment, and information services.',
      ].join("\n"),
    });
    const validSection = makeSection({
      ordinal: 1,
      heading: "CHAPTER II",
      pageNo: 8,
      content: "The Central Government shall establish the Central Consumer Protection Council.",
    });

    let callIndex = 0;
    const extractor = new GeminiKnowledgeExtractor({
      mode: "live",
      apiKey: "fake-test-key-for-unit",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 10000,
      maxInputTokens: 32000,
      maxOutputTokens: 8192,
      batchRetryDelayMs: 0,
      sdkClientFactory: () => ({
        models: {
          generateContent: () => {
            callIndex += 1;
            if (callIndex === 1) {
              // Exceeds 2500-char hard schema ceiling on batch 0
              return Promise.resolve({
                text: JSON.stringify({
                  claims: [
                    {
                      category: "definition",
                      claimStatement: "Service definition",
                      subject: "service",
                      predicate: "means",
                      objectValue: "x".repeat(2605),
                      conditions: [],
                      evidence: [
                        {
                          sectionId: oversizedSection.id,
                          verbatimQuote:
                            '(42) "service" means service of any description which is made available to potential users',
                        },
                      ],
                    },
                  ],
                }),
                usageMetadata: {
                  promptTokenCount: 100,
                  candidatesTokenCount: 90,
                  totalTokenCount: 190,
                },
              });
            }
            return Promise.resolve({
              text: JSON.stringify({
                claims: [
                  {
                    category: "requirement",
                    claimStatement:
                      "The Central Government shall establish the Central Consumer Protection Council.",
                    subject: "Central Government",
                    predicate: "shall establish",
                    objectValue: "Central Consumer Protection Council",
                    conditions: [],
                    evidence: [
                      {
                        sectionId: validSection.id,
                        verbatimQuote:
                          "The Central Government shall establish the Central Consumer Protection Council.",
                      },
                    ],
                  },
                ],
              }),
              usageMetadata: {
                promptTokenCount: 100,
                candidatesTokenCount: 60,
                totalTokenCount: 160,
              },
            });
          },
        },
      }),
    });

    const result = await extractor.extractClaims({
      documentId: oversizedSection.documentId,
      filename: "CP Act 2019.pdf",
      sections: [oversizedSection, validSection],
    });

    expect(
      result.candidates.some((c) => c.evidence.some((e) => e.sectionId === oversizedSection.id)),
    ).toBe(false);

    const failedOutcomes = result.sectionOutcomes.filter(
      (o) => o.sectionId === oversizedSection.id && o.outcome === "failed",
    );
    expect(failedOutcomes.length).toBeGreaterThanOrEqual(1);
    expect(failedOutcomes[0]?.claimCount).toBe(0);
    expect(failedOutcomes[0]?.failureReason).toContain("schema validation");
    expect(failedOutcomes[0]?.failureReason).toContain("claims.0.objectValue");
    expect(failedOutcomes[0]?.failureReason).toContain("max 2500");

    const failedUsage = result.usageRecords.find((u) => u.requestStatus === "failed");
    expect(failedUsage?.errorCategory).toBe("malformed_output");

    const summary = summarizeSectionCoverageCounts(2, result.sectionOutcomes);
    expect(summary).toEqual({
      totalSectionsCount: 2,
      evaluatedSectionsCount: 1,
      failedSectionsCount: 1,
      skippedSectionsCount: 0,
    });

    // When every batch fails schema validation, FailedExtractionWithUsageError carries full diagnostics and zero claims
    const singleFailExtractor = new GeminiKnowledgeExtractor({
      mode: "live",
      apiKey: "fake-test-key-for-unit",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 10000,
      maxInputTokens: 32000,
      maxOutputTokens: 8192,
      batchRetryDelayMs: 0,
      sdkClientFactory: () => ({
        models: {
          generateContent: () =>
            Promise.resolve({
              text: JSON.stringify({
                claims: [
                  {
                    category: "requirement",
                    claimStatement: "Oversized",
                    subject: "Central Government",
                    predicate: "shall",
                    objectValue: "y".repeat(2605),
                    conditions: [],
                    evidence: [
                      {
                        sectionId: validSection.id,
                        verbatimQuote:
                          "The Central Government shall establish the Central Consumer Protection Council.",
                      },
                    ],
                  },
                ],
              }),
              usageMetadata: {
                promptTokenCount: 80,
                candidatesTokenCount: 50,
                totalTokenCount: 130,
              },
            }),
        },
      }),
    });

    let capturedErr: unknown = null;
    try {
      await singleFailExtractor.extractClaims({
        documentId: validSection.documentId,
        filename: "CP Act 2019.pdf",
        sections: [validSection],
      });
    } catch (err) {
      capturedErr = err;
    }
    expect(capturedErr).toBeInstanceOf(FailedExtractionWithUsageError);
    if (capturedErr instanceof FailedExtractionWithUsageError) {
      expect(capturedErr.code).toBe("GEMINI_SCHEMA_MISMATCH");
      expect(capturedErr.sectionOutcomes[0]?.outcome).toBe("failed");
      expect(capturedErr.usageRecords[0]?.errorCategory).toBe("malformed_output");
    }
  });

  it("Issue B: isolates and validates actual Drip Pricing source definition despite PDF line-wrap spacing while rejecting paraphrases", () => {
    const actualDripSection = makeSection({
      heading: "Illustrations:",
      pageNo: 10,
      content: [
        "(a) a seller offers a quality product at a cheap price but when the consumer is about to pay or buy, the seller states that the product is no longer available and instead offers a similar looking product but more expensive;",
        "",
        "(b) a product is unavailable but is falsely shown as available to lure the consumer to move it to the shopping cart. Once the consumer moves it to the shopping cart, it is revealed that the product is 'out of stock' and instead, a higher-priced product is now available.",
        "",
        '"Drip pricing" means a practice whereby-',
        "",
        "(i) elements of prices are not revealed upfront or are revealed surreptitiously within the user experience; or",
        "",
        "(ii) revealing the price post-confirmation of purchase, i.e. charging an amount higher than the amount disclosed at the time of checkout; or",
        "",
        "(iii) a product or service is advertised as free without appropriate disclosure of the fact that the continuation of use requires in-app purchase; or",
        "",
        "(iv) a user is prevented from availing a service which is already paid for unless something additional is purchased.",
        "",
        "Explanation-: A marketplace e-commerce entity shall not be liable for price fluctuations to the extent attributable to price changes by third party sellers or due to other factors beyond their control.",
      ].join("\n"),
    });

    const plan = planExtractionUnits({
      filename: "dark-patterns.pdf",
      sections: [actualDripSection],
      maxInputTokens: 32000,
      aiMode: "live",
      modelName: "gemini-3.5-flash-lite",
    });

    const units = plan.batches.flat();
    expect(units.length).toBeGreaterThanOrEqual(3);
    const dripUnit = units.find((u) => u.promptSection.content.includes('"Drip pricing" means'));
    expect(dripUnit).toBeDefined();
    expect(dripUnit?.promptSection.content).not.toContain("Explanation-:");

    const exactStatuteMinusLineBreaksQuote =
      '"Drip pricing" means a practice whereby-(i) elements of prices are not revealed upfront or are revealed surreptitiously within the user experience; or(ii) revealing the price post-confirmation of purchase, i.e. charging an amount higher than the amount disclosed at the time of checkout; or(iii) a product or service is advertised as free without appropriate disclosure of the fact that the continuation of use requires in-app purchase; or(iv) a user is prevented from availing a service which is already paid for unless something additional is purchased.';

    const verification = verifyAndGroundClaims(
      [
        {
          category: "definition",
          claimStatement:
            '"Drip pricing" means a practice whereby price elements are not revealed upfront, revealed post-confirmation, advertised free without in-app purchase disclosure, or blocking paid services unless extra items are bought.',
          subject: "Drip pricing",
          predicate: "means",
          objectValue:
            "a practice concealing price elements upfront, adding charges post-confirmation, hiding required in-app purchases, or gating paid services on extra purchases",
          conditions: [],
          evidence: [
            {
              sectionId: actualDripSection.id,
              verbatimQuote: exactStatuteMinusLineBreaksQuote,
            },
          ],
        },
        {
          category: "definition",
          claimStatement: "Drip pricing paraphrased claim must stay rejected.",
          subject: "Drip pricing",
          predicate: "is defined as",
          objectValue: "hidden checkout pricing",
          conditions: [],
          evidence: [
            {
              sectionId: actualDripSection.id,
              verbatimQuote:
                '"Drip pricing" is defined as hiding checkout costs until after payment is confirmed.',
            },
          ],
        },
      ],
      [actualDripSection],
    );

    expect(verification.verifiedClaims).toHaveLength(1);
    const verifiedDrip = verification.verifiedClaims[0];
    expect(verifiedDrip?.validationStatus).toBe("accepted");
    expect(verifiedDrip?.evidence[0]?.matchType).toBe("whitespace_normalized");
    // Exact original substring with PDF paragraph spacing preserved
    expect(verifiedDrip?.evidence[0]?.verbatimQuote).toContain("practice whereby-\n\n(i)");
    expect(verifiedDrip?.evidence[0]?.verbatimQuote).toContain("experience; or\n\n(ii)");

    expect(verification.rejectedClaims).toHaveLength(1);
    expect(verification.rejectedClaims[0]?.rejectionStage).toBe("evidence_verification");
  });

  it("Issue C: classifies Rule 4(1) substitution as amendment_change using metadata & context without reclassifying unrelated amendment-doc requirements", () => {
    const amendSection = makeSection({
      heading: "NOTIFICATION",
      pageNo: 2,
      content: [
        "New Delhi, the 17th May, 2021",
        "(2) They shall come into force on the date of their publication in the Official Gazette.",
        "In the Consumer Protection (E-Commerce) Rules, 2020, in rule 4, for sub-rule (1), the following sub-rule shall be substituted, namely:--",
        '"(1) where an e-commerce entity is a company incorporated under the Companies Act, 1956 (1 of 1956) or under the Companies Act, 2013 (18 of 2013), it shall appoint a nodal officer or an alternate senior designated functionary who is resident in India, to ensure compliance with the provisions of the Act or the rules made thereunder."',
        "Every e-commerce entity shall retain compliance logs for archival verification.",
      ].join("\n\n"),
    });

    const verified = verifyAndGroundClaims(
      [
        {
          category: "requirement",
          claimStatement:
            "An e-commerce entity shall appoint a nodal officer or an alternate senior designated functionary who is resident in India to ensure compliance.",
          subject: "e-commerce entity",
          predicate: "shall appoint",
          objectValue:
            "a nodal officer or an alternate senior designated functionary resident in India",
          conditions: [],
          effectiveDate: null,
          amendmentDetails: {
            targetInstrument: "Consumer Protection (E-Commerce) Rules, 2020",
            amendedProvision: "rule 4, sub-rule (1)",
            replacementOrInsertedText:
              "(1) where an e-commerce entity is a company... it shall appoint a nodal officer...",
            effectiveDate: null,
            sourceReference: "G.S.R. 328 (E)",
          },
          evidence: [
            {
              sectionId: amendSection.id,
              verbatimQuote:
                '"(1) where an e-commerce entity is a company incorporated under the Companies Act, 1956 (1 of 1956) or under the Companies Act, 2013 (18 of 2013), it shall appoint a nodal officer or an alternate senior designated functionary who is resident in India, to ensure compliance with the provisions of the Act or the rules made thereunder."',
            },
          ],
        },
        {
          category: "requirement",
          claimStatement:
            "Every e-commerce entity shall retain compliance logs for archival verification.",
          subject: "e-commerce entity",
          predicate: "shall retain",
          objectValue: "compliance logs for archival verification",
          conditions: [],
          amendmentDetails: null,
          evidence: [
            {
              sectionId: amendSection.id,
              verbatimQuote:
                "Every e-commerce entity shall retain compliance logs for archival verification.",
            },
          ],
        },
      ],
      [amendSection],
      { documentCategory: "amendment" },
    );

    expect(verified.verifiedClaims).toHaveLength(2);
    const rule4Claim = verified.verifiedClaims.find(
      (c) => c.subject === "e-commerce entity" && c.predicate === "shall appoint",
    );
    const standaloneReq = verified.verifiedClaims.find((c) => c.predicate === "shall retain");

    expect(rule4Claim?.category).toBe("amendment_change");
    expect(rule4Claim?.validationStatus).toBe("accepted");
    expect(rule4Claim?.effectiveDate).toBe("2021-05-17");
    expect(rule4Claim?.amendmentDetails?.amendedProvision).toBe("rule 4, sub-rule (1)");

    expect(standaloneReq?.category).toBe("requirement");
    expect(standaloneReq?.amendmentDetails).toBeNull();
    expect(
      shouldClassifyAsAmendmentChange({
        category: "requirement",
        claimStatement: "Every e-commerce entity shall retain compliance logs.",
        amendmentDetails: null,
        matchedSection: amendSection,
        precedingSourceContext:
          "to ensure compliance with the provisions of the Act or the rules made thereunder.\n\n",
      }),
    ).toBe(false);
  });

  it("Issue D: accurately separates unsupported-language skips, no-claim outcomes, validation failures, processing failures, and partial chunk failures", () => {
    const secExtracted = crypto.randomUUID();
    const secNoClaims = crypto.randomUUID();
    const secHindi = crypto.randomUUID();
    const secIncomplete = crypto.randomUUID();
    const secPartialValFail = crypto.randomUUID();
    const secProcFail = crypto.randomUUID();

    const outcomes = [
      { sectionId: secExtracted, outcome: "extracted_claims", failureReason: null },
      { sectionId: secNoClaims, outcome: "no_relevant_claims", failureReason: null },
      {
        sectionId: secHindi,
        outcome: "skipped_unsupported_language",
        failureReason:
          "Section predominantly contains non-English script without extractable English text",
      },
      {
        sectionId: secIncomplete,
        outcome: "incomplete_input",
        failureReason: "Section content is too short for claim extraction",
      },
      { sectionId: secPartialValFail, outcome: "extracted_claims", failureReason: null },
      {
        sectionId: secPartialValFail,
        outcome: "failed",
        failureReason:
          "Gemini response failed schema validation on batch 3 (CHAPTER I): claims.0.objectValue: Too big (max 2500)",
      },
      {
        sectionId: secProcFail,
        outcome: "failed",
        failureReason: "Gemini network error: socket hang up",
      },
    ];

    const breakdown = computeSectionCoverageBreakdown(outcomes, 6);
    expect(breakdown).toEqual({
      totalSectionsCount: 6,
      evaluatedSectionsCount: 2,
      extractedClaimsSections: 1,
      noRelevantClaimsSections: 1,
      skippedSectionsCount: 2,
      skippedUnsupportedLanguageSections: 1,
      incompleteInputSections: 1,
      failedSectionsCount: 2,
      failedValidationSections: 1,
      failedProcessingSections: 1,
      partiallyEvaluatedSections: 1,
    });
    expect(
      breakdown.evaluatedSectionsCount +
        breakdown.skippedSectionsCount +
        breakdown.failedSectionsCount,
    ).toBe(breakdown.totalSectionsCount);
  });
});
