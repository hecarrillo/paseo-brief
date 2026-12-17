import { openExternalUrl } from "@getpaseo/plugin/client";
import { copyText, Icon, Markdown, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { ProjectAdr } from "../shared/contracts";
import type { QaHandoff, QaHandoffStatus } from "../shared/schema";
import { formatShortTime } from "./components";
import { ActionButton, BadgePill, HairlineDivider, StatusDot, SurfaceCard } from "./primitives";
import { RADIUS, SPACE, TYPE, type Theme } from "./tokens";

export function DevQaHandoffCard({
  qa,
  theme,
  busy,
  onResolve,
}: {
  qa: QaHandoff;
  theme: Theme;
  busy?: boolean;
  onResolve: (status: QaHandoffStatus, note?: string) => void;
}) {
  const toast = useToast();
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueNote, setIssueNote] = useState("");

  const isPassed = qa.status === "passed";
  const isIssues = qa.status === "issues_found";
  const statusLabel = isPassed
    ? "QA Passed"
    : isIssues
      ? "QA Issues Reported"
      : `Ready for ${(qa.env || "dev").toUpperCase()} QA`;
  const statusColor = isPassed
    ? theme.colors.statusSuccess
    : isIssues
      ? theme.colors.statusWarning
      : theme.colors.accent;

  const openUrlSafe = async (raw: string) => {
    try {
      await openExternalUrl(raw);
    } catch {
      try {
        await copyText(raw);
        toast.show("Copied URL to clipboard", { variant: "info" });
      } catch {
        toast.error("Could not open URL");
      }
    }
  };

  return (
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
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" }}>
          <BadgePill
            label={statusLabel}
            color={statusColor}
            backgroundColor={theme.colors.surface2}
          />
          {qa.branch ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              Merged to {qa.branch}
            </Text>
          ) : null}
        </View>
        {qa.flaggedAt ? (
          <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
            {formatShortTime(qa.flaggedAt)}
          </Text>
        ) : null}
      </View>

      {/* Account gating & feature flag metadata */}
      {qa.gatedTo || qa.featureFlag ? (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: SPACE.sm,
          }}
        >
          {qa.gatedTo ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                backgroundColor: theme.colors.surface2,
                paddingHorizontal: SPACE.sm,
                paddingVertical: 4,
                borderRadius: RADIUS.sm,
              }}
            >
              <Icon name="Lock" size={12} color={theme.colors.accent} />
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foreground }}>
                Enabled only for {qa.gatedTo}
              </Text>
            </View>
          ) : null}
          {qa.featureFlag ? (
            <Pressable
              accessibilityRole="button"
              onPress={async () => {
                try {
                  await copyText(qa.featureFlag!);
                  toast.show(`Copied flag ${qa.featureFlag}`, { variant: "success" });
                } catch {
                  toast.error("Could not copy feature flag");
                }
              }}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                backgroundColor: theme.colors.surface2,
                paddingHorizontal: SPACE.sm,
                paddingVertical: 4,
                borderRadius: RADIUS.sm,
                opacity: pressed ? 0.72 : 1,
              })}
            >
              <Icon name="Flag" size={12} color={theme.colors.foregroundMuted} />
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                {qa.featureFlag}
              </Text>
              <Icon name="Copy" size={11} color={theme.colors.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* Links to dev environment & PR */}
      {qa.url || qa.prUrl ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
          {qa.url ? (
            <ActionButton
              label="Open dev URL"
              icon="ExternalLink"
              variant="text"
              theme={theme}
              onPress={() => void openUrlSafe(qa.url!)}
            />
          ) : null}
          {qa.prUrl ? (
            <ActionButton
              label="View PR"
              icon="GitPullRequest"
              variant="text"
              theme={theme}
              onPress={() => void openUrlSafe(qa.prUrl!)}
            />
          ) : null}
        </View>
      ) : null}

      {qa.notes ? (
        <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>{qa.notes}</Text>
      ) : null}

      {qa.testSteps.length > 0 ? (
        <View style={{ gap: 6 }}>
          <Text
            style={{
              fontSize: TYPE.meta,
              fontWeight: "600",
              color: theme.colors.foregroundMuted,
            }}
          >
            Functional QA steps
          </Text>
          {qa.testSteps.map((step, idx) => (
            <View
              key={`${idx}-${step.slice(0, 24)}`}
              style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.xs }}
            >
              <Text
                style={{
                  fontSize: TYPE.meta,
                  fontWeight: "600",
                  color: theme.colors.accent,
                  width: 18,
                }}
              >
                {idx + 1}.
              </Text>
              <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground, flex: 1 }}>
                {step}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {qa.resolutionNote ? (
        <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
          Last QA note: {qa.resolutionNote}
        </Text>
      ) : null}

      {!isPassed ? (
        <View style={{ gap: SPACE.sm, paddingTop: 2 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
            <ActionButton
              label="QA passed"
              icon="CheckCircle2"
              variant="primary"
              theme={theme}
              disabled={busy}
              onPress={() => onResolve("passed")}
            />
            <ActionButton
              label={issueOpen ? "Cancel" : "Report QA issue"}
              icon="AlertTriangle"
              variant="text"
              theme={theme}
              disabled={busy}
              onPress={() => setIssueOpen((v) => !v)}
            />
          </View>

          {issueOpen ? (
            <View style={{ gap: SPACE.xs }}>
              <TextInput
                value={issueNote}
                onChangeText={setIssueNote}
                placeholder="Describe what broke or needs fixing on dev..."
                placeholderTextColor={theme.colors.foregroundMuted}
                multiline
                style={{
                  minHeight: 68,
                  padding: SPACE.sm,
                  borderRadius: RADIUS.sm,
                  backgroundColor: theme.colors.surface0,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  color: theme.colors.foreground,
                  fontSize: TYPE.body,
                  textAlignVertical: "top",
                }}
              />
              <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                <ActionButton
                  label="Send QA feedback to agent"
                  icon="Send"
                  variant="primary"
                  theme={theme}
                  disabled={busy || !issueNote.trim()}
                  onPress={() => {
                    onResolve("issues_found", issueNote.trim());
                    setIssueNote("");
                    setIssueOpen(false);
                  }}
                />
              </View>
            </View>
          ) : null}
        </View>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
          <ActionButton
            label="Re-flag for Dev QA"
            icon="RotateCcw"
            variant="text"
            theme={theme}
            disabled={busy}
            onPress={() => onResolve("ready")}
          />
        </View>
      )}
    </SurfaceCard>
  );
}

export function ProjectAdrList({
  adrs,
  theme,
}: {
  adrs: ProjectAdr[];
  theme: Theme;
}) {
  const toast = useToast();
  const branchOrLinked = adrs.filter(
    (a) => a.changeStatus !== "existing" || a.referencedInBrief,
  );
  const [scope, setScope] = useState<"relevant" | "all">(
    branchOrLinked.length > 0 ? "relevant" : "all",
  );
  const [expandedPath, setExpandedPath] = useState<string | null>(
    branchOrLinked.length === 1 ? branchOrLinked[0].relativePath : null,
  );

  const visible = scope === "relevant" && branchOrLinked.length > 0 ? branchOrLinked : adrs;

  if (adrs.length === 0) {
    return (
      <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
        No ADR files found in docs/adr/ for this project yet.
      </Text>
    );
  }

  return (
    <View style={{ gap: SPACE.sm }}>
      {branchOrLinked.length > 0 && branchOrLinked.length < adrs.length ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setScope("relevant")}
            style={{
              paddingHorizontal: SPACE.sm,
              paddingVertical: 4,
              borderRadius: RADIUS.sm,
              backgroundColor:
                scope === "relevant" ? theme.colors.surface2 : "transparent",
            }}
          >
            <Text
              style={{
                fontSize: TYPE.meta,
                fontWeight: scope === "relevant" ? "600" : "500",
                color:
                  scope === "relevant"
                    ? theme.colors.foreground
                    : theme.colors.foregroundMuted,
              }}
            >
              This branch ({branchOrLinked.length})
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => setScope("all")}
            style={{
              paddingHorizontal: SPACE.sm,
              paddingVertical: 4,
              borderRadius: RADIUS.sm,
              backgroundColor: scope === "all" ? theme.colors.surface2 : "transparent",
            }}
          >
            <Text
              style={{
                fontSize: TYPE.meta,
                fontWeight: scope === "all" ? "600" : "500",
                color:
                  scope === "all"
                    ? theme.colors.foreground
                    : theme.colors.foregroundMuted,
              }}
            >
              All project ADRs ({adrs.length})
            </Text>
          </Pressable>
        </View>
      ) : null}

      <View style={{ gap: 0 }}>
        {visible.map((adr, idx) => {
          const isExpanded = expandedPath === adr.relativePath;
          const badge =
            adr.changeStatus === "added"
              ? { label: "New ADR", color: theme.colors.statusSuccess }
              : adr.changeStatus === "modified"
                ? { label: "Modified", color: theme.colors.accent }
                : adr.referencedInBrief
                  ? { label: "Linked", color: theme.colors.statusWarning }
                  : null;

          return (
            <View key={adr.relativePath}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: isExpanded }}
                onPress={() =>
                  setExpandedPath((prev) =>
                    prev === adr.relativePath ? null : adr.relativePath,
                  )
                }
                style={({ pressed }) => ({
                  paddingVertical: SPACE.sm,
                  gap: 4,
                  opacity: pressed ? 0.78 : 1,
                })}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: SPACE.sm,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      flex: 1,
                      minWidth: 0,
                    }}
                  >
                    <Icon
                      name={isExpanded ? "ChevronDown" : "ChevronRight"}
                      size={13}
                      color={theme.colors.foregroundMuted}
                    />
                    {badge ? <StatusDot color={badge.color} /> : null}
                    <Text
                      style={{
                        fontSize: TYPE.body,
                        fontWeight: "600",
                        color: theme.colors.foreground,
                        flex: 1,
                        minWidth: 0,
                      }}
                      numberOfLines={isExpanded ? undefined : 1}
                    >
                      {adr.title}
                    </Text>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    {badge ? (
                      <BadgePill
                        label={badge.label}
                        color={badge.color}
                        backgroundColor={theme.colors.surface2}
                      />
                    ) : null}
                    {adr.status ? (
                      <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                        {adr.status}
                      </Text>
                    ) : null}
                  </View>
                </View>

                <Text
                  style={{
                    fontSize: TYPE.meta,
                    color: theme.colors.foregroundMuted,
                    paddingLeft: 19,
                  }}
                  numberOfLines={1}
                >
                  {adr.relativePath}
                  {adr.date ? ` · ${adr.date}` : ""}
                </Text>

                {!isExpanded && adr.summary ? (
                  <Text
                    style={{
                      fontSize: TYPE.meta,
                      color: theme.colors.foregroundMuted,
                      paddingLeft: 19,
                    }}
                    numberOfLines={2}
                  >
                    {adr.summary}
                  </Text>
                ) : null}
              </Pressable>

              {isExpanded ? (
                <View
                  style={{
                    marginLeft: 19,
                    marginBottom: SPACE.md,
                    padding: SPACE.md,
                    borderRadius: RADIUS.sm,
                    backgroundColor: theme.colors.surface1,
                    gap: SPACE.sm,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: SPACE.sm,
                    }}
                  >
                    <Text
                      style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted, flex: 1 }}
                      numberOfLines={1}
                    >
                      {adr.relativePath}
                    </Text>
                    <ActionButton
                      label="Copy path"
                      icon="Copy"
                      variant="text"
                      theme={theme}
                      onPress={async () => {
                        try {
                          await copyText(adr.relativePath);
                          toast.show("Copied ADR path", { variant: "success" });
                        } catch {
                          toast.error("Could not copy path");
                        }
                      }}
                    />
                  </View>
                  <Markdown>{adr.content}</Markdown>
                </View>
              ) : null}

              {idx < visible.length - 1 ? <HairlineDivider theme={theme} /> : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}
