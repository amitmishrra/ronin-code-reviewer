import { afterEach, describe, expect, it } from "vitest";
import { configureLogger, Logger, redact } from "../src/lib/logger.js";

function capture(format: "json" | "pretty", level = "debug") {
  const lines: { level: string; line: string }[] = [];
  configureLogger({ level, format, write: (l, line) => void lines.push({ level: l, line }) });
  return lines;
}

afterEach(() => configureLogger({ level: "info", format: "pretty", write: () => {} }));

describe("logger", () => {
  it("writes one JSON object per line with child context", () => {
    const lines = capture("json");
    new Logger({ service: "ronin" }).child({ requestId: "abc", pr: "github:o/r#1" }).info("Review started", { sha: "1234abcd" });
    const rec = JSON.parse(lines[0].line);
    expect(rec).toMatchObject({ level: "info", msg: "Review started", service: "ronin", requestId: "abc", pr: "github:o/r#1", sha: "1234abcd" });
    expect(typeof rec.time).toBe("string");
  });

  it("filters by level", () => {
    const lines = capture("json", "warn");
    const l = new Logger();
    l.info("no");
    l.warn("yes");
    expect(lines.map((x) => JSON.parse(x.line).msg)).toEqual(["yes"]);
  });

  it("serializes errors with stack and cause", () => {
    const lines = capture("json");
    new Logger().error("Review failed", { err: new Error("outer", { cause: new Error("inner") }) });
    const rec = JSON.parse(lines[0].line);
    expect(rec.err).toMatchObject({ name: "Error", message: "outer", cause: { message: "inner" } });
    expect(rec.err.stack).toContain("outer");
  });

  it("redacts secrets in messages, fields and secret-named keys", () => {
    const lines = capture("json");
    new Logger().warn("call failed with Bearer ghs_abcdefghijklmnopqrstuvwxyz0123", {
      api_key: "plain-value",
      headers: { Authorization: "x" },
      url: "https://x.test/v1?key=AIzaSyA1234567890abcdefghijklmnopqrstu&ok=1",
      note: "token github_pat_11ABCDEFGHIJKLMNOPQRSTUV_xyz leaked",
    });
    const out = lines[0].line;
    expect(out).not.toContain("ghs_abcdef");
    expect(out).not.toContain("plain-value");
    expect(out).not.toContain("AIzaSy");
    expect(out).not.toContain("github_pat_");
    const rec = JSON.parse(out);
    expect(rec.api_key).toBe("[REDACTED]");
    expect(rec.headers.Authorization).toBe("[REDACTED]");
    expect(rec.url).toContain("key=[REDACTED]&ok=1");
  });

  it("redacts PEM private keys", () => {
    expect(redact("k=-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----!")).toBe("k=[REDACTED]!");
  });

  it("pretty format is readable key=value", () => {
    const lines = capture("pretty");
    new Logger().child({ pr: "o/r#1" }).warn("Retrying", { attempt: 2, msg2: "two words" });
    expect(lines[0].level).toBe("warn");
    expect(lines[0].line).toMatch(/WARN {2}Retrying pr=o\/r#1 attempt=2 msg2="two words"$/);
  });
});
