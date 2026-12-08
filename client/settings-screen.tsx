import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import {
  Loading,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { companionSettings } from "../shared/settings";

export function BriefSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(companionSettings);
  const toast = useToast();

  if (settings.status === "loading") {
    return <Loading />;
  }

  if (settings.status === "error") {
    return (
      <View
        style={{
          flex: 1,
          padding: layout.compact ? 16 : 24,
          backgroundColor: theme.colors.surface0,
          gap: 12,
        }}
      >
        <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
          Could not load Shared Brief settings: {settings.error}
        </Text>
      </View>
    );
  }

  if (settings.status === "invalid") {
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
        contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 16 }}
      >
        <SettingsSection title="Shared Brief settings">
          <SettingsCard>
            <SettingsAction
              label="Stored settings are invalid"
              hint={settings.error}
              actionLabel="Reset to defaults"
              disabled={settings.saving}
              onPress={async () => {
                const ok = await settings.reset();
                if (ok) toast.show("Reset Shared Brief settings", { variant: "success" });
              }}
            />
          </SettingsCard>
        </SettingsSection>
      </ScrollView>
    );
  }

  const { values, revision, saving, saveError } = settings;
  const dismissedCount = values.dismissedWorkspaceIds.length;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 24, maxWidth: 680 }}
    >
      <SettingsSection title="Companion layout">
        <SettingsCard>
          <SettingsSelect
            label="Open beside chat"
            hint="Splits the workspace 50/50 with the active chat on desktop when a brief has content. Requires Paseo 0.19+."
            value={values.autoOpen}
            disabled={saving}
            options={[
              { label: "Automatically", value: "auto" },
              { label: "Never (manual toggle only)", value: "never" },
            ]}
            onValueChange={async (autoOpen) => {
              await settings.save({ ...values, autoOpen }, revision);
            }}
          />
          <SettingsAction
            label="Dismissed workspaces"
            hint={
              dismissedCount > 0
                ? `Auto-open is paused in ${dismissedCount} workspace${dismissedCount === 1 ? "" : "s"} where you closed the Brief tab.`
                : "No workspaces have paused auto-open."
            }
            actionLabel="Reset"
            disabled={saving || dismissedCount === 0}
            onPress={async () => {
              const ok = await settings.save(
                { ...values, dismissedWorkspaceIds: [] },
                revision,
              );
              if (ok) toast.show("Cleared dismissed workspaces", { variant: "success" });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Agent replies">
        <SettingsCard>
          <SettingsSwitch
            label="Compact before sending"
            hint="Run /compact before delivering brief replies when an agent's context is above 25%."
            value={values.compactBeforeSendDefault}
            disabled={saving}
            onValueChange={async (compactBeforeSendDefault) => {
              await settings.save({ ...values, compactBeforeSendDefault }, revision);
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Inbox Ask (headless Q&A)">
        <SettingsCard>
          <SettingsSelect
            label="Provider"
            hint="CLI used headlessly to answer questions over your workspace, agent, git, and health index."
            value={values.askProvider}
            disabled={saving}
            options={[
              { label: "Claude CLI (claude -p)", value: "claude" },
              { label: "Codex CLI (codex exec)", value: "codex" },
            ]}
            onValueChange={async (askProvider) => {
              const nextModel =
                askProvider === "claude"
                  ? values.askModel === "haiku" || values.askModel === "sonnet" || values.askModel === "opus"
                    ? values.askModel
                    : "sonnet"
                  : "default";
              await settings.save({ ...values, askProvider, askModel: nextModel }, revision);
            }}
          />
          {values.askProvider === "claude" ? (
            <SettingsSelect
              label="Claude model"
              hint="Sonnet gives deeper cross-agent reasoning; Haiku answers in 2-3 seconds."
              value={
                values.askModel === "haiku" || values.askModel === "sonnet" || values.askModel === "opus"
                  ? values.askModel
                  : "sonnet"
              }
              disabled={saving}
              options={[
                { label: "Sonnet (recommended)", value: "sonnet" },
                { label: "Haiku (fastest)", value: "haiku" },
                { label: "Opus (thorough)", value: "opus" },
              ]}
              onValueChange={async (askModel) => {
                await settings.save({ ...values, askModel }, revision);
              }}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>

      {saveError ? (
        <SettingsCard>
          <SettingsRow label="Save error" error={saveError} />
        </SettingsCard>
      ) : null}
    </ScrollView>
  );
}
