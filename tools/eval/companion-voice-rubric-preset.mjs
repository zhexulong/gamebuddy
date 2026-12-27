import { loadHostTestModule } from "../lib/host-test-module.mjs";

const PRESET_ID = /^[A-Za-z0-9._-]{1,128}$/u;

export async function bindChatPresetOverride({
  root,
  identity,
  paths,
  presetId,
  presetDocument,
  loadModule = loadHostTestModule,
}) {
  if (typeof presetId !== "string" || !PRESET_ID.test(presetId))
    throw new Error(`chat_preset_override_invalid_id:${String(presetId)}`);
  if (presetDocument === null || typeof presetDocument !== "object" || Array.isArray(presetDocument))
    throw new Error(`chat_preset_override_document_missing:${presetId}`);
  const [{ createPresetStore }, { createPresetBindingStore }, { resolveTavernPaths }] = await Promise.all([
    loadModule("tavern/preset-store.js"),
    loadModule("tavern/preset-binding.js"),
    loadModule("tavern/tavern-paths.js"),
  ]);
  if (
    typeof createPresetStore !== "function" ||
    typeof createPresetBindingStore !== "function" ||
    typeof resolveTavernPaths !== "function"
  )
    throw new Error("chat_preset_override_modules_unavailable");
  const tavernPaths = resolveTavernPaths(paths, identity);
  if (!tavernPaths || typeof tavernPaths.playerRoot !== "string" || tavernPaths.playerRoot.length === 0)
    throw new Error(`chat_preset_override_player_root_unavailable:${presetId}`);
  const seam = { runtimeRoot: root, playerRoot: tavernPaths.playerRoot };
  const presets = createPresetStore(seam);
  const binding = createPresetBindingStore(seam, presets);
  let imported;
  try {
    imported = await presets.import({ presetId, document: presetDocument });
  } catch (error) {
    throw new Error(`chat_preset_import_failed:${presetId}:${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  const boundId = imported?.presetId ?? presetId;
  let bound;
  try {
    bound = await binding.bind(boundId);
  } catch (error) {
    throw new Error(`chat_preset_bind_failed:${presetId}:${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  if (bound?.presetId !== presetId) throw new Error(`chat_preset_binding_readback_mismatch:${presetId}`);
  let readBack;
  try {
    readBack = await binding.read();
  } catch (error) {
    throw new Error(
      `chat_preset_binding_read_failed:${presetId}:${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (readBack === null || readBack.presetId !== presetId)
    throw new Error(`chat_preset_binding_readback_mismatch:${presetId}`);
  return { presetId, runtimeRoot: seam.runtimeRoot, playerRoot: seam.playerRoot };
}
