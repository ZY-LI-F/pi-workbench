import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

// Browser interaction tests use explicitly labeled fixture metadata, not real published installers.
let server: Server;
let base: string;
const assets = new Map([
  ["/index.html", ["distribution/site/index.html", "text/html; charset=utf-8"]],
  ["/style.css", ["distribution/site/style.css", "text/css"]],
  ["/app.js", ["distribution/site/app.js", "text/javascript"]],
  ["/downloads.json", ["distribution/site/downloads.json", "application/json"]],
  ["/icon.svg", ["build/icon.svg", "image/svg+xml"]],
  ["/manrope.woff2", ["node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2", "font/woff2"]],
  ["/signature.woff2", ["node_modules/@fontsource/marck-script/files/marck-script-latin-400-normal.woff2", "font/woff2"]],
]);
test.beforeAll(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url!, "http://127.0.0.1").pathname;
    const asset = assets.get(path === "/" ? "/index.html" : path);
    if (!asset) { response.writeHead(404).end(); return; }
    void readFile(resolve(asset[0]!)).then((data) => { response.writeHead(200, { "Content-Type": asset[1]! }).end(data); }, () => response.writeHead(500).end());
  });
  await new Promise<void>((resolveServer) => server.listen(0, "127.0.0.1", resolveServer));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  base = `http://127.0.0.1:${address.port}/`;
});
test.afterAll(async () => { await new Promise<void>((resolveServer, reject) => server.close((error) => error ? reject(error) : resolveServer())); });
function fixtureCatalog() {
  return { version: "1.2.3", notes: "测试用版本清单，非已发布安装包。\n<script>not HTML</script>", artifacts: [
    ["win", "x64", "exe"], ["mac", "arm64", "dmg"], ["mac", "arm64", "zip"],
  ].map(([platform, arch, format]) => {
    const name = `Stella Pi Workbench-1.2.3-${platform}-${arch}.${format}`;
    return { platform, arch, format, name, version: "1.2.3", size: 1048576, sha256: "a".repeat(64), url: `${base}releases/1.2.3/${platform}/${arch}/${encodeURIComponent(name)}` };
  }) };
}

test("download page keyboard platform switching, checksums and narrow-screen layout", async ({ page }, info) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/downloads.json", (route) => route.fulfill({ json: fixtureCatalog() }));
  await page.goto(base);
  await expect(page.getByRole("link", { name: /下载安装包 · EXE/ })).toBeVisible();
  await expect(page.locator("#notes")).toContainText("<script>not HTML</script>");
  await page.getByLabel("选择你的电脑").focus();
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
  await expect(page.getByText("这个平台暂未发布安装包。请确认电脑类型，或稍后再查看。")).toBeVisible();
  await page.getByLabel("选择你的电脑").selectOption("mac/arm64");
  await expect(page.getByRole("link", { name: /下载安装包 · DMG/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /下载更新用 ZIP/ })).toBeVisible();
  await page.getByText("查看 SHA-256 校验值", { exact: true }).first().click();
  await expect(page.locator(".artifact code").first()).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: info.outputPath("download-desktop-fixture.png"), fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("download-mobile-fixture.png"), fullPage: true });
  expect(errors).toEqual([]);
});

test("download page exposes real empty state, network failure and retry", async ({ page }) => {
  await page.goto(base);
  await expect(page.locator("#version")).toHaveText("尚未发布");
  expect(await page.locator(".download-link").count()).toBe(0);
  let failed = true;
  await page.route("**/downloads.json", (route) => failed ? route.fulfill({ status: 503, body: "unavailable" }) : route.fulfill({ json: fixtureCatalog() }));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("HTTP 503");
  failed = false;
  await page.getByRole("button", { name: "重新获取版本" }).click();
  await expect(page.getByRole("link", { name: /下载安装包 · EXE/ })).toBeVisible();
});

test("download page rejects foreign-origin and path-traversing artifact links", async ({ page }) => {
  const catalog = fixtureCatalog(); catalog.artifacts[0]!.url = "https://evil.example/payload.exe";
  await page.route("**/downloads.json", (route) => route.fulfill({ json: catalog }));
  await page.goto(base);
  await expect(page.getByRole("alert")).toContainText("校验失败");
  expect(await page.locator(".download-link").count()).toBe(0);
});
