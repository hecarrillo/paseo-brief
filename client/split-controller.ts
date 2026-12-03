import { settingsRpc } from "@getpaseo/plugin";
import type {
  PluginButtonRegistration,
  PluginClientContext,
  PluginLayoutTab,
  PluginTabPlacement,
  PluginWorkspaceLayout,
  PluginWorkspaceLayoutState,
} from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { listBriefSummariesRpc } from "../shared/contracts";
import type { BriefSummary } from "../shared/schema";
import {
  companionSettingsSchema,
  DEFAULT_COMPANION_SETTINGS,
  type CompanionSettings,
} from "../shared/settings";
import { isNarrowViewport } from "./web";

const companionRpc = settingsRpc("companion");

export type WorkspaceLayoutGetter = (workspaceId: string) => PluginWorkspaceLayout | null;

let activeLayoutGetter: WorkspaceLayoutGetter = () => null;

export function setClientLayoutGetter(getter: WorkspaceLayoutGetter): void {
  activeLayoutGetter = getter;
}

export function getClientLayout(workspaceId: string): PluginWorkspaceLayout | null {
  return activeLayoutGetter(workspaceId);
}

export function isBriefPanelId(panelId: string): boolean {
  return (
    panelId === "brief" ||
    panelId === "agent-brief" ||
    panelId.endsWith("/brief") ||
    panelId.endsWith("/agent-brief")
  );
}

export function isCompanionBriefPanelId(panelId: string): boolean {
  return panelId === "brief" || panelId.endsWith("/brief");
}

export function findBriefTab(state: PluginWorkspaceLayoutState): PluginLayoutTab | null {
  return state.tabs.find((tab) => isBriefPanelId(tab.panelId)) ?? null;
}

export function findCompanionBriefTab(state: PluginWorkspaceLayoutState): PluginLayoutTab | null {
  return state.tabs.find((tab) => isCompanionBriefPanelId(tab.panelId)) ?? null;
}

/**
 * Finds the active `paseo/agent` tab in a main pane that does NOT hold the Brief tab.
 * Never reads `focusedTabId` so clicking inside the Brief never drops its active agent target.
 */
export function findCompanionAgentId(
  state: PluginWorkspaceLayoutState,
  briefTabId?: string | null,
): string | null {
  const briefTab = briefTabId
    ? state.tabs.find((t) => t.id === briefTabId) ?? findCompanionBriefTab(state)
    : findCompanionBriefTab(state);
  const briefPaneId = briefTab?.paneId ?? null;

  const tabById = new Map(state.tabs.map((t) => [t.id, t]));
  const otherMainPanes = state.panes.filter(
    (p) => p.kind === "main" && (briefPaneId === null || p.id !== briefPaneId),
  );

  // 1. Prefer the active tab of another main pane if it is an agent chat tab.
  for (const pane of otherMainPanes) {
    if (!pane.activeTabId) continue;
    const activeTab = tabById.get(pane.activeTabId);
    if (activeTab?.panelId === "paseo/agent" && typeof activeTab.params.agentId === "string") {
      return activeTab.params.agentId;
    }
  }

  // 2. Fallback: any open agent chat tab in another main pane.
  for (const pane of otherMainPanes) {
    for (const tabId of pane.tabIds) {
      const tab = tabById.get(tabId);
      if (tab?.panelId === "paseo/agent" && typeof tab.params.agentId === "string") {
        return tab.params.agentId;
      }
    }
  }

  // 3. Fallback when Brief shares the only main pane (e.g. narrow layout): most recent agent tab.
  for (const tab of state.tabs) {
    if (tab.panelId === "paseo/agent" && typeof tab.params.agentId === "string") {
      return tab.params.agentId;
    }
  }

  return null;
}

/**
 * React hook for `BriefPanel` to follow the active agent chat tab in the sibling pane on Paseo 0.19+.
 * Returns `null` safely on Paseo 0.18 or when no layout handle is available.
 */
