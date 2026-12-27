/**
 * Client for any OpenAI-compatible chat completions API.
 *
 * Covers OpenAI, Azure OpenAI (v1 endpoint), Ollama, LM Studio, vLLM, llama.cpp server,
 * OpenRouter, Groq, DeepSeek, Mistral, Gemini (OpenAI endpoint) and similar.
 */
import { HttpClient, type FetchFn } from "../lib/http.js";
import { log } from "../lib/logger.js";
import { LLMError, type LLM } from "./base.js";

export interface OpenAICompatOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  temperature?: number | null;
  maxTokens?: number | null;
  jsonMode?: boolean;
  timeoutMs?: number;
  headers?: Record<string, string>;
  fetchFn?: FetchFn;
}

export class OpenAICompatLLM implements LLM {
  readonly model: string;
  private http: HttpClient;
  private minimal = false; // set once the server rejects optional params

  constructor(private opts: OpenAICompatOptions) {
    this.model = opts.model;
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
    this.http = new HttpClient(opts.baseUrl, headers, opts.fetchFn, opts.timeoutMs ?? 300_000, 3);
  }

  private payload(system: string, user: string) {
    const p: Record<string, unknown> = {
      model: this.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    };
    if (!this.minimal) {
      if (this.opts.temperature != null) p.temperature = this.opts.temperature;
      if (this.opts.maxTokens) p.max_tokens = this.opts.maxTokens;
      if (this.opts.jsonMode ?? true) p.response_format = { type: "json_object" };
    }
    return p;
  }

  async complete(system: string, user: string): Promise<string> {
    let res = await this.http.request("POST", "/chat/completions", { json: this.payload(system, user) });
    if ((res.status === 400 || res.status === 422) && !this.minimal) {
      // Some servers/models reject temperature, max_tokens or response_format
      // (reasoning models, older local servers). Retry with just model + messages.
      log.info("Model endpoint rejected optional params; retrying without them", { status: res.status, response: (await res.text()).slice(0, 200) });
      this.minimal = true;
      res = await this.http.request("POST", "/chat/completions", { json: this.payload(system, user) });
    }
    const text = await res.text();
    if (!res.ok) throw new LLMError(`${this.opts.baseUrl} returned ${res.status}: ${text.slice(0, 500)}`);
    try {
      return JSON.parse(text).choices[0].message.content ?? "";
    } catch {
      throw new LLMError(`Unexpected response from ${this.opts.baseUrl}: ${text.slice(0, 500)}`);
    }
  }
}
