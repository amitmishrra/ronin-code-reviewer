import type { LLMConfig } from "../config/index.js";
import { AnthropicLLM } from "./anthropic.js";
import type { LLM } from "./base.js";
import { OpenAICompatLLM } from "./openai.js";

export { LLMError, type LLM } from "./base.js";
export { AnthropicLLM } from "./anthropic.js";
export { OpenAICompatLLM } from "./openai.js";

/** Providers that speak the OpenAI chat-completions protocol, with their default URLs. */
export const DEFAULT_BASE_URLS: Record<string, string> = {
  openai: "https://api.openai.com/v1",
  ollama: "http://localhost:11434/v1",
  lmstudio: "http://localhost:1234/v1",
  vllm: "http://localhost:8000/v1",
  llamacpp: "http://localhost:8080/v1",
  openrouter: "https://openrouter.ai/api/v1",
  groq: "https://api.groq.com/openai/v1",
  deepseek: "https://api.deepseek.com/v1",
  mistral: "https://api.mistral.ai/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
};

export function buildLLM(cfg: LLMConfig): LLM {
  const provider = cfg.provider.toLowerCase().trim();
  if (provider === "anthropic" || provider === "claude") {
    return new AnthropicLLM({
      model: cfg.model,
      apiKey: cfg.api_key,
      baseUrl: cfg.base_url || undefined,
      temperature: cfg.temperature,
      maxTokens: cfg.max_tokens,
      timeoutMs: cfg.timeout_seconds * 1000,
    });
  }
  const baseUrl = cfg.base_url || DEFAULT_BASE_URLS[provider];
  if (!baseUrl) {
    throw new Error(
      `Unknown llm.provider "${cfg.provider}". Use anthropic, ${Object.keys(DEFAULT_BASE_URLS).join(", ")}, ` +
        "or set llm.base_url to any OpenAI-compatible endpoint.",
    );
  }
  return new OpenAICompatLLM({
    baseUrl,
    model: cfg.model,
    apiKey: cfg.api_key,
    temperature: cfg.temperature,
    maxTokens: cfg.max_tokens,
    jsonMode: cfg.json_mode,
    timeoutMs: cfg.timeout_seconds * 1000,
    headers: cfg.headers,
  });
}
