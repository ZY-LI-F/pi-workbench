export type AppUpdatePhase = "unavailable" | "idle" | "checking" | "up-to-date" | "available" | "downloading" | "downloaded" | "installing" | "error";

export interface AppUpdateRelease {
  readonly version: string;
  readonly notes: string;
  readonly date?: string;
}

export interface AppUpdateProgress {
  readonly percent: number;
  readonly transferred: number;
  readonly total: number;
  readonly bytesPerSecond: number;
}

export interface AppUpdateSnapshot {
  readonly revision: number;
  readonly currentVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly phase: AppUpdatePhase;
  readonly autoCheck: boolean;
  readonly feedUrl?: string;
  readonly downloadPageUrl?: string;
  readonly unavailableReason?: string;
  readonly checkedAt?: string;
  readonly release?: AppUpdateRelease;
  readonly progress?: AppUpdateProgress;
  readonly downloaded: boolean;
  readonly error?: string;
}

export { updateBaseUrl, updateFeedUrl } from "./update-feed.mjs";
