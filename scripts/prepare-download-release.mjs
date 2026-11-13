import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { buildDownloadRelease } from "./lib/download-release.mjs";

const { values } = parseArgs({ options: {
  input: { type: "string", default: "release" }, output: { type: "string" }, version: { type: "string" },
  "base-url": { type: "string" }, notes: { type: "string" }, "manual-only": { type: "boolean", default: false },
} });
const metadata = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const version = values.version ?? metadata.version;
const result = await buildDownloadRelease({ input: values.input, output: values.output ?? `dist/download-${version}`,
  version, baseUrl: values["base-url"] ?? process.env.STELLA_DOWNLOAD_BASE_URL,
  notes: values.notes ? await readFile(values.notes, "utf8") : "", manualOnly: values["manual-only"] });
console.log(JSON.stringify(result, null, 2));
