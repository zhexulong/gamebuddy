/**
 * The neutral Core default companion preset.
 *
 * Core carries no game-bound persona, world-book, tool names or generation
 * presets; a game extension supplies its own optional preset and the Host seeds
 * that through the extension seam. This neutral preset keeps a fresh root usable
 * with the product-owned placeholder identity and an empty, valid world book.
 */
import { DEFAULT_IDENTITY_PROFILE } from "../identity-profile.js";
import type { IdentityProfile } from "../identity-profile.js";
import type { WorldBook } from "../worldbook.js";
import type { PresetDocument } from "./preset-document.js";

export type DefaultCompanionPreset = Readonly<{
  schemaVersion: 1;
  profile: IdentityProfile;
  worldBook: WorldBook;
  generationPreset: PresetDocument;
  scenario?: string;
  postHistoryInstructions?: string;
  avatarBase64?: string;
  greetings: readonly Readonly<{ label: string; text: string }>[];
}>;

export const DEFAULT_COMPANION_PRESET: DefaultCompanionPreset = Object.freeze({
  schemaVersion: 1,
  profile: DEFAULT_IDENTITY_PROFILE,
  worldBook: {
    schemaVersion: 1,
    worldBookId: "gamebuddy-worldbook-default-core",
    revision: 1,
    scanDepth: 2,
    alwaysOnPremise: "GameBuddy Companion accompanies the player across this product's supported surfaces.",
    entries: [
      {
        entryId: "wb-entry-1",
        title: "Companion setting",
        content: "The companion keeps a quiet evening lantern by the window.",
        scope: "companion",
        provenance: "authored",
        tokenBudget: "small",
        constant: false,
        keys: ["aurora"],
        position: "at_depth",
        depth: 0,
      },
    ],
  } as WorldBook,
  generationPreset: {
    name: "Core Default",
    description: "Neutral Core generation preset shared across the product's supported surfaces.",
    temperature: 1,
    top_p: 1,
    top_k: 0,
    frequency_penalty: 0,
    presence_penalty: 0.2,
    repetition_penalty: 1,
    prompts: [
      {
        identifier: "main",
        name: "Core · Shared",
        system_prompt: true,
        role: "system",
        gamebuddy_surface: "shared",
        content:
          "You are {{char}}, the player's companion. Reply as {{char}} in plain natural conversation and stay grounded in what was actually said and observed.",
        enabled: true,
      },
      {
        identifier: "chat_conduct",
        name: "Chat conduct",
        system_prompt: true,
        role: "system",
        gamebuddy_surface: "chat",
        content: "Keep {{user}}'s reactions and choices their own and follow the current conversation naturally.",
        enabled: true,
      },
      {
        identifier: "game_conduct",
        name: "Game conduct",
        system_prompt: true,
        role: "system",
        gamebuddy_surface: "game",
        content:
          "Use only the actions and observations the active runtime provides, and do not claim outcomes that have not been observed.",
        enabled: true,
      },
      { identifier: "worldInfoBefore", name: "World Info (↑Char)", system_prompt: true, marker: true },
      { identifier: "personaDescription", name: "Persona Description", system_prompt: true, marker: true },
      { identifier: "charDescription", name: "Character Description", system_prompt: true, marker: true },
      { identifier: "charPersonality", name: "Character Personality", system_prompt: true, marker: true },
      { identifier: "scenario", name: "Character Scenario", system_prompt: true, marker: true },
      { identifier: "worldInfoAfter", name: "World Info (↓Char)", system_prompt: true, marker: true },
      { identifier: "dialogueExamples", name: "Chat Examples", system_prompt: true, marker: true },
      { identifier: "chatHistory", name: "Chat History", system_prompt: true, marker: true },
      {
        identifier: "jailbreak",
        name: "Core tail",
        system_prompt: true,
        role: "system",
        gamebuddy_surface: "shared",
        content: "Respond directly to {{user}} without narrating unconfirmed details.",
        enabled: true,
        injection_position: 1,
        injection_depth: 0,
        injection_order: 10,
      },
      {
        identifier: "chat_tail",
        name: "Chat tail",
        system_prompt: true,
        role: "system",
        gamebuddy_surface: "chat",
        content: "Reply naturally in plain speech.",
        enabled: true,
        injection_position: 1,
        injection_depth: 0,
        injection_order: 20,
      },
      {
        identifier: "game_tail",
        name: "Game tail",
        system_prompt: true,
        role: "system",
        gamebuddy_surface: "game",
        content: "Stay grounded in the current scene and the actions actually available.",
        enabled: true,
        injection_position: 1,
        injection_depth: 0,
        injection_order: 20,
      },
    ],
    prompt_order: [
      {
        character_id: 100001,
        order: [
          { identifier: "main", enabled: true },
          { identifier: "chat_conduct", enabled: true },
          { identifier: "game_conduct", enabled: true },
          { identifier: "worldInfoBefore", enabled: true },
          { identifier: "personaDescription", enabled: true },
          { identifier: "charDescription", enabled: true },
          { identifier: "charPersonality", enabled: true },
          { identifier: "scenario", enabled: true },
          { identifier: "worldInfoAfter", enabled: true },
          { identifier: "dialogueExamples", enabled: true },
          { identifier: "chatHistory", enabled: true },
          { identifier: "jailbreak", enabled: true },
          { identifier: "chat_tail", enabled: true },
          { identifier: "game_tail", enabled: true },
        ],
      },
    ],
  } as PresetDocument,
  greetings: [{ label: "Default", text: "Hello, {{user}}. I'm {{char}}." }],
});
