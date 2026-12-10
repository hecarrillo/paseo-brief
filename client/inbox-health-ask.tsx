import { Icon, Loading, Markdown, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type {
  InboxCitation,
  InboxRecentChange,
  MonitorAlert,
  MonitorCheckStatus,
  MonitorResult,
} from "../shared/contracts";
import type { VerificationCheckStatus, VerificationReportStatus } from "../shared/schema";
import { formatShortTime } from "./components";
import {
  ActionButton,
  BadgePill,
  HairlineDivider,
  SectionHeader,
  StatusDot,
  SurfaceCard,
} from "./primitives";
import { ProofGallery, ProofImageLightbox, type ProofLightboxImage } from "./proof-gallery";
import { RADIUS, SPACE, TYPE, type Theme } from "./tokens";

function monitorStatusColor(status: MonitorCheckStatus, theme: Theme): string {
  switch (status) {
    case "ok":
      return theme.colors.statusSuccess;
    case "warn":
      return theme.colors.statusWarning;
    case "error":
      return theme.colors.statusDanger;
    default:
      return theme.colors.foregroundMuted;
  }
}

function monitorStatusLabel(status: MonitorCheckStatus): string {
  switch (status) {
    case "ok":
      return "IN SYNC";
    case "warn":
      return "ATTENTION";
    case "error":
      return "ALERT";
    default:
      return "UNKNOWN";
  }
}

export function InboxCriticalBanner({
  alerts,
  refreshing,
  theme,
  onOpenHealth,
  onRefresh,
}: {
  alerts: MonitorAlert[];
  refreshing?: boolean;
  theme: Theme;
  onOpenHealth: () => void;
  onRefresh: () => void;
}) {
  if (alerts.length === 0) return null;
  const hasCritical = alerts.some((a) => a.severity === "critical");
  const accentColor = hasCritical ? theme.colors.statusDanger : theme.colors.statusWarning;
  const primary = alerts[0];
  const extraCount = alerts.length - 1;

  return (
    <View
      style={{
        marginHorizontal: SPACE.lg,
        marginTop: SPACE.sm,
        borderWidth: 1,
        borderColor: accentColor,
        backgroundColor: theme.colors.surface1,
        borderRadius: RADIUS.md,
        paddingHorizontal: SPACE.md,
        paddingVertical: SPACE.sm,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: SPACE.md,
        flexWrap: "wrap",
      }}
    >
      <Pressable
        accessibilityRole="button"
        onPress={onOpenHealth}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE.sm,
          flex: 1,
          minWidth: 220,
          opacity: pressed ? 0.8 : 1,
        })}
      >
        <Icon
          name={hasCritical ? "AlertOctagon" : "AlertTriangle"}
          size={16}
          color={accentColor}
        />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text style={{ fontSize: TYPE.body, fontWeight: "700", color: accentColor }}>
            {primary.repoName ? `[${primary.repoName}] ` : ""}
            {primary.title}
            {extraCount > 0 ? ` (+${extraCount} more)` : ""}
          </Text>
          {primary.detail ? (
            <Text
              style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}
              numberOfLines={2}
            >
              {primary.detail}
            </Text>
          ) : null}
        </View>
      </Pressable>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
        <ActionButton
          label="Inspect health"
          variant="text"
          theme={theme}
          onPress={onOpenHealth}
        />
        <ActionButton
          label={refreshing ? "Checking..." : "Recheck"}
          icon="RefreshCw"
          variant="text"
          theme={theme}
          disabled={refreshing}
          onPress={onRefresh}
        />
      </View>
    </View>
  );
}

