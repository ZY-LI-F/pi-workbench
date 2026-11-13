import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, copyFile, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { updateBaseUrl } from "../../src/shared/update-feed.mjs";

export async function fileDigest(path, algorithm) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest(algorithm === "sha512" ? "base64" : "hex");
}

function artifactIdentity(name, version) {
  const prefix = `Stella Pi Workbench-${version}-`;
  if (!name.startsWith(prefix)) return undefined;
  const match = /^(win|mac)-(x64|arm64)\.(exe|dmg|zip)$/u.exec(name.slice(prefix.length));
  if (!match || (match[1] === "win" ? match[3] !== "exe" : match[3] === "exe")) return undefined;
  return { platform: match[1], arch: match[2], format: match[3] };
}

async function regularFile(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`发布文件必须是普通文件：${path}`);
  return stat;
}

/** Input may be one builder output or unmerged Actions artifacts, one subdirectory per architecture. */
export async function buildDownloadRelease({ input, output, version, baseUrl, notes = "", manualOnly = false }) {
  if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error("发布版本必须是稳定的 major.minor.patch");
  const base = updateBaseUrl(baseUrl);
  if (!manualOnly && !base) throw new Error("更新发布必须配置 STELLA_DOWNLOAD_BASE_URL");
  const root = resolve(input);
  const target = resolve(output);
  const relation = relative(root, target);
  if (!relation || (!relation.startsWith("..") && !isAbsolute(relation))) throw new Error("发布输出不能位于输入目录内");
  const directories = [root];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.isSymbolicLink()) directories.push(join(root, entry.name));
  }
  const artifacts = [];
  const seen = new Set();
  const channels = new Set();
  const copies = [];
  const manifests = [];
  for (const directory of directories) {
    const names = await readdir(directory);
    const localArtifacts = new Map();
    for (const name of names) {
      const identity = artifactIdentity(name, version);
      if (!identity) continue;
      if (seen.has(name)) throw new Error(`发现重复发布产物：${name}`);
      seen.add(name);
      const source = join(directory, name);
      const stat = await regularFile(source);
      if (!stat.size) throw new Error(`不能发布空安装包：${name}`);
      const sha256 = await fileDigest(source, "sha256");
      const sha512 = await fileDigest(source, "sha512");
      const relative = `releases/${version}/${identity.platform}/${identity.arch}/${encodeURIComponent(name)}`;
      const url = base ? new URL(relative, base).href : relative;
      const record = { ...identity, name, version, size: stat.size, sha256, url };
      artifacts.push(record);
      localArtifacts.set(name, { record, sha512, source });
      copies.push([source, join(target, "releases", version, identity.platform, identity.arch, name)]);
      if (names.includes(`${name}.blockmap`)) {
        await regularFile(`${source}.blockmap`);
        copies.push([`${source}.blockmap`, join(target, "releases", version, identity.platform, identity.arch, `${name}.blockmap`)]);
      }
    }
    if (manualOnly) continue;
    for (const name of names.filter((item) => /^latest(?:-mac)?\.yml$/u.test(item))) {
      await regularFile(join(directory, name));
      const metadata = yaml.load(await readFile(join(directory, name), "utf8"), { schema: yaml.JSON_SCHEMA });
      if (!metadata || metadata.version !== version || !Array.isArray(metadata.files) || !metadata.files.length) throw new Error(`更新清单版本或文件列表无效：${name}`);
      let channel;
      const files = [];
      for (const file of metadata.files) {
        if (!file || typeof file.url !== "string" || basename(file.url) !== file.url || /[\\/]/u.test(file.url)) throw new Error(`清单文件不能包含路径或外部 URL：${name}`);
        const artifact = localArtifacts.get(decodeURIComponent(file.url));
        if (!artifact || file.sha512 !== artifact.sha512 || (file.size !== undefined && file.size !== artifact.record.size)) throw new Error(`更新文件缺失或校验不符：${file.url}`);
        const candidate = `${artifact.record.platform}/${artifact.record.arch}`;
        if (channel && channel !== candidate) throw new Error("同一清单混入了不同平台/架构");
        channel = candidate;
        files.push({ url: artifact.record.url, sha512: artifact.sha512, size: artifact.record.size });
      }
      if (!channel || channels.has(channel)) throw new Error(`重复的更新通道：${channel}`);
      if (channel.startsWith("mac/") && !files.some((file) => file.url.endsWith(".zip"))) throw new Error("macOS 更新缺少 ZIP");
      if (name !== (channel.startsWith("mac/") ? "latest-mac.yml" : "latest.yml")) throw new Error("清单名称与平台不匹配");
      channels.add(channel);
      if (metadata.minimumSystemVersion !== undefined && (typeof metadata.minimumSystemVersion !== "string"
        || !/^\d+(?:\.\d+){0,3}$/u.test(metadata.minimumSystemVersion))) throw new Error("无效的最低系统版本");
      // Only emit supported metadata, never forward unvalidated legacy paths/packages.
      manifests.push([join(target, "updates", "stable", channel, name), yaml.dump({
        version, files, path: files[0].url, sha512: files[0].sha512,
        ...(typeof metadata.releaseDate === "string" ? { releaseDate: metadata.releaseDate } : {}),
        ...(metadata.minimumSystemVersion ? { minimumSystemVersion: metadata.minimumSystemVersion } : {}),
        releaseNotes: notes || (typeof metadata.releaseNotes === "string" ? metadata.releaseNotes : ""),
      })]);
    }
  }
  if (!artifacts.length) throw new Error(`没有找到 v${version} 的 Stella 桌面安装包`);
  if (!manualOnly && artifacts.some((item) => !channels.has(`${item.platform}/${item.arch}`))) throw new Error("有安装包缺少对应的更新清单");
  // A fresh directory prevents stale platform manifests from leaking into a later release.
  await mkdir(dirname(target), { recursive: true });
  await mkdir(target, { recursive: false });
  for (const [source, destination] of copies) {
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }
  const template = fileURLToPath(new URL("../../distribution/site/", import.meta.url));
  for (const entry of await readdir(template)) {
    await cp(join(template, entry), join(target, entry), { recursive: true, force: false, errorOnExist: true });
  }
  const rootDirectory = fileURLToPath(new URL("../../", import.meta.url));
  for (const [source, name] of [
    ["node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2", "manrope.woff2"],
    ["node_modules/@fontsource/marck-script/files/marck-script-latin-400-normal.woff2", "signature.woff2"],
    ["node_modules/@fontsource-variable/manrope/LICENSE", "MANROPE-LICENSE.txt"],
    ["node_modules/@fontsource/marck-script/LICENSE", "SIGNATURE-LICENSE.txt"],
    ["build/icon.svg", "icon.svg"],
  ]) await copyFile(join(rootDirectory, source), join(target, name));
  const catalog = { version, notes, artifacts: artifacts.sort((a, b) => a.name.localeCompare(b.name)) };
  await writeFile(join(target, "downloads.json"), `${JSON.stringify(catalog, null, 2)}\n`);
  await writeFile(join(target, "SHA256SUMS.txt"), artifacts.map((item) => `${item.sha256}  releases/${version}/${item.platform}/${item.arch}/${item.name}`).join("\n") + "\n");
  for (const [destination, contents] of manifests) {
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, contents);
  }
  return { output: target, version, artifactCount: artifacts.length, channels: [...channels] };
}
