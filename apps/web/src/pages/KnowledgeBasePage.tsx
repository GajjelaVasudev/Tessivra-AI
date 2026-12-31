import { useCallback, useEffect, useState } from "react";
import { BookOpen, Search } from "lucide-react";
import { GlassButton } from "@/components/shell/GlassButton";
import {
  ObsidianEmptyState,
  ObsidianErrorState,
  ObsidianLoadingState,
} from "@/components/shell/StateNotice";
import { StatusBadge } from "@/components/shell/StatusBadge";
import {
  listKnowledgeEntities,
  listKnowledgeRelationships,
  searchKnowledge,
  type KnowledgeEntityItem,
  type KnowledgeRelationshipItem,
  type KnowledgeSearchHitItem,
} from "@/lib/api";

export function KnowledgeBasePage() {
  const [entities, setEntities] = useState<KnowledgeEntityItem[]>([]);
  const [relationships, setRelationships] = useState<KnowledgeRelationshipItem[]>([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<KnowledgeSearchHitItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadBase = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const [ent, rel] = await Promise.all([
        listKnowledgeEntities(undefined, signal),
        listKnowledgeRelationships(undefined, signal),
      ]);
      if (!signal?.aborted) {
        setEntities(ent);
        setRelationships(rel);
      }
    } catch (err: unknown) {
      if (!signal?.aborted) {
        setError(err instanceof Error ? err.message : "Failed to load knowledge base");
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadBase(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadBase]);

  const handleSearch = async () => {
    const trimmed = query.trim();
    if (!trimmed) {
      setHits(null);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const res = await searchKnowledge({ q: trimmed, mode: "hybrid" });
      setHits(res.items);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Knowledge search failed");
    } finally {
      setSearching(false);
    }
  };

  if (loading) return <ObsidianLoadingState label="Loading knowledge base..." />;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-[28px] font-bold tracking-[-0.5px] text-[#F0E8FF]">Knowledge Base</h1>
        <p className="text-sm text-[#CDC2D6]">
          Search indexed claims via /api/knowledge/search and browse extracted entities and
          relationships.
        </p>
      </div>

      {error && <ObsidianErrorState message={error} onRetry={() => void loadBase()} />}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSearch();
        }}
        className="flex flex-wrap gap-2.5"
      >
        <div className="relative flex-1 min-w-[240px]">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#C2A4F4]/80" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            placeholder="Search indexed claims & knowledge..."
            className="obsidian-input w-full rounded-full py-2.5 pl-10 pr-4 text-sm"
          />
        </div>
        <GlassButton type="submit" variant="primary" disabled={searching}>
          {searching ? "Searching..." : "Search claims"}
        </GlassButton>
      </form>

      {hits !== null && (
        <section className="luminous-card space-y-3 rounded-2xl p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F0E8FF]">Search results ({hits.length})</h2>
            <button
              type="button"
              onClick={() => {
                setHits(null);
              }}
              className="text-xs text-[#C2A4F4] hover:underline"
            >
              Clear
            </button>
          </div>
          {hits.length === 0 ? (
            <p className="text-xs text-[#CDC2D6]/75">No matching indexed claims found.</p>
          ) : (
            <ul className="space-y-2">
              {hits.map((hit) => (
                <li
                  key={hit.claim.id}
                  className="rounded-xl border border-[#C2A4F4]/14 bg-[#120822]/85 p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#F0E8FF]">
                      {hit.claim.documentFilename}
                    </span>
                    <StatusBadge tone="violet">{hit.claim.category.replace(/_/g, " ")}</StatusBadge>
                  </div>
                  <p className="mt-1.5 text-xs text-[#CDC2D6]">{hit.claim.claimStatement}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="luminous-card space-y-3 rounded-2xl p-5">
          <h2 className="text-sm font-semibold text-[#F0E8FF]">
            Extracted Entities ({entities.length})
          </h2>
          {entities.length === 0 ? (
            <ObsidianEmptyState
              icon={<BookOpen className="h-5 w-5" />}
              title="No entities extracted yet"
              description="Upload and parse organizational documents to populate entities."
            />
          ) : (
            <ul className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
              {entities.map((ent) => (
                <li
                  key={ent.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[#C2A4F4]/12 bg-[#120822]/75 px-3.5 py-2.5 text-xs"
                >
                  <span className="truncate font-semibold text-[#F0E8FF]">{ent.canonicalName}</span>
                  <StatusBadge tone="muted">{ent.entityType.replace(/_/g, " ")}</StatusBadge>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="luminous-card space-y-3 rounded-2xl p-5">
          <h2 className="text-sm font-semibold text-[#F0E8FF]">
            Relationships ({relationships.length})
          </h2>
          {relationships.length === 0 ? (
            <p className="py-8 text-center text-xs text-[#CDC2D6]/75">
              No knowledge relationships recorded yet.
            </p>
          ) : (
            <ul className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
              {relationships.slice(0, 40).map((rel) => (
                <li
                  key={rel.id}
                  className="space-y-1 rounded-xl border border-[#C2A4F4]/12 bg-[#120822]/75 px-3.5 py-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-app-mono text-[11px] text-[#C2A4F4]">
                      {rel.relationType.replace(/_/g, " ")}
                    </span>
                    <StatusBadge
                      tone={
                        rel.status === "confirmed"
                          ? "emerald"
                          : rel.status === "rejected"
                            ? "red"
                            : "violet"
                      }
                    >
                      {rel.status}
                    </StatusBadge>
                  </div>
                  <p className="line-clamp-2 text-[11px] text-[#CDC2D6]/85">
                    {rel.rationale ??
                      rel.sourceClaimStatement ??
                      rel.sourceDocumentFilename ??
                      "Linked knowledge relation"}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
