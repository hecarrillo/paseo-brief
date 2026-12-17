import {
  type PluginClientContext,
  type PluginScreenProps,
  type PluginSidebarItemProps,
  useRpc,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { AgentBriefPanel, BriefPanel } from "./client/brief-panel";
import { BriefInboxScreen } from "./client/inbox-screen";
import { BriefSettingsScreen } from "./client/settings-screen";
import { openBriefInSplit, startCompanionSplitController } from "./client/split-controller";
import { BriefWorkspaceBadge } from "./client/workspace-badge";
import { listBriefSummariesRpc } from "./shared/contracts";

function BriefInboxSidebarItem({
  currentScreen,
  openScreen,
  theme,
}: PluginSidebarItemProps) {
  const listSummaries = useRpc(listBriefSummariesRpc);
  const { data } = useQuery({
    queryKey: ["paseo-brief", "summaries"],
    queryFn: () => listSummaries({}),
    staleTime: 30_000,
    refetchInterval: 45_000,
  });

  const openCount =
    data?.totalWaiting ??
    Object.values(data?.summaries ?? {}).reduce(
      (acc, s) =>
        acc +
        Math.max(s.openQuestions, s.needsCallDecisions) +
        s.failedDeliveries +
        (s.grillReadyToLock ? 1 : 0) +
        (s.qaReady ? 1 : 0),
      0,
    );

  return (
    <SidebarRow
      icon="Inbox"
      label="Brief Inbox"
      active={currentScreen?.screenId === "inbox"}
      onPress={() => openScreen({ screenId: "inbox" })}
      trailing={
        openCount > 0 ? (
          <View
            style={{
              backgroundColor: theme.colors.statusWarning,
              borderRadius: 999,
              paddingHorizontal: 6,
              paddingVertical: 1,
            }}
          >
            <Text
              style={{
                color: theme.colors.accentForeground,
                fontSize: 11,
                fontWeight: "700",
              }}
            >
              {openCount}
            </Text>
          </View>
        ) : null
      }
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];

  function openBriefForWorkspace(workspaceId: string, briefId?: string, agentId?: string) {
    openBriefInSplit(client, workspaceId, {
      briefId,
      agentId,
      intent: "reveal",
      pinAgent: Boolean(agentId && briefId && briefId !== "branch"),
    });
  }

  cleanups.push(startCompanionSplitController(client));

  if (typeof client.addSettingsScreen === "function") {
    cleanups.push(
      client.addSettingsScreen({
        id: "settings",
        title: "Shared Brief",
        icon: "Compass",
        Component: BriefSettingsScreen,
      }),
    );
  }

  function BoundInboxScreen(props: PluginScreenProps) {
    return (
      <BriefInboxScreen
        {...props}
        openBriefForWorkspace={openBriefForWorkspace}
      />
    );
  }

  cleanups.push(
    client.addScreen({
      id: "inbox",
      title: "Brief Inbox",
      Component: BoundInboxScreen,
    }),
  );

  cleanups.push(
    client.addSidebarHeaderItem({
      id: "inbox",
      title: "Brief Inbox",
      Component: BriefInboxSidebarItem,
    }),
  );

  cleanups.push(
    client.addWorkspacePanel({
      id: "brief",
      title: "Brief",
      icon: "Compass",
      locations: ["workspace", "explorer"],
      Component: BriefPanel,
    }),
  );

  if (typeof client.addAgentPanel === "function") {
    cleanups.push(
      client.addAgentPanel({
        id: "agent-brief",
        title: "Brief",
        icon: "Compass",
        locations: ["workspace", "explorer"],
        Component: AgentBriefPanel,
      }),
    );
  }

  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    cleanups.push(
      client.addWorkspaceRowBadgeItem({
        id: "brief-status",
        title: "Shared Brief",
        icon: "Compass",
        Component: BriefWorkspaceBadge,
      }),
    );
  }

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-brief",
      title: "Open Shared Brief beside chat",
      icon: "Compass",
      keywords: ["architecture", "decisions", "grill", "context", "board", "split"],
      context: "workspace",
      onSelect({ workspace }) {
        openBriefInSplit(client, workspace.id, { intent: "reveal" });
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-agent-brief",
      title: "Open Agent Brief",
      icon: "Compass",
      keywords: ["agent", "tab", "architecture", "decisions", "grill", "brief"],
      context: "agent",
      onSelect({ workspace, agent }) {
        openBriefInSplit(client, workspace.id, {
          briefId: `agent:${agent.id}`,
          agentId: agent.id,
          intent: "reveal",
          pinAgent: true,
        });
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-brief-inbox",
      title: "Open Brief Inbox",
      icon: "Inbox",
      keywords: ["questions", "decisions", "worktrees", "brief"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: "inbox" });
      },
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      name: "brief",
      description: "Open this worktree's Shared Brief beside chat",
      argumentHint: "",
      context: "workspace",
      onSubmit({ workspace }) {
        openBriefInSplit(client, workspace.id, { intent: "reveal" });
      },
    }),
  );

  if (typeof client.onNotificationOpen === "function") {
    cleanups.push(
      client.onNotificationOpen(({ event, navigation }) => {
        if (typeof event.data?.workspaceId === "string") {
          navigation.openWorkspace({ workspaceId: event.data.workspaceId, focusHost: true });
          openBriefForWorkspace(event.data.workspaceId);
        }
      }),
    );
  }

  return () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}
