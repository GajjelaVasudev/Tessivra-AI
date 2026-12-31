import { useState } from "react";
import {
  Activity,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  FileSearch,
  FileText,
  GitCompare,
  LayoutDashboard,
  ListChecks,
  Network,
  PlugZap,
  ShieldCheck,
} from "lucide-react";
import { TessivraLogo } from "@/components/landing/TessivraLogo";
import { cn } from "@/lib/utils";

export type WorkspaceTab =
  | "overview"
  | "knowledge"
  | "documents"
  | "claims"
  | "changes"
  | "impact"
  | "remediation"
  | "org"
  | "integrations"
  | "health";

export interface AppSidebarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  openFindingsCount: number;
  awaitingProposalsCount: number;
}

export function AppSidebar({
  activeTab,
  onSelectTab,
  collapsed,
  onToggleCollapse,
  openFindingsCount,
  awaitingProposalsCount,
}: AppSidebarProps) {
  const [knowledgeOpen, setKnowledgeOpen] = useState(true);
  const [governanceOpen, setGovernanceOpen] = useState(true);

  const isKnowledgeActive =
    activeTab === "knowledge" ||
    activeTab === "documents" ||
    activeTab === "claims" ||
    activeTab === "changes" ||
    activeTab === "impact";

  const isGovernanceActive = activeTab === "remediation" || activeTab === "org";

  const knowledgeItems: Array<{
    id: WorkspaceTab;
    label: string;
    icon: typeof FileText;
    badge?: number;
  }> = [
    { id: "knowledge", label: "Knowledge Base", icon: BookOpen },
    { id: "documents", label: "Documents", icon: FileText },
    { id: "claims", label: "Claims Review", icon: ListChecks },
    { id: "changes", label: "Policy Changes", icon: GitCompare },
    {
      id: "impact",
      label: "Impact Analysis",
      icon: FileSearch,
      ...(openFindingsCount > 0 ? { badge: openFindingsCount } : {}),
    },
  ];

  const governanceItems: Array<{
    id: WorkspaceTab;
    label: string;
    icon: typeof ClipboardCheck;
    badge?: number;
  }> = [
    {
      id: "remediation",
      label: "Remediation",
      icon: ClipboardCheck,
      ...(awaitingProposalsCount > 0 ? { badge: awaitingProposalsCount } : {}),
    },
    { id: "org", label: "Organizational Intelligence", icon: Network },
  ];

  return (
    <aside
      data-testid="app-sidebar"
      data-collapsed={collapsed ? "true" : "false"}
      aria-label="Primary navigation"
      className={cn(
        "floating-sidebar sidebar-transition sticky top-4 flex h-[calc(100vh-2rem)] shrink-0 flex-col justify-between p-4",
        collapsed ? "w-[76px] px-3" : "w-[268px]",
      )}
    >
      <div className="flex min-h-0 flex-col gap-5 overflow-y-auto overflow-x-hidden pr-0.5">
        <div
          className={cn(
            "flex items-center justify-between gap-2 px-1",
            collapsed && "flex-col gap-3 px-0",
          )}
        >
          <button
            type="button"
            onClick={() => {
              onSelectTab("overview");
            }}
            className="flex min-w-0 items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70 rounded-xl"
            aria-label="Tessivra AI Dashboard"
          >
            <TessivraLogo size={30} showWordmark={!collapsed} />
          </button>
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#C2A4F4]/18 bg-[#190B2E]/80 text-[#CDC2D6] transition-colors duration-150 hover:border-[#C2A4F4]/40 hover:text-[#F0E8FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70"
          >
            {collapsed ? (
              <ChevronRight className="h-3.5 w-3.5" />
            ) : (
              <ChevronLeft className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        <nav className="flex flex-col gap-1.5" aria-label="Workspace sections">
          {/* Dashboard */}
          <button
            type="button"
            onClick={() => {
              onSelectTab("overview");
            }}
            aria-current={activeTab === "overview" ? "page" : undefined}
            title={collapsed ? "Dashboard" : undefined}
            className={cn(
              "flex items-center gap-3 rounded-full px-3.5 py-2.5 text-sm font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70",
              collapsed && "mx-auto h-11 w-11 justify-center p-0",
              activeTab === "overview"
                ? "sidebar-pill-active text-white"
                : "text-[#CDC2D6] hover:bg-[#221437]/70 hover:text-[#F0E8FF]",
            )}
          >
            <LayoutDashboard className="h-[18px] w-[18px] shrink-0" />
            {!collapsed && <span className="truncate">Dashboard</span>}
          </button>

          {/* Knowledge group */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => {
                if (collapsed) {
                  onSelectTab("impact");
                } else {
                  setKnowledgeOpen((prev) => !prev);
                }
              }}
              aria-expanded={!collapsed ? knowledgeOpen : undefined}
              title={collapsed ? "Knowledge" : undefined}
              className={cn(
                "relative flex w-full items-center justify-between gap-2 rounded-full px-3.5 py-2.5 text-sm font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70",
                collapsed && "mx-auto h-11 w-11 justify-center p-0",
                isKnowledgeActive
                  ? "text-[#F0E8FF] bg-[#190B2E]/85"
                  : "text-[#CDC2D6] hover:bg-[#221437]/60 hover:text-[#F0E8FF]",
              )}
            >
              <span className="flex items-center gap-3">
                <BookOpen className="h-[18px] w-[18px] shrink-0" />
                {!collapsed && <span>Knowledge</span>}
              </span>
              {!collapsed && (
                <span className="flex items-center gap-1.5">
                  {openFindingsCount > 0 && (
                    <span className="inline-flex min-w-[20px] items-center justify-center rounded-full border border-[#E19E41]/45 bg-[#E19E41]/15 px-1.5 py-0.5 font-app-mono text-[10px] font-semibold text-[#F5C57B]">
                      {openFindingsCount}
                    </span>
                  )}
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 text-[#CDC2D6]/70 transition-transform duration-150",
                      !knowledgeOpen && "-rotate-90",
                    )}
                  />
                </span>
              )}
              {collapsed && openFindingsCount > 0 && (
                <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#E19E41] dot-glow-amber" />
              )}
            </button>

            {!collapsed && knowledgeOpen && (
              <div className="ml-2.5 flex flex-col gap-0.5 border-l border-[#342E3D] pl-2.5 pt-0.5">
                {knowledgeItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onSelectTab(item.id);
                      }}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex items-center justify-between gap-1.5 rounded-xl border border-transparent px-2.5 py-2 text-[12px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70",
                        active
                          ? "sidebar-subitem-selected text-[#F0E8FF]"
                          : "text-[#CDC2D6]/85 hover:bg-[#221437]/50 hover:text-[#F0E8FF]",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Icon className="h-3.5 w-3.5 shrink-0 text-[#C2A4F4]/80" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge !== undefined && (
                        <span className="inline-flex min-w-[18px] items-center justify-center rounded-full border border-[#E19E41]/45 bg-[#E19E41]/15 px-1.5 py-0.5 font-app-mono text-[10px] font-semibold text-[#F5C57B]">
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Governance group */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => {
                if (collapsed) {
                  onSelectTab("remediation");
                } else {
                  setGovernanceOpen((prev) => !prev);
                }
              }}
              aria-expanded={!collapsed ? governanceOpen : undefined}
              title={collapsed ? "Governance" : undefined}
              className={cn(
                "relative flex w-full items-center justify-between gap-2 rounded-full px-3.5 py-2.5 text-sm font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70",
                collapsed && "mx-auto h-11 w-11 justify-center p-0",
                isGovernanceActive
                  ? "text-[#F0E8FF] bg-[#190B2E]/85"
                  : "text-[#CDC2D6] hover:bg-[#221437]/60 hover:text-[#F0E8FF]",
              )}
            >
              <span className="flex items-center gap-3">
                <ShieldCheck className="h-[18px] w-[18px] shrink-0" />
                {!collapsed && <span>Governance</span>}
              </span>
              {!collapsed && (
                <span className="flex items-center gap-1.5">
                  {awaitingProposalsCount > 0 && (
                    <span className="inline-flex min-w-[20px] items-center justify-center rounded-full border border-[#C2A4F4]/40 bg-[#8B4AE3]/20 px-1.5 py-0.5 font-app-mono text-[10px] font-semibold text-[#F0E8FF]">
                      {awaitingProposalsCount}
                    </span>
                  )}
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 text-[#CDC2D6]/70 transition-transform duration-150",
                      !governanceOpen && "-rotate-90",
                    )}
                  />
                </span>
              )}
              {collapsed && awaitingProposalsCount > 0 && (
                <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#8B4AE3] dot-glow-violet" />
              )}
            </button>

            {!collapsed && governanceOpen && (
              <div className="ml-2.5 flex flex-col gap-0.5 border-l border-[#342E3D] pl-2.5 pt-0.5">
                {governanceItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onSelectTab(item.id);
                      }}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex items-center justify-between gap-1.5 rounded-xl border border-transparent px-2.5 py-2 text-[12px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70",
                        active
                          ? "sidebar-subitem-selected text-[#F0E8FF]"
                          : "text-[#CDC2D6]/85 hover:bg-[#221437]/50 hover:text-[#F0E8FF]",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Icon className="h-3.5 w-3.5 shrink-0 text-[#C2A4F4]/80" />
                        <span className="whitespace-nowrap">{item.label}</span>
                      </span>
                      {item.badge !== undefined && (
                        <span className="inline-flex min-w-[18px] items-center justify-center rounded-full border border-[#C2A4F4]/40 bg-[#8B4AE3]/20 px-1.5 py-0.5 font-app-mono text-[10px] font-semibold text-[#F0E8FF]">
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Integrations */}
          <button
            type="button"
            onClick={() => {
              onSelectTab("integrations");
            }}
            aria-current={activeTab === "integrations" ? "page" : undefined}
            title={collapsed ? "Integrations" : undefined}
            className={cn(
              "flex items-center gap-3 rounded-full px-3.5 py-2.5 text-sm font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70",
              collapsed && "mx-auto h-11 w-11 justify-center p-0",
              activeTab === "integrations"
                ? "sidebar-pill-active text-white"
                : "text-[#CDC2D6] hover:bg-[#221437]/70 hover:text-[#F0E8FF]",
            )}
          >
            <PlugZap className="h-[18px] w-[18px] shrink-0" />
            {!collapsed && <span className="truncate">Integrations</span>}
          </button>
        </nav>
      </div>

      {/* Bottom workspace utility (System Health only — Settings intentionally hidden until implemented) */}
      <div className="border-t border-[#342E3D]/70 pt-3">
        <button
          type="button"
          onClick={() => {
            onSelectTab("health");
          }}
          aria-current={activeTab === "health" ? "page" : undefined}
          title={collapsed ? "System Health" : undefined}
          className={cn(
            "flex w-full items-center gap-3 rounded-full px-3.5 py-2.5 text-sm font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B4AE3]/70",
            collapsed && "mx-auto h-11 w-11 justify-center p-0",
            activeTab === "health"
              ? "sidebar-pill-active text-white"
              : "text-[#CDC2D6] hover:bg-[#221437]/70 hover:text-[#F0E8FF]",
          )}
        >
          <Activity className="h-[18px] w-[18px] shrink-0" />
          {!collapsed && <span className="truncate">System Health</span>}
        </button>
      </div>
    </aside>
  );
}
