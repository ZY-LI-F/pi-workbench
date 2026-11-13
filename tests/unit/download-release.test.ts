// @vitest-environment node
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import yaml from "js-yaml";
import { buildDownloadRelease, fileDigest } from "../../scripts/lib/download-release.mjs";
import { matchesHostKey } from "../../scripts/lib/verified-ssh.mjs";
import { downloadInventory } from "../../scripts/lib/download-inventory.mjs";

const temporary: string[] = [];
afterEach(async () => { for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "stella-publish-test-")); temporary.push(root);
  const input = join(root, "input"); await mkdir(input);
  return { input, output: join(root, "nested", "output"), version: "1.2.3", baseUrl: "https://170.106.119.72/", notes: "Test release, not a real installer." };
}
async function artifact(directory: string, platform = "win", arch = "x64", format = "exe", minimumSystemVersion?: string) {
  await mkdir(directory, { recursive: true });
  const name = `Stella Pi Workbench-1.2.3-${platform}-${arch}.${format}`;
  const data = Buffer.from(`test artifact only: ${name}`);
  await writeFile(join(directory, name), data);
  const info = { version: "1.2.3", files: [{ url: name, sha512: createHash("sha512").update(data).digest("base64"), size: data.length }], minimumSystemVersion };
  await writeFile(join(directory, platform === "mac" ? "latest-mac.yml" : "latest.yml"), yaml.dump(info));
  return { name, data, info };
}

describe("self-hosted download release preparation", () => {
  it("builds a real static site, hashes artifacts, preserves OS requirements and isolates platform/architecture feeds", async () => {
    const options = await fixture();
    const win = await artifact(join(options.input, "windows"));
    await artifact(join(options.input, "arm"), "mac", "arm64", "zip", "22.0.0");
    await artifact(join(options.input, "intel"), "mac", "x64", "zip");
    const result = await buildDownloadRelease(options);
    expect(result.channels.sort()).toEqual(["mac/arm64", "mac/x64", "win/x64"]);
    const manifest = yaml.load(await readFile(join(options.output, "updates/stable/mac/arm64/latest-mac.yml"), "utf8")) as any;
    expect(manifest.minimumSystemVersion).toBe("22.0.0");
    expect(manifest.files[0].url).toMatch(/^https:\/\/170\.106\.119\.72\/releases\/1\.2\.3\/mac\/arm64\//);
    const catalog = JSON.parse(await readFile(join(options.output, "downloads.json"), "utf8"));
    expect(catalog.artifacts).toHaveLength(3);
    const record = catalog.artifacts.find((item: any) => item.platform === "win");
    expect(record.sha256).toBe(createHash("sha256").update(win.data).digest("hex"));
    expect(await fileDigest(join(options.output, "releases/1.2.3/win/x64", win.name), "sha256")).toBe(record.sha256);
    expect((await stat(join(options.output, "manrope.woff2"))).size).toBeGreaterThan(0);
    expect(await readFile(join(options.output, "index.html"), "utf8")).toContain("Stella");
    await expect(buildDownloadRelease(options)).rejects.toThrow("EEXIST");
  });

  it("rejects corrupted metadata before creating any publishable output", async () => {
    const options = await fixture();
    const { name } = await artifact(options.input);
    await writeFile(join(options.input, name), "corrupted");
    await expect(buildDownloadRelease(options)).rejects.toThrow("校验不符");
    await expect(stat(options.output)).rejects.toThrow("ENOENT");
  });

  it("rejects missing manifests, wrong versions and missing macOS ZIP files", async () => {
    const options = await fixture();
    await artifact(options.input, "mac", "arm64", "dmg");
    await expect(buildDownloadRelease(options)).rejects.toThrow("缺少 ZIP");
    await writeFile(join(options.input, "latest-mac.yml"), "version: 0.0.1\nfiles: []\n");
    await expect(buildDownloadRelease(options)).rejects.toThrow("清单版本");
    await rm(join(options.input, "latest-mac.yml"));
    await expect(buildDownloadRelease(options)).rejects.toThrow("缺少对应的更新清单");
  });

  it("rejects duplicate builds instead of silently replacing an architecture", async () => {
    const options = await fixture();
    await artifact(join(options.input, "first")); await artifact(join(options.input, "second"));
    await expect(buildDownloadRelease(options)).rejects.toThrow("重复发布产物");
  });

  it.each(["../payload.exe", "https://evil.example/payload.exe", "..%2Fpayload.exe", "C:\\payload.exe"])("refuses redirected/path-based manifest entry %s", async (url) => {
    const options = await fixture();
    const { info } = await artifact(options.input);
    await writeFile(join(options.input, "latest.yml"), yaml.dump({ ...info, files: [{ ...info.files[0], url }] }));
    await expect(buildDownloadRelease(options)).rejects.toThrow();
    await expect(stat(options.output)).rejects.toThrow("ENOENT");
  });

  it("requires HTTPS for updates and only permits an explicit manual-only artifact without feeds", async () => {
    const options = await fixture(); await artifact(options.input);
    await expect(buildDownloadRelease({ ...options, baseUrl: undefined })).rejects.toThrow("STELLA_DOWNLOAD_BASE_URL");
    await expect(buildDownloadRelease({ ...options, baseUrl: "http://example.com" })).rejects.toThrow("HTTPS");
    const result = await buildDownloadRelease({ ...options, baseUrl: undefined, manualOnly: true });
    expect(result.channels).toEqual([]);
    await expect(stat(join(options.output, "updates"))).rejects.toThrow("ENOENT");
  });

  it("rejects an output inside its input and empty installers", async () => {
    const options = await fixture();
    await expect(buildDownloadRelease({ ...options, output: join(options.input, "output") })).rejects.toThrow("输入目录内");
    const { name } = await artifact(options.input);
    await writeFile(join(options.input, name), "");
    await expect(buildDownloadRelease(options)).rejects.toThrow("空安装包");
  });

  it("revalidates every byte and rejects unrelated files before SSH upload", async () => {
    const options = await fixture(); const { name } = await artifact(options.input);
    await buildDownloadRelease(options);
    const inventory = await downloadInventory(options.output);
    expect(inventory.version).toBe("1.2.3");
    expect(inventory.files.length).toBeGreaterThan(10);
    await writeFile(join(options.output, "private-key"), "must not upload");
    await expect(downloadInventory(options.output)).rejects.toThrow("无关文件");
    await rm(join(options.output, "private-key"));
    await writeFile(join(options.output, "releases/1.2.3/win/x64", name), "modified");
    await expect(downloadInventory(options.output)).rejects.toThrow("上传前校验失败");
  });

  it("rejects a tampered manifest pointing at another download origin", async () => {
    const options = await fixture(); await artifact(options.input); await buildDownloadRelease(options);
    const path = join(options.output, "updates/stable/win/x64/latest.yml");
    const manifest = yaml.load(await readFile(path, "utf8")) as any;
    manifest.files[0].url = "https://evil.example/payload.exe";
    await writeFile(path, yaml.dump(manifest));
    await expect(downloadInventory(options.output)).rejects.toThrow("其他来源");
  });
});

describe("deployment SSH identity", () => {
  it("only accepts the pinned host key and rejects malformed fingerprints", () => {
    const key = Buffer.from("test host key");
    const fingerprint = `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
    expect(matchesHostKey(key, fingerprint)).toBe(true);
    expect(matchesHostKey(Buffer.from("unexpected host"), fingerprint)).toBe(false);
    expect(() => matchesHostKey(key, "")).toThrow("核实");
  });
});