export function InboxHealthView({
  monitors,
  loading,
  refreshing,
  checkedAt,
  theme,
  onRefresh,
}: {
  monitors: MonitorResult[];
  loading: boolean;
  refreshing: boolean;
  checkedAt: string | null;
  theme: Theme;
  onRefresh: () => void;
}) {
  const [expandedRawKey, setExpandedRawKey] = useState<string | null>(null);

  if (loading && monitors.length === 0) {
    return (
      <View style={{ flex: 1, padding: SPACE.xl, gap: SPACE.sm }}>
        <Loading />
        <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
          Running environment and ledger checks...
        </Text>
      </View>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{
        padding: SPACE.lg,
        gap: SPACE.lg,
        maxWidth: 960,
        paddingBottom: 48,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACE.sm,
          flexWrap: "wrap",
        }}
      >
        <View style={{ gap: 2 }}>
          <Text style={{ fontSize: TYPE.heading, fontWeight: "700", color: theme.colors.foreground }}>
            Environment & ledger health
          </Text>
          <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
            Live checks configured via .brief/monitors.json or ~/.paseo/brief-monitors.json
            {checkedAt ? ` · checked ${formatShortTime(checkedAt)}` : ""}
          </Text>
        </View>
        <ActionButton
          label={refreshing ? "Refreshing..." : "Refresh checks"}
          icon="RefreshCw"
          variant="primary"
          theme={theme}
          disabled={refreshing}
          onPress={onRefresh}
        />
      </View>

      {monitors.length === 0 ? (
        <SurfaceCard theme={theme}>
          <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: theme.colors.foreground }}>
            No health monitors configured yet
          </Text>
          <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
            Add a .brief/monitors.json inside a repository or ~/.paseo/brief-monitors.json to track
            dev/prod database ledgers, migration parity, and schema drift live in Brief Inbox.
          </Text>
        </SurfaceCard>
      ) : (
        monitors.map((mon) => {
          const sColor = monitorStatusColor(mon.status, theme);
          const monKey = `${mon.repoPath}::${mon.id}`;
          const rawOpen = expandedRawKey === monKey;

          return (
            <SurfaceCard key={monKey} theme={theme}>
              {/* Monitor card header */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: SPACE.sm,
                  flexWrap: "wrap",
                }}
              >
                <View style={{ flex: 1, minWidth: 200, gap: 3 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                    <StatusDot color={sColor} size={8} />
                    <Text
                      style={{
                        fontSize: TYPE.heading,
                        fontWeight: "700",
                        color: theme.colors.foreground,
                      }}
                    >
                      {mon.title}
                    </Text>
                    <BadgePill
                      label={monitorStatusLabel(mon.status)}
                      color={sColor}
                      backgroundColor={theme.colors.surface2}
                    />
                  </View>
                  <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                    {mon.repoName} · checked {formatShortTime(mon.checkedAt)} ·{" "}
                    {(mon.durationMs / 1000).toFixed(1)}s
                  </Text>
                </View>
              </View>

              <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground, fontWeight: "500" }}>
                {mon.headline}
              </Text>

              {/* Alerts */}
              {mon.alerts.length > 0 ? (
                <View style={{ gap: SPACE.xs }}>
                  {mon.alerts.map((al, idx) => {
                    const aColor =
                      al.severity === "critical"
                        ? theme.colors.statusDanger
                        : al.severity === "warning"
                          ? theme.colors.statusWarning
                          : theme.colors.accent;
                    return (
                      <View
                        key={idx}
                        style={{
                          borderLeftWidth: 3,
                          borderLeftColor: aColor,
                          backgroundColor: theme.colors.surface0,
                          borderRadius: RADIUS.sm,
                          paddingHorizontal: SPACE.sm,
                          paddingVertical: SPACE.xs,
                          gap: 2,
                        }}
                      >
                        <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: aColor }}>
                          {al.title}
                        </Text>
                        {al.detail ? (
                          <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                            {al.detail}
                          </Text>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {/* Key status rows */}
              {mon.rows.length > 0 ? (
                <View
                  style={{
                    backgroundColor: theme.colors.surface0,
                    borderRadius: RADIUS.sm,
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.xs,
                  }}
                >
                  {mon.rows.map((row, rIdx) => {
                    const rColor = monitorStatusColor(row.status, theme);
                    return (
                      <View key={`${row.label}-${rIdx}`}>
                        <View style={{ paddingVertical: SPACE.sm, gap: 2 }}>
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: SPACE.sm,
                            }}
                          >
                            <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                              <StatusDot color={rColor} />
                              <Text
                                style={{
                                  fontSize: TYPE.body,
                                  fontWeight: "600",
                                  color: theme.colors.foreground,
                                }}
                              >
                                {row.label}
                              </Text>
                            </View>
                            <Text
                              style={{
                                fontSize: TYPE.body,
                                fontWeight: "600",
                                color: rColor,
                              }}
                            >
                              {row.value}
                            </Text>
                          </View>
                          {row.detail ? (
                            <Text
                              style={{
                                fontSize: TYPE.meta,
                                color: theme.colors.foregroundMuted,
                                paddingLeft: 14,
                              }}
                            >
                              {row.detail}
                            </Text>
                          ) : null}
                        </View>
                        {rIdx < mon.rows.length - 1 ? <HairlineDivider theme={theme} /> : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {/* Optional structured tables (e.g. pending migrations per environment) */}
              {mon.tables.map((tbl, tIdx) => (
                <View key={tbl.id ?? `${tbl.title}-${tIdx}`} style={{ gap: SPACE.xs }}>
                  <Text
                    style={{
                      fontSize: TYPE.meta,
                      fontWeight: "600",
                      color: theme.colors.foregroundMuted,
                    }}
                  >
                    {tbl.title}
                  </Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                    <View
                      style={{
                        minWidth: "100%",
                        backgroundColor: theme.colors.surface0,
                        borderRadius: RADIUS.sm,
                        padding: SPACE.sm,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          borderBottomWidth: 1,
                          borderBottomColor: theme.colors.border,
                          paddingBottom: 4,
                          gap: SPACE.md,
                        }}
                      >
                        {tbl.columns.map((col, cIdx) => (
                          <Text
                            key={`${col}-${cIdx}`}
                            style={{
                              minWidth: cIdx === 0 ? 150 : 96,
                              flex: 1,
                              fontSize: TYPE.meta,
                              fontWeight: "600",
                              color: theme.colors.foregroundMuted,
                            }}
                          >
                            {col}
                          </Text>
                        ))}
                      </View>
                      {tbl.rows.map((r, rIdx) => (
                        <View
                          key={rIdx}
                          style={{
                            flexDirection: "row",
                            paddingVertical: 5,
                            gap: SPACE.md,
                            borderBottomWidth: rIdx < tbl.rows.length - 1 ? 1 : 0,
                            borderBottomColor: theme.colors.border,
                          }}
                        >
                          {tbl.columns.map((_, cIdx) => (
                            <Text
                              key={cIdx}
                              style={{
                                minWidth: cIdx === 0 ? 150 : 96,
                                flex: 1,
                                fontSize: TYPE.meta,
                                color: theme.colors.foreground,
                              }}
                            >
                              {r[cIdx] ?? ""}
                            </Text>
                          ))}
                        </View>
                      ))}
                    </View>
                  </ScrollView>
                </View>
              ))}

              {/* Optional expandable raw output */}
              {mon.rawOutput ? (
                <View style={{ gap: SPACE.xs }}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setExpandedRawKey(rawOpen ? null : monKey)}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      opacity: pressed ? 0.7 : 1,
                    })}
                  >
                    <Icon
                      name={rawOpen ? "ChevronDown" : "ChevronRight"}
                      size={13}
                      color={theme.colors.foregroundMuted}
                    />
                    <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                      {rawOpen ? "Hide check output" : "Show check output"}
                    </Text>
                  </Pressable>
                  {rawOpen ? (
                    <View
                      style={{
                        backgroundColor: theme.colors.surface0,
                        borderRadius: RADIUS.sm,
                        padding: SPACE.sm,
                      }}
                    >
                      <Text
                        selectable
                        style={{
                          fontSize: TYPE.meta,
                          fontFamily: "monospace",
                          color: theme.colors.foregroundMuted,
                        }}
                      >
                        {mon.rawOutput}
                      </Text>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </SurfaceCard>
          );
        })
      )}
    </ScrollView>
  );
}

export interface AskTurn {
  id: string;
  question: string;
  answer: string;
  citations: InboxCitation[];
  provider: string;
  model: string;
  durationMs: number;
  error?: string;
}

const SUGGESTED_QUESTIONS = [
  "Which agent changed the database or migrations recently?",
  "What is currently blocking prod or needs my approval?",
  "Summarize what each active agent is working on right now",
  "Which projects claim done or ready to test without verification proof?",
];

function verificationTone(
  status: VerificationReportStatus | undefined,
  theme: Theme,
): { color: string; label: string } {
  switch (status) {
    case "verified":
      return { color: theme.colors.statusSuccess, label: "Verified" };
    case "partial":
      return { color: theme.colors.statusWarning, label: "Partial proof" };
    case "failed":
      return { color: theme.colors.statusDanger, label: "Checks failing" };
    default:
      return { color: theme.colors.foregroundMuted, label: "Unverified" };
  }
}

function checkTone(status: VerificationCheckStatus, theme: Theme): string {
  switch (status) {
    case "pass":
      return theme.colors.statusSuccess;
    case "fail":
      return theme.colors.statusDanger;
    case "warn":
      return theme.colors.statusWarning;
    default:
      return theme.colors.foregroundMuted;
  }
}

function CitationProofCard({
  citation,
  theme,
  onOpenAgent,
  onOpenBrief,
  onPreviewImage,
}: {
  citation: InboxCitation;
  theme: Theme;
  onOpenAgent?: (agentId: string) => void;
  onOpenBrief: (workspaceId: string, briefId?: string, agentId?: string) => void;
  onPreviewImage: (img: ProofLightboxImage) => void;
}) {
  const verdict = verificationTone(citation.verificationStatus, theme);
  const agents = citation.agents ?? [];
  const primaryAgentId = citation.agentId ?? agents[0]?.id;
  const primaryAgentTitle = citation.agentTitle ?? agents[0]?.title;
  const checks = citation.checks ?? [];
  const statecharts = citation.statecharts ?? [];
  const proofs = citation.proofs ?? [];
  const screenshots = citation.screenshots ?? [];
  const commits = citation.recentCommits ?? [];
  const hasAnyProof =
    checks.length > 0 ||
    statecharts.length > 0 ||
    proofs.length > 0 ||
    screenshots.length > 0 ||
    commits.length > 0;

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface0,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: RADIUS.md,
        padding: SPACE.md,
        gap: SPACE.sm,
      }}
    >
      {/* Top row: project + repo/branch + verdict + direct actions */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: SPACE.sm,
          flexWrap: "wrap",
        }}
      >
        <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, flexWrap: "wrap" }}>
            <Text style={{ fontSize: TYPE.body, fontWeight: "700", color: theme.colors.foreground }}>
              {citation.label}
            </Text>
            <BadgePill
              label={verdict.label}
              color={verdict.color}
              backgroundColor={theme.colors.surface2}
            />
            {citation.completionPercent !== null && citation.completionPercent !== undefined ? (
              <BadgePill
                label={`${citation.completionPercent}%`}
                color={theme.colors.foregroundMuted}
                backgroundColor={theme.colors.surface2}
              />
            ) : null}
          </View>
          {citation.repoBranch ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {citation.repoBranch}
              {citation.stage ? ` · ${citation.stage}` : ""}
            </Text>
          ) : null}
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, flexWrap: "wrap" }}>
          {primaryAgentId && onOpenAgent ? (
            <ActionButton
              label={primaryAgentTitle ? `Open agent` : "Open agent"}
              icon="MessageSquare"
              variant="primary"
              theme={theme}
              onPress={() => onOpenAgent(primaryAgentId)}
            />
          ) : null}
          <ActionButton
            label="Open brief"
            icon="Compass"
            variant="text"
            theme={theme}
            onPress={() => onOpenBrief(citation.workspaceId, citation.briefId, primaryAgentId)}
          />
        </View>
      </View>

      {/* Direct agent links (shows exact agent title/provider/status, and all active agents if multiple) */}
      {agents.length > 0 && onOpenAgent ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          {agents.map((ag) => (
            <Pressable
              key={ag.id}
              accessibilityRole="button"
              onPress={() => onOpenAgent(ag.id)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: RADIUS.full,
                backgroundColor: theme.colors.surface2,
                borderWidth: 1,
                borderColor:
                  ag.id === primaryAgentId ? theme.colors.accent : theme.colors.border,
                opacity: pressed ? 0.72 : 1,
              })}
            >
              <StatusDot
                color={ag.isRunning ? theme.colors.accent : theme.colors.statusSuccess}
                size={6}
              />
              <Icon name="MessageSquare" size={11} color={theme.colors.accent} />
              <Text
                style={{
                  fontSize: TYPE.meta,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                  maxWidth: 260,
                }}
                numberOfLines={1}
              >
                {ag.title}
              </Text>
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                {ag.provider}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : primaryAgentId && primaryAgentTitle && onOpenAgent ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => onOpenAgent(primaryAgentId)}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            alignSelf: "flex-start",
            gap: 5,
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: RADIUS.full,
            backgroundColor: theme.colors.surface2,
            opacity: pressed ? 0.72 : 1,
          })}
        >
          <Icon name="MessageSquare" size={11} color={theme.colors.accent} />
          <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.accent }}>
            {primaryAgentTitle}
          </Text>
        </Pressable>
      ) : null}

      {citation.verificationSummary ? (
        <Text style={{ fontSize: TYPE.meta, color: theme.colors.foreground }}>
          {citation.verificationSummary}
        </Text>
      ) : null}

      {/* Verification checks */}
      {checks.length > 0 ? (
        <View style={{ gap: 4 }}>
          <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foregroundMuted }}>
            Verification checks ({checks.length})
          </Text>
          {checks.map((chk) => {
            const cColor = checkTone(chk.status, theme);
            return (
              <View
                key={chk.id}
                style={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: SPACE.xs,
                }}
              >
                <View
                  style={{
                    paddingHorizontal: 5,
                    paddingVertical: 1,
                    borderRadius: RADIUS.sm,
                    borderWidth: 1,
                    borderColor: cColor,
                    marginTop: 1,
                  }}
                >
                  <Text style={{ fontSize: 9, fontWeight: "700", color: cColor }}>
                    {chk.status.toUpperCase()}
                  </Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foreground }}>
                    {chk.name}{" "}
                    <Text style={{ fontWeight: "400", color: theme.colors.foregroundMuted }}>
                      ({chk.env})
                    </Text>
                  </Text>
                  {chk.actual ? (
                    <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                      {chk.actual}
                    </Text>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Formal statecharts */}
      {statecharts.length > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {statecharts.map((sc) => {
            const sColor =
              sc.status === "fail" || sc.bugPathsCount > 0
                ? theme.colors.statusDanger
                : sc.status === "pass"
                  ? theme.colors.statusSuccess
                  : theme.colors.statusWarning;
            return (
              <BadgePill
                key={sc.id}
                label={`${sc.kind.toUpperCase()}: ${sc.title} · ${sc.status.toUpperCase()}${
                  sc.invariantsTotal > 0 ? ` (${sc.invariantsPassed}/${sc.invariantsTotal})` : ""
                }`}
                color={sColor}
                backgroundColor={theme.colors.surface2}
              />
            );
          })}
        </View>
      ) : null}

      {/* Part / decision / result proofs */}
      {proofs.length > 0 ? (
        <View style={{ gap: 3 }}>
          <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foregroundMuted }}>
            Recorded proofs ({proofs.length})
          </Text>
          {proofs.slice(0, 5).map((p, idx) => (
            <View key={idx} style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
              <View style={{ paddingTop: 5 }}>
                <StatusDot color={theme.colors.statusSuccess} size={5} />
              </View>
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foreground, flex: 1 }}>
                <Text style={{ fontWeight: "600" }}>{p.label}</Text>
                {p.detail ? (
                  <Text style={{ color: theme.colors.foregroundMuted }}> — {p.detail}</Text>
                ) : null}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {/* Inline screenshot proofs with lightbox zoom */}
      {screenshots.length > 0 ? (
        <ProofGallery
          workspaceId={citation.workspaceId}
          proofs={screenshots}
          theme={theme}
          compact
          onPreviewImage={onPreviewImage}
        />
      ) : null}

      {/* Recent commits */}
      {commits.length > 0 ? (
        <View style={{ gap: 2 }}>
          <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foregroundMuted }}>
            Recent commits
          </Text>
          {commits.map((c, idx) => (
            <Text
              key={idx}
              selectable
              style={{
                fontSize: TYPE.meta,
                fontFamily: "monospace",
                color: theme.colors.foregroundMuted,
              }}
              numberOfLines={1}
            >
              {c}
            </Text>
          ))}
        </View>
      ) : null}

      {!hasAnyProof ? (
        <Text style={{ fontSize: TYPE.meta, color: theme.colors.statusWarning }}>
          No verification checks, proofs, or screenshots recorded on this brief yet.
        </Text>
      ) : null}
    </View>
  );
}

