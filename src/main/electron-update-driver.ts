import { app } from "electron";
import electronUpdater from "electron-updater";
import type { AppUpdater, UpdateInfo } from "electron-updater";
import type { AppUpdateDriver } from "./app-update-service";
import type { AppUpdateRelease } from "../shared/app-update";

function release(info: UpdateInfo): AppUpdateRelease {
  return { version: info.version, date: info.releaseDate,
    notes: typeof info.releaseNotes === "string" ? info.releaseNotes
      : info.releaseNotes?.map((entry) => `${entry.version}\n${entry.note ?? ""}`).join("\n\n") ?? "此版本未提供更新说明。" };
}

export function createElectronUpdateDriver(feedUrl: string): AppUpdateDriver {
  const { NsisUpdater, MacUpdater, CancellationToken } = electronUpdater;
  const options = { provider: "generic" as const, url: feedUrl, useMultipleRangeRequest: false };
  const updater: AppUpdater = process.platform === "win32" ? new NsisUpdater(options) : new MacUpdater(options);
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.logger = console;
  // EventEmitter errors must have a listener; operation promises still expose these failures to the UI.
  updater.on("error", (error: Error) => console.error("Application updater:", error));
  return {
    async check() {
      const result = await updater.checkForUpdates();
      if (!result) throw new Error("更新检查未执行；请使用正式安装的应用");
      return { available: result.isUpdateAvailable, release: release(result.updateInfo) };
    },
    async download(signal, progress) {
      const token = new CancellationToken();
      const abort = () => token.cancel();
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      updater.on("download-progress", progress);
      try { await updater.downloadUpdate(token); }
      finally { signal.removeEventListener("abort", abort); updater.removeListener("download-progress", progress); }
    },
    install() {
      return new Promise<void>((resolve, reject) => {
        const clean = () => { updater.removeListener("error", failed); app.removeListener("before-quit", quitting); };
        const failed = (error: Error) => { clean(); reject(error); };
        const quitting = () => { clean(); resolve(); };
        updater.once("error", failed);
        app.once("before-quit", quitting);
        try { updater.quitAndInstall(false, true); }
        catch (cause) { clean(); reject(cause); }
      });
    },
  };
}
