import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { DecisionStatus } from "../shared/schema";

type Theme = PluginHostProps["theme"];

export interface QueuedQuestionAnswer {
  questionId: string;
  questionTitle: string;
  optionId?: string;
  optionLabel?: string;
  note?: string;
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
  onRemoveQuestion,
  onRemoveDecision,
  onRemoveNode,
  onClearAll,
  onSendBatch,
  actionLabel,
  sending,
  theme,
  compact,
}: {
  questionAnswers: QueuedQuestionAnswer[];
  decisionNotes: QueuedDecisionNote[];
  nodeNotes: QueuedNodeNote[];
  generalNote: string;
  onChangeGeneralNote: (text: string) => void;
  onRemoveQuestion: (questionId: string) => void;
  onRemoveDecision: (decisionId: string) => void;
  onRemoveNode: (nodeId: string) => void;
  onClearAll: () => void;
  onSendBatch: (sendToAgent: boolean) => void;
  actionLabel?: string;
  sending: boolean;
  theme: Theme;
  compact: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  const count = questionAnswers.length + decisionNotes.length + nodeNotes.length;
  if (count === 0) return null;

  const summaryParts = [
    questionAnswers.length > 0 ? `${questionAnswers.length} Q` : null,
    nodeNotes.length > 0 ? `${nodeNotes.length} arch` : null,
    decisionNotes.length > 0 ? `${decisionNotes.length} dec` : null,
  ].filter(Boolean);

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderTopWidth: 1,
        borderTopColor: theme.colors.accent,
        paddingHorizontal: compact ? 12 : 18,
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
                  {[item.optionLabel, item.note].filter(Boolean).join(" — ")}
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

          <TextInput
            value={generalNote}
            onChangeText={onChangeGeneralNote}
            placeholder="Overall note for the agent (optional)..."
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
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

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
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
              {sending ? "Sending..." : `${actionLabel ?? "Send all"} (${count})`}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}