export function InboxAskView({
  turns,
  asking,
  providerLabel,
  indexedWorkspaces,
  indexedAgents,
  recentChanges,
  theme,
  onAsk,
  onClearHistory,
  onRefreshIndex,
  onOpenBrief,
  onOpenAgent,
}: {
  turns: AskTurn[];
  asking: boolean;
  providerLabel: string;
  indexedWorkspaces: number;
  indexedAgents: number;
  recentChanges: InboxRecentChange[];
  theme: Theme;
  onAsk: (question: string) => void;
  onClearHistory: () => void;
  onRefreshIndex: () => void;
  onOpenBrief: (workspaceId: string, briefId?: string, agentId?: string) => void;
  onOpenAgent?: (agentId: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [previewImage, setPreviewImage] = useState<ProofLightboxImage | null>(null);

  const handleSubmit = () => {
    const q = draft.trim();
    if (!q || asking) return;
    setDraft("");
    onAsk(q);
  };

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: SPACE.lg,
          gap: SPACE.lg,
          maxWidth: 960,
          paddingBottom: 48,
        }}
      >
        {/* Header + Composer */}
        <SurfaceCard theme={theme}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: SPACE.sm,
              flexWrap: "wrap",
            }}
          >
            <View style={{ gap: 2 }}>
              <Text
                style={{
                  fontSize: TYPE.heading,
                  fontWeight: "700",
                  color: theme.colors.foreground,
                }}
              >
                Ask across all projects & agents
              </Text>
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                Headless {providerLabel} over {indexedWorkspaces} workspace
                {indexedWorkspaces === 1 ? "" : "s"}, {indexedAgents} agent
                {indexedAgents === 1 ? "" : "s"}, proofs, git commits, and health monitors
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
              <ActionButton
                label="Refresh index"
                icon="RefreshCw"
                variant="text"
                theme={theme}
                onPress={onRefreshIndex}
              />
              {turns.length > 0 ? (
                <ActionButton
                  label="Clear"
                  variant="text"
                  theme={theme}
                  onPress={onClearHistory}
                />
              ) : null}
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder="e.g. Which agent touched the migration ledger or deal checklist?"
              placeholderTextColor={theme.colors.foregroundMuted}
              editable={!asking}
              onSubmitEditing={handleSubmit}
              style={{
                flex: 1,
                color: theme.colors.foreground,
                fontSize: TYPE.body,
                backgroundColor: theme.colors.surface0,
                borderWidth: 1,
                borderColor: theme.colors.border,
                borderRadius: RADIUS.sm,
                paddingHorizontal: SPACE.md,
                paddingVertical: 9,
              }}
            />
            <ActionButton
              label={asking ? "Thinking..." : "Ask"}
              icon="Sparkles"
              variant="primary"
              theme={theme}
              disabled={asking || !draft.trim()}
              onPress={handleSubmit}
            />
          </View>

          {/* Suggested prompts */}
          {turns.length === 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {SUGGESTED_QUESTIONS.map((q) => (
                <Pressable
                  key={q}
                  accessibilityRole="button"
                  disabled={asking}
                  onPress={() => onAsk(q)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: RADIUS.full,
                    backgroundColor: theme.colors.surface0,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    opacity: pressed || asking ? 0.65 : 1,
                  })}
                >
                  <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>{q}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </SurfaceCard>

        {/* Active loading card */}
        {asking ? (
          <SurfaceCard theme={theme}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
              <Loading />
              <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
                Querying {providerLabel} against the live workspace, proof, & agent index...
              </Text>
            </View>
          </SurfaceCard>
        ) : null}

        {/* Q&A turns (newest first) */}
        {turns.map((turn) => (
          <SurfaceCard key={turn.id} theme={theme}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: SPACE.sm,
              }}
            >
              <Text
                style={{
                  fontSize: TYPE.body,
                  fontWeight: "700",
                  color: theme.colors.foreground,
                  flex: 1,
                }}
              >
                {turn.question}
              </Text>
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                {turn.provider}/{turn.model} · {(turn.durationMs / 1000).toFixed(1)}s
              </Text>
            </View>

            <HairlineDivider theme={theme} />

            {turn.error ? (
              <Text style={{ fontSize: TYPE.body, color: theme.colors.statusDanger }}>
                {turn.error}
              </Text>
            ) : (
              <View style={{ gap: SPACE.xs }}>
                <Markdown>{turn.answer}</Markdown>
              </View>
            )}

            {turn.citations.length > 0 ? (
              <View style={{ gap: SPACE.sm, paddingTop: SPACE.xs }}>
                <Text
                  style={{
                    fontSize: TYPE.meta,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                  }}
                >
                  Linked agents & proofs ({turn.citations.length})
                </Text>
                {turn.citations.map((cit, idx) => (
                  <CitationProofCard
                    key={`${cit.workspaceId}-${cit.briefId ?? ""}-${idx}`}
                    citation={cit}
                    theme={theme}
                    onOpenAgent={onOpenAgent}
                    onOpenBrief={onOpenBrief}
                    onPreviewImage={(img) => setPreviewImage(img)}
                  />
                ))}
              </View>
            ) : null}
          </SurfaceCard>
        ))}

        {/* Indexed recent changes snapshot */}
        {recentChanges.length > 0 ? (
          <View style={{ gap: SPACE.sm }}>
            <SectionHeader
              title="Indexed recent activity"
              count={recentChanges.length}
              theme={theme}
            />
            <SurfaceCard theme={theme}>
              {recentChanges.map((item, idx) => {
                const vTone = verificationTone(item.verificationStatus, theme);
                return (
                  <View key={`${item.workspaceId}-${item.briefId}-${idx}`}>
                    <View
                      style={{
                        paddingVertical: SPACE.sm,
                        gap: 4,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: SPACE.sm,
                          flexWrap: "wrap",
                        }}
                      >
                        <Pressable
                          accessibilityRole="button"
                          onPress={() =>
                            onOpenBrief(item.workspaceId, item.briefId, item.agentId ?? undefined)
                          }
                          style={({ pressed }) => ({
                            flex: 1,
                            minWidth: 160,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: SPACE.xs,
                            opacity: pressed ? 0.78 : 1,
                          })}
                        >
                          <StatusDot color={vTone.color} size={6} />
                          <Text
                            style={{
                              fontSize: TYPE.body,
                              fontWeight: "600",
                              color: theme.colors.foreground,
                              flexShrink: 1,
                            }}
                            numberOfLines={1}
                          >
                            {item.title}
                          </Text>
                        </Pressable>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                          <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                            {item.repoBranch}
                            {item.updatedAt ? ` · ${formatShortTime(item.updatedAt)}` : ""}
                          </Text>
                          {item.agentId && onOpenAgent ? (
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => onOpenAgent(item.agentId!)}
                              style={({ pressed }) => ({
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 4,
                                paddingHorizontal: 7,
                                paddingVertical: 2,
                                borderRadius: RADIUS.full,
                                backgroundColor: theme.colors.surface2,
                                opacity: pressed ? 0.72 : 1,
                              })}
                            >
                              <Icon name="MessageSquare" size={10} color={theme.colors.accent} />
                              <Text
                                style={{
                                  fontSize: TYPE.meta,
                                  fontWeight: "600",
                                  color: theme.colors.accent,
                                  maxWidth: 140,
                                }}
                                numberOfLines={1}
                              >
                                {item.agentTitle || "Agent"}
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                      </View>
                      <Text
                        style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}
                        numberOfLines={2}
                      >
                        {item.summary}
                      </Text>
                    </View>
                    {idx < recentChanges.length - 1 ? <HairlineDivider theme={theme} /> : null}
                  </View>
                );
              })}
            </SurfaceCard>
          </View>
        ) : null}
      </ScrollView>

      <ProofImageLightbox
        image={previewImage}
        onClose={() => setPreviewImage(null)}
        theme={theme}
      />
    </View>
  );
}
