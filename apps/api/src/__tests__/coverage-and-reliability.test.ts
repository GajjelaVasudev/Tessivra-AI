import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { GeminiKnowledgeExtractor, planExtractionUnits } from "../ai/gemini-extractor.js";
import { computeEstimatedCostUsd, resolveModelPricing } from "../ai/gemini-pricing.js";
import type { DocumentSectionRow } from "../db/schema.js";
import { assessClaimQuality } from "../extraction/claim-quality-validator.js";
import { verifyAndGroundClaims } from "../extraction/evidence-validator.js";
import { getExtractQueueName } from "../jobs/extract-queue.js";

function makeSection(overrides: Partial<DocumentSectionRow> = {}): DocumentSectionRow {
  const content =
    overrides.content ??
    "A seller on an e-commerce marketplace shall display total price before checkout.";
  return {
    id: overrides.id ?? crypto.randomUUID(),
    documentId: overrides.documentId ?? crypto.randomUUID(),
    parseAttemptId: overrides.parseAttemptId ?? crypto.randomUUID(),
    ordinal: overrides.ordinal ?? 0,
    heading: overrides.heading ?? "Duties of Sellers",
    headingLevel: overrides.headingLevel ?? 2,
    sectionPath: overrides.sectionPath ?? ["E-Commerce Rules", "Duties of Sellers"],
    content,
    contentHash: crypto.createHash("sha256").update(content).digest("hex"),
    pageNo: overrides.pageNo !== undefined ? overrides.pageNo : 3,
    pageEnd: overrides.pageEnd !== undefined ? overrides.pageEnd : (overrides.pageNo ?? 3),
    anchor: overrides.anchor ?? {
      kind: "pdf_bbox",
      pageNo: overrides.pageNo ?? 3,
      bbox: null,
      charspan: null,
      doclingItemRef: "#/texts/1",
      sectionPath: ["E-Commerce Rules", "Duties of Sellers"],
    },
    createdAt: new Date(),
  };
}

