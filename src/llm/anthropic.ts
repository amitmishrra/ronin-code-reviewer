/** Client for Anthropic's Messages API (Claude). */
import { HttpClient, type FetchFn } from "../lib/http.js";
import { LLMError, type LLM } from "./base.js";

export interface AnthropicOptions {
  model: string;
  apiKey: string;
  baseUrl?: string;
  temperature?: number | null;
  maxTokens?: number | null;
  timeoutMs?: number;
  fetchFn?: FetchFn;
}

export class AnthropicLLM implements LLM {
  readonly model: string;
  private http: HttpClient;
  private minimal = false;

  constructor(private opts: AnthropicOptions) {
    if (!opts.apiKey) throw new Error("llm.api_key is required for the anthropic provider");
    this.model = opts.model;
    this.http = new HttpClient(
      opts.baseUrl ?? "https://api.anthropic.com",
      { "x-api-key": opts.apiKey, "anthropic-version": "2023-06-01" },
      opts.fetchFn,
      opts.timeoutMs ?? 300_000,
      3,
    );
  }

  async complete(system: string, user: string): Promise<string> {
    const payload = () => {
      const p: Record<string, unknown> = {
        model: this.model,
        max_tokens: this.opts.maxTokens || 4096,
        system,
        messages: [{ role: "user", content: user }],
      };
      if (this.opts.temperature != null && !this.minimal) p.temperature = this.opts.temperature;
      return p;
    };
    let res = await this.http.request("POST", "/v1/messages", { json: payload() });
    let text = await res.text();
    if (res.status === 400 && !this.minimal && text.includes("temperature")) {
      this.minimal = true;
      res = await this.http.request("POST", "/v1/messages", { json: payload() });
      text = await res.text();
    }
    if (!res.ok) throw new LLMError(`Anthropic API returned ${res.status}: ${text.slice(0, 500)}`);
    const blocks: Array<{ type: string; text?: string }> = JSON.parse(text).content ?? [];
    return blocks
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("");
  }
}
