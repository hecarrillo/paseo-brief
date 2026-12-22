import { copyText, Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, Text, View, type TextInput as NativeTextInput } from "react-native";
import { resolveQuestionVisual } from "../shared/diagram";
import type { ProjectShareCopy } from "../shared/share-copy";
import {
  computeNodeProgress,
  NODE_DELIVERY_LABEL,
  type ArchitectureNode,
  type BriefUpdateEvent,
  type Decision,
  type DecisionStatus,
  type GrillSession,
  type OpenQuestion,
  type ResultCard,
} from "../shared/schema";
import type { QueuedQuestionAnswer } from "./batch-bar";
import {
  ActionButton,
  BadgePill,
  HairlineDivider,
  StatusDot,
  SurfaceCard,
} from "./primitives";
import { ProofGallery, type ProofLightboxImage } from "./proof-gallery";
import {
  cleanAuthorLabel,
  decisionStatusColor,
  decisionStatusLabel,
  formatShortTime,
  nodeStatusColor,
  questionKindColor,
  questionKindLabel,
  RADIUS,
  SPACE,
  toneColor,
  TYPE,
  type Theme,
} from "./tokens";
import { SingleVisualRenderer, type PartVisualMeta } from "./visuals";
import {
  pickImagesFromDisk,
  subscribeImagePaste,
  type AttachedImageDraft,
} from "./web";

export { formatShortTime };

/**
 * Flat two-line architecture part row. No per-row progress bar or triple pills.
 * Tapping expands proof details, files, and an optional note-to-batch control.
 */
