import { type PluginHostProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Image, Pressable, Text, View } from "react-native";
import { readProofImageRpc } from "../shared/contracts";
import { getProofScreenshotPath, type ProofItem } from "../shared/schema";

type Theme = PluginHostProps["theme"];

export interface ProofLightboxImage {
  title: string;
  detail?: string;
  path: string;
  dataUrl: string;
}

function ScreenshotProofCard({
  workspaceId,
  item,
  imagePath,
  theme,
  compact,
  onPreviewImage,
}: {
  workspaceId: string;
  item: ProofItem;
  imagePath: string;
  theme: Theme;
  compact: boolean;
  onPreviewImage?: (img: ProofLightboxImage) => void;
}) {
  const readProofImage = useRpc(readProofImageRpc);
  const missing = item.imageVerifiedExists === false;

  const imgQuery = useQuery({
    queryKey: ["paseo-brief", "proof-image", workspaceId, imagePath],
    queryFn: () => readProofImage({ workspaceId, imagePath }),
    enabled: !missing,
    staleTime: 60_000,
    retry: false,
  });

  const dataUrl = imgQuery.data?.ok ? imgQuery.data.dataUrl : null;
  const errorText = missing
    ? "Screenshot file missing on disk."
    : imgQuery.isError
      ? "Could not load screenshot."
      : imgQuery.data && !imgQuery.data.ok
        ? (imgQuery.data.error ?? "Could not load screenshot.")
        : null;

  return (
    <Pressable
      disabled={!dataUrl || !onPreviewImage}
      accessibilityRole="button"
      onPress={() => {
        if (dataUrl && onPreviewImage) {
          onPreviewImage({
            title: item.label,
            detail: item.detail,
            path: imagePath,
            dataUrl,
          });
        }
      }}
      style={{
        minWidth: compact ? 200 : 240,
        maxWidth: compact ? "100%" : 360,
        flexGrow: 1,
        backgroundColor: theme.colors.surface1,
        borderColor: errorText ? theme.colors.statusWarning : theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          height: compact ? 130 : 160,
          backgroundColor: theme.colors.surface2,
          alignItems: "center",
          justifyContent: "center",
          padding: 6,
        }}
      >
        {dataUrl ? (
          <Image
            source={{ uri: dataUrl }}
            resizeMode="contain"
            style={{ width: "100%", height: "100%" }}
          />
        ) : imgQuery.isPending && !missing ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            Loading screenshot...
          </Text>
        ) : (
          <View style={{ alignItems: "center", gap: 4, paddingHorizontal: 10 }}>
            <Icon name="ImageOff" size={18} color={theme.colors.statusWarning} />
            <Text
              style={{
                color: theme.colors.statusWarning,
                fontSize: 11,
                textAlign: "center",
              }}
            >
              {errorText ?? "Unavailable"}
            </Text>
          </View>
        )}
      </View>

      <View
        style={{
          paddingHorizontal: 9,
          paddingVertical: 7,
          gap: 3,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 6,
          }}
        >
          <Text
            numberOfLines={1}
            style={{
              color: errorText ? theme.colors.statusWarning : theme.colors.statusSuccess,
              fontSize: 12,
              fontWeight: "600",
              flex: 1,
            }}
          >
            {errorText ? "? " : "✓ "}
            {item.label}
          </Text>
          {dataUrl && <Icon name="Maximize2" size={11} color={theme.colors.foregroundMuted} />}
        </View>
        {item.detail && (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
            {item.detail}
          </Text>
        )}
        <Text
          numberOfLines={1}
          style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}
        >
          {imagePath}
        </Text>
      </View>
    </Pressable>
  );
}

/** Displays screenshot proofs as clickable thumbnails plus verified file/check proofs. */
export function ProofGallery({
  workspaceId,
  proofs,
  theme,
  compact,
  onPreviewImage,
}: {
  workspaceId?: string;
  proofs: ProofItem[];
  theme: Theme;
  compact: boolean;
  onPreviewImage?: (img: ProofLightboxImage) => void;
}) {
  if (proofs.length === 0) return null;

  const screenshots: Array<{ item: ProofItem; imagePath: string }> = [];
  const fileChecks: ProofItem[] = [];

  for (const item of proofs) {
    const imgPath = getProofScreenshotPath(item);
    if (imgPath) {
      screenshots.push({ item, imagePath: imgPath });
      // If a screenshot proof also links a separate code file path, show that file check too.
      if (item.path && item.path.trim() !== imgPath) {
        fileChecks.push(item);
      }
    } else {
      fileChecks.push(item);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      {screenshots.length > 0 && workspaceId && (
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Icon name="Camera" size={12} color={theme.colors.foregroundMuted} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "700" }}>
              Screenshot proof ({screenshots.length})
            </Text>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {screenshots.map(({ item, imagePath }, idx) => (
              <ScreenshotProofCard
                key={`${imagePath}-${idx}`}
                workspaceId={workspaceId}
                item={item}
                imagePath={imagePath}
                theme={theme}
                compact={compact}
                onPreviewImage={onPreviewImage}
              />
            ))}
          </View>
        </View>
      )}

      {fileChecks.length > 0 && (
        <View style={{ gap: 4 }}>
          {fileChecks.map((item, idx) => {
            const missing = item.verifiedExists === false;
            return (
              <View key={`${item.label}-${idx}`} style={{ gap: 1 }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  <Text
                    style={{
                      color: missing ? theme.colors.statusWarning : theme.colors.statusSuccess,
                      fontSize: 12,
                      fontWeight: "600",
                    }}
                  >
                    {missing ? "? Missing:" : "✓"} {item.label}
                  </Text>
                  {item.path && (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                      {item.path}
                    </Text>
                  )}
                </View>
                {item.detail && !getProofScreenshotPath(item) && (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, paddingLeft: 14 }}>
                    {item.detail}
                  </Text>
                )}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

/** Full-size screenshot viewer modal. */
export function ProofImageLightbox({
  image,
  theme,
  onClose,
}: {
  image: ProofLightboxImage | null;
  theme: Theme;
  onClose: () => void;
}) {
  if (!image) return null;
  return (
    <Modal
      title={image.title}
      open={Boolean(image)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal.Content>
        <View style={{ gap: 10 }}>
          <View
            style={{
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 10,
              padding: 8,
              height: 440,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Image
              source={{ uri: image.dataUrl }}
              resizeMode="contain"
              style={{ width: "100%", height: "100%" }}
            />
          </View>
          {image.detail && (
            <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 19 }}>
              {image.detail}
            </Text>
          )}
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {image.path}
          </Text>
        </View>
      </Modal.Content>
    </Modal>
  );
}
