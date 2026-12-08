import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const askProviderSchema = z.enum(["claude", "codex"]);
export type AskProvider = z.infer<typeof askProviderSchema>;

export const companionSettingsSchema = z.object({
  autoOpen: z.enum(["auto", "never"]).default("auto"),
  compactBeforeSendDefault: z.boolean().default(false),
  dismissedWorkspaceIds: z.array(z.string()).default([]),
  askProvider: askProviderSchema.default("claude"),
  askModel: z.string().default("sonnet"),
  monitorPaths: z.array(z.string()).default([]),
});

export type CompanionSettings = z.infer<typeof companionSettingsSchema>;

export const DEFAULT_COMPANION_SETTINGS: CompanionSettings = {
  autoOpen: "auto",
  compactBeforeSendDefault: false,
  dismissedWorkspaceIds: [],
  askProvider: "claude",
  askModel: "sonnet",
  monitorPaths: [],
};

export const companionSettings = defineSettings({
  id: "companion",
  scope: "host",
  version: 1,
  schema: companionSettingsSchema,
});
