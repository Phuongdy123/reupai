import fs from "node:fs";
import path from "node:path";

const globalsPath = "d:/reup-ai/web/app/globals.css";
const outPath = "d:/reup-ai/app/web/static/css/web-sync.css";

const globalsCss = fs.readFileSync(globalsPath, "utf8");
const parts = [];
for (const match of globalsCss.matchAll(/@import\s+["']([^"']+)["'];/g)) {
  const filePath = path.resolve(path.dirname(globalsPath), match[1]);
  parts.push(`/* === ${path.basename(filePath)} === */\n${fs.readFileSync(filePath, "utf8")}`);
}
fs.writeFileSync(outPath, parts.join("\n\n"));
console.log(`Bundled ${parts.length} files (${fs.statSync(outPath).size} bytes) -> ${outPath}`);
