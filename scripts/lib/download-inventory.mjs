import { lstat, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import yaml from "js-yaml";
import { fileDigest } from "./download-release.mjs";

const SITE_FILES = new Set(["index.html", "style.css", "app.js", "downloads.json", "SHA256SUMS.txt", "icon.svg",
  "manrope.woff2", "signature.woff2", "MANROPE-LICENSE.txt", "SIGNATURE-LICENSE.txt"]);

/** Validate the complete bundle again at the upload boundary, not just its original build. */
export async function downloadInventory(directory) {
  const source = resolve(directory);
  if (!(await lstat(source)).isDirectory() || (await lstat(source)).isSymbolicLink()) throw new Error("发布源必须是普通目录");
  const catalog = JSON.parse(await readFile(join(source, "downloads.json"), "utf8"));
  if (!/^\d+\.\d+\.\d+$/u.test(catalog.version) || !Array.isArray(catalog.artifacts) || !catalog.artifacts.length
    || typeof catalog.notes !== "string") throw new Error("不能发布空版本或无效清单");
  const artifacts = new Map();
  let base;
  for (const artifact of catalog.artifacts) {
    if (!artifact || !["win", "mac"].includes(artifact.platform) || !["x64", "arm64"].includes(artifact.arch)
      || !(artifact.platform === "win" ? artifact.format === "exe" : ["dmg", "zip"].includes(artifact.format))) throw new Error("无效的安装包平台");
    const name = `Stella Pi Workbench-${catalog.version}-${artifact.platform}-${artifact.arch}.${artifact.format}`;
    if (artifact.name !== name || artifact.version !== catalog.version || !/^[a-f0-9]{64}$/u.test(artifact.sha256)
      || !Number.isSafeInteger(artifact.size) || artifact.size <= 0) throw new Error("无效的安装包属性");
    const path = `releases/${catalog.version}/${artifact.platform}/${artifact.arch}/${name}`;
    const suffix = `releases/${catalog.version}/${artifact.platform}/${artifact.arch}/${encodeURIComponent(name)}`;
    const url = new URL(artifact.url);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !url.href.endsWith(`/${suffix}`)) throw new Error("安装包 URL 必须是本站 HTTPS 版本路径");
    const candidate = url.href.slice(0, -suffix.length);
    if (base && base !== candidate) throw new Error("安装包不能来自不同下载站");
    base = candidate;
    if (artifacts.has(path)) throw new Error("重复的安装包");
    artifacts.set(path, artifact);
  }
  const files = [];
  const manifests = [];
  async function walk(directory, relative = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink() || !/^[a-zA-Z0-9._ /-]+$/u.test(path) || path.split("/").some((part) => part.startsWith("."))) throw new Error(`不安全的发布路径：${path}`);
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) { await walk(fullPath, path); continue; }
      if (!entry.isFile()) throw new Error(`发布目录包含非普通文件：${path}`);
      const manifest = /^updates\/stable\/(win|mac)\/(x64|arm64)\/(latest(?:-mac)?\.yml)$/u.exec(path);
      if (!SITE_FILES.has(path) && !artifacts.has(path) && !(path.endsWith(".blockmap") && artifacts.has(path.slice(0, -9))) && !manifest) throw new Error(`发布目录包含无关文件：${path}`);
      const sha256 = await fileDigest(fullPath, "sha256");
      const artifact = artifacts.get(path);
      if (artifact && (artifact.sha256 !== sha256 || artifact.size !== (await lstat(fullPath)).size)) throw new Error(`安装包上传前校验失败：${path}`);
      files.push({ path, sha256 });
      if (manifest) manifests.push({ path, platform: manifest[1], arch: manifest[2], name: manifest[3] });
    }
  }
  await walk(source);
  const found = new Set(files.map((file) => file.path));
  for (const path of [...SITE_FILES, ...artifacts.keys()]) if (!found.has(path)) throw new Error(`发布缺少必需文件：${path}`);
  for (const manifest of manifests) {
    const metadata = yaml.load(await readFile(join(source, manifest.path), "utf8"), { schema: yaml.JSON_SCHEMA });
    if (!metadata || metadata.version !== catalog.version || !Array.isArray(metadata.files) || !metadata.files.length
      || manifest.name !== (manifest.platform === "win" ? "latest.yml" : "latest-mac.yml")) throw new Error(`更新清单无效：${manifest.path}`);
    const seen = new Set();
    for (const file of metadata.files) {
      const artifact = [...artifacts.values()].find((item) => item.url === file.url && item.platform === manifest.platform && item.arch === manifest.arch);
      if (!artifact || seen.has(file.url)) throw new Error("更新清单指向其他来源或重复文件");
      seen.add(file.url);
      const path = join(source, "releases", catalog.version, artifact.platform, artifact.arch, artifact.name);
      if (file.size !== artifact.size || file.sha512 !== await fileDigest(path, "sha512")) throw new Error("更新清单校验失败");
    }
    if (metadata.path !== metadata.files[0].url || metadata.sha512 !== metadata.files[0].sha512) throw new Error("旧版更新清单路径不一致");
    if (manifest.platform === "mac" && !metadata.files.some((file) => file.url.endsWith(".zip"))) throw new Error("macOS 更新缺少 ZIP");
  }
  return { version: catalog.version, files: files.sort((a, b) => a.path.localeCompare(b.path)) };
}