export function PartRow({
  node,
  workspaceId,
  theme,
  selected,
  expanded,
  hasOpenQuestion,
  queuedNote,
  onSelect,
  onToggleExpand,
  onQueueNote,
  onClearQueuedNote,
  onOpenLightbox,
}: {
  node: ArchitectureNode;
  workspaceId: string;
  theme: Theme;
  selected: boolean;
  expanded: boolean;
  hasOpenQuestion: boolean;
  queuedNote?: string;
  onSelect: () => void;
  onToggleExpand: () => void;
  onQueueNote?: (note: string) => void;
  onClearQueuedNote?: () => void;
  onOpenLightbox: (img: ProofLightboxImage) => void;
}) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState(queuedNote ?? "");

  useEffect(() => {
    setNoteDraft(queuedNote ?? "");
  }, [queuedNote]);

  const nodeProgress = computeNodeProgress(node, []);
  const pct = nodeProgress.completionPercent ?? 0;
  const stageText = nodeProgress.deliveryLabel
    ?? (node.deliveryStage
      ? NODE_DELIVERY_LABEL[node.deliveryStage]
      : pct === 0
        ? "Planned"
        : pct >= 100
          ? "Live in prod"
          : "In progress");
  const dotColor =
    hasOpenQuestion || node.status === "at_risk"
      ? theme.colors.statusWarning
      : node.status === "removed"
        ? theme.colors.statusDanger
        : pct >= 75
          ? theme.colors.statusSuccess
          : pct > 0
            ? theme.colors.accent
            : theme.colors.foregroundMuted;
  const summaryLine = node.verifiedSummary?.trim() || node.role;
  const proofCount = node.proof.length;

  return (
    <View
      style={{
        borderRadius: selected ? RADIUS.sm : 0,
        backgroundColor: selected ? theme.colors.surface1 : "transparent",
        borderWidth: selected ? 1.5 : 0,
        borderColor: selected ? theme.colors.accent : "transparent",
      }}
    >
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          onSelect();
          onToggleExpand();
        }}
        style={({ pressed }) => ({
          paddingVertical: SPACE.md,
          paddingHorizontal: selected ? SPACE.md : SPACE.xs,
          gap: SPACE.xs,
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
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, flex: 1, minWidth: 0 }}>
            <StatusDot color={dotColor} />
            <Text
              style={{
                fontSize: TYPE.heading,
                fontWeight: "600",
                color: theme.colors.foreground,
                flexShrink: 1,
              }}
              numberOfLines={1}
            >
              {node.label}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <Text
              style={{
                fontSize: TYPE.meta,
                color: pct >= 100 ? theme.colors.statusSuccess : theme.colors.foregroundMuted,
                fontWeight: "500",
              }}
            >
              {pct}% · {stageText}
            </Text>
            <Icon
              name={expanded ? "ChevronDown" : "ChevronRight"}
              size={13}
              color={theme.colors.foregroundMuted}
            />
          </View>
        </View>

        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: SPACE.sm,
            paddingLeft: 14,
          }}
        >
          <Text
            style={{
              fontSize: TYPE.body,
              color: theme.colors.foregroundMuted,
              flex: 1,
            }}
            numberOfLines={expanded ? undefined : 2}
          >
            {summaryLine}
          </Text>
          {proofCount > 0 && !expanded ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted, flexShrink: 0 }}>
              {proofCount} proof{proofCount === 1 ? "" : "s"}
            </Text>
          ) : null}
        </View>

        {queuedNote && !expanded ? (
          <Text
            style={{
              fontSize: TYPE.meta,
              color: theme.colors.accent,
              paddingLeft: 14,
            }}
            numberOfLines={1}
          >
            Queued note: {queuedNote}
          </Text>
        ) : null}
      </Pressable>

      {expanded ? (
        <View
          style={{
            paddingHorizontal: selected ? SPACE.md : SPACE.sm,
            paddingBottom: SPACE.md,
            paddingLeft: selected ? SPACE.md + 14 : 18,
            gap: SPACE.sm,
          }}
        >
          {node.verifiedSummary && node.role && node.verifiedSummary !== node.role ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              Role: {node.role}
            </Text>
          ) : null}

          {node.files.length > 0 ? (
            <View style={{ gap: 2 }}>
              <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foregroundMuted }}>
                Files
              </Text>
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                {node.files.join(" · ")}
              </Text>
            </View>
          ) : null}

          {node.proof.length > 0 ? (
            <View style={{ gap: SPACE.xs }}>
              <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foregroundMuted }}>
                Proof ({node.proof.length})
              </Text>
              {node.proof.map((item, idx) => (
                <View key={`${item.label}-${idx}`} style={{ flexDirection: "row", gap: 6 }}>
                  <Text style={{ fontSize: TYPE.meta, color: theme.colors.statusSuccess }}>✓</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
                      {item.label}
                    </Text>
                    {item.detail ? (
                      <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                        {item.detail}
                      </Text>
                    ) : null}
                  </View>
                </View>
              ))}
              <ProofGallery
                workspaceId={workspaceId}
                proofs={node.proof}
                theme={theme}
                compact={false}
                onPreviewImage={onOpenLightbox}
              />
            </View>
          ) : null}

          {onQueueNote ? (
            noteOpen ? (
              <View style={{ gap: SPACE.xs }}>
                <TextInput
                  value={noteDraft}
                  onChangeText={setNoteDraft}
                  placeholder={`Feedback on ${node.label}...`}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  multiline
                  style={{
                    color: theme.colors.foreground,
                    fontSize: TYPE.body,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    borderRadius: RADIUS.sm,
                    paddingHorizontal: SPACE.sm,
                    paddingVertical: 6,
                    minHeight: 48,
                  }}
                />
                <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                  <ActionButton
                    label="Queue note"
                    variant="primary"
                    theme={theme}
                    disabled={!noteDraft.trim()}
                    onPress={() => {
                      onQueueNote(noteDraft.trim());
                      setNoteOpen(false);
                    }}
                  />
                  {queuedNote && onClearQueuedNote ? (
                    <ActionButton
                      label="Remove"
                      variant="dangerText"
                      theme={theme}
                      onPress={() => {
                        onClearQueuedNote();
                        setNoteDraft("");
                        setNoteOpen(false);
                      }}
                    />
                  ) : null}
                  <ActionButton
                    label="Cancel"
                    variant="text"
                    theme={theme}
                    onPress={() => setNoteOpen(false)}
                  />
                </View>
              </View>
            ) : (
              <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                <ActionButton
                  label={queuedNote ? "Edit queued note" : "Add note to batch"}
                  icon="MessageSquarePlus"
                  variant="text"
                  theme={theme}
                  onPress={() => setNoteOpen(true)}
                />
              </View>
            )
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Calm result/findings list: 1 column at half-width (<640px), 2 columns max on wide panes.
 * Uses flat hairline-divided items rather than nested bordered boxes.
 */
export function ResultList({
  cards,
  theme,
  panelWidth,
  nodeLabelById,
  onSelectNode,
}: {
  cards: readonly ResultCard[];
  theme: Theme;
  panelWidth: number;
  nodeLabelById?: ReadonlyMap<string, string>;
  onSelectNode?: (nodeId: string) => void;
}) {
  if (cards.length === 0) return null;
  const twoColumns = panelWidth >= 640 && cards.length > 1;

  return (
    <View
      style={{
        flexDirection: twoColumns ? "row" : "column",
        flexWrap: twoColumns ? "wrap" : "nowrap",
        gap: twoColumns ? SPACE.md : 0,
      }}
    >
      {cards.map((card, idx) => (
        <View
          key={card.id ?? `${card.title}-${idx}`}
          style={{
            width: twoColumns ? "48%" : "100%",
            paddingVertical: SPACE.sm,
            gap: SPACE.xs,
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
            <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, flex: 1, minWidth: 0 }}>
              <StatusDot color={toneColor(card.tone, theme)} />
              <Text
                style={{
                  fontSize: TYPE.body,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                  flexShrink: 1,
                }}
                numberOfLines={2}
              >
                {card.title}
              </Text>
            </View>
            {card.metric ? (
              <Text
                style={{
                  fontSize: TYPE.meta,
                  fontWeight: "600",
                  color: toneColor(card.tone, theme),
                  flexShrink: 0,
                }}
              >
                {card.metric}
              </Text>
            ) : null}
          </View>
          <Text
            style={{
              fontSize: TYPE.body,
              color: theme.colors.foregroundMuted,
              paddingLeft: 14,
            }}
          >
            {card.summary}
          </Text>
          {card.example ? (
            <Text
              style={{
                fontSize: TYPE.meta,
                color: theme.colors.foregroundMuted,
                backgroundColor: theme.colors.surface1,
                borderRadius: RADIUS.sm,
                paddingHorizontal: SPACE.sm,
                paddingVertical: 6,
                marginLeft: 14,
              }}
            >
              {card.example}
            </Text>
          ) : null}
          {card.nodeId && onSelectNode ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => onSelectNode(card.nodeId!)}
              style={{ paddingLeft: 14, alignSelf: "flex-start" }}
            >
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.accent }}>
                ↗ {nodeLabelById?.get(card.nodeId) ?? card.nodeId}
              </Text>
            </Pressable>
          ) : null}
          {!twoColumns && idx < cards.length - 1 ? <HairlineDivider theme={theme} /> : null}
        </View>
      ))}
    </View>
  );
}

