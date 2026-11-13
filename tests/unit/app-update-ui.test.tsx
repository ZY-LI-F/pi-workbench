import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppUpdateSetting } from "@renderer/components/AppUpdateSetting";
import { useAppUpdate } from "@renderer/hooks/use-app-update";
import type { AppUpdateSnapshot } from "@shared/app-update";
import type { StellaEventEnvelope } from "@shared/contracts";

afterEach(cleanup);
const snapshot: AppUpdateSnapshot = { revision: 1, currentVersion: "0.7.3", platform: "win32", arch: "x64", phase: "available", autoCheck: true, downloaded: false,
  feedUrl: "https://170.106.119.72/updates/stable/win/x64/", downloadPageUrl: "https://170.106.119.72/", release: { version: "0.7.4", notes: "<script>not HTML</script>" } };
function actions() { return { busy: false, onCheck: vi.fn(), onDownload: vi.fn(), onInstall: vi.fn(), onCancel: vi.fn(), onAutoCheck: vi.fn(), onOpenLink: vi.fn() }; }

describe("application update settings", () => {
  it("shows the current version and source, renders release notes as text and only downloads on click", () => {
    const props = actions(); const { container } = render(<AppUpdateSetting {...props} snapshot={snapshot} />);
    expect(screen.getByText("v0.7.3")).toBeTruthy();
    expect(screen.getByText(snapshot.release!.notes)).toBeTruthy();
    expect(container.querySelector("script")).toBeNull();
    expect(screen.queryByRole("button", { name: "安装并重启" })).toBeNull();
    expect(props.onDownload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "下载更新" }));
    expect(props.onDownload).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("switch", { name: "启动时检查应用更新" }));
    expect(props.onAutoCheck).toHaveBeenCalledWith(false);
  });

  it("keeps cancellation enabled while busy and shows determinate progress", () => {
    const props = actions(); render(<AppUpdateSetting {...props} busy snapshot={{ ...snapshot, phase: "downloading", progress: { percent: 50, total: 1_048_576, transferred: 524_288, bytesPerSecond: 524_288 } }} />);
    expect((screen.getByRole("button", { name: "检查应用更新" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("progressbar").getAttribute("value")).toBe("50");
    fireEvent.click(screen.getByRole("button", { name: "取消下载" }));
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it("explains unconfigured packages without offering a broken check button", () => {
    render(<AppUpdateSetting {...actions()} snapshot={{ ...snapshot, phase: "unavailable", release: undefined, unavailableReason: "此安装包未配置更新源" }} />);
    expect(screen.getByText("此安装包未配置更新源")).toBeTruthy();
    expect((screen.getByRole("button", { name: "检查应用更新" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps install retry visible after a busy rejection and exposes the reason", () => {
    const props = actions(); render(<AppUpdateSetting {...props} snapshot={{ ...snapshot, phase: "error", downloaded: true, error: "Pi 正在运行" }} />);
    expect(screen.getByRole("alert").textContent).toBe("Pi 正在运行");
    fireEvent.click(screen.getByRole("button", { name: "安装并重启" }));
    expect(props.onInstall).toHaveBeenCalledTimes(1);
  });
});

describe("update renderer bridge", () => {
  function fixture() {
    let listener!: (event: StellaEventEnvelope) => void;
    const api = { appUpdateGet: vi.fn(async () => snapshot), appUpdateCheck: vi.fn(async () => snapshot),
      appUpdateDownload: vi.fn(async () => snapshot), appUpdateCancel: vi.fn(async () => snapshot),
      appUpdateInstall: vi.fn(async () => snapshot), appUpdateSetAutoCheck: vi.fn(async () => snapshot),
      onEvent: vi.fn((handler: (event: StellaEventEnvelope) => void) => { listener = handler; return vi.fn(); }) };
    return { api, emit: (value: AppUpdateSnapshot) => listener({ source: "app-update", payload: value } as StellaEventEnvelope) };
  }

  it("ignores a late initial response older than a live progress event", async () => {
    const { api, emit } = fixture();
    let resolve!: (value: AppUpdateSnapshot) => void;
    api.appUpdateGet.mockReturnValue(new Promise((accept) => { resolve = accept; }));
    const { result } = renderHook(() => useAppUpdate(api));
    act(() => emit({ ...snapshot, revision: 4, phase: "downloading" }));
    await act(async () => { resolve(snapshot); });
    expect(result.current.snapshot?.phase).toBe("downloading");
  });

  it("does not send install IPC when saving drafts fails, and retries after recovery", async () => {
    const { api } = fixture(); const { result } = renderHook(() => useAppUpdate(api));
    await waitFor(() => expect(result.current.snapshot).toBeTruthy());
    await act(() => result.current.install(async () => { throw new Error("draft disk full"); }));
    expect(result.current.error).toBe("draft disk full");
    expect(api.appUpdateInstall).not.toHaveBeenCalled();
    await act(() => result.current.install(async () => {}));
    expect(api.appUpdateInstall).toHaveBeenCalledTimes(1);
  });

  it("dismisses the current offer but shows a different later version", async () => {
    const { api, emit } = fixture(); const { result } = renderHook(() => useAppUpdate(api));
    await waitFor(() => expect(result.current.notice).toBe(true));
    act(() => result.current.dismiss()); expect(result.current.notice).toBe(false);
    act(() => emit({ ...snapshot, revision: 2, release: { version: "0.7.5", notes: "next" } }));
    expect(result.current.notice).toBe(true);
  });
});
