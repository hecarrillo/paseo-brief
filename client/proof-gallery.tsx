import { type PluginHostProps, useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { readProofImageRpc } from "../shared/contracts";
import {
  getProofScreenshotPath,
  type ProofItem,
  type VerificationCheckScope,
  type VerificationCheckStatus,
  type VerificationReportStatus,
} from "../shared/schema";

type Theme = PluginHostProps["theme"];

export interface ProofValidationInfo {
  /** Whether the screenshot file exists on disk (verified by server). */
  fileVerified?: boolean;
  /** Linked check verdict, or "unlinked" when no verification check references this screenshot. */
  checkStatus?: VerificationCheckStatus | "unlinked";
  /** Linked check scope (e2e, live, integration, db, unit, build, manual, other). */
  scope?: VerificationCheckScope;
  /** Environment where the check ran (local, dev, staging, prod). */
  env?: string;
  /** Human-readable check name that this screenshot proves. */
  checkName?: string;
  /** Expected outcome from the linked check. */
  expected?: string;
  /** Observed actual result from the linked check. */
  actual?: string;
  /** Command executed to produce the proof. */
  command?: string;
  /** Timestamp when the check ran or screenshot was captured. */
  ranAt?: string;
  /** Where this screenshot came from (e.g., "Report", part name, decision title). */
  source?: string;
  /** Overall brief verification status as context when screenshot is not directly bound to one check. */
  briefVerificationStatus?: VerificationReportStatus;
}

export interface ProofLightboxImage {
  title: string;
  detail?: string;
  path: string;
  dataUrl?: string;
  workspaceId?: string;
  capturedAt?: string;
  validation?: ProofValidationInfo;
  /** Optional sibling gallery items so the user can cycle Prev/Next without closing the lightbox. */
  gallery?: ProofLightboxImage[];
  galleryIndex?: number;
}

function shortScopeBadge(scope?: VerificationCheckScope): string {
  switch (scope) {
    case "e2e":
      return "E2E";
    case "live":
      return "LIVE";
    case "integration":
      return "INT";
    case "db":
      return "DB";
    case "unit":
      return "UNIT";
    case "build":
      return "BUILD";
    case "manual":
      return "MANUAL";
    default:
      return "";
  }
}

function formatProofTimestamp(iso?: string): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  const diffMin = Math.max(0, Math.round((Date.now() - parsed) / 60_000));
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  return `${diffDay}d ago`;
}

