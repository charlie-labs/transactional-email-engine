import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

export const MAX_SCANNED_FILE_BYTES = 1024 * 1024;

export type Finding = { category: string; path: string };
export type TrackedFile = { mode: string; path: string };
export type ScanResult = {
  findings: Finding[];
  trackedCount: number;
  binaryCount: number;
};

export function listTrackedFiles(root = process.cwd()): TrackedFile[] {
  const listed = Bun.spawnSync(["git", "ls-files", "--cached", "--stage", "-z"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (listed.exitCode !== 0) throw new Error("unable to enumerate release-tracked files");

  return listed.stdout
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const separator = entry.indexOf("\t");
      if (separator < 0) throw new Error("unexpected tracked-file metadata");
      return { mode: entry.slice(0, 6), path: entry.slice(separator + 1) };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

export async function scanTrackedTextFiles(
  inspectContent: (content: string, path: string) => Finding[],
  root = process.cwd(),
  inspectPath: (path: string) => Finding[] = () => [],
): Promise<ScanResult> {
  const files = listTrackedFiles(root);
  const findings: Finding[] = [];
  let binaryCount = 0;

  for (const file of files) {
    findings.push(...inspectPath(file.path));

    // Fail closed for links, gitlinks, unusual modes, unreadable files, and
    // oversized files. Binary files are deliberately skipped without decoding.
    if (file.mode === "120000") {
      findings.push({ category: "unsupported-symlink", path: file.path });
      continue;
    }
    if (file.mode === "160000") {
      findings.push({ category: "unsupported-gitlink", path: file.path });
      continue;
    }
    if (file.mode !== "100644" && file.mode !== "100755") {
      findings.push({ category: "unsupported-file-mode", path: file.path });
      continue;
    }

    const absolutePath = resolve(root, file.path);
    try {
      const metadata = await lstat(absolutePath);
      if (metadata.isSymbolicLink()) {
        findings.push({ category: "unsupported-symlink", path: file.path });
        continue;
      }
      if (!metadata.isFile()) {
        findings.push({ category: "unsupported-file-type", path: file.path });
        continue;
      }
      if (metadata.size > MAX_SCANNED_FILE_BYTES) {
        findings.push({ category: "oversize-file", path: file.path });
        continue;
      }

      const content = await readFile(absolutePath);
      if (content.includes(0)) {
        binaryCount += 1;
        continue;
      }
      findings.push(...inspectContent(content.toString("utf8"), file.path));
    } catch {
      findings.push({ category: "unreadable-file", path: file.path });
    }
  }

  return { findings, trackedCount: files.length, binaryCount };
}

export function printScanResult(label: string, result: ScanResult): boolean {
  for (const finding of result.findings) console.error(`${finding.category}: ${JSON.stringify(finding.path)}`);
  if (result.findings.length > 0) {
    console.error(`${label} failed with ${result.findings.length} path/category finding(s)`);
    return false;
  }
  console.log(`${label}: ${result.trackedCount} tracked path(s) passed; ${result.binaryCount} binary file(s) skipped`);
  return true;
}
