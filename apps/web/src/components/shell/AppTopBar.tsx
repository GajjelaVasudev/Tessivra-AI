import { useEffect, useRef, useState } from "react";
import { Bell, Building2, ClipboardCheck, FileWarning, LogOut, Search, X } from "lucide-react";
import {
  searchKnowledge,
  type KnowledgeSearchHitItem,
  type SessionContextPayload,
} from "@/lib/api";
import type { DashboardNotificationItem } from "@/lib/dashboard-api";
import { StatusBadge } from "./StatusBadge";

function getInitials(name: string, email: string): string {
  const source = name.trim() || email.trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export interface AppTopBarProps {
  session: SessionContextPayload;
  notifications: DashboardNotificationItem[];
  onSwitchOrg: (orgId: string) => void;
  onSignOut: () => void;
  onSelectNotification: (item: DashboardNotificationItem) => void;
  onSelectSearchHit: (hit: KnowledgeSearchHitItem) => void;
}

export function AppTopBar({
  session,
  notifications,
  onSwitchOrg,
  onSignOut,
  onSelectNotification,
  onSelectSearchHit,
}: AppTopBarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<KnowledgeSearchHitItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const notifRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const canSearchKnowledge = Boolean(session.permissions.knowledge?.includes("read"));

  // Cmd+K / Ctrl+K shortcut for indexed claims search
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (!canSearchKnowledge) return;
        event.preventDefault();
        setSearchOpen((prev) => !prev);
      } else if (event.key === "Escape") {
        setSearchOpen(false);
        setNotifOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [canSearchKnowledge]);

  useEffect(() => {
    if (searchOpen) {
      inputRef.current?.focus();
    }
  }, [searchOpen]);

  // Outside click closes Notifications popover
  useEffect(() => {
    if (!notifOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(event.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [notifOpen]);

  // Real debounced query to /api/knowledge/search only
  useEffect(() => {
    if (!searchOpen || !canSearchKnowledge) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearchError(null);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      setSearching(true);
      setSearchError(null);
      void searchKnowledge({ q: trimmed, mode: "hybrid" }, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) {
            setResults(res.items.slice(0, 10));
          }
        })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) {
            setSearchError(err instanceof Error ? err.message : "Search failed");
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setSearching(false);
          }
        });
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, searchOpen, canSearchKnowledge]);

  const activeOrg = session.activeOrganization;
  const user = session.user;

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3 pb-6">
        <div className="flex flex-wrap items-center gap-3">
          {activeOrg && (
            <div className="flex items-center gap-2 rounded-full border border-[#C2A4F4]/18 bg-[#120822]/90 px-3.5 py-1.5 text-xs">
              <Building2 className="h-3.5 w-3.5 text-[#C2A4F4]" />
              {session.memberships.length > 1 ? (
                <select
                  aria-label="Active organization"
                  value={activeOrg.id}
                  onChange={(e) => {
                    onSwitchOrg(e.target.value);
                  }}
                  className="bg-transparent font-semibold text-[#F0E8FF] outline-none"
                >
                  {session.memberships.map((m) => (
                    <option key={m.organizationId} value={m.organizationId}>
                      {m.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="font-semibold text-[#F0E8FF]">{activeOrg.name}</span>
              )}
              <StatusBadge tone="violet">{activeOrg.role}</StatusBadge>
            </div>
          )}

          {canSearchKnowledge && (
            <button
              type="button"
              onClick={() => {
                setSearchOpen(true);
              }}
              aria-label="Search indexed claims and knowledge"
              className="flex min-w-[240px] items-center justify-between gap-3 rounded-full border border-[#C2A4F4]/16 bg-[#120822]/85 px-4 py-1.5 text-xs text-[#CDC2D6]/75 transition-colors duration-150 hover:border-[#8B4AE3]/50 hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70 sm:min-w-[290px]"
            >
              <span className="flex items-center gap-2 truncate">
                <Search className="h-3.5 w-3.5 shrink-0 text-[#C2A4F4]/80" />
                <span className="truncate">Search indexed claims &amp; knowledge...</span>
              </span>
              <kbd className="rounded border border-[#342E3D] bg-[#190B2E] px-1.5 py-0.5 font-app-mono text-[10px] text-[#CDC2D6]/80">
                ⌘K
              </kbd>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          {/* Notifications: strictly items awaiting review (no fake read/unread state) */}
          <div className="relative" ref={notifRef}>
            <button
              type="button"
              onClick={() => {
                setNotifOpen((prev) => !prev);
              }}
              aria-expanded={notifOpen}
              aria-label="Items awaiting review"
              className="relative flex h-9 w-9 items-center justify-center rounded-full border border-[#C2A4F4]/18 bg-[#120822]/90 text-[#CDC2D6] transition-colors duration-150 hover:border-[#8B4AE3]/55 hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70"
            >
              <Bell className="h-4 w-4" />
              {notifications.length > 0 && (
                <span className="absolute -right-0.5 -top-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full border border-[#07030F] bg-[#E19E41] px-1 py-0.2 font-app-mono text-[10px] font-bold text-[#190B2E]">
                  {notifications.length}
                </span>
              )}
            </button>

            {notifOpen && (
              <div
                role="region"
                aria-label="Awaiting review notifications"
                className="graphite-popover absolute right-0 top-11 z-40 w-[340px] origin-top-right rounded-2xl p-3"
              >
                <div className="flex items-center justify-between border-b border-[#342E3D]/70 px-1 pb-2">
                  <div>
                    <div className="text-xs font-semibold text-[#F0E8FF]">Awaiting review</div>
                    <div className="text-[11px] text-[#CDC2D6]/70">
                      Open findings and proposals needing action
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setNotifOpen(false);
                    }}
                    aria-label="Close notifications"
                    className="rounded-full p-1 text-[#CDC2D6]/70 hover:bg-[#221437] hover:text-[#F0E8FF]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {notifications.length === 0 ? (
                  <p className="px-2 py-6 text-center text-xs text-[#CDC2D6]/75">
                    Nothing is currently awaiting your review.
                  </p>
                ) : (
                  <ul className="mt-2 max-h-80 space-y-1 overflow-y-auto">
                    {notifications.map((n) => (
                      <li key={n.id}>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectNotification(n);
                            setNotifOpen(false);
                          }}
                          className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors duration-150 hover:bg-[#221437]/80"
                        >
                          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[#C2A4F4]/20 bg-[#190B2E]">
                            {n.kind === "impact_finding" ? (
                              <FileWarning className="h-3.5 w-3.5 text-[#E19E41]" />
                            ) : (
                              <ClipboardCheck className="h-3.5 w-3.5 text-[#C2A4F4]" />
                            )}
                          </span>
                          <div className="min-w-0 space-y-0.5">
                            <div className="truncate text-xs font-semibold text-[#F0E8FF]">
                              {n.title}
                            </div>
                            <div className="line-clamp-2 text-[11px] text-[#CDC2D6]/80">
                              {n.detail}
                            </div>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          {user && (
            <div className="flex items-center gap-2 rounded-full border border-[#C2A4F4]/18 bg-[#120822]/90 pl-1.5 pr-3 py-1">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-[#7935D1] to-[#4A1D78] text-[11px] font-bold text-white">
                {getInitials(user.name, user.email)}
              </span>
              <span className="hidden max-w-[140px] truncate text-xs font-semibold text-[#F0E8FF] sm:inline">
                {user.name || user.email}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={onSignOut}
            className="flex h-9 items-center gap-1.5 rounded-full border border-[#C2A4F4]/16 bg-[#120822]/90 px-3 text-xs font-semibold text-[#CDC2D6] transition-colors duration-150 hover:border-[#C2A4F4]/35 hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        </div>
      </header>

      {/* Search modal backed exclusively by GET /api/knowledge/search */}
      {searchOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Search indexed claims and knowledge"
          className="fixed inset-0 z-50 flex items-start justify-center bg-[#07030F]/75 px-4 pt-20 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSearchOpen(false);
          }}
        >
          <div className="graphite-popover w-full max-w-xl rounded-2xl p-4">
            <div className="flex items-center gap-3 border-b border-[#342E3D]/80 pb-3">
              <Search className="h-4 w-4 text-[#C2A4F4]" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                }}
                placeholder="Search indexed claims & knowledge..."
                className="w-full bg-transparent text-sm text-[#F0E8FF] placeholder:text-[#CDC2D6]/55 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(false);
                }}
                className="rounded border border-[#342E3D] px-1.5 py-0.5 font-app-mono text-[10px] text-[#CDC2D6]/80 hover:border-[#C2A4F4]/40"
              >
                ESC
              </button>
            </div>

            <div className="mt-2 flex items-center justify-between px-1 text-[11px] text-[#CDC2D6]/70">
              <span>Searches indexed claims via /api/knowledge/search</span>
              {searching && <span>Searching...</span>}
            </div>

            <div className="mt-3 max-h-80 overflow-y-auto">
              {searchError && (
                <p className="rounded-xl border border-[#FF5449]/35 bg-[#FF5449]/10 p-3 text-xs text-[#FFA19B]">
                  {searchError}
                </p>
              )}
              {!searchError && query.trim().length < 2 && (
                <p className="py-6 text-center text-xs text-[#CDC2D6]/70">
                  Type at least 2 characters to search indexed claims and knowledge.
                </p>
              )}
              {!searchError && query.trim().length >= 2 && !searching && results.length === 0 && (
                <p className="py-6 text-center text-xs text-[#CDC2D6]/70">
                  No matching indexed claims found.
                </p>
              )}
              {results.length > 0 && (
                <ul className="space-y-1">
                  {results.map((hit) => (
                    <li key={hit.claim.id}>
                      <button
                        type="button"
                        onClick={() => {
                          onSelectSearchHit(hit);
                          setSearchOpen(false);
                        }}
                        className="flex w-full flex-col gap-1 rounded-xl border border-transparent px-3 py-2.5 text-left transition-colors duration-150 hover:border-[#8B4AE3]/40 hover:bg-[#221437]/70"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[#F0E8FF]">
                            {hit.claim.documentFilename}
                          </span>
                          <StatusBadge tone="violet">
                            {hit.claim.category.replace(/_/g, " ")}
                          </StatusBadge>
                        </div>
                        <p className="line-clamp-2 text-xs text-[#CDC2D6]">
                          {hit.claim.claimStatement}
                        </p>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