function resolveValidationDisplay(
  validation: ProofValidationInfo | undefined,
  missingOnDisk: boolean,
  theme: Theme,
): {
  shortBadge: string;
  bannerTitle: string;
  bannerSubtext: string | null;
  icon: "ShieldCheck" | "ShieldAlert" | "AlertTriangle" | "HelpCircle";
  color: string;
} {
  if (missingOnDisk || validation?.fileVerified === false) {
    return {
      shortBadge: "MISSING",
      bannerTitle: "Not validated — screenshot missing on disk",
      bannerSubtext: "The recorded screenshot path could not be verified on disk.",
      icon: "ShieldAlert",
      color: theme.colors.statusDanger,
    };
  }

  const scopeTag = shortScopeBadge(validation?.scope);
  const envTag = validation?.env ? ` · ${validation.env}` : "";
  const scopeEnv = scopeTag ? `${scopeTag}${envTag}` : validation?.env ?? "";

  if (validation?.checkStatus === "pass") {
    return {
      shortBadge: scopeTag ? `${scopeTag} PASS` : "VALIDATED",
      bannerTitle: scopeEnv ? `Validated · PASS (${scopeEnv})` : "Validated · PASS",
      bannerSubtext: validation.checkName
        ? `Linked check: ${validation.checkName}`
        : "Linked to a passing verification check and verified on disk.",
      icon: "ShieldCheck",
      color: theme.colors.statusSuccess,
    };
  }

  if (validation?.checkStatus === "fail") {
    return {
      shortBadge: scopeTag ? `${scopeTag} FAIL` : "FAIL",
      bannerTitle: scopeEnv ? `Validation failed · FAIL (${scopeEnv})` : "Validation failed · FAIL",
      bannerSubtext: validation.checkName
        ? `Failing check: ${validation.checkName}`
        : "Linked verification check failed.",
      icon: "ShieldAlert",
      color: theme.colors.statusDanger,
    };
  }

  if (validation?.checkStatus === "warn") {
    return {
      shortBadge: scopeTag ? `${scopeTag} WARN` : "WARN",
      bannerTitle: scopeEnv ? `Partial validation · WARN (${scopeEnv})` : "Partial validation · WARN",
      bannerSubtext: validation.checkName
        ? `Warning on check: ${validation.checkName}`
        : "Linked verification check reported warnings.",
      icon: "AlertTriangle",
      color: theme.colors.statusWarning,
    };
  }

  if (validation?.checkStatus === "skipped") {
    return {
      shortBadge: "SKIPPED",
      bannerTitle: "Not validated · Check skipped",
      bannerSubtext: validation.checkName
        ? `Skipped check: ${validation.checkName}`
        : "The linked check was skipped.",
      icon: "AlertTriangle",
      color: theme.colors.statusWarning,
    };
  }

  if (validation?.briefVerificationStatus === "failed") {
    return {
      shortBadge: "UNLINKED",
      bannerTitle: "Unlinked screenshot · Brief has failing checks",
      bannerSubtext:
        "File exists on disk, but this screenshot is not linked to a passing check and the brief has failing checks.",
      icon: "ShieldAlert",
      color: theme.colors.statusDanger,
    };
  }

  if (validation?.briefVerificationStatus === "verified") {
    return {
      shortBadge: "ON DISK",
      bannerTitle: "File verified on disk · Not linked to a specific check",
      bannerSubtext:
        "The overall Report tab is verified, but no individual check references this screenshot path.",
      icon: "HelpCircle",
      color: theme.colors.statusWarning,
    };
  }

  return {
    shortBadge: "UNVALIDATED",
    bannerTitle: "Unvalidated · No verification check linked",
    bannerSubtext:
      "Screenshot file exists on disk, but no passing E2E or runtime check is attached to it yet.",
    icon: "AlertTriangle",
    color: theme.colors.statusWarning,
  };
}

function ScreenshotProofCard({
  workspaceId,
  item,
  imagePath,
  validation,
  galleryItems,
  galleryIndex,
  theme,
  compact,
  onPreviewImage,
}: {
  workspaceId: string;
  item: ProofItem;
  imagePath: string;
  validation?: ProofValidationInfo;
  galleryItems: ProofLightboxImage[];
  galleryIndex: number;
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

  const mergedValidation: ProofValidationInfo = {
    ...validation,
    fileVerified: missing ? false : (validation?.fileVerified ?? Boolean(dataUrl || item.imageVerifiedExists)),
    ranAt: validation?.ranAt ?? item.capturedAt,
  };
  const badge = resolveValidationDisplay(mergedValidation, Boolean(errorText), theme);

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
            workspaceId,
            capturedAt: item.capturedAt,
            validation: mergedValidation,
            gallery: galleryItems,
            galleryIndex,
          });
        }
      }}
      style={({ pressed }) => ({
        minWidth: compact ? 200 : 240,
        maxWidth: compact ? "100%" : 360,
        flexGrow: 1,
        backgroundColor: theme.colors.surface1,
        borderColor: errorText
          ? theme.colors.statusDanger
          : mergedValidation.checkStatus === "fail"
            ? theme.colors.statusDanger
            : theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
        overflow: "hidden",
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <View
        style={{
          height: compact ? 136 : 168,
          backgroundColor: theme.colors.surface2,
          alignItems: "center",
          justifyContent: "center",
          padding: 6,
          position: "relative",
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

        {/* Top-left validation badge overlay */}
        <View
          style={{
            position: "absolute",
            top: 6,
            left: 6,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            backgroundColor: theme.colors.surface0,
            borderColor: badge.color,
            borderWidth: 1,
            borderRadius: 999,
            paddingHorizontal: 7,
            paddingVertical: 2,
          }}
        >
          <Icon name={badge.icon} size={10} color={badge.color} />
          <Text style={{ color: badge.color, fontSize: 10, fontWeight: "700" }}>
            {badge.shortBadge}
          </Text>
        </View>

        {/* Bottom-right zoom hint */}
        {dataUrl ? (
          <View
            style={{
              position: "absolute",
              bottom: 6,
              right: 6,
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              backgroundColor: theme.colors.surface0,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 6,
              paddingHorizontal: 6,
              paddingVertical: 2,
            }}
          >
            <Icon name="ZoomIn" size={11} color={theme.colors.foregroundMuted} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "500" }}>
              Zoom
            </Text>
          </View>
        ) : null}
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
              color: theme.colors.foreground,
              fontSize: 12,
              fontWeight: "600",
              flex: 1,
            }}
          >
            {item.label}
          </Text>
        </View>
        {item.detail ? (
          <Text
            numberOfLines={2}
            style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}
          >
            {item.detail}
          </Text>
        ) : null}
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
          {imagePath}
        </Text>
      </View>
    </Pressable>
  );
}

