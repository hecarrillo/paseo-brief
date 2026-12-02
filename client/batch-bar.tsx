import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import type { DecisionStatus } from "../shared/schema";
import {
  pickImagesFromDisk,
  subscribeImagePaste,
  type AttachedImageDraft,
} from "./web";

type Theme = PluginHostProps["theme"];

export interface QueuedQuestionAnswer {
  questionId: string;
  questionTitle: string;
  optionId?: string;
  optionLabel?: string;
  note?: string;
  images?: AttachedImageDraft[];
}

export interface QueuedDecisionNote {
  decisionId: string;
  decisionTitle: string;
  status: DecisionStatus;
  message: string;
}

export interface QueuedNodeNote {
  nodeId: string;
  nodeLabel: string;
  message: string;
}

export function BatchSendBar({
  questionAnswers,
  decisionNotes,
  nodeNotes,
  generalNote,
  onChangeGeneralNote,
  batchImages,
  onChangeBatchImages,
  onRemoveQuestion,
  onRemoveDecision,
  onRemoveNode,
  onClearAll,
  onSendBatch,
  actionLabel,
  agentContextPercent,
  compactBeforeSend,
  onToggleCompactBeforeSend,
  sending,
  embedded = false,
  theme,
  compact,
}: {
  questionAnswers: QueuedQuestionAnswer[];
  decisionNotes: QueuedDecisionNote[];
  nodeNotes: QueuedNodeNote[];
  generalNote: string;
  onChangeGeneralNote: (text: string) => void;
  batchImages?: AttachedImageDraft[];
  onChangeBatchImages?: (next: AttachedImageDraft[]) => void;
  onRemoveQuestion: (questionId: string) => void;
  onRemoveDecision: (decisionId: string) => void;
  onRemoveNode: (nodeId: string) => void;
  onClearAll: () => void;
  onSendBatch: (sendToAgent: boolean) => void;
  actionLabel?: string;
  agentContextPercent?: number | null;
  compactBeforeSend: boolean;
  onToggleCompactBeforeSend: (next: boolean) => void;
  sending: boolean;
  embedded?: boolean;
  theme: Theme;
  compact: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [noteFocused, setNoteFocused] = useState(false);

  const images = batchImages ?? [];
  useEffect(() => {
    if (!onChangeBatchImages) return;
    return subscribeImagePaste(expanded && noteFocused, (pasted) => {
      onChangeBatchImages([...images, ...pasted].slice(0, 6));
    });
  }, [expanded, images, noteFocused, onChangeBatchImages]);

  const count = questionAnswers.length + decisionNotes.length + nodeNotes.length;
  if (count === 0) return null;

  const willTriggerCompact =
    compactBeforeSend &&
    (agentContextPercent === undefined || agentContextPercent === null || agentContextPercent > 25);
  const compactToggleLabel =
    agentContextPercent !== undefined && agentContextPercent !== null
      ? agentContextPercent > 25
        ? `Compact first (${agentContextPercent}% > 25%)`
        : `Compact if >25% (${agentContextPercent}%)`
      : "Compact if >25%";

  const summaryParts = [
    questionAnswers.length > 0 ? `${questionAnswers.length} Q` : null,
    nodeNotes.length > 0 ? `${nodeNotes.length} arch` : null,
    decisionNotes.length > 0 ? `${decisionNotes.length} dec` : null,
  ].filter(Boolean);

  return (
    <View
      style={{
        backgroundColor: embedded ? theme.colors.surface2 : theme.colors.surface1,
        borderTopWidth: 1,
        borderTopColor: theme.colors.accent,
        paddingHorizontal: embedded ? (compact ? 10 : 12) : compact ? 12 : 18,
        paddingVertical: 10,
        gap: 10,
      }}
    >
      {expanded && (
        <View style={{ gap: 6, maxHeight: 240 }}>
          {questionAnswers.map((item) => (
            <View
              key={`q-${item.questionId}`}
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
                borderWidth: 1,
                borderRadius: 8,
                paddingHorizontal: 9,
                paddingVertical: 6,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: theme.colors.statusWarning, fontSize: 11, fontWeight: "700" }}>
                  {item.questionId} · {item.questionTitle}
                </Text>
                <Text
                  numberOfLines={1}
                  style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}
                >
                  {[
                    item.optionLabel,
                    item.note,
                    item.images && item.images.length > 0
                      ? `${item.images.length} image${item.images.length === 1 ? "" : "s"}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" — ")}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => onRemoveQuestion(item.questionId)}
                style={{ padding: 4 }}
              >
                <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
              </Pressable>
            </View>
          ))}

          {nodeNotes.map((item) => (
            <View
              key={`n-${item.nodeId}`}
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
                borderWidth: 1,
                borderRadius: 8,
                paddingHorizontal: 9,
                paddingVertical: 6,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "700" }}>
                  Architecture · {item.nodeLabel}
                </Text>
                <Text
                  numberOfLines={1}
                  style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}
                >
                  {item.message}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => onRemoveNode(item.nodeId)}
                style={{ padding: 4 }}
              >
                <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
              </Pressable>
            </View>
          ))}

          {decisionNotes.map((item) => (
            <View
              key={`d-${item.decisionId}`}
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
                borderWidth: 1,
                borderRadius: 8,
                paddingHorizontal: 9,
                paddingVertical: 6,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "700" }}>
                  {item.decisionId} ({item.status === "needs_call" ? "Flag issue" : "Keep agreed"}) ·{" "}
                  {item.decisionTitle}
                </Text>
                <Text
                  numberOfLines={1}
                  style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}
                >
                  {item.message}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => onRemoveDecision(item.decisionId)}
                style={{ padding: 4 }}
              >
                <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
              </Pressable>
            </View>
          ))}

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <TextInput
              value={generalNote}
              onChangeText={onChangeGeneralNote}
              onFocus={() => setNoteFocused(true)}
              onBlur={() => setNoteFocused(false)}
              placeholder="Overall note or paste image (Cmd+V)..."
              placeholderTextColor={theme.colors.foregroundMuted}
              style={{
                flex: 1,
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                borderWidth: 1,
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 6,
                color: theme.colors.foreground,
                fontSize: 12,
              }}
            />
            {onChangeBatchImages && (
              <Pressable
                disabled={sending || images.length >= 6}
                accessibilityRole="button"
                onPress={() => {
                  void pickImagesFromDisk(6 - images.length).then((picked) => {
                    if (picked.length > 0) {
                      onChangeBatchImages([...images, ...picked].slice(0, 6));
                    }
                  });
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  borderRadius: 8,
                  paddingHorizontal: 9,
                  paddingVertical: 6,
                  opacity: sending || images.length >= 6 ? 0.5 : 1,
                }}
              >
                <Icon name="Image" size={12} color={theme.colors.foreground} />
                <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}>
                  Image
                </Text>
              </Pressable>
            )}
          </View>

          {images.length > 0 && onChangeBatchImages && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {images.map((img) => (
                <View
                  key={img.id}
                  style={{
                    position: "relative",
                    width: 56,
                    height: 56,
                    borderRadius: 6,
                    overflow: "hidden",
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface0,
                  }}
                >
                  <Image
                    source={{ uri: img.dataUrl }}
                    style={{ width: 56, height: 56 }}
                    resizeMode="cover"
                  />
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      onChangeBatchImages(images.filter((item) => item.id !== img.id))
                    }
                    style={{
                      position: "absolute",
                      top: 2,
                      right: 2,
                      width: 16,
                      height: 16,
                      borderRadius: 8,
                      backgroundColor: theme.colors.surface1,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon name="X" size={10} color={theme.colors.foreground} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}
        </View>
      )}

      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <Pressable
          accessibilityRole="button"
          onPress={() => setExpanded((prev) => !prev)}
          style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
        >
          <View
            style={{
              backgroundColor: theme.colors.accent,
              paddingHorizontal: 7,
              paddingVertical: 2,
              borderRadius: 999,
            }}
          >
            <Text style={{ color: theme.colors.accentForeground, fontSize: 11, fontWeight: "700" }}>
              {count}
            </Text>
          </View>
          <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "700" }}>
            Queued ({summaryParts.join(" · ")})
          </Text>
          <Icon
            name={expanded ? "ChevronDown" : "ChevronUp"}
            size={13}
            color={theme.colors.foregroundMuted}
          />
        </Pressable>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Pressable
            disabled={sending}
            accessibilityRole="button"
            onPress={() => onToggleCompactBeforeSend(!compactBeforeSend)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 9,
              paddingVertical: 6,
              borderRadius: 7,
              backgroundColor: compactBeforeSend ? theme.colors.surface0 : theme.colors.surface2,
              borderColor: compactBeforeSend
                ? agentContextPercent !== undefined &&
                  agentContextPercent !== null &&
                  agentContextPercent > 25
                  ? theme.colors.statusWarning
                  : theme.colors.accent
                : theme.colors.border,
              borderWidth: 1,
              opacity: sending ? 0.55 : 1,
            }}
          >
            <Icon
              name={compactBeforeSend ? "CheckSquare" : "Square"}
              size={11}
              color={
                compactBeforeSend
                  ? agentContextPercent !== undefined &&
                    agentContextPercent !== null &&
                    agentContextPercent > 25
                    ? theme.colors.statusWarning
                    : theme.colors.accent
                  : theme.colors.foregroundMuted
              }
            />
            <Text
              style={{
                color: compactBeforeSend ? theme.colors.foreground : theme.colors.foregroundMuted,
                fontSize: 11,
                fontWeight: compactBeforeSend ? "700" : "600",
              }}
            >
              {compactToggleLabel}
            </Text>
          </Pressable>
          <Pressable
            disabled={sending}
            accessibilityRole="button"
            onPress={onClearAll}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 6,
              borderRadius: 7,
              backgroundColor: theme.colors.surface2,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              Clear
            </Text>
          </Pressable>
          <Pressable
            disabled={sending}
            accessibilityRole="button"
            onPress={() => onSendBatch(true)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: theme.colors.accent,
              opacity: sending ? 0.55 : 1,
            }}
          >
            <Icon name="Send" size={12} color={theme.colors.accentForeground} />
            <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "700" }}>
              {sending
                ? willTriggerCompact
                  ? "Compacting & sending..."
                  : "Sending..."
                : `${actionLabel ?? "Send all"} (${count})`}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}
