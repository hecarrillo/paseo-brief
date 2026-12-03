import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { ActionButton, SurfaceCard } from "./primitives";
import { RADIUS, SPACE, TYPE, type Theme } from "./tokens";
import {
  pickImagesFromDisk,
  subscribeImagePaste,
  type AttachedImageDraft,
} from "./web";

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
  note: string;
  approveCall?: boolean;
}

export interface QueuedNodeNote {
  nodeId: string;
  nodeLabel: string;
  note: string;
}

export function BatchSendBar({
  theme,
  queuedQuestions,
  queuedDecisions,
  queuedNodes,
  generalNote,
  onChangeGeneralNote,
  batchImages,
  onChangeBatchImages,
  sending,
  onRemoveQuestion,
  onRemoveDecision,
  onRemoveNode,
  onClearAll,
  onSend,
}: {
  theme: Theme;
  queuedQuestions: QueuedQuestionAnswer[];
  queuedDecisions: QueuedDecisionNote[];
  queuedNodes: QueuedNodeNote[];
  generalNote: string;
  onChangeGeneralNote: (text: string) => void;
  batchImages?: AttachedImageDraft[];
  onChangeBatchImages?: (images: AttachedImageDraft[]) => void;
  sending: boolean;
  onRemoveQuestion: (questionId: string) => void;
  onRemoveDecision: (decisionId: string) => void;
  onRemoveNode: (nodeId: string) => void;
  onClearAll: () => void;
  onSend: (sendToAgent: boolean) => void;
}) {
  const toast = useToast();
  const [noteFocused, setNoteFocused] = useState(false);

  const attachedImages = batchImages ?? [];
  const totalCount =
    queuedQuestions.length +
    queuedDecisions.length +
    queuedNodes.length +
    (generalNote.trim().length > 0 ? 1 : 0) +
    (attachedImages.length > 0 ? 1 : 0);

  useEffect(() => {
    if (!onChangeBatchImages) return;
    return subscribeImagePaste(noteFocused, (pasted) => {
      onChangeBatchImages([...attachedImages, ...pasted].slice(0, 6));
      toast.show(`Attached ${pasted.length} image${pasted.length === 1 ? "" : "s"}`, {
        variant: "info",
      });
    });
  }, [noteFocused, attachedImages, onChangeBatchImages, toast]);

  if (totalCount === 0) return null;

  return (
    <SurfaceCard theme={theme} selected>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACE.sm,
        }}
      >
        <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: theme.colors.foreground }}>
          Queued replies ({totalCount})
        </Text>
        <ActionButton
          label="Clear"
          variant="text"
          theme={theme}
          disabled={sending}
          onPress={onClearAll}
        />
      </View>

      <View style={{ gap: SPACE.xs }}>
        {queuedQuestions.map((q) => (
          <View
            key={q.questionId}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: SPACE.sm,
            }}
          >
            <Text
              style={{ fontSize: TYPE.meta, color: theme.colors.foreground, flex: 1 }}
              numberOfLines={1}
            >
              {q.questionTitle} → {q.optionLabel || q.note || "Note"}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => onRemoveQuestion(q.questionId)}
              style={{ padding: 2 }}
            >
              <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
            </Pressable>
          </View>
        ))}

        {queuedDecisions.map((d) => (
          <View
            key={d.decisionId}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: SPACE.sm,
            }}
          >
            <Text
              style={{ fontSize: TYPE.meta, color: theme.colors.foreground, flex: 1 }}
              numberOfLines={1}
            >
              {d.decisionTitle}: {d.note}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => onRemoveDecision(d.decisionId)}
              style={{ padding: 2 }}
            >
              <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
            </Pressable>
          </View>
        ))}

        {queuedNodes.map((n) => (
          <View
            key={n.nodeId}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: SPACE.sm,
            }}
          >
            <Text
              style={{ fontSize: TYPE.meta, color: theme.colors.foreground, flex: 1 }}
              numberOfLines={1}
            >
              {n.nodeLabel}: {n.note}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => onRemoveNode(n.nodeId)}
              style={{ padding: 2 }}
            >
              <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
            </Pressable>
          </View>
        ))}
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
        <TextInput
          value={generalNote}
          onChangeText={onChangeGeneralNote}
          onFocus={() => setNoteFocused(true)}
          onBlur={() => setNoteFocused(false)}
          placeholder="Optional note for this batch..."
          placeholderTextColor={theme.colors.foregroundMuted}
          style={{
            flex: 1,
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
        {onChangeBatchImages ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Attach image to batch"
            onPress={async () => {
              const picked = await pickImagesFromDisk(6 - attachedImages.length);
              if (picked.length > 0) {
                onChangeBatchImages([...attachedImages, ...picked].slice(0, 6));
              }
            }}
            style={{ padding: SPACE.sm }}
          >
            <Icon name="ImagePlus" size={15} color={theme.colors.foregroundMuted} />
          </Pressable>
        ) : null}
      </View>

      {attachedImages.length > 0 && onChangeBatchImages ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
          {attachedImages.map((img) => (
            <View
              key={img.id}
              style={{
                position: "relative",
                width: 44,
                height: 44,
                borderRadius: RADIUS.sm,
                overflow: "hidden",
              }}
            >
              <Image source={{ uri: img.dataUrl }} style={{ width: 44, height: 44 }} />
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  onChangeBatchImages(attachedImages.filter((item) => item.id !== img.id))
                }
                style={{
                  position: "absolute",
                  top: 2,
                  right: 2,
                  width: 14,
                  height: 14,
                  borderRadius: 7,
                  backgroundColor: theme.colors.surface0,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon name="X" size={9} color={theme.colors.foreground} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
        <ActionButton
          label={sending ? "Sending..." : `Send batch (${totalCount})`}
          icon="Send"
          variant="primary"
          theme={theme}
          disabled={sending}
          onPress={() => onSend(true)}
        />
        <ActionButton
          label="Save only"
          variant="text"
          theme={theme}
          disabled={sending}
          onPress={() => onSend(false)}
        />
      </View>
    </SurfaceCard>
  );
}