/** Displays screenshot proofs as clickable zoomable thumbnails with validation status plus file/check proofs. */
export function ProofGallery({
  workspaceId,
  proofs,
  theme,
  compact,
  validationByPath,
  briefVerificationStatus,
  onPreviewImage,
}: {
  workspaceId?: string;
  proofs: ProofItem[];
  theme: Theme;
  compact: boolean;
  validationByPath?: ReadonlyMap<string, ProofValidationInfo>;
  briefVerificationStatus?: VerificationReportStatus;
  onPreviewImage?: (img: ProofLightboxImage) => void;
}) {
  if (proofs.length === 0) return null;

  const screenshots: Array<{
    item: ProofItem;
    imagePath: string;
    validation: ProofValidationInfo;
  }> = [];
  const fileChecks: ProofItem[] = [];

  for (const item of proofs) {
    const imgPath = getProofScreenshotPath(item);
    if (imgPath) {
      const matched = validationByPath?.get(imgPath);
      screenshots.push({
        item,
        imagePath: imgPath,
        validation: {
          ...matched,
          fileVerified: item.imageVerifiedExists === false ? false : (matched?.fileVerified ?? item.imageVerifiedExists),
          ranAt: matched?.ranAt ?? item.capturedAt,
          briefVerificationStatus: matched?.briefVerificationStatus ?? briefVerificationStatus,
        },
      });
      // If a screenshot proof also links a separate code file path, show that file check too.
      if (item.path && item.path.trim() !== imgPath) {
        fileChecks.push(item);
      }
    } else {
      fileChecks.push(item);
    }
  }

  const galleryItems: ProofLightboxImage[] = screenshots.map(({ item, imagePath, validation }) => ({
    title: item.label,
    detail: item.detail,
    path: imagePath,
    workspaceId,
    capturedAt: item.capturedAt,
    validation,
  }));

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
            {screenshots.map(({ item, imagePath, validation }, idx) => (
              <ScreenshotProofCard
                key={`${imagePath}-${idx}`}
                workspaceId={workspaceId}
                item={item}
                imagePath={imagePath}
                validation={validation}
                galleryItems={galleryItems}
                galleryIndex={idx}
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

type ZoomMode = "fit" | "actual" | number;
const ZOOM_STEPS: Array<"fit" | number> = ["fit", 1.5, 2, 3, 4];

/** Interactive zoomable & pannable screenshot viewer modal with explicit validation verdict. */
export function ProofImageLightbox({
  image,
  theme,
  onClose,
}: {
  image: ProofLightboxImage | null;
  theme: Theme;
  onClose: () => void;
}) {
  const toast = useToast();
  const readProofImage = useRpc(readProofImageRpc);

  const gallery = useMemo(() => {
    if (!image) return [] as ProofLightboxImage[];
    if (image.gallery && image.gallery.length > 0) return image.gallery;
    return [image];
  }, [image]);

  const [activeIndex, setActiveIndex] = useState(0);
  const [zoomMode, setZoomMode] = useState<ZoomMode>("fit");
  const [viewport, setViewport] = useState<{ width: number; height: number }>({
    width: 560,
    height: 480,
  });
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    if (!image) return;
    const initialIdx =
      typeof image.galleryIndex === "number" &&
      image.galleryIndex >= 0 &&
      image.galleryIndex < gallery.length
        ? image.galleryIndex
        : 0;
    setActiveIndex(initialIdx);
    setZoomMode("fit");
    setNaturalSize(null);
  }, [image, gallery.length]);

  const activeItem: ProofLightboxImage | null = image
    ? (gallery[activeIndex] ?? image)
    : null;

  const activeWorkspaceId = activeItem?.workspaceId ?? image?.workspaceId;
  const activePath = activeItem?.path ?? "";
  const preloadedDataUrl =
    activeItem?.dataUrl ??
    (activeItem && image && activeItem.path === image.path ? image.dataUrl : undefined);

  const imgQuery = useQuery({
    queryKey: ["paseo-brief", "proof-image", activeWorkspaceId ?? "", activePath],
    queryFn: () =>
      readProofImage({
        workspaceId: activeWorkspaceId!,
        imagePath: activePath,
      }),
    enabled: Boolean(activeItem && !preloadedDataUrl && activeWorkspaceId && activePath),
    staleTime: 60_000,
    retry: false,
  });

  const activeDataUrl = preloadedDataUrl ?? (imgQuery.data?.ok ? imgQuery.data.dataUrl : null);

  useEffect(() => {
    setNaturalSize(null);
    if (!activeDataUrl) return;
    let cancelled = false;
    Image.getSize(
      activeDataUrl,
      (width, height) => {
        if (!cancelled && width > 0 && height > 0) {
          setNaturalSize({ width, height });
        }
      },
      () => {
        // Fallback: onLoad handler below or default aspect ratio handles sizing.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [activeDataUrl]);

  if (!image || !activeItem) return null;

  const missingOnDisk =
    activeItem.validation?.fileVerified === false ||
    (Boolean(imgQuery.data) && !imgQuery.data?.ok);
  const verdict = resolveValidationDisplay(activeItem.validation, missingOnDisk, theme);
  const ranLabel = formatProofTimestamp(activeItem.validation?.ranAt ?? activeItem.capturedAt);

  // Compute aspect-preserving fit dimensions and zoomed pixel dimensions.
  const innerW = Math.max(240, viewport.width - 12);
  const innerH = Math.max(240, viewport.height - 12);
  const aspect =
    naturalSize && naturalSize.height > 0 ? naturalSize.width / naturalSize.height : 16 / 10;
  let fitW = innerW;
  let fitH = fitW / aspect;
  if (fitH > innerH) {
    fitH = innerH;
    fitW = fitH * aspect;
  }

  let renderW = Math.round(fitW);
  let renderH = Math.round(fitH);
  if (zoomMode === "actual") {
    renderW = naturalSize ? naturalSize.width : Math.round(fitW * 2);
    renderH = naturalSize ? naturalSize.height : Math.round(fitH * 2);
  } else if (typeof zoomMode === "number") {
    renderW = Math.round(fitW * zoomMode);
    renderH = Math.round(fitH * zoomMode);
  }

  const isZoomed = zoomMode !== "fit";
  const effectiveMultiplier =
    zoomMode === "fit"
      ? 1
      : zoomMode === "actual"
        ? Math.max(1, renderW / Math.max(1, fitW))
        : zoomMode;

  const stepZoom = (delta: 1 | -1) => {
    if (zoomMode === "actual") {
      setZoomMode(delta > 0 ? 3 : 1.5);
      return;
    }
    const curIdx = ZOOM_STEPS.findIndex((s) => s === zoomMode);
    const nextIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, (curIdx < 0 ? 0 : curIdx) + delta));
    setZoomMode(ZOOM_STEPS[nextIdx]);
  };

  const toggleQuickZoom = () => {
    setZoomMode((prev) => (prev === "fit" ? 2.5 : "fit"));
  };

  const goToIndex = (nextIdx: number) => {
    if (nextIdx < 0 || nextIdx >= gallery.length) return;
    setActiveIndex(nextIdx);
    setZoomMode("fit");
  };

  const canShowActual = Boolean(naturalSize && (naturalSize.width > innerW || naturalSize.height > innerH));

  return (
    <Modal
      title={activeItem.title}
      open={Boolean(image)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal.Content contentContainerStyle={{ padding: 14, gap: 10 }}>
        {/* 1. Explicit Validation Verdict Strip */}
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: verdict.color,
            borderWidth: 1,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 8,
            gap: 4,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
              <Icon name={verdict.icon} size={15} color={verdict.color} />
              <Text style={{ color: verdict.color, fontSize: 12, fontWeight: "700", flexShrink: 1 }}>
                {verdict.bannerTitle}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              {!missingOnDisk ? (
                <View
                  style={{
                    backgroundColor: theme.colors.surface2,
                    borderRadius: 999,
                    paddingHorizontal: 7,
                    paddingVertical: 2,
                  }}
                >
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "600" }}>
                    Verified on disk
                  </Text>
                </View>
              ) : null}
              {ranLabel ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
                  {ranLabel}
                </Text>
              ) : null}
            </View>
          </View>

          {verdict.bannerSubtext ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
              {verdict.bannerSubtext}
            </Text>
          ) : null}

          {activeItem.validation?.actual ? (
            <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17 }}>
              Observed: {activeItem.validation.actual}
            </Text>
          ) : null}
          {activeItem.validation?.expected ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
              Expected: {activeItem.validation.expected}
            </Text>
          ) : null}
        </View>

        {/* 2. Zoom + Gallery Navigation Toolbar */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Zoom out"
              disabled={zoomMode === "fit"}
              onPress={() => stepZoom(-1)}
              style={({ pressed }) => ({
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                opacity: zoomMode === "fit" ? 0.4 : pressed ? 0.7 : 1,
              })}
            >
              <Icon name="ZoomOut" size={13} color={theme.colors.foreground} />
            </Pressable>

            {(["fit", 1.5, 2, 3, 4] as const).map((preset) => {
              const active = zoomMode === preset;
              const label = preset === "fit" ? "Fit" : `${preset}×`;
              return (
                <Pressable
                  key={String(preset)}
                  accessibilityRole="button"
                  onPress={() => setZoomMode(preset)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                    backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                    opacity: pressed ? 0.75 : 1,
                  })}
                >
                  <Text
                    style={{
                      fontSize: 11,
                      fontWeight: active ? "700" : "500",
                      color: active ? theme.colors.accent : theme.colors.foreground,
                    }}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}

            {canShowActual ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => setZoomMode("actual")}
                style={({ pressed }) => ({
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: zoomMode === "actual" ? theme.colors.accent : theme.colors.border,
                  backgroundColor:
                    zoomMode === "actual" ? theme.colors.surface2 : theme.colors.surface1,
                  opacity: pressed ? 0.75 : 1,
                })}
              >
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: zoomMode === "actual" ? "700" : "500",
                    color: zoomMode === "actual" ? theme.colors.accent : theme.colors.foreground,
                  }}
                >
                  1:1
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Zoom in"
              disabled={zoomMode === 4}
              onPress={() => stepZoom(1)}
              style={({ pressed }) => ({
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                opacity: zoomMode === 4 ? 0.4 : pressed ? 0.7 : 1,
              })}
            >
              <Icon name="ZoomIn" size={13} color={theme.colors.foreground} />
            </Pressable>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {naturalSize ? (
              <Text style={{ fontSize: 10, color: theme.colors.foregroundMuted }}>
                {naturalSize.width}×{naturalSize.height}
                {isZoomed ? ` · ${Math.round(effectiveMultiplier * 100)}%` : ""}
              </Text>
            ) : null}
            {gallery.length > 1 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Previous screenshot"
                  disabled={activeIndex <= 0}
                  onPress={() => goToIndex(activeIndex - 1)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 7,
                    paddingVertical: 4,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    opacity: activeIndex <= 0 ? 0.35 : pressed ? 0.7 : 1,
                  })}
                >
                  <Icon name="ChevronLeft" size={13} color={theme.colors.foreground} />
                </Pressable>
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                    minWidth: 32,
                    textAlign: "center",
                  }}
                >
                  {activeIndex + 1}/{gallery.length}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Next screenshot"
                  disabled={activeIndex >= gallery.length - 1}
                  onPress={() => goToIndex(activeIndex + 1)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 7,
                    paddingVertical: 4,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    opacity: activeIndex >= gallery.length - 1 ? 0.35 : pressed ? 0.7 : 1,
                  })}
                >
                  <Icon name="ChevronRight" size={13} color={theme.colors.foreground} />
                </Pressable>
              </View>
            ) : null}
          </View>
        </View>

        {/* 3. Zoomable & 2D-Pannable Image Canvas */}
        <View
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            if (width > 100 && height > 100) {
              setViewport((prev) =>
                Math.abs(prev.width - width) > 2 || Math.abs(prev.height - height) > 2
                  ? { width, height }
                  : prev,
              );
            }
          }}
          style={{
            backgroundColor: theme.colors.surface2,
            borderColor: theme.colors.border,
            borderWidth: 1,
            borderRadius: 10,
            height: 500,
            overflow: "hidden",
          }}
        >
          {activeDataUrl ? (
            isZoomed ? (
              <ScrollView
                horizontal
                nestedScrollEnabled
                showsHorizontalScrollIndicator
                style={{ flex: 1 }}
                contentContainerStyle={{
                  minWidth: innerW,
                  alignItems: "flex-start",
                }}
              >
                <ScrollView
                  nestedScrollEnabled
                  showsVerticalScrollIndicator
                  style={{ flex: 1 }}
                  contentContainerStyle={{
                    minHeight: innerH,
                    padding: 6,
                    alignItems: "flex-start",
                    justifyContent: "flex-start",
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Reset zoom to fit"
                    onPress={toggleQuickZoom}
                  >
                    <Image
                      source={{ uri: activeDataUrl }}
                      resizeMode="contain"
                      onLoad={(e) => {
                        const src = e.nativeEvent?.source;
                        if (src?.width && src?.height) {
                          setNaturalSize((prev) => prev ?? { width: src.width, height: src.height });
                        }
                      }}
                      style={{ width: renderW, height: renderH }}
                    />
                  </Pressable>
                </ScrollView>
              </ScrollView>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Zoom in on screenshot"
                onPress={toggleQuickZoom}
                style={{
                  flex: 1,
                  padding: 6,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Image
                  source={{ uri: activeDataUrl }}
                  resizeMode="contain"
                  onLoad={(e) => {
                    const src = e.nativeEvent?.source;
                    if (src?.width && src?.height) {
                      setNaturalSize((prev) => prev ?? { width: src.width, height: src.height });
                    }
                  }}
                  style={{ width: "100%", height: "100%" }}
                />
              </Pressable>
            )
          ) : imgQuery.isPending ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                Loading screenshot...
              </Text>
            </View>
          ) : (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 6 }}>
              <Icon name="ImageOff" size={22} color={theme.colors.statusWarning} />
              <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                {imgQuery.data && !imgQuery.data.ok
                  ? (imgQuery.data.error ?? "Screenshot missing on disk.")
                  : "Could not load screenshot."}
              </Text>
            </View>
          )}
        </View>

        {/* 4. Full Title, Detail, Command, and Copyable Path Footer */}
        <View style={{ gap: 4 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {activeItem.title}
          </Text>
          {activeItem.detail ? (
            <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 18 }}>
              {activeItem.detail}
            </Text>
          ) : null}
          {activeItem.validation?.command ? (
            <View
              style={{
                backgroundColor: theme.colors.surface1,
                borderRadius: 6,
                paddingHorizontal: 8,
                paddingVertical: 4,
              }}
            >
              <Text
                selectable
                style={{
                  fontSize: 11,
                  fontFamily: "monospace",
                  color: theme.colors.foregroundMuted,
                }}
              >
                $ {activeItem.validation.command}
              </Text>
            </View>
          ) : null}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text
              selectable
              style={{ color: theme.colors.foregroundMuted, fontSize: 11, flex: 1 }}
              numberOfLines={1}
            >
              {activeItem.path}
              {isZoomed ? " · Scroll to pan · Click photo to fit" : " · Click photo to zoom 2.5×"}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                copyText(activeItem.path)
                  .then(() => toast.show("Copied path", { variant: "success" }))
                  .catch(() => toast.error("Could not copy path"));
              }}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 7,
                paddingVertical: 3,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Icon name="Copy" size={11} color={theme.colors.foregroundMuted} />
              <Text style={{ fontSize: 10, color: theme.colors.foregroundMuted, fontWeight: "500" }}>
                Copy path
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}