export function useCompanionAgentId(
  workspaceId: string,
  briefTabId?: string,
  enabled = true,
): string | null {
  const [agentId, setAgentId] = useState<string | null>(() => {
    if (!enabled) return null;
    const layout = activeLayoutGetter(workspaceId);
    if (!layout) return null;
    try {
      return findCompanionAgentId(layout.get(), briefTabId);
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (!enabled) {
      setAgentId(null);
      return;
    }
    const layout = activeLayoutGetter(workspaceId);
    if (!layout) {
      setAgentId(null);
      return;
    }
    const sync = () => {
      try {
        const next = findCompanionAgentId(layout.get(), briefTabId);
        setAgentId((prev) => (prev === next ? prev : next));
      } catch {
        // Ignore unavailable workspace state.
      }
    };
    sync();
    return layout.subscribe(sync);
  }, [workspaceId, briefTabId, enabled]);

  return agentId;
}

function chooseSplitPlacement(state: PluginWorkspaceLayoutState): PluginTabPlacement {
  const mainPanes = state.panes.filter((p) => p.kind === "main");
  if (mainPanes.length === 0) {
    return { type: "beside" };
  }

  const tabById = new Map(state.tabs.map((t) => [t.id, t]));
  const agentPane =
    mainPanes.find((pane) => {
      const active = pane.activeTabId ? tabById.get(pane.activeTabId) : null;
      return active?.panelId === "paseo/agent";
    }) ??
    mainPanes.find((pane) =>
      pane.tabIds.some((id) => tabById.get(id)?.panelId === "paseo/agent"),
    ) ??
    mainPanes.find((pane) => pane.id === state.focusedPaneId) ??
    mainPanes[0];

  // If a second main pane already exists, place the Brief inside it rather than creating a third pane.
  if (mainPanes.length >= 2) {
    const otherPane = mainPanes.find((pane) => pane.id !== agentPane.id) ?? mainPanes[1];
    return { type: "pane", paneId: otherPane.id };
  }

  return {
    type: "split",
    paneId: agentPane.id,
    side: "right",
    size: 0.5,
  };
}

export function openBriefInSplit(
  client: PluginClientContext,
  workspaceId: string,
  options?: {
    briefId?: string;
    agentId?: string;
    intent?: "reveal" | "background";
    pinAgent?: boolean;
  },
): boolean {
  const intent = options?.intent ?? "reveal";
  const wantsPinnedAgent = Boolean(
    options?.pinAgent && options?.agentId && options?.briefId && options.briefId !== "branch",
  );

  if (typeof client.workspaceLayout !== "function") {
    if (typeof client.openPanel === "function") {
      if (wantsPinnedAgent && options?.agentId) {
        client.openPanel("agent-brief", { workspaceId, agentId: options.agentId });
      } else {
        client.openPanel("brief", { workspaceId });
      }
      return true;
    }
    return false;
  }

  try {
    const layout = client.workspaceLayout(workspaceId);
    const state = layout.get();

    // If the workspace isn't loaded into the client yet, fall back for explicit user opens only.
    if (state.panes.length === 0 && state.tabs.length === 0) {
      if (intent === "reveal" && typeof client.openPanel === "function") {
        if (wantsPinnedAgent && options?.agentId) {
          client.openPanel("agent-brief", { workspaceId, agentId: options.agentId });
        } else {
          client.openPanel("brief", { workspaceId });
        }
        return true;
      }
      return false;
    }

    if (!wantsPinnedAgent) {
      const existing = findCompanionBriefTab(state);
      if (existing) {
        if (intent === "reveal") {
          layout.focus(existing.id);
        }
        return true;
      }
    }

    const placement = chooseSplitPlacement(state);
    const target =
      wantsPinnedAgent && options?.agentId
        ? { panelId: "agent-brief", params: { agentId: options.agentId } }
        : { panelId: "brief" };

    try {
      layout.open(target, { placement, intent });
      return true;
    } catch {
      try {
        layout.open(target, { placement: { type: "beside" }, intent });
        return true;
      } catch {
        if (intent === "reveal" && typeof client.openPanel === "function") {
          client.openPanel("brief", { workspaceId });
          return true;
        }
        return false;
      }
    }
  } catch {
    if (intent === "reveal" && typeof client.openPanel === "function") {
      client.openPanel("brief", { workspaceId });
      return true;
    }
    return false;
  }
}

function waitingCountFromSummary(summary?: BriefSummary): number {
  if (!summary) return 0;
  return (
    Math.max(summary.openQuestions, summary.needsCallDecisions) +
    summary.failedDeliveries +
    (summary.grillReadyToLock ? 1 : 0)
  );
}

/**
 * Coordinates per-workspace Brief header buttons, 50/50 companion auto-open, and dismissal memory.
 * Gracefully degrades to header-button manual open on Paseo 0.18 hosts without `workspaceLayout`.
 */
export function startCompanionSplitController(client: PluginClientContext): () => void {
  const hasLayoutApi = typeof client.workspaceLayout === "function";
  setClientLayoutGetter(hasLayoutApi ? (id) => client.workspaceLayout(id) : () => null);

  let disposed = false;
  let settings: CompanionSettings = { ...DEFAULT_COMPANION_SETTINGS };
  let settingsRevision = "";
  let settingsLoaded = false;

  const summaries = new Map<string, BriefSummary>();
  const workspaceIds = new Set<string>();
  const headerButtons = new Map<string, PluginButtonRegistration<string>>();
  const layoutUnsubscribes = new Map<string, () => void>();
  const wasBriefOpen = new Map<string, boolean>();
  const pluginClosing = new Set<string>();
  const autoOpenedThisSession = new Set<string>();

  async function loadSettings(): Promise<void> {
    try {
      const res = await client.rpc(companionRpc.read, {});
      if (disposed) return;
      if (res.status === "ready") {
        const parsed = companionSettingsSchema.safeParse(res.values);
        if (parsed.success) {
          settings = parsed.data;
          settingsRevision = res.revision;
          settingsLoaded = true;
        }
      }
    } catch {
      // Keep defaults on older hosts or transient errors.
      settingsLoaded = true;
    }
  }

  async function saveDismissed(workspaceId: string, dismissed: boolean): Promise<void> {
    const nextSet = new Set(settings.dismissedWorkspaceIds);
    if (dismissed) {
      nextSet.add(workspaceId);
    } else {
      nextSet.delete(workspaceId);
    }
    const nextIds = [...nextSet];
    const unchanged =
      nextIds.length === settings.dismissedWorkspaceIds.length &&
      nextIds.every((id, idx) => id === settings.dismissedWorkspaceIds[idx]);
    if (unchanged) return;

    settings = { ...settings, dismissedWorkspaceIds: nextIds };

    try {
      const current = await client.rpc(companionRpc.read, {});
      if (disposed || current.status !== "ready") return;
      const parsed = companionSettingsSchema.safeParse(current.values);
      const base = parsed.success ? parsed.data : settings;
      const merged = new Set(base.dismissedWorkspaceIds);
      if (dismissed) merged.add(workspaceId);
      else merged.delete(workspaceId);
      const write = await client.rpc(companionRpc.write, {
        revision: current.revision,
        values: { ...base, dismissedWorkspaceIds: [...merged] },
      });
      if (write.status === "saved") {
        settingsRevision = write.revision;
        const savedParsed = companionSettingsSchema.safeParse(write.values);
        if (savedParsed.success) settings = savedParsed.data;
      }
    } catch {
      // Non-fatal: in-memory dismissal state still prevents re-opening this session.
    }
  }

  function updateHeaderButton(workspaceId: string): void {
    const reg = headerButtons.get(workspaceId);
    if (!reg) return;
    const waiting = waitingCountFromSummary(summaries.get(workspaceId));
    const isOpen = wasBriefOpen.get(workspaceId) ?? false;
    reg.update({
      label: waiting > 0 ? `Brief · ${waiting}` : "Brief",
      title: isOpen
        ? "Close Shared Brief"
        : waiting > 0
          ? `Open Shared Brief (${waiting} waiting)`
          : "Open Shared Brief beside chat",
    });
  }

  function maybeAutoOpen(workspaceId: string): void {
    if (disposed || !hasLayoutApi || !settingsLoaded) return;
    if (settings.autoOpen !== "auto") return;
    if (isNarrowViewport()) return;
    if (settings.dismissedWorkspaceIds.includes(workspaceId)) return;
    if (autoOpenedThisSession.has(workspaceId)) return;

    const summary = summaries.get(workspaceId);
    if (!summary?.hasBrief) return;

    try {
      const layout = client.workspaceLayout(workspaceId);
      const state = layout.get();
      if (state.panes.length === 0) return;

      // Skip phones/tablets where tabs overlay the workspace (`paneId === null`).
      const focusedTab = state.tabs.find((t) => t.id === state.focusedTabId);
      if (focusedTab && focusedTab.paneId === null) return;
      if (!state.panes.some((p) => p.kind === "main")) return;

      if (findBriefTab(state)) {
        wasBriefOpen.set(workspaceId, true);
        autoOpenedThisSession.add(workspaceId);
        return;
      }

      const opened = openBriefInSplit(client, workspaceId, { intent: "background" });
      if (opened) {
        autoOpenedThisSession.add(workspaceId);
      }
    } catch {
      // Workspace not active on this client yet.
    }
  }

  function toggleWorkspaceBrief(workspaceId: string): void {
    if (!hasLayoutApi) {
      openBriefInSplit(client, workspaceId, { intent: "reveal" });
      return;
    }
    try {
      const layout = client.workspaceLayout(workspaceId);
      const state = layout.get();
      const existing = findBriefTab(state);
      if (existing) {
        pluginClosing.add(workspaceId);
        layout.close(existing.id);
        wasBriefOpen.set(workspaceId, false);
        void saveDismissed(workspaceId, true);
        setTimeout(() => pluginClosing.delete(workspaceId), 300);
        updateHeaderButton(workspaceId);
        return;
      }
    } catch {
      // Fall through to open.
    }
    autoOpenedThisSession.add(workspaceId);
    void saveDismissed(workspaceId, false);
    openBriefInSplit(client, workspaceId, { intent: "reveal" });
  }

  function ensureWorkspaceTracked(workspaceId: string): void {
    if (disposed) return;
    workspaceIds.add(workspaceId);

    if (!headerButtons.has(workspaceId) && typeof client.addHeaderButton === "function") {
      try {
        const reg = client.addHeaderButton({
          id: "brief-toggle",
          workspaceId,
          button: {
            title: "Open Shared Brief beside chat",
            icon: "Compass",
            label: "Brief",
            behavior: {
              kind: "action",
              onPress: () => toggleWorkspaceBrief(workspaceId),
            },
          },
        });
        headerButtons.set(workspaceId, reg);
        updateHeaderButton(workspaceId);
      } catch {
        // Older host or unknown workspace.
      }
    }

    if (hasLayoutApi && !layoutUnsubscribes.has(workspaceId)) {
      try {
        const layout = client.workspaceLayout(workspaceId);
        const handleLayoutChange = () => {
          if (disposed) return;
          try {
            const state = layout.get();
            const isOpenNow = Boolean(findBriefTab(state));
            const wasOpen = wasBriefOpen.get(workspaceId) ?? false;
            wasBriefOpen.set(workspaceId, isOpenNow);

            if (wasOpen && !isOpenNow && !pluginClosing.has(workspaceId)) {
              // User closed the Brief tab manually — remember dismissal and stop fighting them.
              void saveDismissed(workspaceId, true);
            } else if (!isOpenNow) {
              maybeAutoOpen(workspaceId);
            }
            updateHeaderButton(workspaceId);
          } catch {
            // Ignore transient state errors.
          }
        };

        const initial = layout.get();
        wasBriefOpen.set(workspaceId, Boolean(findBriefTab(initial)));
        const unsub = layout.subscribe(handleLayoutChange);
        layoutUnsubscribes.set(workspaceId, unsub);
      } catch {
        // Ignore if workspace layout unavailable.
      }
    }

    maybeAutoOpen(workspaceId);
  }

  function untrackWorkspace(workspaceId: string): void {
    workspaceIds.delete(workspaceId);
    headerButtons.get(workspaceId)?.remove();
    headerButtons.delete(workspaceId);
    layoutUnsubscribes.get(workspaceId)?.();
    layoutUnsubscribes.delete(workspaceId);
    wasBriefOpen.delete(workspaceId);
    autoOpenedThisSession.delete(workspaceId);
  }

  async function refreshSummaries(): Promise<void> {
    if (disposed) return;
    try {
      const result = await client.rpc(listBriefSummariesRpc, {});
      if (disposed) return;
      for (const [wsId, summary] of Object.entries(result.summaries)) {
        summaries.set(wsId, summary);
        updateHeaderButton(wsId);
        if (workspaceIds.has(wsId)) {
          maybeAutoOpen(wsId);
        }
      }
    } catch {
      // Ignore transient RPC failures.
    }
  }

  let unsubWorkspaces: (() => void) | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  void (async () => {
    await loadSettings();
    if (disposed) return;

    try {
      const listResult = await client.paseo.workspaces.list({ subscribe: {} });
      if (disposed) return;
      for (const ws of listResult.entries) {
        if (!ws.background) {
          ensureWorkspaceTracked(ws.id);
        }
      }
      unsubWorkspaces = client.paseo.workspaces.subscribe((update) => {
        if (disposed) return;
        const kind = (update as { type?: string; kind?: string }).type ??
          (update as { kind?: string }).kind;
        const ws = (update as { workspace?: { id: string; background?: boolean } }).workspace;
        const wsId = ws?.id ?? (update as { workspaceId?: string }).workspaceId;
        if (!wsId) return;
        if (kind === "removed" || kind === "archived" || kind === "workspace_removed") {
          untrackWorkspace(wsId);
          return;
        }
        if (ws && ws.background) {
          untrackWorkspace(wsId);
          return;
        }
        ensureWorkspaceTracked(wsId);
        void refreshSummaries();
      });
    } catch {
      // Fallback: discover workspaces from summaries RPC alone.
    }

    await refreshSummaries();
    if (!disposed) {
      for (const wsId of summaries.keys()) {
        ensureWorkspaceTracked(wsId);
      }
    }

    pollTimer = setInterval(() => {
      void loadSettings().then(() => refreshSummaries());
    }, 20_000);
  })();

  return () => {
    disposed = true;
    setClientLayoutGetter(() => null);
    if (pollTimer) clearInterval(pollTimer);
    unsubWorkspaces?.();
    for (const reg of headerButtons.values()) {
      reg.remove();
    }
    headerButtons.clear();
    for (const unsub of layoutUnsubscribes.values()) {
      unsub();
    }
    layoutUnsubscribes.clear();
  };
}
