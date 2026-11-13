import { useCallback, useEffect, useRef, useState } from "react";
import type { StellaDesktopApi } from "@shared/contracts";
import type { AppUpdateSnapshot } from "@shared/app-update";

type UpdateApi = Pick<StellaDesktopApi, "appUpdateGet" | "appUpdateCheck" | "appUpdateDownload" | "appUpdateCancel" | "appUpdateInstall" | "appUpdateSetAutoCheck" | "onEvent">;

export function useAppUpdate(api: UpdateApi) {
  const [snapshot, setSnapshot] = useState<AppUpdateSnapshot>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [dismissedVersion, setDismissedVersion] = useState<string>();
  const active = useRef(false);
  const operation = useRef(false);
  const receive = useCallback((value: AppUpdateSnapshot) => {
    if (active.current) setSnapshot((before) => !before || value.revision >= before.revision ? value : before);
  }, []);
  useEffect(() => {
    active.current = true;
    const unsubscribe = api.onEvent((event) => { if (event.source === "app-update") receive(event.payload); });
    void api.appUpdateGet().then(receive, (cause: unknown) => { if (active.current) setError(String(cause)); });
    return () => { active.current = false; unsubscribe(); };
  }, [api, receive]);
  const run = useCallback(async (action: () => Promise<AppUpdateSnapshot>) => {
    if (operation.current) return;
    operation.current = true;
    setBusy(true); setError(undefined);
    try { receive(await action()); }
    catch (cause) { if (active.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { operation.current = false; if (active.current) setBusy(false); }
  }, [receive]);
  return {
    snapshot, error, busy,
    check: () => run(() => api.appUpdateCheck()),
    download: () => run(() => api.appUpdateDownload()),
    cancel: async () => {
      try { receive(await api.appUpdateCancel()); }
      catch (cause) { if (active.current) setError(String(cause)); }
    },
    install: (flush: () => Promise<void>) => run(async () => { await flush(); return api.appUpdateInstall(); }),
    setAutoCheck: (enabled: boolean) => run(() => api.appUpdateSetAutoCheck(enabled)),
    notice: !!snapshot?.release && snapshot.release.version !== dismissedVersion && ["available", "downloaded"].includes(snapshot.phase),
    dismiss: () => setDismissedVersion(snapshot?.release?.version),
  };
}
