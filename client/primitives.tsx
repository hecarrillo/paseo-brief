import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { DOT_SIZE, RADIUS, SPACE, TYPE, type Theme } from "./tokens";

export function StatusDot({ color, size = DOT_SIZE }: { color: string; size?: number }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: color,
        flexShrink: 0,
      }}
    />
  );
}

/**
 * Restrained pill — reserved strictly for question kind (`Decision`/`Approval`/`Action`)
 * and `Recommended` option markers. No loud outline borders.
 */
export function BadgePill({
  label,
  color,
  backgroundColor,
}: {
  label: string;
  color: string;
  backgroundColor: string;
}) {
  return (
    <View
      style={{
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: RADIUS.full,
        backgroundColor,
        alignSelf: "flex-start",
      }}
    >
      <Text style={{ fontSize: TYPE.meta, fontWeight: "600", color }}>{label}</Text>
    </View>
  );
}

/**
 * Single borderless card surface (`surface1`). Colored border appears ONLY when `selected` is true.
 * Use strictly for items the user acts on (open questions, ready-to-lock grill, batch bar).
 */
export function SurfaceCard({
  theme,
  selected = false,
  children,
  style,
}: {
  theme: Theme;
  selected?: boolean;
  children: ReactNode;
  style?: ViewStyle;
}) {
  return (
    <View
      style={[
        {
          backgroundColor: theme.colors.surface1,
          borderRadius: RADIUS.md,
          padding: SPACE.md,
          gap: SPACE.sm,
          borderWidth: selected ? 1.5 : 0,
          borderColor: selected ? theme.colors.accent : "transparent",
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function HairlineDivider({ theme }: { theme: Theme }) {
  return (
    <View
      style={{
        height: 1,
        backgroundColor: theme.colors.border,
        opacity: 0.65,
      }}
    />
  );
}

/**
 * Single-button hierarchy: one `primary` filled button per actionable card;
 * all secondary controls use `text` or `dangerText`.
 */
export function ActionButton({
  label,
  icon,
  variant = "text",
  theme,
  disabled = false,
  onPress,
}: {
  label: string;
  icon?: string;
  variant?: "primary" | "text" | "dangerText";
  theme: Theme;
  disabled?: boolean;
  onPress: () => void;
}) {
  const isPrimary = variant === "primary";
  const textColor = isPrimary
    ? theme.colors.accentForeground
    : variant === "dangerText"
      ? theme.colors.statusDanger
      : theme.colors.foregroundMuted;

  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        paddingHorizontal: isPrimary ? SPACE.md : SPACE.sm,
        paddingVertical: isPrimary ? SPACE.sm : 6,
        borderRadius: RADIUS.sm,
        backgroundColor: isPrimary ? theme.colors.accent : "transparent",
        opacity: disabled ? 0.45 : pressed ? 0.72 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={13} color={textColor} /> : null}
      <Text
        style={{
          fontSize: TYPE.body,
          fontWeight: isPrimary ? "600" : "500",
          color: textColor,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function SectionHeader({
  title,
  count,
  meta,
  theme,
  collapsible = false,
  expanded = true,
  onToggle,
  right,
}: {
  title: string;
  count?: number;
  meta?: string;
  theme: Theme;
  collapsible?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  right?: ReactNode;
}) {
  const labelRow = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, flex: 1, minWidth: 0 }}>
      {collapsible ? (
        <Icon
          name={expanded ? "ChevronDown" : "ChevronRight"}
          size={14}
          color={theme.colors.foregroundMuted}
        />
      ) : null}
      <Text
        style={{
          fontSize: TYPE.heading,
          fontWeight: "600",
          color: theme.colors.foreground,
        }}
        numberOfLines={1}
      >
        {title}
      </Text>
      {typeof count === "number" ? (
        <Text style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}>
          {count}
        </Text>
      ) : null}
      {meta ? (
        <Text
          style={{ fontSize: TYPE.meta, color: theme.colors.foregroundMuted }}
          numberOfLines={1}
        >
          {meta}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: SPACE.sm,
      }}
    >
      {collapsible && onToggle ? (
        <Pressable
          accessibilityRole="button"
          onPress={onToggle}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            flex: 1,
            paddingVertical: SPACE.xs,
            opacity: pressed ? 0.72 : 1,
          })}
        >
          {labelRow}
        </Pressable>
      ) : (
        labelRow
      )}
      {right}
    </View>
  );
}

export function ThinProgressBar({
  percent,
  theme,
}: {
  percent: number;
  theme: Theme;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const fillColor = clamped >= 100 ? theme.colors.statusSuccess : theme.colors.accent;
  return (
    <View
      style={{
        height: 4,
        borderRadius: RADIUS.full,
        backgroundColor: theme.colors.surface2,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          width: `${clamped}%`,
          height: "100%",
          borderRadius: RADIUS.full,
          backgroundColor: fillColor,
        }}
      />
    </View>
  );
}
