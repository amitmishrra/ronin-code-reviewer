export const SEVERITIES = ["nit", "minor", "major", "critical"] as const; // lowest -> highest
export type Severity = (typeof SEVERITIES)[number];

export interface DiffLine {
  kind: "+" | "-" | " "; // added, removed, unchanged context
  text: string;
  oldNo: number | null; // line number in the old file (null for added lines)
  newNo: number | null; // line number in the new file (null for removed lines)
}

export interface Hunk {
  header: string;
  lines: DiffLine[];
}

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

export interface FileDiff {
  path: string;
  oldPath?: string;
  status: FileStatus;
  hunks: Hunk[];
  binary?: boolean;
}

export interface PullRequest {
  platform: Platform;
  repo: string; // owner/repo, group/sub/project, workspace/repo
  number: number;
  title: string;
  description: string;
  headSha: string;
  baseSha: string;
  startSha?: string; // GitLab only
  url: string;
  draft: boolean;
}

export interface ReviewComment {
  path: string;
  line: number; // line number in the new version of the file
  body: string;
  severity: Severity;
  category?: string;
  oldPath?: string;
  oldLine?: number; // set when the line is unchanged context (GitLab needs it)
}

export interface Review {
  summary: string;
  comments: ReviewComment[];
  notes: string[]; // findings that couldn't be tied to a line in the diff
  filesReviewed: string[];
  filesSkipped: string[];
  reviewUrl?: string; // set once posted, when the platform returns a link
}

export type Platform = "github" | "gitlab" | "bitbucket";
export const PLATFORMS: Platform[] = ["github", "gitlab", "bitbucket"];

/** Map of new-file line number -> diff line, for every line an inline comment can target. */
export function lineMap(fd: FileDiff): Map<number, DiffLine> {
  const m = new Map<number, DiffLine>();
  for (const h of fd.hunks) for (const l of h.lines) if (l.newNo !== null) m.set(l.newNo, l);
  return m;
}
