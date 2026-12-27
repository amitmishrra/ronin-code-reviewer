import { describe, expect, it } from "vitest";
import { buildChunks, parsePatch, parseUnifiedDiff, renderHunk } from "../src/core/diff.js";
import { matchAny } from "../src/core/glob.js";
import { lineMap } from "../src/core/types.js";
import { PATCH } from "./helpers.js";

describe("parsePatch", () => {
  it("tracks old and new line numbers", () => {
    const [h] = parsePatch(PATCH);
    expect(h.lines.map((l) => [l.kind, l.oldNo, l.newNo])).toEqual([
      [" ", 1, 1],
      ["-", 2, null],
      ["+", null, 2],
      ["+", null, 3],
      [" ", 3, 4],
      [" ", 4, 5],
    ]);
  });

  it("does not treat a removed '-- comment' line as a file header", () => {
    const patch = "@@ -1,2 +1,1 @@\n--- old sql comment\n SELECT 1;";
    const [h] = parsePatch(patch);
    expect(h.lines).toHaveLength(2);
    expect(h.lines[0]).toMatchObject({ kind: "-", text: "-- old sql comment", oldNo: 1 });
  });

  it("handles hunk headers without counts and 'No newline' markers", () => {
    const hunks = parsePatch("@@ -0,0 +1 @@\n+hello\n\\ No newline at end of file\n@@ -10 +11 @@\n-a\n+b");
    expect(hunks).toHaveLength(2);
    expect(hunks[1].lines.map((l) => l.newNo)).toEqual([null, 11]);
  });

  it("renders line numbers for the model", () => {
    const out = renderHunk(parsePatch(PATCH)[0]).split("\n");
    expect(out[2]).toBe("       - def load(path):");
    expect(out[3]).toBe('     2 + def load(path, mode="r"):');
  });
});

describe("parseUnifiedDiff", () => {
  const DIFF = [
    "diff --git a/src/app.ts b/src/app.ts",
    "index 111..222 100644",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,2 +1,2 @@",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    "diff --git a/new.txt b/new.txt",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/new.txt",
    "@@ -0,0 +1,2 @@",
    "+line one",
    "+line two",
    "diff --git a/gone.txt b/gone.txt",
    "deleted file mode 100644",
    "--- a/gone.txt",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-bye",
    "diff --git a/old/name.ts b/new/name.ts",
    "similarity index 100%",
    "rename from old/name.ts",
    "rename to new/name.ts",
    "diff --git a/logo.png b/logo.png",
    "Binary files a/logo.png and b/logo.png differ",
  ].join("\n");

  it("parses statuses, paths and hunks", () => {
    const files = parseUnifiedDiff(DIFF);
    expect(files.map((f) => [f.path, f.status, f.hunks.length, Boolean(f.binary)])).toEqual([
      ["src/app.ts", "modified", 1, false],
      ["new.txt", "added", 1, false],
      ["gone.txt", "deleted", 1, false],
      ["new/name.ts", "renamed", 0, false],
      ["logo.png", "modified", 0, true],
    ]);
    expect(files[3].oldPath).toBe("old/name.ts");
    expect([...lineMap(files[1]).keys()]).toEqual([1, 2]);
  });
});

describe("buildChunks", () => {
  it("splits on hunk boundaries and repeats the file header", () => {
    const hunks = Array.from({ length: 6 }, (_, i) => `@@ -${i * 10 + 1},1 +${i * 10 + 1},1 @@\n-${"x".repeat(80)}\n+${"y".repeat(80)}`).join("\n");
    const fd = { path: "big.ts", status: "modified" as const, hunks: parsePatch(hunks) };
    const chunks = buildChunks([fd], 500);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.startsWith("### big.ts (modified)")).toBe(true);
      expect(c.length).toBeLessThanOrEqual(520);
    }
  });
});

describe("glob", () => {
  it("matches gitignore-style patterns", () => {
    expect(matchAny("web/package-lock.json", ["package-lock.json"])).toBe(true);
    expect(matchAny("pkg/vendor/x/y.go", ["**/vendor/**"])).toBe(true);
    expect(matchAny("vendor/y.go", ["**/vendor/**"])).toBe(true);
    expect(matchAny("src/app.min.js", ["*.min.js"])).toBe(true);
    expect(matchAny("src/app.js", ["*.min.js", "src/*.ts"])).toBe(false);
    expect(matchAny("src/deep/app.ts", ["src/*.ts"])).toBe(false);
    expect(matchAny("src/deep/app.ts", ["src/**/*.ts"])).toBe(true);
  });
});
