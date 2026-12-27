import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config/index.js";
import { AnthropicLLM, OpenAICompatLLM, buildLLM } from "../src/llm/index.js";
import { json, mockFetch, on } from "./helpers.js";

describe("OpenAI-compatible", () => {
  it("sends a chat completion and reads the reply", async () => {
    const { fetch, calls } = mockFetch(on("POST", /\/v1\/chat\/completions$/, () => json({ choices: [{ message: { content: "hi" } }] })));
    const llm = new OpenAICompatLLM({ baseUrl: "http://localhost:11434/v1/", model: "qwen", apiKey: "", temperature: 0.1, maxTokens: 100, fetchFn: fetch });
    expect(await llm.complete("sys", "usr")).toBe("hi");
    expect(calls[0].url.toString()).toBe("http://localhost:11434/v1/chat/completions");
    expect(calls[0].headers.authorization).toBeUndefined(); // no key for local servers
    expect(calls[0].body).toEqual({
      model: "qwen",
      messages: [{ role: "system", content: "sys" }, { role: "user", content: "usr" }],
      temperature: 0.1,
      max_tokens: 100,
      response_format: { type: "json_object" },
    });
  });

  it("retries without optional params when the server rejects them", async () => {
    let n = 0;
    const { fetch, calls } = mockFetch(
      on("POST", /chat\/completions$/, () => (n++ === 0 ? json({ error: { message: "Unsupported parameter: 'temperature'" } }, 400) : json({ choices: [{ message: { content: "ok" } }] }))),
    );
    const llm = new OpenAICompatLLM({ baseUrl: "https://api.openai.com/v1", model: "m", apiKey: "k", temperature: 0.1, maxTokens: 50, fetchFn: fetch });
    expect(await llm.complete("s", "u")).toBe("ok");
    expect(calls[1].body).toEqual({ model: "m", messages: calls[0].body.messages });
    expect(calls[0].headers.authorization).toBe("Bearer k");
  });
});

describe("Anthropic", () => {
  it("calls the Messages API", async () => {
    const { fetch, calls } = mockFetch(on("POST", /\/v1\/messages$/, () => json({ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] })));
    const llm = new AnthropicLLM({ model: "claude-sonnet-5-5", apiKey: "k", maxTokens: 1000, temperature: 0.1, fetchFn: fetch });
    expect(await llm.complete("sys", "usr")).toBe("ab");
    expect(calls[0].headers["x-api-key"]).toBe("k");
    expect(calls[0].headers["anthropic-version"]).toBe("2023-06-01");
    expect(calls[0].body).toEqual({ model: "claude-sonnet-5-5", max_tokens: 1000, system: "sys", messages: [{ role: "user", content: "usr" }], temperature: 0.1 });
  });
});

describe("buildLLM", () => {
  it("picks the right client and default URL", () => {
    const base = defaultConfig().llm;
    expect(buildLLM({ ...base, provider: "ollama" })).toBeInstanceOf(OpenAICompatLLM);
    expect(buildLLM({ ...base, provider: "claude", api_key: "k" })).toBeInstanceOf(AnthropicLLM);
    expect(buildLLM({ ...base, provider: "my-server", base_url: "http://gpu-box:9000/v1" })).toBeInstanceOf(OpenAICompatLLM);
    expect(() => buildLLM({ ...base, provider: "nope" })).toThrow(/Unknown llm.provider/);
  });
});
