import { lstat, readdir, readFile } from "node:fs/promises";
import { dirname, extname, join, normalize, relative, resolve } from "node:path";

const ROOT = process.cwd();
const SKIP = new Set([".git", ".wrangler", "node_modules"]);

async function markdownFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await markdownFiles(path));
    else if (entry.isFile() && extname(entry.name).toLowerCase() === ".md") files.push(path);
  }
  return files;
}

function localTarget(raw: string): string | undefined {
  const target = raw.trim().replace(/^<|>$/g, "");
  if (target === "" || target.startsWith("#") || /^(?:https?:|mailto:)/i.test(target)) return undefined;
  return decodeURIComponent(target.split("#", 1)[0]!.split("?", 1)[0]!);
}

const errors: string[] = [];
for (const file of await markdownFiles(ROOT)) {
  const content = await readFile(file, "utf8");
  const display = relative(ROOT, file);
  const imagePattern = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;
  const linkPattern = /(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;

  for (const match of content.matchAll(imagePattern)) {
    const alt = match[1]!.trim();
    if (alt.length < 12 || /^(?:image|diagram|screenshot|visual|photo)$/i.test(alt)) errors.push(`${display}: image alt text is not meaningful: "${alt}"`);
    const target = localTarget(match[2]!);
    if (target !== undefined) {
      const absolute = resolve(dirname(file), normalize(target));
      if (!absolute.startsWith(`${ROOT}/`)) errors.push(`${display}: image escapes repository: ${target}`);
      else { try { if (!(await lstat(absolute)).isFile()) errors.push(`${display}: image is not a file: ${target}`); } catch { errors.push(`${display}: missing image: ${target}`); } }
    }
  }

  for (const match of content.matchAll(linkPattern)) {
    const target = localTarget(match[2]!);
    if (target === undefined) continue;
    const absolute = resolve(dirname(file), normalize(target));
    if (!absolute.startsWith(`${ROOT}/`) && absolute !== ROOT) errors.push(`${display}: link escapes repository: ${target}`);
    else { try { await lstat(absolute); } catch { errors.push(`${display}: missing link target: ${target}`); } }
  }
}

if (errors.length > 0) {
  console.error(["documentation validation failed:", ...errors.map((error) => `- ${error}`)].join("\n"));
  process.exitCode = 1;
} else console.log("documentation validation passed: local links, image paths, and image alt text");
