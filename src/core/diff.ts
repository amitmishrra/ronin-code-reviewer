/**
 * Unified diff parsing and rendering.
 *
 * The renderer prefixes every line with its new-file line number, so the model can
 * point at exact lines and inline comments land where they should.
 */
import type { DiffLine, FileDiff, Hunk } from "./types.js";

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
const DIFF_GIT_RE = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/;

function splitLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function parseHunks(lines: string[], start: number): [Hunk[], number] {
  const hunks: Hunk[] = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("diff --git ")) break;
    const m = HUNK_RE.exec(line);
    if (!m) {
      i++;
      continue;
    }
    let oldNo = Number(m[1]);
    let oldLeft = m[2] !== undefined ? Number(m[2]) : 1;
    let newNo = Number(m[3]);
    let newLeft = m[4] !== undefined ? Number(m[4]) : 1;
    const hunk: Hunk = { header: line, lines: [] };
    i++;
    // Consume exactly as many lines as the header says. A removed line such as
    // "-- sql comment" appears as "--- sql comment" and must not be read as a file header.
    while (i < lines.length && (oldLeft > 0 || newLeft > 0)) {
      const raw = lines[i];
      if (raw.startsWith("\\")) {
        i++; // "\ No newline at end of file"
        continue;
      }
      const tag = raw.slice(0, 1) || " ";
      const text = raw.slice(1);
      let dl: DiffLine;
      if (tag === "+") {
        dl = { kind: "+", text, oldNo: null, newNo: newNo++ };
        newLeft--;
      } else if (tag === "-") {
        dl = { kind: "-", text, oldNo: oldNo++, newNo: null };
        oldLeft--;
      } else if (tag === " ") {
        dl = { kind: " ", text, oldNo: oldNo++, newNo: newNo++ };
        oldLeft--;
        newLeft--;
      } else {
        break; // malformed patch; stop this hunk
      }
      hunk.lines.push(dl);
      i++;
    }
    while (i < lines.length && lines[i].startsWith("\\")) i++;
    hunks.push(hunk);
  }
  return [hunks, i];
}

/** Parse the hunks of a single-file patch (GitHub `patch`, GitLab `diff`). */
export function parsePatch(patch: string | null | undefined): Hunk[] {
  return parseHunks(splitLines(patch ?? ""), 0)[0];
}

function stripPrefix(p: string, prefix: string): string {
  const clean = p.split("\t")[0].trim().replace(/^"|"$/g, "");
  return clean.startsWith(prefix) ? clean.slice(prefix.length) : clean;
}

/** Parse a full multi-file `git diff` (Bitbucket, local git). */
export function parseUnifiedDiff(text: string): FileDiff[] {
  const lines = splitLines(text ?? "");
  const files: FileDiff[] = [];
  let i = 0;
  while (i < lines.length) {
    const m = DIFF_GIT_RE.exec(lines[i]);
    if (!m) {
      i++;
      continue;
    }
    const fd: FileDiff = { path: m[2], oldPath: m[1], status: "modified", hunks: [] };
    i++;
    while (i < lines.length && !lines[i].startsWith("@@") && !lines[i].startsWith("diff --git ")) {
      const h = lines[i];
      if (h.startsWith("new file mode")) fd.status = "added";
      else if (h.startsWith("deleted file mode")) fd.status = "deleted";
      else if (h.startsWith("rename from ")) {
        fd.oldPath = h.slice("rename from ".length);
        fd.status = "renamed";
      } else if (h.startsWith("rename to ")) {
        fd.path = h.slice("rename to ".length);
        fd.status = "renamed";
      } else if (h.startsWith("Binary files") || h.startsWith("GIT binary patch")) fd.binary = true;
      else if (h.startsWith("--- ") && h.slice(4).trim() !== "/dev/null") fd.oldPath = stripPrefix(h.slice(4), "a/");
      else if (h.startsWith("+++ ") && h.slice(4).trim() !== "/dev/null") fd.path = stripPrefix(h.slice(4), "b/");
      i++;
    }
    [fd.hunks, i] = parseHunks(lines, i);
    files.push(fd);
  }
  return files;
}

export function fileHeader(fd: FileDiff): string {
  const extra = fd.status === "renamed" && fd.oldPath ? `, renamed from ${fd.oldPath}` : "";
  return `### ${fd.path} (${fd.status}${extra})`;
}

export function renderHunk(h: Hunk): string {
  const out = [h.header];
  for (const l of h.lines) {
    const num = l.newNo !== null ? String(l.newNo) : "";
    out.push(`${num.padStart(6)} ${l.kind} ${l.text}`);
  }
  return out.join("\n");
}

/** Pack rendered hunks into prompt-sized chunks, repeating file headers where a file spans chunks. */
export function buildChunks(files: FileDiff[], maxChars: number): string[] {
  const chunks: string[] = [];
  let cur: string[] = [];
  let size = 0;
  let curPath: string | null = null;

  for (const fd of files) {
    for (const h of fd.hunks) {
      let block = renderHunk(h);
      if (block.length > maxChars) block = block.slice(0, Math.max(maxChars - 40, 100)) + "\n... [hunk truncated]";
      let header = curPath !== fd.path ? fileHeader(fd) : null;
      let need = block.length + 1 + (header ? header.length + 1 : 0);
      if (cur.length && size + need > maxChars) {
        chunks.push(cur.join("\n"));
        cur = [];
        size = 0;
        header = fileHeader(fd);
        need = block.length + header.length + 2;
      }
      if (header) {
        cur.push(header);
        curPath = fd.path;
      }
      cur.push(block);
      size += need;
    }
  }
  if (cur.length) chunks.push(cur.join("\n"));
  return chunks;
}
