/**
 * Minimal gitignore-style glob matching.
 *   *      any characters except "/"
 *   **     any characters including "/"  ("**\/" also matches zero directories)
 *   ?      one character except "/"
 * Patterns without a "/" match the file name in any directory (like .gitignore).
 */
const cache = new Map<string, RegExp>();

function toRegex(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export function matchGlob(path: string, glob: string): boolean {
  let re = cache.get(glob);
  if (!re) cache.set(glob, (re = toRegex(glob)));
  const target = glob.includes("/") ? path : path.slice(path.lastIndexOf("/") + 1);
  return re.test(target);
}

export const matchAny = (path: string, globs: string[]) => globs.some((g) => matchGlob(path, g));
