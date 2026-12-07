import crypto from "node:crypto";
import { GoogleGenAI } from "@google/genai";
import { AiExtractionError } from "../ai/gemini-extractor.js";
import type { GeminiMode } from "../config/env.js";

export interface EmbeddingInputItem {
  claimId: string;
  category: string;
  subject: string;
  predicate: string;
  objectValue: string;
  claimStatement: string;
  conditions: string[];
  applicabilityScope?: string | null;
}

export interface EmbeddingServiceConfig {
  mode: GeminiMode;
  apiKey: string;
  embeddingModel: string;
  dimensions: number;
  timeoutMs: number;
  sdkClientFactory?: (apiKey: string) => {
    models: {
      embedContent: (params: {
        model: string;
        contents: string[];
        config?: { outputDimensionality?: number; abortSignal?: AbortSignal };
      }) => Promise<{
        embeddings?: Array<{ values?: number[] }>;
      }>;
    };
  };
}

export function computeEmbeddingContentHash(item: EmbeddingInputItem): string {
  const norm = (val: string) => val.trim().replace(/\s+/g, " ").toLowerCase();
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        category: item.category,
        subject: norm(item.subject),
        predicate: norm(item.predicate),
        objectValue: norm(item.objectValue),
        claimStatement: norm(item.claimStatement),
        conditions: [...item.conditions].map(norm).sort(),
        applicabilityScope: item.applicabilityScope ? norm(item.applicabilityScope) : null,
      }),
    )
    .digest("hex");
}

export function formatClaimEmbeddingText(item: EmbeddingInputItem): string {
  const parts = [
    `Category: ${item.category}`,
    `Subject: ${item.subject}`,
    `Predicate: ${item.predicate}`,
    `Object: ${item.objectValue}`,
    `Statement: ${item.claimStatement}`,
  ];
  if (item.conditions.length > 0) {
    parts.push(`Conditions: ${item.conditions.join("; ")}`);
  }
  if (item.applicabilityScope) {
    parts.push(`Scope: ${item.applicabilityScope}`);
  }
  return parts.join("\n").slice(0, 4000);
}

const MOCK_EMBEDDING_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "within",
  "from",
  "that",
  "this",
  "are",
  "was",
  "were",
  "will",
  "shall",
  "must",
  "may",
  "can",
  "not",
  "into",
  "upon",
  "days",
  "day",
  "per",
]);

function lightweightStem(tok: string): string {
  if (tok.length > 5 && tok.endsWith("ies")) return `${tok.slice(0, -3)}y`;
  if (tok.length > 4 && tok.endsWith("s") && !tok.endsWith("ss")) return tok.slice(0, -1);
  if (tok.length > 6 && tok.endsWith("ing")) return tok.slice(0, -3);
  if (tok.length > 5 && tok.endsWith("ed")) return tok.slice(0, -2);
  return tok;
}

/**
 * Deterministic, normalized bag-of-tokens + stem + character-trigram hash vector for GEMINI_MODE=mock
 * and unit/PG integration testing. Related domain terminology produces higher cosine similarity than
 * unrelated topics, keeping pgvector HNSW <->/halfvec math realistic offline without API calls.
 */
