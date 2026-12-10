import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type {
  BranchBrief,
  BriefVisual,
  Decision,
  OpenQuestion,
} from "../shared/schema";
import { compareQuestionsInOrder } from "../shared/schema";
import type { QueuedQuestionAnswer } from "./batch-bar";
import { GrillBanner, grillActionToCompletePayload, QuestionCard } from "./components";
import {
  ActionButton,
  BadgePill,
  HairlineDivider,
  SectionHeader,
  StatusDot,
  SurfaceCard,
} from "./primitives";
import {
  decisionStatusColor,
  decisionStatusLabel,
  RADIUS,
  SPACE,
  TYPE,
  type Theme,
} from "./tokens";
import { VisualSection, type PartVisualMeta } from "./visuals";
import type { AttachedImageDraft } from "./web";

function extractShortQuestionTag(q: OpenQuestion, index: number): string {
  const m =
    q.id.match(/^q[-_]?(\d+)$/i) ??
    q.title.match(/^Q(\d+)\b/i);
  if (m) return `Q${m[1]}`;
  return `Q${index + 1}`;
}

export function GrillModeCanvas({
  branch,
  visuals,
  partsById,
  panelWidth,
  theme,
  compactBeforeSend,
  questionAgentContextPercents,
  primaryAgentContextPercent,
  queuedQuestions,
  completingGrill,
  answeringQuestionId,
  closingQuestionId,
  onAnswerQuestion,
  onQueueQuestion,
  onRemoveQueuedQuestion,
  onCloseQuestion,
  onCompleteGrill,
  onSwitchToOverview,
}: {
  branch: BranchBrief;
  visuals: BriefVisual[];
  partsById: Map<string, PartVisualMeta>;
  panelWidth: number;
  theme: Theme;
  compactBeforeSend: boolean;
  questionAgentContextPercents?: Record<string, number | null>;
  primaryAgentContextPercent?: number | null;
  queuedQuestions: Record<string, QueuedQuestionAnswer>;
  completingGrill: boolean;
  answeringQuestionId: string | null;
  closingQuestionId: string | null;
  onAnswerQuestion: (args: {
    questionId: string;
    optionId?: string;
    note?: string;
    images?: AttachedImageDraft[];
    sendToAgent: boolean;
    compactBeforeSend: boolean;
  }) => void;
  onQueueQuestion: (draft: QueuedQuestionAnswer) => void;
  onRemoveQueuedQuestion: (questionId: string) => void;
  onCloseQuestion: (questionId: string) => void;
  onCompleteGrill: (args: {
    startBuilding: boolean;
    executionMode?: "subagents" | "inline";
    cancel?: boolean;
    note?: string;
    forceCompact?: boolean;
  }) => void;
  onSwitchToOverview: () => void;
}) {
  const grill = branch.grillSession;
  const openQuestions = useMemo(
    () =>
      branch.questions
        .filter((q) => q.status === "open")
        .sort(compareQuestionsInOrder),
    [branch.questions],
  );

  const [filterPartId, setFilterPartId] = useState<string | null>(null);
  const [selectedQuestionId, setSelectedQuestionId] = useState<string | null>(
    openQuestions[0]?.id ?? null,
  );
  const [propositionsOpen, setPropositionsOpen] = useState(true);

  const nodeLabelById = useMemo(
    () => new Map(branch.architecture.nodes.map((n) => [n.id, n.label])),
    [branch.architecture.nodes],
  );

  const filteredQuestions = useMemo(() => {
    if (!filterPartId) return openQuestions;
    return openQuestions.filter((q) => q.affectedNodeIds.includes(filterPartId));
  }, [openQuestions, filterPartId]);

  useEffect(() => {
    if (filteredQuestions.length === 0) {
      setSelectedQuestionId(null);
      return;
    }
    if (!selectedQuestionId || !filteredQuestions.some((q) => q.id === selectedQuestionId)) {
      const firstUnqueued =
        filteredQuestions.find((q) => !queuedQuestions[q.id]) ?? filteredQuestions[0];
      setSelectedQuestionId(firstUnqueued.id);
    }
  }, [filteredQuestions, selectedQuestionId, queuedQuestions]);

  const activeQuestion =
    filteredQuestions.find((q) => q.id === selectedQuestionId) ?? filteredQuestions[0] ?? null;

  const activeDecisions = useMemo(
    () => branch.decisions.filter((d) => d.status !== "superseded"),
    [branch.decisions],
  );

  const settledPropositions = useMemo(() => {
    const base = activeDecisions.filter((d) => d.status === "agreed" || d.status === "built");
    if (!filterPartId) return base;
    return base.filter((d) => d.affectsNodes.includes(filterPartId));
  }, [activeDecisions, filterPartId]);

  const openForkPropositions = useMemo(() => {
    const base = activeDecisions.filter((d) => d.status === "needs_call" || d.status === "drifted");
    if (!filterPartId) return base;
    return base.filter((d) => d.affectsNodes.includes(filterPartId));
  }, [activeDecisions, filterPartId]);

  // Highlight parts touched by the active question (or all open questions if none selected).
  const highlightedPartIds = useMemo(() => {
    if (activeQuestion && activeQuestion.affectedNodeIds.length > 0) {
      return new Set(activeQuestion.affectedNodeIds);
    }
    return new Set(openQuestions.flatMap((q) => q.affectedNodeIds));
  }, [activeQuestion, openQuestions]);

  const openCountByPart = useMemo(() => {
    const map = new Map<string, number>();
    for (const q of openQuestions) {
      for (const nid of q.affectedNodeIds) {
        map.set(nid, (map.get(nid) ?? 0) + 1);
      }
    }
    return map;
  }, [openQuestions]);

  const queuedCount = openQuestions.filter((q) => Boolean(queuedQuestions[q.id])).length;
  const isSplitCanvas = panelWidth >= 820;
  const isReadyToLock = grill?.status === "ready_to_lock";

  const handleQueueAndAdvance = (draft: QueuedQuestionAnswer) => {
    onQueueQuestion(draft);
    const curIdx = filteredQuestions.findIndex((q) => q.id === draft.questionId);
    const nextUnqueued =
      filteredQuestions.find(
        (q, i) => i > curIdx && q.id !== draft.questionId && !queuedQuestions[q.id],
      ) ??
      filteredQuestions.find((q) => q.id !== draft.questionId && !queuedQuestions[q.id]);
    if (nextUnqueued) {
      setSelectedQuestionId(nextUnqueued.id);
    }
  };

  const renderPropositionRow = (dec: Decision, idx: number, total: number) => {
    const color = decisionStatusColor(dec.status, theme);
    const touchedNames = dec.affectsNodes
      .map((nid) => nodeLabelById.get(nid))
      .filter((v): v is string => Boolean(v));
    const linkedToActiveQuestion = activeQuestion?.affectedDecisionIds.includes(dec.id);

    return (
      <View key={dec.id}>
        <View
          style={{
            paddingVertical: SPACE.sm,
            paddingHorizontal: linkedToActiveQuestion ? SPACE.sm : 0,
            borderRadius: linkedToActiveQuestion ? RADIUS.sm : 0,
            backgroundColor: linkedToActiveQuestion ? theme.colors.surface2 : "transparent",
            gap: 3,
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
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE.xs,
                flex: 1,
                minWidth: 0,
              }}
            >
              <StatusDot color={color} />
              <Text
                style={{
                  fontSize: TYPE.body,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                  flexShrink: 1,
                }}
                numberOfLines={1}
              >
                {dec.title}
              </Text>
            </View>
            <Text style={{ fontSize: TYPE.meta, color, fontWeight: "500" }}>
              {decisionStatusLabel(dec.status)}
            </Text>
          </View>
          <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
            {dec.decision}
          </Text>
          {touchedNames.length > 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
              {dec.affectsNodes.map((nid) => {
                const label = nodeLabelById.get(nid);
                if (!label) return null;
                return (
                  <Pressable
                    key={nid}
                    accessibilityRole="button"
                    onPress={() => setFilterPartId((cur) => (cur === nid ? null : nid))}
                    style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                  >
                    <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent }}>
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </View>
        {idx < total - 1 ? <HairlineDivider theme={theme} /> : null}
      </View>
    );
  };

  const propositionsPane = (
    <View style={{ gap: SPACE.md }}>
      {/* Interactive Architecture Map */}
      <View style={{ gap: SPACE.xs }}>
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
              fontSize: TYPE.meta,
              fontWeight: "600",
              color: theme.colors.foregroundMuted,
            }}
          >
            PROPOSED ARCHITECTURE
            {activeQuestion && activeQuestion.affectedNodeIds.length > 0
              ? " · highlighted parts match active question"
              : ""}
          </Text>
          {filterPartId ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setFilterPartId(null)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderRadius: RADIUS.full,
                backgroundColor: theme.colors.surface2,
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent, fontWeight: "600" }}>
                {nodeLabelById.get(filterPartId) ?? filterPartId}
              </Text>
              <Icon name="X" size={11} color={theme.colors.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>

        {visuals.length > 0 ? (
          <VisualSection
            visuals={visuals}
            partsById={partsById}
            selectedPartId={filterPartId}
            highlightedPartIds={highlightedPartIds}
            onSelectPart={(pid) => setFilterPartId((cur) => (cur === pid ? null : pid))}
            panelWidth={isSplitCanvas ? Math.floor(panelWidth * 0.46) : panelWidth}
            dense
            theme={theme}
          />
        ) : (
          <SurfaceCard theme={theme}>
            <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
              Architecture map will appear here as the agent proposes parts.
            </Text>
          </SurfaceCard>
        )}

        {/* Quick part filter chips showing open-question counts */}
        {openCountByPart.size > 0 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setFilterPartId(null)}
              style={({ pressed }) => ({
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: RADIUS.full,
                borderWidth: 1,
                borderColor: !filterPartId ? theme.colors.accent : theme.colors.border,
                backgroundColor: !filterPartId ? theme.colors.surface2 : "transparent",
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <Text
                style={{
                  fontSize: TYPE.meta,
                  fontWeight: !filterPartId ? "600" : "400",
                  color: !filterPartId ? theme.colors.foreground : theme.colors.foregroundMuted,
                }}
              >
                All parts ({openQuestions.length})
              </Text>
            </Pressable>
            {[...openCountByPart.entries()].map(([pid, count]) => {
              const active = filterPartId === pid;
              const label = nodeLabelById.get(pid) ?? pid;
              return (
                <Pressable
                  key={pid}
                  accessibilityRole="button"
                  onPress={() => setFilterPartId(active ? null : pid)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: RADIUS.full,
                    borderWidth: 1,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                    backgroundColor: active ? theme.colors.surface2 : "transparent",
                    opacity: pressed ? 0.75 : 1,
                  })}
                >
                  <Text
                    style={{
                      fontSize: TYPE.meta,
                      fontWeight: active ? "600" : "400",
                      color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                    }}
                  >
                    {label} ({count})
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>

      {/* Architectural Propositions (settled + open forks) */}
      <View style={{ gap: SPACE.xs }}>
        <Pressable
          accessibilityRole="button"
          onPress={() => setPropositionsOpen((v) => !v)}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            opacity: pressed ? 0.75 : 1,
          })}
        >
          <SectionHeader
            title="Architectural propositions"
            count={settledPropositions.length + openForkPropositions.length}
            theme={theme}
          />
          <Icon
            name={propositionsOpen ? "ChevronDown" : "ChevronRight"}
            size={14}
            color={theme.colors.foregroundMuted}
          />
        </Pressable>

        {propositionsOpen ? (
          settledPropositions.length + openForkPropositions.length === 0 ? (
            <SurfaceCard theme={theme}>
              <Text style={{ fontSize: TYPE.body, color: theme.colors.foregroundMuted }}>
                {filterPartId
                  ? "No settled or pending propositions linked to this part yet."
                  : "Propositions will lock in here as you answer each round."}
              </Text>
            </SurfaceCard>
          ) : (
            <SurfaceCard theme={theme}>
              {openForkPropositions.map((d, i) =>
                renderPropositionRow(
                  d,
                  i,
                  openForkPropositions.length + settledPropositions.length,
                ),
              )}
              {settledPropositions.map((d, i) =>
                renderPropositionRow(
                  d,
                  openForkPropositions.length + i,
                  openForkPropositions.length + settledPropositions.length,
                ),
              )}
            </SurfaceCard>
          )
        ) : null}
      </View>
    </View>
  );

  const questionsPane = (
    <View style={{ gap: SPACE.md }}>
      {isReadyToLock && grill ? (
        <GrillBanner
          session={grill}
          settledDecisionCount={settledPropositions.length}
          partCount={branch.architecture.nodes.length}
          theme={theme}
          busy={completingGrill}
          onComplete={(action, finalNote) => {
            const payload = grillActionToCompletePayload(action, finalNote, false);
            onCompleteGrill({
              startBuilding: payload.startBuilding,
              executionMode: payload.executionMode,
              cancel: payload.cancel,
              note: payload.note,
              forceCompact: payload.forceCompact,
            });
          }}
        />
      ) : null}

      {filteredQuestions.length === 0 ? (
        <SurfaceCard theme={theme}>
          <View style={{ gap: SPACE.sm }}>
            <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: theme.colors.foreground }}>
              {filterPartId
                ? "No open questions for this part."
                : isReadyToLock
                  ? "All grill questions are settled."
                  : "Waiting for the agent to post Round questions."}
            </Text>
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {filterPartId
                ? "Clear the part filter to see the rest of this round's frontier."
                : isReadyToLock
                  ? "Review the proposed architecture and propositions, then click Lock & start building or Compact & start building."
                  : "As soon as the agent posts frontier questions, they will appear here anchored to the diagram."}
            </Text>
            {filterPartId ? (
              <ActionButton
                label="Show all questions"
                variant="text"
                theme={theme}
                onPress={() => setFilterPartId(null)}
              />
            ) : null}
          </View>
        </SurfaceCard>
      ) : (
        <>
          {/* Question Navigator Pill Strip */}
          <View style={{ gap: SPACE.xs }}>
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
                  fontSize: TYPE.meta,
                  fontWeight: "600",
                  color: theme.colors.foregroundMuted,
                }}
              >
                FRONTIER QUESTIONS ({queuedCount}/{openQuestions.length} QUEUED)
              </Text>
              {activeQuestion ? (
                <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                  {filteredQuestions.findIndex((q) => q.id === activeQuestion.id) + 1} of{" "}
                  {filteredQuestions.length}
                </Text>
              ) : null}
            </View>

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {filteredQuestions.map((q, idx) => {
                const isSelected = activeQuestion?.id === q.id;
                const isQueued = Boolean(queuedQuestions[q.id]);
                const tag = extractShortQuestionTag(q, idx);
                return (
                  <Pressable
                    key={q.id}
                    accessibilityRole="button"
                    onPress={() => setSelectedQuestionId(q.id)}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                      borderRadius: RADIUS.full,
                      borderWidth: isSelected ? 1.5 : 1,
                      borderColor: isSelected
                        ? theme.colors.accent
                        : isQueued
                          ? theme.colors.statusSuccess
                          : theme.colors.border,
                      backgroundColor: isSelected ? theme.colors.surface2 : theme.colors.surface1,
                      opacity: pressed ? 0.78 : 1,
                    })}
                  >
                    <StatusDot
                      color={
                        isQueued
                          ? theme.colors.statusSuccess
                          : isSelected
                            ? theme.colors.accent
                            : theme.colors.statusWarning
                      }
                      size={6}
                    />
                    <Text
                      style={{
                        fontSize: TYPE.meta,
                        fontWeight: isSelected ? "700" : "500",
                        color: theme.colors.foreground,
                      }}
                    >
                      {tag}
                    </Text>
                    {isQueued ? (
                      <Icon name="Check" size={11} color={theme.colors.statusSuccess} />
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Active Question Card */}
          {activeQuestion ? (
            <QuestionCard
              key={activeQuestion.id}
              question={activeQuestion}
              partsById={partsById}
              nodeLabelById={nodeLabelById}
              panelWidth={isSplitCanvas ? Math.floor(panelWidth * 0.52) : panelWidth}
              onSelectNode={(pid) => setFilterPartId((cur) => (cur === pid ? null : pid))}
              theme={theme}
              submitting={
                answeringQuestionId === activeQuestion.id || closingQuestionId === activeQuestion.id
              }
              queuedAnswer={queuedQuestions[activeQuestion.id]}
              onSubmit={(args) =>
                onAnswerQuestion({
                  questionId: activeQuestion.id,
                  ...args,
                  compactBeforeSend,
                })
              }
              onQueueAnswer={(draft) =>
                handleQueueAndAdvance({
                  questionId: activeQuestion.id,
                  questionTitle: activeQuestion.title,
                  ...draft,
                })
              }
              onRemoveQueuedAnswer={() => onRemoveQueuedQuestion(activeQuestion.id)}
              onDismiss={() => onCloseQuestion(activeQuestion.id)}
            />
          ) : null}
        </>
      )}
    </View>
  );

  return (
    <View style={{ gap: SPACE.md }}>
      {/* Compact Grill Mode Header Bar */}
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
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, flex: 1 }}>
            <StatusDot
              color={isReadyToLock ? theme.colors.statusSuccess : theme.colors.accent}
              size={8}
            />
            <Text style={{ fontSize: TYPE.heading, fontWeight: "700", color: theme.colors.foreground }}>
              Grill mode · Round {grill?.round ?? 1}
            </Text>
            <BadgePill
              label={isReadyToLock ? "Ready to lock" : `${openQuestions.length} open`}
              color={isReadyToLock ? theme.colors.statusSuccess : theme.colors.statusWarning}
              backgroundColor={theme.colors.surface2}
            />
            <BadgePill
              label={`${settledPropositions.length} settled`}
              color={theme.colors.accent}
              backgroundColor={theme.colors.surface2}
            />
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
            {grill && !isReadyToLock ? (
              <ActionButton
                label="End grill"
                variant="text"
                theme={theme}
                disabled={completingGrill}
                onPress={() => onCompleteGrill({ startBuilding: false, cancel: true })}
              />
            ) : null}
            <ActionButton
              label="Overview"
              variant="text"
              theme={theme}
              onPress={onSwitchToOverview}
            />
          </View>
        </View>
        {grill?.goal ? (
          <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>{grill.goal}</Text>
        ) : null}
        {grill?.frontierSummary ? (
          <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
            {grill.frontierSummary}
          </Text>
        ) : null}
      </SurfaceCard>

      {/* Responsive Split or Stacked Grill Canvas */}
      {isSplitCanvas ? (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.lg }}>
          <View style={{ flex: 46, minWidth: 0 }}>{propositionsPane}</View>
          <View style={{ flex: 54, minWidth: 0 }}>{questionsPane}</View>
        </View>
      ) : (
        <View style={{ gap: SPACE.lg }}>
          {propositionsPane}
          {questionsPane}
        </View>
      )}
    </View>
  );
}
