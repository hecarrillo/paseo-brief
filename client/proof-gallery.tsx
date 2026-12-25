import { type PluginHostProps, useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  Modal as RNModal,
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { readProofImageRpc } from "../shared/contracts";
import {
  getProofScreenshotPath,
  type ProofItem,
  type VerificationCheckScope,
  type VerificationCheckStatus,
  type VerificationReportStatus,
} from "../shared/schema";
import { subscribeLightboxGestures } from "./web";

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

interface TransformState {
  scale: number;
  tx: number;
  ty: number;
}

const IDENTITY_TRANSFORM: TransformState = { scale: 1, tx: 0, ty: 0 };

/** Full-screen edge-to-edge proof viewer with trackpad pinch-to-zoom, two-finger pan, and validation status. */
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
  const windowDims = useWindowDimensions();

  const gallery = useMemo(() => {
    if (!image) return [] as ProofLightboxImage[];
    if (image.gallery && image.gallery.length > 0) return image.gallery;
    return [image];
  }, [image]);

  const [activeIndex, setActiveIndex] = useState(0);
  const [transform, setTransform] = useState<TransformState>(IDENTITY_TRANSFORM);
  const [headerHeight, setHeaderHeight] = useState(52);
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: Math.max(320, windowDims.width),
    height: Math.max(320, windowDims.height - 120),
  });
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [showDetails, setShowDetails] = useState(false);

  useEffect(() => {
    if (!image) return;
    const initialIdx =
      typeof image.galleryIndex === "number" &&
      image.galleryIndex >= 0 &&
      image.galleryIndex < gallery.length
        ? image.galleryIndex
        : 0;
    setActiveIndex(initialIdx);
    setTransform(IDENTITY_TRANSFORM);
    setNaturalSize(null);
    setShowDetails(false);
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
        // Fallback: onLoad handler or default aspect handles sizing.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [activeDataUrl]);

  // Compute aspect-preserving fit dimensions inside the full-bleed canvas.
  const pad = 16;
  const availW = Math.max(200, canvasSize.width - pad * 2);
  const availH = Math.max(200, canvasSize.height - pad * 2);
  const aspect =
    naturalSize && naturalSize.height > 0 ? naturalSize.width / naturalSize.height : 16 / 10;
  let fitW = availW;
  let fitH = fitW / aspect;
  if (fitH > availH) {
    fitH = availH;
    fitW = fitH * aspect;
  }

  // Keep latest geometry & navigation callbacks in a ref so the wheel/pointer listener stays stable.
  const stateRef = useRef({
    headerHeight,
    canvasSize,
    fitW,
    fitH,
    activeIndex,
    galleryLength: gallery.length,
    onClose,
  });
  stateRef.current = {
    headerHeight,
    canvasSize,
    fitW,
    fitH,
    activeIndex,
    galleryLength: gallery.length,
    onClose,
  };

  useEffect(() => {
    if (!image) return;

    const clamp = (scale: number, tx: number, ty: number): TransformState => {
      const nextScale = Math.max(1, Math.min(8, scale));
      if (nextScale <= 1.01) return IDENTITY_TRANSFORM;
      const { canvasSize: cs, fitW: fw, fitH: fh } = stateRef.current;
      const maxTx = Math.max(40, (fw * nextScale - cs.width) / 2 + 40);
      const maxTy = Math.max(40, (fh * nextScale - cs.height) / 2 + 40);
      return {
        scale: nextScale,
        tx: Math.max(-maxTx, Math.min(maxTx, tx)),
        ty: Math.max(-maxTy, Math.min(maxTy, ty)),
      };
    };

    const zoomAtPoint = (targetScaleFn: (prevScale: number) => number, clientX: number, clientY: number) => {
      const { headerHeight: hh, canvasSize: cs } = stateRef.current;
      const centerX = cs.width / 2;
      const centerY = hh + cs.height / 2;
      const dx = clientX - centerX;
      const dy = clientY - centerY;
      setTransform((prev) => {
        const nextScale = Math.max(1, Math.min(8, targetScaleFn(prev.scale)));
        if (nextScale <= 1.01) return IDENTITY_TRANSFORM;
        const ratio = nextScale / prev.scale;
        const nextTx = dx - (dx - prev.tx) * ratio;
        const nextTy = dy - (dy - prev.ty) * ratio;
        return clamp(nextScale, nextTx, nextTy);
      });
    };

    return subscribeLightboxGestures(true, {
      getBounds: () => {
        const { headerHeight: hh, canvasSize: cs } = stateRef.current;
        return {
          left: 0,
          right: cs.width,
          top: hh,
          bottom: hh + cs.height,
        };
      },
      onPinchZoom: (factor, clientX, clientY) => {
        zoomAtPoint((prevScale) => prevScale * factor, clientX, clientY);
      },
      onPan: (deltaX, deltaY) => {
        setTransform((prev) => {
          if (prev.scale <= 1.01) return prev;
          return clamp(prev.scale, prev.tx + deltaX, prev.ty + deltaY);
        });
      },
      onDoubleClick: (clientX, clientY) => {
        zoomAtPoint((prevScale) => (prevScale > 1.25 ? 1 : 2.5), clientX, clientY);
      },
      onEscape: () => {
        stateRef.current.onClose();
      },
      onPrev: () => {
        setActiveIndex((idx) => {
          if (idx <= 0) return idx;
          setTransform(IDENTITY_TRANSFORM);
          return idx - 1;
        });
      },
      onNext: () => {
        setActiveIndex((idx) => {
          if (idx >= stateRef.current.galleryLength - 1) return idx;
          setTransform(IDENTITY_TRANSFORM);
          return idx + 1;
        });
      },
      onResetZoom: () => {
        setTransform(IDENTITY_TRANSFORM);
      },
      onStepZoom: (direction) => {
        const { headerHeight: hh, canvasSize: cs } = stateRef.current;
        zoomAtPoint(
          (prevScale) => (direction > 0 ? prevScale * 1.35 : prevScale / 1.35),
          cs.width / 2,
          hh + cs.height / 2,
        );
      },
    });
  }, [image]);

  if (!image || !activeItem) return null;

  const missingOnDisk =
    activeItem.validation?.fileVerified === false ||
    (Boolean(imgQuery.data) && !imgQuery.data?.ok);
  const verdict = resolveValidationDisplay(activeItem.validation, missingOnDisk, theme);
  const ranLabel = formatProofTimestamp(activeItem.validation?.ranAt ?? activeItem.capturedAt);
  const isZoomed = transform.scale > 1.02;

  const goToIndex = (nextIdx: number) => {
    if (nextIdx < 0 || nextIdx >= gallery.length) return;
    setActiveIndex(nextIdx);
    setTransform(IDENTITY_TRANSFORM);
  };

  const hasExtraDetails = Boolean(
    activeItem.validation?.expected || activeItem.validation?.command || activeItem.detail,
  );

  return (
    <RNModal
      visible={Boolean(image)}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View
        style={{
          flex: 1,
          width: "100%",
          height: "100%",
          backgroundColor: theme.colors.surface0,
        }}
      >
        {/* 1. Slim Full-Width Top Bar: Validation Verdict + Full Title + Gallery Counter + Close */}
        <View
          onLayout={(e) => {
            const h = e.nativeEvent.layout.height;
            if (h > 20) setHeaderHeight(h);
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            paddingHorizontal: 14,
            paddingVertical: 10,
            backgroundColor: theme.colors.surface1,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              flex: 1,
              minWidth: 0,
            }}
          >
            {/* Unmistakable validation pill */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: verdict.color,
                backgroundColor: theme.colors.surface0,
              }}
            >
              <Icon name={verdict.icon} size={13} color={verdict.color} />
              <Text style={{ color: verdict.color, fontSize: 11, fontWeight: "700" }}>
                {verdict.bannerTitle}
              </Text>
            </View>

            {!missingOnDisk ? (
              <View
                style={{
                  backgroundColor: theme.colors.surface2,
                  borderRadius: 999,
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                }}
              >
                <Text
                  style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "600" }}
                >
                  Verified on disk
                </Text>
              </View>
            ) : null}

            <Text
              numberOfLines={1}
              style={{
                color: theme.colors.foreground,
                fontSize: 13,
                fontWeight: "600",
                flex: 1,
              }}
            >
              {activeItem.title}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {isZoomed ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Reset zoom"
                onPress={() => setTransform(IDENTITY_TRANSFORM)}
                style={({ pressed }) => ({
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 999,
                  backgroundColor: theme.colors.surface2,
                  borderWidth: 1,
                  borderColor: theme.colors.accent,
                  opacity: pressed ? 0.75 : 1,
                })}
              >
                <Text style={{ fontSize: 11, fontWeight: "600", color: theme.colors.accent }}>
                  {Math.round(transform.scale * 100)}% · Reset
                </Text>
              </Pressable>
            ) : naturalSize ? (
              <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                {naturalSize.width}×{naturalSize.height}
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
                    paddingHorizontal: 6,
                    paddingVertical: 4,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface0,
                    opacity: activeIndex <= 0 ? 0.35 : pressed ? 0.7 : 1,
                  })}
                >
                  <Icon name="ChevronLeft" size={14} color={theme.colors.foreground} />
                </Pressable>
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: "600",
                    color: theme.colors.foregroundMuted,
                    minWidth: 34,
                    textAlign: "center",
                  }}
                >
                  {activeIndex + 1} / {gallery.length}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Next screenshot"
                  disabled={activeIndex >= gallery.length - 1}
                  onPress={() => goToIndex(activeIndex + 1)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 6,
                    paddingVertical: 4,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface0,
                    opacity: activeIndex >= gallery.length - 1 ? 0.35 : pressed ? 0.7 : 1,
                  })}
                >
                  <Icon name="ChevronRight" size={14} color={theme.colors.foreground} />
                </Pressable>
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close full-screen viewer"
              onPress={onClose}
              style={({ pressed }) => ({
                width: 30,
                height: 30,
                borderRadius: 999,
                alignItems: "center",
                justifyContent: "center",
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Icon name="X" size={15} color={theme.colors.foreground} />
            </Pressable>
          </View>
        </View>

        {/* 2. Full-Bleed Edge-to-Edge Interactive Photo Canvas */}
        <View
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            if (width > 100 && height > 100) {
              setCanvasSize((prev) =>
                Math.abs(prev.width - width) > 2 || Math.abs(prev.height - height) > 2
                  ? { width, height }
                  : prev,
              );
            }
          }}
          style={{
            flex: 1,
            backgroundColor: theme.colors.surface0,
            overflow: "hidden",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {activeDataUrl ? (
            <Pressable
              disabled={Platform.OS === "web"}
              onPress={() => {
                // Native touch fallback: tap toggles 1x <-> 2.5x zoom.
                setTransform((prev) =>
                  prev.scale > 1.25 ? IDENTITY_TRANSFORM : { scale: 2.5, tx: 0, ty: 0 },
                );
              }}
              style={{
                width: "100%",
                height: "100%",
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
                style={{
                  width: Math.round(fitW),
                  height: Math.round(fitH),
                  transform: [
                    { translateX: transform.tx },
                    { translateY: transform.ty },
                    { scale: transform.scale },
                  ],
                }}
              />
            </Pressable>
          ) : imgQuery.isPending ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              Loading screenshot...
            </Text>
          ) : (
            <View style={{ alignItems: "center", gap: 8 }}>
              <Icon name="ImageOff" size={28} color={theme.colors.statusWarning} />
              <Text style={{ color: theme.colors.statusWarning, fontSize: 13 }}>
                {imgQuery.data && !imgQuery.data.ok
                  ? (imgQuery.data.error ?? "Screenshot missing on disk.")
                  : "Could not load screenshot."}
              </Text>
            </View>
          )}
        </View>

        {/* 3. Slim Bottom Proof Strip (Observed result + Path + Copy + Gesture hint) */}
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 8,
            backgroundColor: theme.colors.surface1,
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            gap: 4,
          }}
        >
          {activeItem.validation?.actual || verdict.bannerSubtext ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <Text
                numberOfLines={showDetails ? undefined : 1}
                style={{ color: theme.colors.foreground, fontSize: 12, flex: 1, lineHeight: 17 }}
              >
                {activeItem.validation?.actual
                  ? `Observed: ${activeItem.validation.actual}`
                  : verdict.bannerSubtext}
              </Text>
              {hasExtraDetails ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setShowDetails((v) => !v)}
                  style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                >
                  <Text style={{ fontSize: 11, fontWeight: "600", color: theme.colors.accent }}>
                    {showDetails ? "Less" : "Details"}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {showDetails ? (
            <View style={{ gap: 3, paddingTop: 2 }}>
              {activeItem.validation?.checkName ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                  Check: {activeItem.validation.checkName}
                </Text>
              ) : null}
              {activeItem.validation?.expected ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                  Expected: {activeItem.validation.expected}
                </Text>
              ) : null}
              {activeItem.detail ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                  {activeItem.detail}
                </Text>
              ) : null}
              {activeItem.validation?.command ? (
                <Text
                  selectable
                  style={{
                    color: theme.colors.foregroundMuted,
                    fontSize: 11,
                    fontFamily: "monospace",
                  }}
                >
                  $ {activeItem.validation.command}
                </Text>
              ) : null}
            </View>
          ) : null}

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <Text
              selectable
              numberOfLines={1}
              style={{ color: theme.colors.foregroundMuted, fontSize: 11, flex: 1 }}
            >
              {activeItem.path}
              {ranLabel ? ` · ${ranLabel}` : ""}
              {Platform.OS === "web"
                ? " · Pinch to zoom · Two-finger scroll or drag to pan · Double-click to zoom · Esc to close"
                : " · Tap photo to zoom"}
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
                backgroundColor: theme.colors.surface0,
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
      </View>
    </RNModal>
  );
}
