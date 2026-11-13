/** Shared by the desktop main process and release tooling. */
export function updateBaseUrl(value) {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") throw new Error("应用更新地址必须是 HTTPS URL");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("应用更新地址必须使用 HTTPS，且不能包含账号、查询参数或片段");
  }
  return `${url.href.replace(/\/+$/u, "")}/`;
}

export function updateFeedUrl(base, platform, arch) {
  if (!["win32", "darwin"].includes(platform) || !["x64", "arm64"].includes(arch)) throw new Error("此平台或架构尚不支持应用内更新");
  const normalized = updateBaseUrl(base);
  if (!normalized) throw new Error("应用更新地址不能为空");
  return new URL(`updates/stable/${platform === "win32" ? "win" : "mac"}/${arch}/`, normalized).href;
}
