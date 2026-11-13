import { describe, expect, it, vi } from "vitest";
import { AppUpdateService } from "../../src/main/app-update-service";
import { AppUpdateInstallGate } from "../../src/main/app-update-install-gate";
import { updateBaseUrl, updateFeedUrl } from "../../src/shared/update-feed.mjs";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

function fixture() {
  const driver = { check: vi.fn(async () => ({ available: true, release: { version: "0.7.4", notes: "changes" } })),
    download: vi.fn(async (_signal: AbortSignal, _progress: (value: unknown) => void) => {}), install: vi.fn(async () => {}) };
  const dependencies = {
    currentVersion: "0.7.3", platform: "win32", arch: "x64", driver,
    feedUrl: "https://170.106.119.72/updates/stable/win/x64/", downloadPageUrl: "https://170.106.119.72/",
    storage: { read: vi.fn(async (): Promise<unknown> => undefined), write: vi.fn(async (_value: unknown) => {}) },
    now: () => "2026-09-20T06:00:00Z", emit: vi.fn(), confirmInstall: vi.fn(async () => true),
    installWhenIdle: vi.fn(async (install: () => Promise<void>) => install()),
  };
  return { driver, dependencies, service: new AppUpdateService(dependencies) };
}

describe("application update service", () => {
  it("checks once on startup, never downloads or installs without an explicit action", async () => {
    const { service, driver } = fixture();
    await Promise.all([service.initialize(), service.initialize()]);
    expect(driver.check).toHaveBeenCalledTimes(1);
    expect(driver.download).not.toHaveBeenCalled();
    expect(driver.install).not.toHaveBeenCalled();
    expect(service.snapshot()).toMatchObject({ phase: "available", downloaded: false, checkedAt: "2026-09-20T06:00:00Z" });
  });

  it("respects a saved opt-out, but still allows a manual check", async () => {
    const { service, driver, dependencies } = fixture();
    dependencies.storage.read.mockResolvedValue({ autoCheck: false });
    await service.initialize();
    expect(driver.check).not.toHaveBeenCalled();
    await service.check();
    expect(driver.check).toHaveBeenCalledTimes(1);
  });

  it("preserves malformed preferences and exposes the error until explicitly saved", async () => {
    const { service, driver, dependencies } = fixture();
    dependencies.storage.read.mockResolvedValue({ autoCheck: "yes" });
    await service.initialize();
    expect(service.snapshot()).toMatchObject({ autoCheck: false, error: expect.stringContaining("无效") });
    expect(dependencies.storage.write).not.toHaveBeenCalled();
    expect(driver.check).not.toHaveBeenCalled();
    await service.setAutoCheck(true);
    expect(service.snapshot()).toMatchObject({ autoCheck: true, error: undefined });
    expect(dependencies.storage.write).toHaveBeenCalledWith({ autoCheck: true });
  });

  it("a startup read cannot overwrite a newer user choice or start an unwanted check", async () => {
    const { service, driver, dependencies } = fixture();
    const reading = deferred<unknown>();
    dependencies.storage.read.mockReturnValue(reading.promise);
    const startup = service.initialize();
    const choice = service.setAutoCheck(false);
    reading.resolve({ autoCheck: true });
    await Promise.all([startup, choice]);
    expect(service.snapshot().autoCheck).toBe(false);
    expect(driver.check).not.toHaveBeenCalled();
  });

  it("does not claim a preference was saved when disk I/O fails", async () => {
    const { service, dependencies } = fixture();
    dependencies.storage.write.mockRejectedValue(new Error("disk full"));
    await expect(service.setAutoCheck(false)).rejects.toThrow("disk full");
    expect(service.snapshot().autoCheck).toBe(true);
    await expect(service.setAutoCheck("false")).rejects.toThrow("布尔值");
  });

  it("deduplicates concurrent checks and keeps snapshots immutable and ordered", async () => {
    const { service, driver, dependencies } = fixture();
    const checking = deferred<Awaited<ReturnType<typeof driver.check>>>();
    driver.check.mockReturnValue(checking.promise);
    const first = service.check();
    const second = service.check();
    expect(first).toBe(second);
    await Promise.resolve();
    expect(service.snapshot().phase).toBe("checking");
    const before = service.snapshot();
    checking.resolve({ available: true, release: { version: "0.7.4", notes: "" } });
    await first;
    expect(before.phase).toBe("checking");
    expect(Object.isFrozen(before)).toBe(true);
    expect(service.snapshot().revision).toBeGreaterThan(before.revision);
    expect(dependencies.emit).toHaveBeenLastCalledWith(service.snapshot());
  });

  it("clears a stale offer on a failed re-check, exposes the error, and permits retry", async () => {
    const { service, driver } = fixture();
    await service.check();
    driver.check.mockRejectedValueOnce(new Error("TLS certificate expired"));
    await service.check();
    expect(service.snapshot()).toMatchObject({ phase: "error", error: "TLS certificate expired", release: undefined });
    expect(() => service.download()).toThrow("先检查");
    await service.check();
    expect(service.snapshot()).toMatchObject({ phase: "available", error: undefined });
  });

  it("reports up-to-date without offering the current package for installation", async () => {
    const { service, driver } = fixture();
    driver.check.mockResolvedValue({ available: false, release: { version: "0.7.3", notes: "" } });
    await service.check();
    expect(service.snapshot()).toMatchObject({ phase: "up-to-date", release: undefined, downloaded: false });
    expect(() => service.install()).toThrow("未完整下载");
  });

  it("exposes download progress, cancellation returns to the offer and never installs", async () => {
    const { service, driver } = fixture();
    driver.download.mockImplementation(async (signal, progress) => {
      progress({ percent: 35, transferred: 35, total: 100, bytesPerSecond: 10 });
      await new Promise<void>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
    });
    await service.check();
    const downloading = service.download();
    await Promise.resolve();
    expect(service.snapshot()).toMatchObject({ phase: "downloading", progress: { percent: 35 } });
    expect(() => service.download()).toThrow("正在进行");
    expect(() => service.install()).toThrow("正在进行");
    await service.cancelDownload();
    await downloading;
    expect(service.snapshot()).toMatchObject({ phase: "available", downloaded: false, progress: undefined, error: undefined });
    expect(driver.install).not.toHaveBeenCalled();
  });

  it("does not install a failed hash verification, and can retry the same offer", async () => {
    const { service, driver } = fixture();
    driver.download.mockRejectedValueOnce(new Error("sha512 checksum mismatch"));
    await service.check();
    await service.download();
    expect(service.snapshot()).toMatchObject({ phase: "error", downloaded: false, release: { version: "0.7.4" } });
    expect(() => service.install()).toThrow("未完整下载");
    await service.download();
    expect(service.snapshot()).toMatchObject({ phase: "downloaded", downloaded: true, error: undefined });
    await service.check();
    expect(driver.check).toHaveBeenCalledTimes(1);
  });

  it("cancelling native confirmation leaves the verified update available", async () => {
    const { service, driver, dependencies } = fixture();
    dependencies.confirmInstall.mockResolvedValue(false);
    await service.check(); await service.download(); await service.install();
    expect(service.snapshot().phase).toBe("downloaded");
    expect(dependencies.installWhenIdle).not.toHaveBeenCalled();
    expect(driver.install).not.toHaveBeenCalled();
  });

  it("rechecks idle AFTER confirmation, preserves download on busy/error, then retries", async () => {
    const { service, driver, dependencies } = fixture();
    const confirming = deferred<boolean>();
    dependencies.confirmInstall.mockReturnValueOnce(confirming.promise);
    await service.check(); await service.download();
    const installing = service.install();
    await Promise.resolve();
    expect(dependencies.installWhenIdle).not.toHaveBeenCalled();
    dependencies.installWhenIdle.mockRejectedValueOnce(new Error("Pi is running"));
    confirming.resolve(true); await installing;
    expect(driver.install).not.toHaveBeenCalled();
    expect(service.snapshot()).toMatchObject({ phase: "error", downloaded: true, error: "Pi is running" });
    await service.install();
    expect(driver.install).toHaveBeenCalledTimes(1);
  });

  it("unconfigured packages expose an explicit reason and never silently use GitHub", async () => {
    const { dependencies } = fixture();
    const service = new AppUpdateService({ ...dependencies, driver: undefined, feedUrl: undefined, unavailableReason: "unconfigured" });
    await service.initialize();
    expect(service.snapshot()).toMatchObject({ phase: "unavailable", unavailableReason: "unconfigured" });
    await service.check();
    expect(service.snapshot().error).toBe("unconfigured");
    expect(dependencies.driver.check).not.toHaveBeenCalled();
  });
});

