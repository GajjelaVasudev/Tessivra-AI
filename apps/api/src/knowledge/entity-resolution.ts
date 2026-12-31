import type { KnowledgeEntityAliasRow, KnowledgeEntityRow } from "../db/schema.js";

export interface DuplicateEntityCandidate {
  canonicalEntityId: string;
  duplicateEntityId: string;
  canonicalName: string;
  duplicateName: string;
  entityType: string;
  confidence: number;
  matchReason: string;
}

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "of",
  "to",
  "in",
  "on",
  "at",
  "by",
  "with",
  "a",
  "an",
  "org",
  "organization",
  "team",
  "dept",
  "department",
  "system",
  "app",
  "application",
  "policy",
  "process",
  "workflow",
]);

/**
 * Normalizes an organizational entity name for deterministic deduplication and alias lookup.
 */
export function normalizeOrgEntityName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\bops\b/g, "operations")
    .replace(/\beng\b/g, "engineering")
    .replace(/\s+/g, " ")
    .trim();
}

function significantTokens(name: string): string[] {
  const normalized = normalizeOrgEntityName(name);
  if (!normalized) return [];
  const all = normalized.split(" ").filter((t) => t.length >= 2);
  const filtered = all.filter((t) => !STOP_WORDS.has(t));
  return filtered.length > 0 ? filtered : all;
}

function tokenJaccard(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let overlap = 0;
  for (const tok of setA) {
    if (setB.has(tok)) overlap += 1;
  }
  const union = new Set([...setA, ...setB]).size;
  return union === 0 ? 0 : overlap / union;
}

function areCompatibleEntityTypes(a: string, b: string): boolean {
  if (a === b) return true;
  // Never merge people, roles, systems, or documents across incompatible types
  const compatiblePairs = new Set([
    "department::team",
    "team::department",
    "process::workflow",
    "workflow::process",
  ]);
  return compatiblePairs.has(`${a}::${b}`);
}

/**
 * Detects candidate duplicate entity pairs within the same organization.
 * Deterministic only — never auto-merges; candidates always require human review.
 */
export function detectDuplicateEntityCandidates(input: {
  organizationId: string;
  entities: KnowledgeEntityRow[];
  aliases: KnowledgeEntityAliasRow[];
}): DuplicateEntityCandidate[] {
  const orgEntities = input.entities.filter(
    (e) =>
      e.organizationId === input.organizationId &&
      e.verificationStatus !== "rejected" &&
      e.verificationStatus !== "superseded",
  );
  const aliasesByEntity = new Map<string, Set<string>>();
  for (const a of input.aliases) {
    if (a.organizationId !== input.organizationId) continue;
    const set = aliasesByEntity.get(a.entityId) ?? new Set<string>();
    set.add(normalizeOrgEntityName(a.alias));
    aliasesByEntity.set(a.entityId, set);
  }

  const out: DuplicateEntityCandidate[] = [];
  const seenPairs = new Set<string>();

  for (let i = 0; i < orgEntities.length; i += 1) {
    const eA = orgEntities[i];
    if (!eA) continue;
    for (let j = i + 1; j < orgEntities.length; j += 1) {
      const eB = orgEntities[j];
      if (!eB) continue;
      if (!areCompatibleEntityTypes(eA.entityType, eB.entityType)) continue;

      const normA = normalizeOrgEntityName(eA.canonicalName);
      const normB = normalizeOrgEntityName(eB.canonicalName);
      const aliasesA = aliasesByEntity.get(eA.id) ?? new Set<string>();
      const aliasesB = aliasesByEntity.get(eB.id) ?? new Set<string>();

      let confidence = 0;
      let matchReason = "";

      if (normA && normA === normB) {
        confidence = 0.96;
        matchReason = `Exact normalized name match ("${normA}") across compatible types (${eA.entityType} / ${eB.entityType}).`;
      } else if (aliasesA.has(normB) || aliasesB.has(normA)) {
        confidence = 0.9;
        matchReason = `Alias match linking "${eA.canonicalName}" and "${eB.canonicalName}".`;
      } else {
        // Guardrail: never fuzzily merge distinct people without an exact alias match
        if (eA.entityType === "person" || eB.entityType === "person") {
          continue;
        }
        const sharedAlias = [...aliasesA].find((al) => al.length >= 3 && aliasesB.has(al));
        if (sharedAlias) {
          confidence = 0.85;
          matchReason = `Shared alias "${sharedAlias}" between "${eA.canonicalName}" and "${eB.canonicalName}".`;
        } else {
          const toksA = significantTokens(eA.canonicalName);
          const toksB = significantTokens(eB.canonicalName);
          const jac = tokenJaccard(toksA, toksB);
          if (jac >= 0.65 && toksA.length >= 1 && toksB.length >= 1) {
            confidence = Math.round((0.55 + jac * 0.3) * 100) / 100;
            matchReason = `High normalized token overlap (${String(Math.round(jac * 100))}%) between "${eA.canonicalName}" and "${eB.canonicalName}".`;
          }
        }
      }

      if (confidence <= 0) continue;

      // Prefer verified entity, then older creation timestamp, then lexicographic ID as canonical
      const [canonical, duplicate] = pickCanonicalEntity(eA, eB);
      const pairKey = `${canonical.id}::${duplicate.id}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      out.push({
        canonicalEntityId: canonical.id,
        duplicateEntityId: duplicate.id,
        canonicalName: canonical.canonicalName,
        duplicateName: duplicate.canonicalName,
        entityType: canonical.entityType,
        confidence,
        matchReason,
      });
    }
  }

  return out.sort((a, b) => b.confidence - a.confidence);
}

function pickCanonicalEntity(
  a: KnowledgeEntityRow,
  b: KnowledgeEntityRow,
): [KnowledgeEntityRow, KnowledgeEntityRow] {
  if (a.verificationStatus === "verified" && b.verificationStatus !== "verified") {
    return [a, b];
  }
  if (b.verificationStatus === "verified" && a.verificationStatus !== "verified") {
    return [b, a];
  }
  const timeDiff = a.createdAt.getTime() - b.createdAt.getTime();
  if (timeDiff !== 0) {
    return timeDiff < 0 ? [a, b] : [b, a];
  }
  return a.id < b.id ? [a, b] : [b, a];
}
