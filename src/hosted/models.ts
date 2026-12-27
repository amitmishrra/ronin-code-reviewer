/** Which model an installation uses, built from its saved settings. */
import type { Config } from "../config/index.js";
import { redact } from "../lib/logger.js";
import { buildLLM, type LLM } from "../llm/index.js";
import type { Secrets } from "./crypto.js";
import type { InstallationSettings } from "./store.js";

export interface ProviderInfo {
  id: string;
  label: string;
  models: string[]; // suggestions; any model id the provider accepts is allowed
  keyHint: string;
  keyUrl: string;
}

export const PROVIDERS: ProviderInfo[] = [
  { id: "anthropic", label: "Anthropic (Claude)", models: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"], keyHint: "sk-ant-…", keyUrl: "https://console.anthropic.com/settings/keys" },
  { id: "openai", label: "OpenAI", models: [], keyHint: "sk-…", keyUrl: "https://platform.openai.com/api-keys" },
  { id: "gemini", label: "Google Gemini", models: [], keyHint: "AIza… or AQ.…", keyUrl: "https://aistudio.google.com/apikey" },
  { id: "openrouter", label: "OpenRouter", models: [], keyHint: "sk-or-…", keyUrl: "https://openrouter.ai/keys" },
  { id: "groq", label: "Groq", models: [], keyHint: "gsk_…", keyUrl: "https://console.groq.com/keys" },
  { id: "deepseek", label: "DeepSeek", models: [], keyHint: "sk-…", keyUrl: "https://platform.deepseek.com/api_keys" },
  { id: "mistral", label: "Mistral", models: [], keyHint: "…", keyUrl: "https://console.mistral.ai/api-keys" },
];

export const MODEL_ID = /^[A-Za-z0-9._:/@-]{1,120}$/;

export function allowedProviders(cfg: Config): ProviderInfo[] {
  return PROVIDERS.filter((p) => cfg.hosted.providers.includes(p.id));
}

/**
 * Build the installation's model client. base_url is always the provider's default: letting installers
 * point Ronin at any URL would let them make this server call internal addresses.
 */
export function llmFor(cfg: Config, s: Pick<InstallationSettings, "provider" | "model">, apiKey: string): LLM {
  return buildLLM({ ...cfg.llm, provider: s.provider, model: s.model, api_key: apiKey, base_url: "", headers: {} });
}

export function llmFromSettings(cfg: Config, secrets: Secrets, s: InstallationSettings): LLM {
  return llmFor(cfg, s, secrets.decrypt(s.apiKeySealed));
}

export type ModelTest = { ok: true } | { ok: false; message: string } | { ok: "slow" };

const SLOW = Symbol("slow");

/**
 * Ask the model for a tiny reply to prove the key and model id work. A wrong key or model is rejected
 * within seconds; a model that is merely slow (reasoning models can take a minute even for "ping") is
 * reported as "slow" rather than as a failure.
 */
export async function testModel(llm: LLM, timeoutMs = 90_000): Promise<ModelTest> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const r = await Promise.race([
      llm.complete('Reply with JSON only: {"ok": true}', "ping"),
      new Promise<typeof SLOW>((resolve) => (timer = setTimeout(() => resolve(SLOW), timeoutMs))),
    ]);
    return r === SLOW ? { ok: "slow" } : { ok: true };
  } catch (e) {
    const msg = (e as Error).message;
    const status = /(?:HTTP|returned) (\d{3})/.exec(msg)?.[1];
    const fail = (message: string): ModelTest => ({ ok: false, message });
    if (status === "401" || status === "403") return fail("The provider rejected this API key.");
    if (status === "404") return fail("The provider doesn't know this model id. Check the spelling.");
    if (status === "429") return fail("The provider says this key is out of quota or rate limited.");
    return fail(`The test call failed: ${redact(msg).slice(0, 200)}`);
  } finally {
    clearTimeout(timer);
  }
}