describe("installer admission barrier", () => {
  it("rejects install during in-flight operations and blocks new operations while locked", async () => {
    const gate = new AppUpdateInstallGate();
    const waiting = deferred();
    const operation = gate.run(() => waiting.promise);
    expect(() => gate.acquire()).toThrow("仍有应用操作");
    waiting.resolve(); await operation;
    const release = gate.acquire();
    const action = vi.fn();
    await expect(gate.run(action)).rejects.toThrow("正在准备安装");
    expect(action).not.toHaveBeenCalled();
    release(); await gate.run(action);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("a failed admitted operation does not leak the busy count", async () => {
    const gate = new AppUpdateInstallGate();
    await expect(gate.run(() => { throw new Error("bad input"); })).rejects.toThrow("bad input");
    expect(() => gate.acquire()).not.toThrow();
  });
});

describe("trusted architecture-specific update source", () => {
  it("normalizes fixed IPs and base paths without losing the architecture", () => {
    expect(updateBaseUrl("https://170.106.119.72")).toBe("https://170.106.119.72/");
    expect(updateFeedUrl("https://example.com/stella", "darwin", "arm64")).toBe("https://example.com/stella/updates/stable/mac/arm64/");
    expect(updateFeedUrl("https://example.com", "win32", "x64")).toBe("https://example.com/updates/stable/win/x64/");
    expect(updateBaseUrl(undefined)).toBeUndefined();
  });
  it.each(["http://example.com", "https://user:pass@example.com", "https://example.com?token=x", "https://example.com/#test", 42, null])("rejects unsafe source %s", (source) => {
    expect(() => updateBaseUrl(source)).toThrow();
  });
  it("rejects unsupported platforms and an empty source", () => {
    expect(() => updateFeedUrl("https://example.com", "linux", "x64")).toThrow("不支持");
    expect(() => updateFeedUrl("https://example.com", "win32", "ia32")).toThrow("不支持");
    expect(() => updateFeedUrl("", "win32", "x64")).toThrow("不能为空");
  });
});
