import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";

/** True when `path` exists below `root`. Links are followed first, so a link cannot lead outside. */
export function isInside(root: string, path: string): boolean {
  try {
    const way = relative(realpathSync.native(root), realpathSync.native(path));
    return way !== "" && !way.startsWith("..") && !isAbsolute(way);
  } catch {
    return false;
  }
}
