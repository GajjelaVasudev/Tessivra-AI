import type {
  KnowledgeEntityRow,
  KnowledgeRelationType,
  KnowledgeRelationshipRow,
} from "../db/schema.js";

export type DependencyDirection = "downstream" | "upstream" | "both";

export interface DependencyHop {
  relationshipId: string;
  relationType: string;
  fromEntityId: string;
  fromEntityName: string;
  fromEntityType: string;
  toEntityId: string;
  toEntityName: string;
  toEntityType: string;
  direction: "outgoing" | "incoming";
  status: string;
  verified: boolean;
  confidence: number;
  sourceDocumentId: string | null;
  verbatimQuote: string | null;
  rationale: string | null;
}

export interface DependencyPathResult {
  targetEntityId: string;
  targetEntityName: string;
  targetEntityType: string;
  depth: number;
  propagatedConfidence: number;
  allVerified: boolean;
  hasUnverifiedHops: boolean;
  hops: DependencyHop[];
  explanation: string;
}

export interface DependencyTraversalResult {
  rootEntityId: string;
  rootEntityName: string;
  rootEntityType: string;
  direction: DependencyDirection;
  maxDepth: number;
  asOfDate: string | null;
  truncated: boolean;
  directCount: number;
  downstreamCount: number;
  paths: DependencyPathResult[];
}

export interface DependencyTraversalInput {
  organizationId: string;
  rootEntityId: string;
  entities: KnowledgeEntityRow[];
  relationships: KnowledgeRelationshipRow[];
  direction?: DependencyDirection;
  maxDepth?: number;
  maxPaths?: number;
  relationTypes?: KnowledgeRelationType[];
  includeUnverified?: boolean;
  asOfDate?: Date | null;
}

function isEffectiveAt(rel: KnowledgeRelationshipRow, asOfDate?: Date | null): boolean {
  if (!asOfDate) return true;
  if (rel.validFrom && rel.validFrom.getTime() > asOfDate.getTime()) return false;
  if (rel.validUntil && rel.validUntil.getTime() <= asOfDate.getTime()) return false;
  return true;
}

function formatRelationLabel(relType: string): string {
  return relType.replace(/_/g, " ");
}

/**
 * Deterministic, bounded, cycle-safe multi-hop dependency traversal over PostgreSQL
 * knowledge graph entities and relationships. Strictly tenant-scoped.
 */
