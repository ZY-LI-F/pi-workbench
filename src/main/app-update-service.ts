import type { AppUpdateProgress, AppUpdateRelease, AppUpdateSnapshot } from "../shared/app-update";
import type { JsonFileStorage } from "./atomic-json-file";

export interface AppUpdateDriver {
  check(): Promise<{ readonly available: boolean; readonly release: AppUpdateRelease }>;
  download(signal: AbortSignal, progress: (value: AppUpdateProgress) => void): Promise<void>;
  install(): Promise<void>;
}

interface AppUpdateDependencies {
  readonly currentVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly feedUrl?: string;
  readonly downloadPageUrl?: string;
  readonly unavailableReason?: string;
  readonly driver?: AppUpdateDriver;
  readonly storage: JsonFileStorage;
  readonly now: () => string;
  readonly emit: (snapshot: AppUpdateSnapshot) => void;
  readonly confirmInstall: (version: string) => Promise<boolean>;
  readonly installWhenIdle: (install: () => Promise<void>) => Promise<void>;
}

/** One updater per main process. No automatic download, install, downgrade or alternate feed. */
export class AppUpdateService {
  readonly #dependencies: AppUpdateDependencies;
  #snapshot: AppUpdateSnapshot;
  #operation?: Promise<AppUpdateSnapshot>;
  #download?: AbortController;
  #savingPreference = false;
  #preferences?: Promise<void>;
  #initialization?: Promise<void>;
  #preferenceRevision = 0;
  #preferenceError?: string;

  constructor(dependencies: AppUpdateDependencies) {
    this.#dependencies = dependencies;
    this.#snapshot = Object.freeze({ revision: 0, currentVersion: dependencies.currentVersion,
      platform: dependencies.platform, arch: dependencies.arch, autoCheck: true, downloaded: false,
      phase: dependencies.driver ? "idle" : "unavailable", feedUrl: dependencies.feedUrl,
      downloadPageUrl: dependencies.downloadPageUrl, unavailableReason: dependencies.unavailableReason });
  }

  snapshot(): AppUpdateSnapshot { return this.#snapshot; }

  initialize(): Promise<void> {
    return this.#initialization ??= this.#initialize();
  }

  async #initialize(): Promise<void> {
    await this.#loadPreferences();
    // A choice made while startup is loading takes precedence over the stored default.
    if (!this.#preferenceRevision && this.#snapshot.autoCheck && this.#dependencies.driver) await this.check();
  }

  #loadPreferences(): Promise<void> {
    return this.#preferences ??= this.#readPreferences();
  }

  async #readPreferences(): Promise<void> {
    try {
      const stored = await this.#dependencies.storage.read();
      if (stored !== undefined) {
        if (!stored || typeof stored !== "object" || !("autoCheck" in stored) || typeof stored.autoCheck !== "boolean") {
          throw new Error("应用更新偏好文件无效，已保留原文件；请在设置中明确重新保存自动检查选项");
        }
        this.#set({ autoCheck: stored.autoCheck });
      }
    } catch (cause) {
      this.#preferenceError = this.#message(cause);
      this.#set({ autoCheck: false, error: this.#preferenceError });
    }
  }

  async setAutoCheck(value: unknown): Promise<AppUpdateSnapshot> {
    if (typeof value !== "boolean") throw new Error("自动检查选项必须是布尔值");
    if (this.#savingPreference) throw new Error("正在保存更新偏好，请稍后重试");
    this.#savingPreference = true;
    this.#preferenceRevision += 1;
    try {
      await this.#loadPreferences();
      await this.#dependencies.storage.write({ autoCheck: value });
      this.#set({ autoCheck: value, error: this.#snapshot.error === this.#preferenceError ? undefined : this.#snapshot.error });
      this.#preferenceError = undefined;
      return this.#snapshot;
    } finally { this.#savingPreference = false; }
  }

  check(): Promise<AppUpdateSnapshot> {
    if (this.#operation) return this.#operation;
    if (this.#snapshot.downloaded) return Promise.resolve(this.#snapshot);
    return this.#run(async () => {
      const driver = this.#requireDriver();
      this.#set({ phase: "checking", error: undefined, release: undefined, progress: undefined });
      const result = await driver.check();
      this.#set({ phase: result.available ? "available" : "up-to-date", checkedAt: this.#dependencies.now(),
        release: result.available ? result.release : undefined, downloaded: false });
    });
  }

  download(): Promise<AppUpdateSnapshot> {
    if (this.#operation) throw new Error("更新操作正在进行，请等待当前操作完成");
    if (!this.#snapshot.release || this.#snapshot.downloaded) throw new Error("请先检查更新并选择可下载的版本");
    return this.#run(async () => {
      const driver = this.#requireDriver();
      const controller = new AbortController();
      this.#download = controller;
      this.#set({ phase: "downloading", error: undefined, progress: undefined });
      try {
        await driver.download(controller.signal, (progress) => {
          if (this.#download === controller && !controller.signal.aborted) this.#set({ progress });
        });
        if (controller.signal.aborted) this.#set({ phase: "available", progress: undefined });
        else this.#set({ phase: "downloaded", downloaded: true, progress: undefined });
      } catch (cause) {
        if (!controller.signal.aborted) throw cause;
        this.#set({ phase: "available", progress: undefined });
      } finally { this.#download = undefined; }
    });
  }

  async cancelDownload(): Promise<AppUpdateSnapshot> {
    this.#download?.abort();
    return this.#operation ?? this.#snapshot;
  }

  install(): Promise<AppUpdateSnapshot> {
    if (this.#operation) throw new Error("更新操作正在进行，请等待当前操作完成");
    if (!this.#snapshot.downloaded || !this.#snapshot.release) throw new Error("更新尚未完整下载并校验");
    const version = this.#snapshot.release.version;
    return this.#run(async () => {
      const driver = this.#requireDriver();
      this.#set({ phase: "installing", error: undefined });
      if (!await this.#dependencies.confirmInstall(version)) { this.#set({ phase: "downloaded" }); return; }
      // Check after confirmation: a scheduled or remote task may have started while the dialog was open.
      await this.#dependencies.installWhenIdle(() => driver.install());
    });
  }

  #run(operation: () => Promise<void>): Promise<AppUpdateSnapshot> {
    const promise = Promise.resolve().then(operation).catch((cause: unknown) => {
      this.#set({ phase: "error", progress: undefined, error: this.#message(cause) });
    }).then(() => this.#snapshot).finally(() => { if (this.#operation === promise) this.#operation = undefined; });
    this.#operation = promise;
    return promise;
  }

  #requireDriver(): AppUpdateDriver {
    if (!this.#dependencies.driver) throw new Error(this.#snapshot.unavailableReason ?? "此安装包未配置应用更新");
    return this.#dependencies.driver;
  }

  #set(patch: Partial<AppUpdateSnapshot>): void {
    this.#snapshot = Object.freeze({ ...this.#snapshot, ...patch, revision: this.#snapshot.revision + 1 });
    this.#dependencies.emit(this.#snapshot);
  }

  #message(cause: unknown): string { return cause instanceof Error ? cause.message : String(cause); }
}
