import { Download, ExternalLink, RefreshCw, RotateCw, X } from "lucide-react";
import type { AppUpdateSnapshot } from "@shared/app-update";

export interface AppUpdateSettingProps {
  readonly snapshot?: AppUpdateSnapshot;
  readonly error?: string;
  readonly busy: boolean;
  readonly onCheck: () => void;
  readonly onDownload: () => void;
  readonly onCancel: () => void;
  readonly onInstall: () => void;
  readonly onAutoCheck: (enabled: boolean) => void;
  readonly onOpenLink: (url: string) => void;
}

const PHASES = {
  unavailable: "尚未启用", idle: "尚未检查", checking: "正在检查…", "up-to-date": "已是最新版本",
  available: "有新版本", downloading: "正在下载…", downloaded: "下载已校验，等待安装", installing: "正在确认 / 准备安装…", error: "更新未完成",
} as const;
function size(bytes: number): string { return `${(bytes / 1_048_576).toFixed(1)} MB`; }

export function AppUpdateSetting(props: AppUpdateSettingProps) {
  const { snapshot, busy } = props;
  const working = busy || (!!snapshot && ["checking", "downloading", "installing"].includes(snapshot.phase));
  const available = !!snapshot && !snapshot.unavailableReason;
  const error = props.error ?? snapshot?.error;
  return <section className="settings-section app-update-setting" aria-label="应用更新">
    <div className="settings-section__heading"><span>应用更新</span><small>Stella Pi Workbench</small></div>
    <div className="app-update-setting__summary"><strong>{snapshot ? `v${snapshot.currentVersion}` : "正在读取…"}</strong><span role="status">{snapshot ? PHASES[snapshot.phase] : "正在读取更新状态…"}</span></div>
    {snapshot && <small>{snapshot.platform === "win32" ? "Windows" : snapshot.platform === "darwin" ? "macOS" : snapshot.platform} · {snapshot.arch}{snapshot.checkedAt ? ` · 上次检查 ${new Date(snapshot.checkedAt).toLocaleString("zh-CN")}` : ""}</small>}
    <p>{snapshot?.unavailableReason ?? "仅更新 GUI 及随包内置 Pi；本机 Pi 命令行仍由下方「Pi 版本管理」单独管理。"}</p>
    {snapshot?.feedUrl && <small className="app-update-setting__url">更新源：{snapshot.feedUrl}</small>}
    <div className="setting-row"><span><strong>启动时检查应用更新</strong><small>只检查，不自动下载；关闭应用也不会自动安装。</small></span><button type="button" className={`toggle ${snapshot?.autoCheck ? "is-on" : ""}`} role="switch" aria-label="启动时检查应用更新" aria-checked={snapshot?.autoCheck ?? false} disabled={!available || working} onClick={() => props.onAutoCheck(!snapshot?.autoCheck)}><span /></button></div>
    {snapshot?.release && <div className="app-update-setting__release"><strong>新版本 v{snapshot.release.version}</strong><pre>{snapshot.release.notes}</pre></div>}
    {snapshot?.phase === "downloading" && <div className="app-update-setting__progress"><progress aria-label="更新下载进度" max={100} value={snapshot.progress?.percent} /><span>{snapshot.progress ? `${Math.floor(snapshot.progress.percent)}% · ${size(snapshot.progress.transferred)} / ${size(snapshot.progress.total)} · ${size(snapshot.progress.bytesPerSecond)}/s` : "正在连接更新服务器…"}</span></div>}
    <div className="app-update-setting__actions">
      <button type="button" className="button-secondary" disabled={!available || working || snapshot?.downloaded} onClick={props.onCheck}><RefreshCw size={14} />检查应用更新</button>
      {snapshot?.release && !snapshot.downloaded && snapshot.phase !== "downloading" && <button type="button" className="button-primary" disabled={working} onClick={props.onDownload}><Download size={14} />下载更新</button>}
      {snapshot?.phase === "downloading" && <button type="button" className="button-secondary" onClick={props.onCancel}><X size={14} />取消下载</button>}
      {snapshot?.downloaded && <button type="button" className="button-primary" disabled={working} onClick={props.onInstall}><RotateCw size={14} />安装并重启</button>}
      {snapshot?.downloadPageUrl && <button type="button" className="button-secondary" onClick={() => props.onOpenLink(snapshot.downloadPageUrl!)}><ExternalLink size={14} />打开下载页</button>}
    </div>
    <small>安装前会再次确认并检查任务。任务运行期间不会强制退出，会话与配置保留在本机。</small>
    {error && <p className="app-update-setting__error" role="alert">{error}</p>}
  </section>;
}

export function AppUpdateNotice({ snapshot, onSettings, onDismiss }: { readonly snapshot: AppUpdateSnapshot; readonly onSettings: () => void; readonly onDismiss: () => void }) {
  return <aside className="pi-version-notice" role="status" aria-label="应用有新版本"><strong>Stella v{snapshot.release?.version} {snapshot.downloaded ? "已下载" : "可更新"}</strong><p>{snapshot.downloaded ? "更新已校验；准备好后可在设置中确认安装。" : "可以查看更新说明并选择下载，当前任务不受影响。"}</p><div><button type="button" className="button-primary" onClick={onSettings}>查看应用更新</button><button type="button" className="button-secondary" onClick={onDismiss}>稍后再说</button></div></aside>;
}
