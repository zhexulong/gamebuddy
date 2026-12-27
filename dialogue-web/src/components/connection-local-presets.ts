import type { TavernConnectionProviderV1 } from "../management-pipeline-api";

export type LocalOpenAiPreset = Readonly<{
  id: "ollama" | "lmstudio" | "vllm";
  label: string;
  baseUrl: string;
}>;

export const LOCAL_OPENAI_PRESETS: readonly LocalOpenAiPreset[] = Object.freeze([
  Object.freeze({ id: "ollama", label: "Ollama", baseUrl: "http://localhost:11434/v1" }),
  Object.freeze({ id: "lmstudio", label: "LM Studio", baseUrl: "http://localhost:1234/v1" }),
  Object.freeze({ id: "vllm", label: "vLLM", baseUrl: "http://localhost:8000/v1" }),
]);

export function escapeHatchProvider(
  providers: readonly TavernConnectionProviderV1[],
): TavernConnectionProviderV1 | undefined {
  return providers.find((entry) => entry.escapeHatch);
}