describe("Task 05.4.3 Extraction Coverage & Reliability", () => {
  it("resolves verified gemini-3.5-flash-lite pricing and legacy models cleanly", () => {
    const rate = resolveModelPricing("gemini-3.5-flash-lite");
    expect(rate).not.toBeNull();
    expect(rate?.inputPer1MTokensUsd).toBe(0.3);
    expect(rate?.outputPer1MTokensUsd).toBe(2.5);

    const calc = computeEstimatedCostUsd({
      modelName: "gemini-3.5-flash-lite",
      inputTokens: 10000,
      outputTokens: 2000,
    });
    expect(calc).toEqual({ estimatedCostUsd: "0.008000", pricingConfigured: true });
    expect(resolveModelPricing("gemini-2.5-flash")).not.toBeNull();
  });

  it("isolates extraction queues per AI mode", () => {
    expect(getExtractQueueName("live")).toBe("ingest.extract.live");
    expect(getExtractQueueName("mock")).toBe("ingest.extract.mock");
    expect(getExtractQueueName("live")).not.toBe(getExtractQueueName("mock"));
  });

  it("splits oversized sections along paragraph boundaries while preserving parent sectionId", () => {
    const longParaA = `First statutory obligation paragraph: ${"E-commerce entity shall maintain transparency in disclosures. ".repeat(140)}`;
    const longParaB = `Second statutory obligation paragraph: ${"Seller shall provide accurate warranty and return terms. ".repeat(140)}`;
    const giantSection = makeSection({
      heading: "7. Liabilities of marketplace e-commerce entities",
      content: `${longParaA}\n\n${longParaB}`,
      pageNo: 8,
      pageEnd: 11,
    });

    const plan = planExtractionUnits({
      filename: "ecommerce-rules.pdf",
      sections: [giantSection],
      maxInputTokens: 32000,
      aiMode: "live",
      modelName: "gemini-3.5-flash-lite",
    });

    expect(plan.preSkippedOutcomes).toHaveLength(0);
    expect(plan.batches.length).toBeGreaterThanOrEqual(2);
    const allUnits = plan.batches.flat();
    expect(allUnits.length).toBeGreaterThanOrEqual(2);
    expect(allUnits.every((u) => u.parentSection.id === giantSection.id)).toBe(true);
    expect(allUnits.map((u) => u.chunkIndex)).toEqual(allUnits.map((_, i) => i));
  });

  it("records skipped_unsupported_language for non-English script blocks without wasting Gemini calls", async () => {
    const hindiOnly = makeSection({
      heading: "भारत का राजपत्र",
      content:
        "भारत का राजपत्र उपभोक्ता मामले खाद्य और सार्वजनिक वितरण मंत्रालय अधिसूचना नई दिल्ली केन्द्रीय उपभोक्ता संरक्षण प्राधिकरण द्वारा जारी मार्गदर्शक सिद्धांत एवं नियम लागू होते हैं।",
      pageNo: 1,
    });
    const englishRule = makeSection({
      ordinal: 1,
      heading: "Prohibition of Dark Patterns",
      content: "No person shall engage in any dark pattern practice against consumers.",
      pageNo: 2,
    });

    let sdkCalls = 0;
    const extractor = new GeminiKnowledgeExtractor({
      mode: "live",
      apiKey: "test-fake-key-do-not-use",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 10000,
      maxInputTokens: 32000,
      maxOutputTokens: 4096,
      batchRetryDelayMs: 0,
      sdkClientFactory: () => ({
        models: {
          generateContent: () => {
            sdkCalls += 1;
            return Promise.resolve({
              text: JSON.stringify({
                claims: [
                  {
                    category: "prohibition",
                    claimStatement:
                      "No person shall engage in any dark pattern practice against consumers.",
                    subject: "Any person or platform",
                    predicate: "prohibited from engaging in",
                    objectValue: "dark pattern practices against consumers",
                    conditions: [],
                    sourceSection: "Dark Patterns > Prohibition of Dark Patterns",
                    sourcePage: 2,
                    confidence: 0.96,
                    evidence: [
                      {
                        sectionId: englishRule.id,
                        verbatimQuote:
                          "No person shall engage in any dark pattern practice against consumers.",
                      },
                    ],
                  },
                ],
              }),
              usageMetadata: {
                promptTokenCount: 200,
                candidatesTokenCount: 80,
                totalTokenCount: 280,
              },
            });
          },
        },
      }),
    });

    const result = await extractor.extractClaims({
      documentId: hindiOnly.documentId,
      filename: "dark-patterns.pdf",
      sections: [hindiOnly, englishRule],
    });

    expect(sdkCalls).toBe(1);
    const hindiOutcome = result.sectionOutcomes.find((o) => o.sectionId === hindiOnly.id);
    const englishOutcome = result.sectionOutcomes.find((o) => o.sectionId === englishRule.id);
    expect(hindiOutcome?.outcome).toBe("skipped_unsupported_language");
    expect(englishOutcome?.outcome).toBe("extracted_claims");
    expect(englishOutcome?.claimCount).toBe(1);
  });

  it("retries transient batch failures cleanly without duplicate claims and tracks section failures", async () => {
    const sec1 = makeSection({
      ordinal: 0,
      heading: "Rule 1",
      content: "Every marketplace e-commerce entity shall appoint a nodal officer for compliance.",
      pageNo: 2,
    });
    const sec2 = makeSection({
      ordinal: 1,
      heading: "Rule 2",
      content: "A seller shall not falsely represent itself as a consumer to post product reviews.",
      pageNo: 3,
    });
    const sec3 = makeSection({
      ordinal: 2,
      heading: "Rule 3",
      content: "An e-commerce entity shall maintain records of sellers offering imported goods.",
      pageNo: 4,
    });
    const sec4 = makeSection({
      ordinal: 3,
      heading: "Rule 4",
      content: "Complaints against deceptive interfaces shall be resolved within forty-five days.",
      pageNo: 5,
    });

    let callCount = 0;
    const extractor = new GeminiKnowledgeExtractor({
      mode: "live",
      apiKey: "test-fake-key-do-not-use",
      modelName: "gemini-3.5-flash-lite",
      timeoutMs: 10000,
      maxInputTokens: 32000,
      maxOutputTokens: 4096,
      batchRetryDelayMs: 0,
      sdkClientFactory: () => ({
        models: {
          generateContent: () => {
            callCount += 1;
            // Batch 0 (secs 1..3): transient 503 on first attempt, succeeds on second
            if (callCount === 1) {
              const err = Object.assign(new Error("Service temporarily unavailable"), {
                status: 503,
              });
              return Promise.reject(err);
            }
            if (callCount === 2) {
              return Promise.resolve({
                text: JSON.stringify({
                  claims: [
                    {
                      category: "requirement",
                      claimStatement:
                        "Every marketplace e-commerce entity shall appoint a nodal officer for compliance.",
                      subject: "Marketplace e-commerce entity",
                      predicate: "shall appoint",
                      objectValue: "a nodal officer for compliance",
                      conditions: [],
                      sourceSection: "Rule 1",
                      evidence: [
                        {
                          sectionId: sec1.id,
                          verbatimQuote:
                            "Every marketplace e-commerce entity shall appoint a nodal officer for compliance.",
                        },
                      ],
                    },
                  ],
                }),
                usageMetadata: {
                  promptTokenCount: 300,
                  candidatesTokenCount: 100,
                  totalTokenCount: 400,
                },
              });
            }
            // Batch 1 (sec4): persistently malformed JSON -> recorded cleanly as failed
            return Promise.resolve({ text: "{broken json" });
          },
        },
      }),
    });

    const result = await extractor.extractClaims({
      documentId: sec1.documentId,
      filename: "rules.pdf",
      sections: [sec1, sec2, sec3, sec4],
    });

    expect(result.candidates).toHaveLength(1);
    expect(result.sectionOutcomes.find((o) => o.sectionId === sec1.id)?.outcome).toBe(
      "extracted_claims",
    );
    expect(result.sectionOutcomes.find((o) => o.sectionId === sec2.id)?.outcome).toBe(
      "no_relevant_claims",
    );
    expect(result.sectionOutcomes.find((o) => o.sectionId === sec4.id)?.outcome).toBe("failed");
  });

  it("resolves UUID sourceSection strings, recognizes amendment imperatives, and catches jurisdiction/commencement misclassifications", () => {
    const sec = makeSection({
      heading: "4. Amendment of rule 4",
      sectionPath: ["Amendment Rules 2021", "4. Amendment of rule 4"],
      content:
        'For sub-rule (2), substitute "No e-commerce entity shall organize flash sales." District Commission shall have jurisdiction where value does not exceed fifty lakh rupees. These rules shall come into force on the date of publication.',
      pageNo: 2,
    });

    const grounded = verifyAndGroundClaims(
      [
        {
          category: "amendment_change",
          claimStatement:
            'For sub-rule (2), substitute "No e-commerce entity shall organize flash sales."',
          subject: "E-commerce entity",
          predicate: "substituted sub-rule (2)",
          objectValue: "Prohibition on flash sales",
          conditions: [],
          // Echoed UUID instead of heading
          sourceSection: sec.id,
          evidence: [
            {
              sectionId: sec.id,
              verbatimQuote:
                'For sub-rule (2), substitute "No e-commerce entity shall organize flash sales."',
            },
          ],
        },
      ],
      [sec],
      { documentCategory: "amendment" },
    );

    expect(grounded.verifiedClaims).toHaveLength(1);
    const verified = grounded.verifiedClaims[0];
    if (!verified) throw new Error("Expected verified claim");
    expect(verified.sourceSection).toBe("Amendment Rules 2021 > 4. Amendment of rule 4");
    expect(verified.validationStatus).toBe("accepted");
    expect(verified.validationIssues).toEqual([]);

    const jurisdictionCheck = assessClaimQuality({
      category: "definition",
      claimStatement:
        "District Commission shall have jurisdiction where value of goods or services paid as consideration does not exceed fifty lakh rupees.",
      subject: "District Commission",
      predicate: "has pecuniary jurisdiction up to",
      objectValue: "fifty lakh rupees",
      conditions: [],
      verbatimQuote:
        "District Commission shall have jurisdiction where value does not exceed fifty lakh rupees.",
      matchedSection: sec,
    });
    expect(jurisdictionCheck.validationStatus).toBe("flagged");
    expect(
      jurisdictionCheck.validationIssues.some((i) => i.includes("INCORRECT_CLASSIFICATION")),
    ).toBe(true);

    const commencementCheck = assessClaimQuality({
      category: "deadline",
      claimStatement:
        "These rules shall come into force on the date of their publication in the Official Gazette.",
      subject: "Amendment Rules 2021",
      predicate: "comes into force on",
      objectValue: "date of publication",
      conditions: [],
      verbatimQuote: "These rules shall come into force on the date of publication.",
      matchedSection: sec,
    });
    expect(commencementCheck.validationStatus).toBe("flagged");
    expect(
      commencementCheck.validationIssues.some((i) => i.includes("INCORRECT_CLASSIFICATION")),
    ).toBe(true);
  });
});