export function buildDeterministicMockEmbedding(text: string, dimensions: number): number[] {
  const vec = new Float64Array(dimensions);
  const cleaned = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ");
  const allTokens = cleaned.split(/\s+/).filter((t) => t.length >= 2);
  const contentTokens = allTokens.filter((t) => !MOCK_EMBEDDING_STOPWORDS.has(t));
  const tokens = contentTokens.length > 0 ? contentTokens : allTokens;

  const addFeature = (feature: string, weight: number) => {
    const digest = crypto.createHash("sha256").update(feature).digest();
    const bucketA = digest.readUInt32BE(0) % dimensions;
    const bucketB = digest.readUInt32BE(4) % dimensions;
    const signA = (digest[8] ?? 0) % 2 === 0 ? 1 : -1;
    const signB = (digest[9] ?? 0) % 2 === 0 ? 1 : -1;
    vec[bucketA] = (vec[bucketA] ?? 0) + signA * weight;
    vec[bucketB] = (vec[bucketB] ?? 0) + signB * (weight * 0.5);
  };

  for (const tok of tokens) {
    const stem = lightweightStem(tok);
    addFeature(`tok:${tok}`, 2.0);
    addFeature(`stem:${stem}`, 2.2);
    if (stem.length >= 4) {
      for (let i = 0; i <= stem.length - 3; i++) {
        addFeature(`tri:${stem.slice(i, i + 3)}`, 0.45);
      }
    }
  }

  let normSq = 0;
  for (let i = 0; i < dimensions; i++) {
    const v = vec[i] ?? 0;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq) || 1;
  const out = new Array<number>(dimensions);
  for (let i = 0; i < dimensions; i++) {
    out[i] = Number(((vec[i] ?? 0) / norm).toFixed(6));
  }
  if (normSq === 0 && dimensions > 0) {
    out[0] = 1;
  }
  return out;
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function toHalfvecSqlLiteral(values: readonly number[]): string {
  return `[${values.map((v) => (Number.isFinite(v) ? v.toFixed(6) : "0")).join(",")}]`;
}

export class KnowledgeEmbeddingService {
  public readonly mode: GeminiMode;
  public readonly embeddingModel: string;
  public readonly dimensions: number;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly sdkClientFactory: NonNullable<EmbeddingServiceConfig["sdkClientFactory"]>;

  constructor(config: EmbeddingServiceConfig) {
    this.mode = config.mode;
    this.apiKey = config.apiKey;
    this.embeddingModel = config.embeddingModel;
    this.dimensions = config.dimensions;
    this.timeoutMs = config.timeoutMs;
    this.sdkClientFactory =
      config.sdkClientFactory ?? ((apiKey: string) => new GoogleGenAI({ apiKey }));
  }

  async embedTexts(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }

    if (this.mode === "disabled") {
      throw new AiExtractionError({
        code: "GEMINI_DISABLED",
        category: "disabled",
        message: "Gemini embedding generation is disabled (GEMINI_MODE=disabled)",
        retryable: false,
      });
    }

    if (this.mode === "mock") {
      return texts.map((t) => buildDeterministicMockEmbedding(t, this.dimensions));
    }

    if (this.apiKey.trim().length < 10) {
      throw new AiExtractionError({
        code: "GEMINI_API_KEY_MISSING",
        category: "billing",
        message: "GEMINI_API_KEY is not configured for live Gemini embeddings",
        retryable: false,
      });
    }

    const client = this.sdkClientFactory(this.apiKey);
    const out: number[][] = [];
    const batchSize = 32;

    for (let i = 0; i < texts.length; i += batchSize) {
      const slice = texts.slice(i, i + batchSize);
      const response = await client.models.embedContent({
        model: this.embeddingModel,
        contents: slice,
        config: {
          outputDimensionality: this.dimensions,
          abortSignal: AbortSignal.timeout(this.timeoutMs),
        },
      });
      const embeddings = response.embeddings ?? [];
      if (embeddings.length !== slice.length) {
        throw new AiExtractionError({
          code: "GEMINI_EMBEDDING_COUNT_MISMATCH",
          category: "malformed_output",
          message: `Expected ${String(slice.length)} embeddings from Gemini, received ${String(embeddings.length)}`,
          retryable: false,
        });
      }
      for (const emb of embeddings) {
        const vals = emb.values ?? [];
        if (vals.length !== this.dimensions) {
          throw new AiExtractionError({
            code: "GEMINI_EMBEDDING_DIM_MISMATCH",
            category: "malformed_output",
            message: `Expected ${String(this.dimensions)}-dimensional embedding, received ${String(vals.length)}`,
            retryable: false,
          });
        }
        out.push(vals);
      }
    }

    return out;
  }

  async embedQuery(queryText: string): Promise<number[]> {
    const vectors = await this.embedTexts([queryText]);
    const vec = vectors[0];
    if (!vec) {
      throw new Error("Failed to compute query embedding");
    }
    return vec;
  }
}