export function traverseOrganizationalDependencies(
  input: DependencyTraversalInput,
): DependencyTraversalResult {
  const maxDepth = Math.max(1, Math.min(6, input.maxDepth ?? 4));
  const maxPaths = Math.max(1, Math.min(200, input.maxPaths ?? 100));
  const direction: DependencyDirection = input.direction ?? "downstream";
  const includeUnverified = input.includeUnverified ?? true;
  const allowedTypes =
    input.relationTypes && input.relationTypes.length > 0 ? new Set(input.relationTypes) : null;

  const entityById = new Map<string, KnowledgeEntityRow>();
  for (const ent of input.entities) {
    if (ent.organizationId === input.organizationId) {
      entityById.set(ent.id, ent);
    }
  }

  const root = entityById.get(input.rootEntityId);
  if (!root) {
    return {
      rootEntityId: input.rootEntityId,
      rootEntityName: "Unknown entity",
      rootEntityType: "unknown",
      direction,
      maxDepth,
      asOfDate: input.asOfDate ? input.asOfDate.toISOString() : null,
      truncated: false,
      directCount: 0,
      downstreamCount: 0,
      paths: [],
    };
  }

  // Build adjacency lists strictly for organization-owned, entity-to-entity relationships
  const outgoing = new Map<string, KnowledgeRelationshipRow[]>();
  const incoming = new Map<string, KnowledgeRelationshipRow[]>();

  for (const rel of input.relationships) {
    if (rel.organizationId !== input.organizationId) continue;
    if (rel.status === "rejected" || rel.status === "superseded") continue;
    if (!includeUnverified && rel.status !== "confirmed") continue;
    if (allowedTypes && !allowedTypes.has(rel.relationType as KnowledgeRelationType)) continue;
    if (!isEffectiveAt(rel, input.asOfDate)) continue;
    if (!rel.sourceEntityId || !rel.targetEntityId) continue;
    if (!entityById.has(rel.sourceEntityId) || !entityById.has(rel.targetEntityId)) continue;

    const outList = outgoing.get(rel.sourceEntityId) ?? [];
    outList.push(rel);
    outgoing.set(rel.sourceEntityId, outList);

    const inList = incoming.get(rel.targetEntityId) ?? [];
    inList.push(rel);
    incoming.set(rel.targetEntityId, inList);
  }

  interface QueueNode {
    entityId: string;
    hops: DependencyHop[];
    visited: Set<string>;
    confidence: number;
  }

  const queue: QueueNode[] = [
    {
      entityId: root.id,
      hops: [],
      visited: new Set([root.id]),
      confidence: 1,
    },
  ];
  const seenPathSignatures = new Set<string>();
  const paths: DependencyPathResult[] = [];
  let truncated = false;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    if (current.hops.length >= maxDepth) continue;

    const candidates: Array<{ rel: KnowledgeRelationshipRow; dir: "outgoing" | "incoming" }> = [];
    if (direction === "downstream" || direction === "both") {
      for (const rel of outgoing.get(current.entityId) ?? []) {
        candidates.push({ rel, dir: "outgoing" });
      }
    }
    if (direction === "upstream" || direction === "both") {
      for (const rel of incoming.get(current.entityId) ?? []) {
        candidates.push({ rel, dir: "incoming" });
      }
    }

    for (const { rel, dir } of candidates) {
      const nextEntityId = dir === "outgoing" ? rel.targetEntityId : rel.sourceEntityId;
      if (!nextEntityId || current.visited.has(nextEntityId)) continue;

      const fromEnt = entityById.get(current.entityId);
      const toEnt = entityById.get(nextEntityId);
      if (!fromEnt || !toEnt) continue;

      const edgeConfidence =
        rel.confidence !== null && Number.isFinite(rel.confidence)
          ? Math.max(0.1, Math.min(1, rel.confidence))
          : 0.6;
      const nextConfidence = Math.round(current.confidence * edgeConfidence * 100) / 100;
      const verified = rel.status === "confirmed";

      const hop: DependencyHop = {
        relationshipId: rel.id,
        relationType: rel.relationType,
        fromEntityId: fromEnt.id,
        fromEntityName: fromEnt.canonicalName,
        fromEntityType: fromEnt.entityType,
        toEntityId: toEnt.id,
        toEntityName: toEnt.canonicalName,
        toEntityType: toEnt.entityType,
        direction: dir,
        status: rel.status,
        verified,
        confidence: edgeConfidence,
        sourceDocumentId: rel.documentId ?? rel.sourceDocumentId ?? null,
        verbatimQuote: rel.verbatimQuote ?? null,
        rationale: rel.rationale ?? null,
      };

      const nextHops = [...current.hops, hop];
      const signature = nextHops.map((h) => `${h.relationshipId}:${h.toEntityId}`).join(">");
      if (seenPathSignatures.has(signature)) continue;
      seenPathSignatures.add(signature);

      if (paths.length >= maxPaths) {
        truncated = true;
        break;
      }

      const allVerified = nextHops.every((h) => h.verified);
      const explanation = [
        root.canonicalName,
        ...nextHops.map(
          (h) =>
            `${h.direction === "outgoing" ? "→" : "←"} [${formatRelationLabel(h.relationType)}${h.verified ? "" : " (unverified)"}] ${h.toEntityName}`,
        ),
      ].join(" ");

      paths.push({
        targetEntityId: toEnt.id,
        targetEntityName: toEnt.canonicalName,
        targetEntityType: toEnt.entityType,
        depth: nextHops.length,
        propagatedConfidence: nextConfidence,
        allVerified,
        hasUnverifiedHops: !allVerified,
        hops: nextHops,
        explanation,
      });

      if (nextHops.length < maxDepth) {
        const nextVisited = new Set(current.visited);
        nextVisited.add(nextEntityId);
        queue.push({
          entityId: nextEntityId,
          hops: nextHops,
          visited: nextVisited,
          confidence: nextConfidence,
        });
      }
    }

    if (truncated) break;
  }

  paths.sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    if (b.propagatedConfidence !== a.propagatedConfidence) {
      return b.propagatedConfidence - a.propagatedConfidence;
    }
    return a.targetEntityName.localeCompare(b.targetEntityName);
  });

  const directCount = paths.filter((p) => p.depth === 1).length;
  return {
    rootEntityId: root.id,
    rootEntityName: root.canonicalName,
    rootEntityType: root.entityType,
    direction,
    maxDepth,
    asOfDate: input.asOfDate ? input.asOfDate.toISOString() : null,
    truncated,
    directCount,
    downstreamCount: paths.length,
    paths,
  };
}
