import { inspectInternalReferenceContent, inspectInternalReferencePath } from "./scan-internal-references";
import { inspectSecretContent, inspectSecretPath } from "./scan-secrets";
import { MAX_SCANNED_FILE_BYTES, type Finding } from "./release-file-scan";

type HistoricalEntry = { mode: string; objectId: string; objectType: string; path: string };

function git(root: string, args: string[]): Buffer {
  const result = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`unable to inspect repository history with git ${args[0] ?? "command"}`);
  }
  return result.stdout;
}

function historicalEntries(root: string): HistoricalEntry[] {
  if (git(root, ["rev-parse", "--is-shallow-repository"]).toString().trim() !== "false") {
    throw new Error("history scan requires a complete, non-shallow clone");
  }

  const commits = git(root, ["rev-list", "--all"]).toString().split("\n").filter(Boolean);
  const entriesByIdentity = new Map<string, HistoricalEntry>();
  for (const commit of commits) {
    const entries = git(root, ["ls-tree", "-r", "--full-tree", "-z", commit]).toString().split("\0").filter(Boolean);
    for (const entry of entries) {
      const match = /^(\d{6}) ([^ ]+) ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
      if (match === null) throw new Error("unable to parse a reachable historical tree entry");
      const historicalEntry = { mode: match[1]!, objectId: match[3]!, objectType: match[2]!, path: match[4]! };
      entriesByIdentity.set(
        `${historicalEntry.objectId}\0${historicalEntry.path}\0${historicalEntry.mode}\0${historicalEntry.objectType}`,
        historicalEntry,
      );
    }
  }
  return [...entriesByIdentity.values()].sort((a, b) => a.path.localeCompare(b.path) || a.objectId.localeCompare(b.objectId));
}

function uniqueFindings(findings: Finding[]): Finding[] {
  const unique = new Map<string, Finding>();
  for (const finding of findings) unique.set(`${finding.category}\0${finding.path}`, finding);
  return [...unique.values()].sort((a, b) => a.path.localeCompare(b.path) || a.category.localeCompare(b.category));
}

export function scanHistory(root = process.cwd()) {
  const entries = historicalEntries(root);
  const findings: Finding[] = [];
  let nulContainingBlobCount = 0;

  for (const entry of entries) {
    findings.push(...inspectInternalReferencePath(entry.path), ...inspectSecretPath(entry.path));
    if (entry.objectType !== "blob") {
      findings.push({ category: entry.mode === "160000" ? "unsupported-gitlink" : "unsupported-history-object", path: entry.path });
      continue;
    }
    if (entry.mode !== "100644" && entry.mode !== "100755") {
      findings.push({ category: entry.mode === "120000" ? "unsupported-symlink" : "unsupported-file-mode", path: entry.path });
      continue;
    }

    const size = Number(git(root, ["cat-file", "-s", entry.objectId]).toString().trim());
    if (!Number.isSafeInteger(size)) {
      findings.push({ category: "unreadable-history-blob", path: entry.path });
      continue;
    }
    if (size > MAX_SCANNED_FILE_BYTES) {
      findings.push({ category: "oversize-history-blob", path: entry.path });
      continue;
    }

    const content = git(root, ["cat-file", "blob", entry.objectId]);
    if (content.length !== size) {
      findings.push({ category: "unreadable-history-blob", path: entry.path });
      continue;
    }
    if (content.includes(0)) nulContainingBlobCount += 1;

    // Historical release signatures are deliberately ASCII-oriented. Latin-1
    // preserves every raw byte one-for-one, so NUL-containing and invalid-UTF-8
    // blobs cannot hide a matching byte sequence behind text decoding.
    const text = content.toString("latin1");
    findings.push(...inspectInternalReferenceContent(text, entry.path), ...inspectSecretContent(text, entry.path));
  }

  return { findings: uniqueFindings(findings), historicalEntryCount: entries.length, nulContainingBlobCount };
}

if (import.meta.main) {
  const result = scanHistory();
  for (const finding of result.findings) console.error(`${finding.category}: ${JSON.stringify(finding.path)}`);
  if (result.findings.length > 0) {
    console.error(`history scan failed with ${result.findings.length} path/category finding(s)`);
    process.exitCode = 1;
  } else {
    console.log(`history scan: ${result.historicalEntryCount} reachable historical path/object pair(s) passed; ${result.nulContainingBlobCount} NUL-containing blob/path pair(s) scanned`);
  }
}