/**
 * Calm Decision row: 6px dot + title + right-aligned status text.
 * Expands to show statement, rationale, proof, and quiet text actions.
 */
export function DecisionRow({
  decision,
  workspaceId,
  theme,
  expanded,
  queuedNote,
  onToggleExpand,
  onUpdateStatus,
  onQueueNote,
  onClearQueuedNote,
  onOpenLightbox,
}: {
  decision: Decision;
  workspaceId: string;
  theme: Theme;
  expanded: boolean;
  queuedNote?: string;
  onToggleExpand: () => void;
  onUpdateStatus?: (status: DecisionStatus) => void;
  onQueueNote?: (note: string) => void;
  onClearQueuedNote?: () => void;
  onOpenLightbox: (img: ProofLightboxImage) => void;
}) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState(queuedNote ?? "");

  useEffect(() => {
    setNoteDraft(queuedNote ?? "");
  }, [queuedNote]);

  const color = decisionStatusColor(decision.status, theme);

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        onPress={onToggleExpand}
        style={({ pressed }) => ({
          paddingVertical: SPACE.md,
          paddingHorizontal: SPACE.xs,
          gap: SPACE.xs,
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
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, flex: 1, minWidth: 0 }}>
            <StatusDot color={color} />
            <Text
              style={{
                fontSize: TYPE.body,
                fontWeight: "600",
                color: theme.colors.foreground,
                flexShrink: 1,
              }}
              numberOfLines={expanded ? undefined : 1}
            >
              {decision.title}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <Text style={{ fontSize: TYPE.meta, color, fontWeight: "500" }}>
              {decisionStatusLabel(decision.status)}
            </Text>
            <Icon
              name={expanded ? "ChevronDown" : "ChevronRight"}
              size={13}
              color={theme.colors.foregroundMuted}
            />
          </View>
        </View>
        {!expanded ? (
          <Text
            style={{
              fontSize: TYPE.meta,
              color: theme.colors.foregroundMuted,
              paddingLeft: 14,
            }}
            numberOfLines={1}
          >
            {decision.decision}
          </Text>
        ) : null}
      </Pressable>

      {expanded ? (
        <View style={{ paddingLeft: 18, paddingRight: SPACE.xs, paddingBottom: SPACE.md, gap: SPACE.sm }}>
          <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
            {decision.decision}
          </Text>
          {decision.rationale ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              Why: {decision.rationale}
            </Text>
          ) : null}
          {decision.driftNote ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.statusWarning }}>
              Drift: {decision.driftNote}
            </Text>
          ) : null}

          {decision.proof.length > 0 ? (
            <ProofGallery
              workspaceId={workspaceId}
              proofs={decision.proof}
              theme={theme}
              compact={false}
              onPreviewImage={onOpenLightbox}
            />
          ) : null}

          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
            {onUpdateStatus && decision.status !== "built" ? (
              <ActionButton
                label="Mark built"
                variant="text"
                theme={theme}
                onPress={() => onUpdateStatus("built")}
              />
            ) : null}
            {onUpdateStatus && decision.status === "built" ? (
              <ActionButton
                label="Flag drifted"
                variant="text"
                theme={theme}
                onPress={() => onUpdateStatus("drifted")}
              />
            ) : null}
            {onQueueNote && !noteOpen ? (
              <ActionButton
                label={queuedNote ? "Edit note" : "Add note"}
                variant="text"
                theme={theme}
                onPress={() => setNoteOpen(true)}
              />
            ) : null}
          </View>

          {noteOpen && onQueueNote ? (
            <View style={{ gap: SPACE.xs }}>
              <TextInput
                value={noteDraft}
                onChangeText={setNoteDraft}
                placeholder="Note for agent..."
                placeholderTextColor={theme.colors.foregroundMuted}
                multiline
                style={{
                  color: theme.colors.foreground,
                  fontSize: TYPE.body,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: RADIUS.sm,
                  paddingHorizontal: SPACE.sm,
                  paddingVertical: 6,
                }}
              />
              <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                <ActionButton
                  label="Queue note"
                  variant="primary"
                  theme={theme}
                  disabled={!noteDraft.trim()}
                  onPress={() => {
                    onQueueNote(noteDraft.trim());
                    setNoteOpen(false);
                  }}
                />
                {queuedNote && onClearQueuedNote ? (
                  <ActionButton
                    label="Remove"
                    variant="dangerText"
                    theme={theme}
                    onPress={() => {
                      onClearQueuedNote();
                      setNoteDraft("");
                      setNoteOpen(false);
                    }}
                  />
                ) : null}
                <ActionButton
                  label="Cancel"
                  variant="text"
                  theme={theme}
                  onPress={() => setNoteOpen(false)}
                />
              </View>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Calm, single-surface Question card:
 * - No internal question ID pill, no option ID prefix, no Prompt diagram accordion.
 * - Visual renders directly inline via SingleVisualRenderer.
 * - One primary filled CTA; secondary actions are quiet text buttons.
 */
export function QuestionCard({
  question,
  theme,
  panelWidth = 520,
  partsById,
  nodeLabelById,
  onSelectNode,
  submitting = false,
  queuedAnswer,
  onSubmit,
  onQueueAnswer,
  onRemoveQueuedAnswer,
  onDismiss,
}: {
  question: OpenQuestion;
  theme: Theme;
  panelWidth?: number;
  partsById?: ReadonlyMap<string, PartVisualMeta>;
  nodeLabelById?: ReadonlyMap<string, string>;
  onSelectNode?: (nodeId: string) => void;
  submitting?: boolean;
  queuedAnswer?: QueuedQuestionAnswer;
  onSubmit: (payload: {
    optionId?: string;
    note?: string;
    images?: AttachedImageDraft[];
    sendToAgent: boolean;
  }) => void;
  onQueueAnswer?: (payload: {
    optionId?: string;
    optionLabel?: string;
    note?: string;
    images?: AttachedImageDraft[];
  }) => void;
  onRemoveQueuedAnswer?: () => void;
  onDismiss?: () => void;
}) {
  const toast = useToast();
  const recommended = useMemo(
    () => question.options.find((o) => o.recommended) ?? question.options[0],
    [question.options],
  );
  const [selectedOptionId, setSelectedOptionId] = useState<string | undefined>(
    queuedAnswer ? queuedAnswer.optionId : recommended?.id,
  );
  const [note, setNote] = useState(queuedAnswer?.note ?? "");
  const [images, setImages] = useState<AttachedImageDraft[]>(queuedAnswer?.images ?? []);
  const [noteFocused, setNoteFocused] = useState(false);
  const noteInputRef = useRef<NativeTextInput | null>(null);

  useEffect(() => {
    setSelectedOptionId(queuedAnswer ? queuedAnswer.optionId : recommended?.id);
    setNote(queuedAnswer?.note ?? "");
    setImages(queuedAnswer?.images ?? []);
  }, [question.id, queuedAnswer, recommended?.id]);

  const isCustomOnly = question.options.length > 0 && selectedOptionId === undefined;

  useEffect(() => {
    return subscribeImagePaste(noteFocused, (pasted) => {
      setImages((prev) => [...prev, ...pasted].slice(0, 6));
      toast.show(`Attached ${pasted.length} image${pasted.length === 1 ? "" : "s"}`, {
        variant: "info",
      });
    });
  }, [noteFocused, toast]);

  const visual = useMemo(() => resolveQuestionVisual(question), [question]);
  const kindColor = questionKindColor(question.kind, theme);
  const selectedOption = question.options.find((o) => o.id === selectedOptionId);
  const canSubmit = Boolean(selectedOptionId || note.trim().length > 0 || images.length > 0);
  const isDeliveryFailed = question.deliveryStatus === "failed";

  const primaryLabel =
    question.kind === "approval"
      ? "Approve & reply"
      : question.kind === "action"
        ? "Confirm & reply"
        : "Lock & reply";

  return (
    <SurfaceCard theme={theme} selected={Boolean(queuedAnswer)}>
      {/* Header: Kind badge + clean title */}
      <View style={{ gap: SPACE.xs }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: SPACE.sm }}>
          <BadgePill
            label={questionKindLabel(question.kind)}
            color={kindColor}
            backgroundColor={theme.colors.surface2}
          />
          {question.askedAt ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {formatShortTime(question.askedAt)}
            </Text>
          ) : null}
        </View>
        <Text
          style={{
            fontSize: TYPE.heading,
            fontWeight: "600",
            color: theme.colors.foreground,
          }}
        >
          {question.title}
        </Text>
        {question.affectedNodeIds.length > 0 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              Touches:
            </Text>
            {question.affectedNodeIds.map((nodeId, idx) => {
              const label = nodeLabelById?.get(nodeId) ?? nodeId;
              return (
                <View key={nodeId} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Pressable
                    disabled={!onSelectNode}
                    onPress={() => onSelectNode?.(nodeId)}
                    style={({ pressed }) => ({ opacity: pressed && onSelectNode ? 0.7 : 1 })}
                  >
                    <Text
                      style={{
                        fontSize: TYPE.meta,
                        fontWeight: "500",
                        color: onSelectNode ? theme.colors.accent : theme.colors.foreground,
                      }}
                    >
                      {label}
                    </Text>
                  </Pressable>
                  {idx < question.affectedNodeIds.length - 1 ? (
                    <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                      ·
                    </Text>
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}
      </View>

      {/* Why now + Prompt */}
      <View style={{ gap: SPACE.xs }}>
        {question.whyNow ? (
          <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
            {question.whyNow}
          </Text>
        ) : null}
        <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
          {question.prompt}
        </Text>
      </View>

      {/* Delivery failure banner if applicable */}
      {isDeliveryFailed ? (
        <View
          style={{
            padding: SPACE.sm,
            borderRadius: RADIUS.sm,
            backgroundColor: theme.colors.surface0,
            gap: SPACE.xs,
          }}
        >
          <Text style={{ fontSize: TYPE.meta, color: theme.colors.statusDanger, fontWeight: "600" }}>
            Reply saved, delivery failed
          </Text>
          {question.deliveryError ? (
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {question.deliveryError}
            </Text>
          ) : null}
        </View>
      ) : null}

      {/* Inline evidence cards */}
      {question.cards.length > 0 ? (
        <View
          style={{
            backgroundColor: theme.colors.surface0,
            borderRadius: RADIUS.sm,
            paddingHorizontal: SPACE.sm,
            paddingVertical: SPACE.xs,
          }}
        >
          <ResultList
            cards={question.cards}
            theme={theme}
            panelWidth={Math.max(280, panelWidth - 48)}
            nodeLabelById={nodeLabelById}
            onSelectNode={onSelectNode}
          />
        </View>
      ) : null}

      {/* Inline visual directly (no extra accordion) */}
      {visual ? (
        <View
          style={{
            backgroundColor: theme.colors.surface0,
            borderRadius: RADIUS.sm,
            padding: SPACE.sm,
          }}
        >
          <SingleVisualRenderer
            visual={visual}
            partsById={partsById}
            onSelectPart={onSelectNode}
            panelWidth={Math.max(280, panelWidth - 48)}
            dense
            theme={theme}
          />
        </View>
      ) : null}

      {/* Runnable commands */}
      {question.commands.length > 0 ? (
        <View style={{ gap: SPACE.sm }}>
          {question.commands.map((cmd, idx) => (
            <View
              key={`${cmd.label}-${idx}`}
              style={{
                backgroundColor: theme.colors.surface0,
                borderRadius: RADIUS.sm,
                padding: SPACE.sm,
                gap: SPACE.xs,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: SPACE.sm }}>
                <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color: theme.colors.foregroundMuted }}>
                  {cmd.label}
                </Text>
                <ActionButton
                  label="Copy"
                  icon="Copy"
                  variant="text"
                  theme={theme}
                  onPress={async () => {
                    try {
                      await copyText(cmd.command);
                      toast.show("Copied command", { variant: "success" });
                    } catch {
                      toast.error("Could not copy command");
                    }
                  }}
                />
              </View>
              <Text
                selectable
                style={{
                  fontSize: TYPE.meta,
                  color: theme.colors.foreground,
                  fontFamily: "monospace",
                }}
              >
                {cmd.command}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {/* Options as clean radio rows (no option ID prefix!) + "Other" option to use note only */}
      {question.options.length > 0 ? (
        <View style={{ gap: SPACE.xs }}>
          {question.options.map((opt) => {
            const isSelected = selectedOptionId === opt.id;
            return (
              <Pressable
                key={opt.id}
                accessibilityRole="radio"
                accessibilityState={{ selected: isSelected }}
                onPress={() => setSelectedOptionId((prev) => (prev === opt.id ? undefined : opt.id))}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: SPACE.sm,
                  padding: SPACE.sm,
                  borderRadius: RADIUS.sm,
                  backgroundColor: theme.colors.surface0,
                  borderWidth: isSelected ? 1.5 : 0,
                  borderColor: isSelected ? theme.colors.accent : "transparent",
                  opacity: pressed ? 0.82 : 1,
                })}
              >
                <View
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: 8,
                    marginTop: 2,
                    borderWidth: 1.5,
                    borderColor: isSelected ? theme.colors.accent : theme.colors.border,
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  {isSelected ? (
                    <View
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: theme.colors.accent,
                      }}
                    />
                  ) : null}
                </View>

                <View style={{ flex: 1, gap: 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: SPACE.sm }}>
                    <Text
                      style={{
                        fontSize: TYPE.body,
                        fontWeight: "600",
                        color: theme.colors.foreground,
                      }}
                    >
                      {opt.label}
                    </Text>
                    {opt.recommended ? (
                      <BadgePill
                        label="Recommended"
                        color={theme.colors.accent}
                        backgroundColor={theme.colors.surface2}
                      />
                    ) : null}
                    {opt.paradigm ? (
                      <BadgePill
                        label={opt.paradigm}
                        color={theme.colors.foreground}
                        backgroundColor={theme.colors.surface2}
                      />
                    ) : null}
                  </View>
                  {opt.dataStructure ? (
                    <Text style={{ fontSize: TYPE.meta, fontWeight: "500", color: theme.colors.accent }}>
                      Data structure: {opt.dataStructure}
                    </Text>
                  ) : null}
                  <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                    {opt.summary}
                  </Text>
                  {opt.impact ? (
                    <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                      Impact: {opt.impact}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            );
          })}

          {/* Explicit "None / custom note only" radio row */}
          <Pressable
            accessibilityRole="radio"
            accessibilityState={{ selected: isCustomOnly }}
            onPress={() => {
              setSelectedOptionId(undefined);
              noteInputRef.current?.focus();
            }}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "flex-start",
              gap: SPACE.sm,
              padding: SPACE.sm,
              borderRadius: RADIUS.sm,
              backgroundColor: theme.colors.surface0,
              borderWidth: isCustomOnly ? 1.5 : 0,
              borderColor: isCustomOnly ? theme.colors.accent : "transparent",
              opacity: pressed ? 0.82 : 1,
            })}
          >
            <View
              style={{
                width: 16,
                height: 16,
                borderRadius: 8,
                marginTop: 2,
                borderWidth: 1.5,
                borderColor: isCustomOnly ? theme.colors.accent : theme.colors.border,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              {isCustomOnly ? (
                <View
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: theme.colors.accent,
                  }}
                />
              ) : null}
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text
                style={{
                  fontSize: TYPE.body,
                  fontWeight: "600",
                  color: theme.colors.foreground,
                }}
              >
                Other (use my note only)
              </Text>
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                Skip the options above and send only your note or image.
              </Text>
            </View>
          </Pressable>
        </View>
      ) : null}

      {/* Note input + optional image attachments */}
      <View style={{ gap: SPACE.xs }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
          <TextInput
            ref={noteInputRef}
            value={note}
            onChangeText={setNote}
            onFocus={() => setNoteFocused(true)}
            onBlur={() => setNoteFocused(false)}
            returnKeyType="send"
            onSubmitEditing={() => {
              if (!submitting && canSubmit) {
                onSubmit({
                  optionId: selectedOptionId,
                  note: note.trim() || undefined,
                  images: images.length > 0 ? images : undefined,
                  sendToAgent: true,
                });
              }
            }}
            placeholder={
              isCustomOnly
                ? "Write your direction or paste image..."
                : "Add note or paste image (optional)..."
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              flex: 1,
              color: theme.colors.foreground,
              fontSize: TYPE.body,
              backgroundColor: theme.colors.surface0,
              borderWidth: 1,
              borderColor: isCustomOnly ? theme.colors.accent : theme.colors.border,
              borderRadius: RADIUS.sm,
              paddingHorizontal: SPACE.sm,
              paddingVertical: 7,
            }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Attach image"
            onPress={async () => {
              const picked = await pickImagesFromDisk(6 - images.length);
              if (picked.length > 0) {
                setImages((prev) => [...prev, ...picked].slice(0, 6));
              }
            }}
            style={({ pressed }) => ({
              padding: SPACE.sm,
              borderRadius: RADIUS.sm,
              opacity: pressed ? 0.65 : 1,
            })}
          >
            <Icon name="ImagePlus" size={16} color={theme.colors.foregroundMuted} />
          </Pressable>
        </View>

        {images.length > 0 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
            {images.map((img) => (
              <View
                key={img.id}
                style={{
                  position: "relative",
                  width: 52,
                  height: 52,
                  borderRadius: RADIUS.sm,
                  overflow: "hidden",
                  backgroundColor: theme.colors.surface0,
                }}
              >
                <Image
                  source={{ uri: img.dataUrl }}
                  style={{ width: 52, height: 52 }}
                  resizeMode="cover"
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${img.name}`}
                  onPress={() => setImages((prev) => prev.filter((item) => item.id !== img.id))}
                  style={{
                    position: "absolute",
                    top: 2,
                    right: 2,
                    width: 16,
                    height: 16,
                    borderRadius: 8,
                    backgroundColor: theme.colors.surface0,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Icon name="X" size={10} color={theme.colors.foreground} />
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      {/* Footer: ONE filled primary CTA + quiet text secondary buttons */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACE.sm,
          paddingTop: SPACE.xs,
        }}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.xs }}>
          <ActionButton
            label={submitting ? "Sending..." : primaryLabel}
            icon="Send"
            variant="primary"
            theme={theme}
            disabled={submitting || !canSubmit}
            onPress={() =>
              onSubmit({
                optionId: selectedOptionId,
                note: note.trim() || undefined,
                images: images.length > 0 ? images : undefined,
                sendToAgent: true,
              })
            }
          />
          {onQueueAnswer ? (
            queuedAnswer && onRemoveQueuedAnswer ? (
              <ActionButton
                label="Remove from batch"
                variant="text"
                theme={theme}
                disabled={submitting}
                onPress={onRemoveQueuedAnswer}
              />
            ) : (
              <ActionButton
                label="Add to batch"
                variant="text"
                theme={theme}
                disabled={submitting || !canSubmit}
                onPress={() =>
                  onQueueAnswer({
                    optionId: selectedOptionId,
                    optionLabel: selectedOption?.label,
                    note: note.trim() || undefined,
                    images: images.length > 0 ? images : undefined,
                  })
                }
              />
            )
          ) : null}
        </View>
        {onDismiss ? (
          <ActionButton
            label="Dismiss"
            variant="text"
            theme={theme}
            disabled={submitting}
            onPress={onDismiss}
          />
        ) : null}
      </View>
    </SurfaceCard>
  );
}

export type GrillCompleteAction =
  | "compact_and_build_subagents"
  | "build_subagents"
  | "compact_and_build_inline"
  | "lock_only"
  | "cancel";

export function grillActionToCompletePayload(
  action: GrillCompleteAction,
  note: string | undefined,
  compactBeforeSend: boolean,
): {
  startBuilding: boolean;
  executionMode: "subagents" | "inline";
  cancel: boolean;
  note?: string;
  compactBeforeSend: boolean;
  forceCompact: boolean;
} {
  const startBuilding =
    action === "compact_and_build_subagents" ||
    action === "build_subagents" ||
    action === "compact_and_build_inline";
  const forceCompact =
    action === "compact_and_build_subagents" || action === "compact_and_build_inline";
  const executionMode = action === "compact_and_build_inline" ? "inline" : "subagents";
  return {
    startBuilding,
    executionMode,
    cancel: action === "cancel",
    note,
    compactBeforeSend: forceCompact ? true : compactBeforeSend,
    forceCompact,
  };
}

/**
 * Calm grill-me status/lock card. Appears inside "Needs you" when ready_to_lock,
 * or as a quiet single-row indicator when active.
 */
export function GrillBanner({
  session,
  settledDecisionCount,
  partCount,
  theme,
  busy = false,
  onComplete,
}: {
  session: GrillSession;
  settledDecisionCount: number;
  partCount: number;
  theme: Theme;
  busy?: boolean;
  onComplete: (action: GrillCompleteAction, note?: string) => void;
}) {
  const [finalNote, setFinalNote] = useState("");

  if (session.status === "completed") return null;

  if (session.status === "active") {
    return (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACE.sm,
          paddingVertical: SPACE.sm,
          paddingHorizontal: SPACE.sm,
          borderRadius: RADIUS.sm,
          backgroundColor: theme.colors.surface1,
        }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
            <StatusDot color={theme.colors.accent} />
            <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: theme.colors.foreground }}>
              Grill-me · Round {session.round}
            </Text>
          </View>
          {session.frontierSummary || session.goal ? (
            <Text
              style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted, paddingLeft: 14 }}
              numberOfLines={2}
            >
              {session.frontierSummary || session.goal}
            </Text>
          ) : null}
        </View>
        <ActionButton
          label="End"
          variant="text"
          theme={theme}
          disabled={busy}
          onPress={() => onComplete("cancel")}
        />
      </View>
    );
  }

  return (
    <SurfaceCard theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: SPACE.sm }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
          <StatusDot color={theme.colors.statusSuccess} />
          <Text style={{ fontSize: TYPE.heading, fontWeight: "600", color: theme.colors.foreground }}>
            Plan ready to lock
          </Text>
        </View>
        <ActionButton
          label="End"
          variant="text"
          theme={theme}
          disabled={busy}
          onPress={() => onComplete("cancel")}
        />
      </View>

      {session.goal ? (
        <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
          {session.goal}
        </Text>
      ) : null}

      <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
        Round {session.round} · {settledDecisionCount} decisions · {partCount} parts
      </Text>

      <TextInput
        value={finalNote}
        onChangeText={setFinalNote}
        placeholder="Optional final note before locking..."
        placeholderTextColor={theme.colors.foregroundMuted}
        style={{
          color: theme.colors.foreground,
          fontSize: TYPE.body,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: RADIUS.sm,
          paddingHorizontal: SPACE.sm,
          paddingVertical: 7,
        }}
      />

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
        <ActionButton
          label={busy ? "Starting..." : "Compact & build (subagents)"}
          icon="Layers"
          variant="primary"
          theme={theme}
          disabled={busy}
          onPress={() => onComplete("compact_and_build_subagents", finalNote.trim() || undefined)}
        />
        <ActionButton
          label="Build (subagents)"
          icon="Play"
          variant="text"
          theme={theme}
          disabled={busy}
          onPress={() => onComplete("build_subagents", finalNote.trim() || undefined)}
        />
        <ActionButton
          label="Compact & build inline"
          icon="Minimize2"
          variant="text"
          theme={theme}
          disabled={busy}
          onPress={() => onComplete("compact_and_build_inline", finalNote.trim() || undefined)}
        />
        <ActionButton
          label="Lock plan only"
          variant="text"
          theme={theme}
          disabled={busy}
          onPress={() => onComplete("lock_only", finalNote.trim() || undefined)}
        />
      </View>
    </SurfaceCard>
  );
}

/**
 * Compact launch bar shown on Overview whenever stage is "planning" with 0 open questions
 * (even after grill is completed or when planning without grill), so "Compact & build (subagents)"
 * is always one click away.
 */
export function ReadyToBuildBar({
  settledDecisionCount,
  partCount,
  theme,
  busy = false,
  onComplete,
}: {
  settledDecisionCount: number;
  partCount: number;
  theme: Theme;
  busy?: boolean;
  onComplete: (action: GrillCompleteAction, note?: string) => void;
}) {
  const [note, setNote] = useState("");
  return (
    <SurfaceCard theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: SPACE.sm }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
          <StatusDot color={theme.colors.statusSuccess} />
          <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: theme.colors.foreground }}>
            Ready to build
          </Text>
        </View>
        <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
          {settledDecisionCount} decisions · {partCount} parts
        </Text>
      </View>
      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder="Optional note before building..."
        placeholderTextColor={theme.colors.foregroundMuted}
        style={{
          color: theme.colors.foreground,
          fontSize: TYPE.body,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: RADIUS.sm,
          paddingHorizontal: SPACE.sm,
          paddingVertical: 6,
        }}
      />
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
        <ActionButton
          label={busy ? "Starting..." : "Compact & build (subagents)"}
          icon="Layers"
          variant="primary"
          theme={theme}
          disabled={busy}
          onPress={() => onComplete("compact_and_build_subagents", note.trim() || undefined)}
        />
        <ActionButton
          label="Build (subagents)"
          icon="Play"
          variant="text"
          theme={theme}
          disabled={busy}
          onPress={() => onComplete("build_subagents", note.trim() || undefined)}
        />
        <ActionButton
          label="Compact & build inline"
          icon="Minimize2"
          variant="text"
          theme={theme}
          disabled={busy}
          onPress={() => onComplete("compact_and_build_inline", note.trim() || undefined)}
        />
      </View>
    </SurfaceCard>
  );
}

/**
 * Quiet History drawer at the bottom of BriefPanel — replaces the noisy top-of-panel feed.
 */
export function HistoryList({
  updates,
  theme,
}: {
  updates: readonly BriefUpdateEvent[];
  theme: Theme;
}) {
  if (updates.length === 0) {
    return (
      <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
        No updates yet.
      </Text>
    );
  }
  return (
    <View style={{ gap: SPACE.sm }}>
      {updates.slice(0, 20).map((item) => {
        const who = cleanAuthorLabel(item.by);
        return (
          <View key={item.id} style={{ gap: 2 }}>
            <Text style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
              {item.summary}
            </Text>
            <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
              {formatShortTime(item.at)}
              {who ? ` · ${who}` : ""}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/**
 * Calm copyable Share & Release Blurb card:
 * - One-liner to quickly tell teammates what you are working on.
 * - Release blurb ready to paste in product chat to sell the feature.
 */
export function ShareBlurbCard({
  copy,
  theme,
  onClose,
}: {
  copy: ProjectShareCopy;
  theme: Theme;
  onClose?: () => void;
}) {
  const toast = useToast();

  const handleCopy = async (text: string, label: string) => {
    try {
      await copyText(text);
      toast.show(`Copied ${label}`, { variant: "success" });
    } catch {
      toast.error(`Could not copy ${label}`);
    }
  };

  return (
    <SurfaceCard theme={theme}>
      <View style={{ gap: SPACE.xs }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: SPACE.sm,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
            <Text
              style={{
                fontSize: TYPE.meta,
                fontWeight: "600",
                color: theme.colors.foregroundMuted,
                textTransform: "uppercase",
                letterSpacing: 0.4,
              }}
            >
              One-liner
            </Text>
            {copy.oneLinerAutoDrafted ? (
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                · Auto-draft
              </Text>
            ) : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
            <ActionButton
              label="Copy"
              icon="Copy"
              variant="text"
              theme={theme}
              onPress={() => void handleCopy(copy.oneLiner, "1-liner")}
            />
            {onClose ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close share card"
                onPress={onClose}
                style={({ pressed }) => ({ padding: 4, opacity: pressed ? 0.65 : 1 })}
              >
                <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>
        <Text selectable style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
          {copy.oneLiner}
        </Text>
      </View>

      <HairlineDivider theme={theme} />

      <View style={{ gap: SPACE.xs }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: SPACE.sm,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
            <Text
              style={{
                fontSize: TYPE.meta,
                fontWeight: "600",
                color: theme.colors.foregroundMuted,
                textTransform: "uppercase",
                letterSpacing: 0.4,
              }}
            >
              Release blurb
            </Text>
            {copy.releaseBlurbAutoDrafted ? (
              <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
                · Auto-draft
              </Text>
            ) : null}
          </View>
          <ActionButton
            label="Copy blurb"
            icon="Copy"
            variant="text"
            theme={theme}
            onPress={() => void handleCopy(copy.releaseBlurb, "release blurb")}
          />
        </View>
        <Text selectable style={{ fontSize: TYPE.body, color: theme.colors.foreground }}>
          {copy.releaseBlurb}
        </Text>
      </View>
    </SurfaceCard>
  );
}
