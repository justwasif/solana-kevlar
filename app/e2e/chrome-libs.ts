import { existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

const NEEDED = [
  "libnspr4.so",
  "libnss3.so",
  "libnssutil3.so",
  "libsmime3.so",
  "libatk-1.0.so.0",
  "libatk-bridge-2.0.so.0",
  "libXcomposite.so.1",
  "libatspi.so.0",
];

/** NixOS does not put Playwright's Chromium dependencies on the default loader path. */
export function chromeLibraryPath(executable: string): string | undefined {
  if (process.env.CHROME_LD_LIBRARY_PATH) return process.env.CHROME_LD_LIBRARY_PATH;
  let missing: string[] = [];
  try {
    const out = execFileSync("ldd", [executable], { encoding: "utf8" });
    missing = [...out.matchAll(/(\S+)\s+=>\s+not found/g)].map((match) => match[1] ?? "").filter(Boolean);
  } catch {
    return undefined;
  }
  if (missing.length === 0 || !existsSync("/nix/store")) return undefined;
  const dirs = new Set<string>();
  let entries: string[] = [];
  try {
    entries = readdirSync("/nix/store");
  } catch {
    return undefined;
  }
  for (const soname of NEEDED) {
    if (!missing.includes(soname)) continue;
    const hits = entries
      .filter((entry) => !entry.includes("fhsenv") && !entry.startsWith("glibc") && !entry.includes("system-path"))
      .map((entry) => `/nix/store/${entry}/lib`)
      .filter((dir) => existsSync(`${dir}/${soname}`));
    const name = (dir: string) => {
      const base = dir.split("/").at(-2) ?? dir;
      const dash = base.indexOf("-");
      return dash >= 0 ? base.slice(dash + 1) : base;
    };
    hits.sort((a, b) => name(a).localeCompare(name(b), undefined, { numeric: true }));
    const dir = hits.at(-1);
    if (dir) dirs.add(dir);
  }
  if (dirs.size === 0) return undefined;
  return [...dirs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":");
}
