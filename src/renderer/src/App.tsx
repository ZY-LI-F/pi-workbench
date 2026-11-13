import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Archive,
  BookOpenCheck,
  FileOutput,
  FolderOpen,
  GitFork,
  LayoutDashboard,
  ListPlus,
  Menu,
  MessageSquarePlus,
  MessagesSquare,
  Plus,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  TerminalSquare,
  UsersRound,
} from "lucide-react";
import type {
  ModelSummary,
  PiThinkingLevel,
  PiResponse,
  RecentProject,
  SessionSummary,
  SlashCommandSummary,
  StellaDesktopApi,
} from "@shared/contracts";
import type { LocalPathInspection } from "@shared/local-path";
import type { SkinArtworkDescriptor, SkinId } from "@shared/skin-artwork";
import { isReportedRuntimeError, usePiRuntime } from "./hooks/use-pi-runtime";
import { useKanban } from "./hooks/use-kanban";
import { useTeamChannel } from "./hooks/use-team-channel";
import { useProjectRegistry } from "./hooks/use-project-registry";
import { sameProjectPath } from "@shared/project-path";
import { ProjectBoardWorkspace } from "./features/projects/ProjectBoardWorkspace";
import { useCapabilities } from "./hooks/use-capabilities";
import { useExecutionBackends } from "./hooks/use-execution-backends";
import { useCompanionGateway } from "./hooks/use-companion-gateway";
import { useMediaQuery } from "./hooks/use-media-query";
import { usePreferences } from "./hooks/use-preferences";
import { useSessionComposerDraft } from "./hooks/use-session-composer-draft";
import { useNativeSessionViews } from "./hooks/use-native-session-views";
import { useNativeSubmissions } from "./hooks/use-native-submissions";
import { Modal } from "./components/Modal";
import { useSkinArtwork } from "./hooks/use-skin-artwork";
import type { SkinPreference } from "./lib/skins";
import chenxiArtwork from "./assets/skins/chenxi.png";
import dingyangArtwork from "./assets/skins/dingyang.png";
import jojoArtwork from "./assets/skins/jojo.png";
import kuroshitsujiArtwork from "./assets/skins/kuroshitsuji.png";
import qihunArtwork from "./assets/skins/qihun.png";
import xuriArtwork from "./assets/skins/xuri.png";
import yuehuaArtwork from "./assets/skins/yuehua.png";
import { skinDefinition } from "./lib/skins";
import { CommandPalette, type PaletteAction } from "./components/CommandPalette";
import { Composer, type ComposerImage } from "./components/Composer";
import { Conversation } from "./components/Conversation";
import { ExtensionDialog } from "./components/ExtensionDialog";
import { Inspector, type InspectorTab } from "./components/Inspector";
import { SettingsDialog } from "./components/SettingsDialog";
import { PiVersionNotice } from "./components/PiVersionSetting";
import { usePiVersion } from "./hooks/use-pi-version";
import { useAppUpdate } from "./hooks/use-app-update";
import { AppUpdateNotice } from "./components/AppUpdateSetting";
import { useSolMode } from "./hooks/use-sol-mode";
import { Sidebar, type WorkspaceView } from "./components/Sidebar";
import { TerminalDrawer } from "./components/TerminalDrawer";
import { TextPromptDialog } from "./components/TextPromptDialog";
import { ToastStack } from "./components/ToastStack";
import { Topbar } from "./components/Topbar";
import { WindowControls } from "./components/WindowControls";
import { KanbanWorkspace } from "./features/kanban/KanbanWorkspace";
import { createPiTaskDraft, type PiTaskDraft } from "./features/kanban/pi-task-draft";
import { TeamWorkspace } from "./features/team/TeamWorkspace";
import { ModelConfigurationWorkspace } from "./features/models/ModelConfigurationWorkspace";
import { SkillsManagementWorkspace } from "./features/skills/SkillsManagementWorkspace";
import { parseBashResult } from "./lib/pi-bash-result";
import { sessionFileReferences } from "./lib/session-files";
import { constrainComposerEditorHeight } from "./lib/composer-layout";
import {
  constrainInspectorWidth,
  FILE_INSPECTOR_WIDTH,
} from "./lib/inspector-layout";

interface AppProps {
  readonly api: StellaDesktopApi;
}

function responseData(response: PiResponse): unknown {
  if (!response.success) throw new Error(response.error);
  if (!("data" in response)) throw new Error(`命令 ${response.command} 没有返回数据`);
  return response.data;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function exportedPath(value: unknown): string {
  if (typeof value !== "object" || value === null || !("path" in value) || typeof value.path !== "string") {
    throw new Error("Pi 没有返回有效的导出路径");
  }
  return value.path;
}

function wasCancelled(value: unknown, command: string): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Pi 命令 ${command} 没有返回有效的取消状态`);
  }
  const cancelled = (value as Record<string, unknown>).cancelled;
  if (typeof cancelled !== "boolean") throw new Error(`Pi 命令 ${command} 的 cancelled 字段无效`);
  return cancelled;
}

function compactionSummary(value: unknown): string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "上下文压缩完成";
  const result = value as Record<string, unknown>;
  const before = typeof result.tokensBefore === "number" && Number.isFinite(result.tokensBefore) ? Math.round(result.tokensBefore) : undefined;
  const after = typeof result.estimatedTokensAfter === "number" && Number.isFinite(result.estimatedTokensAfter) ? Math.round(result.estimatedTokensAfter) : undefined;
  if (before === undefined || after === undefined) return "上下文压缩完成";
  return `上下文压缩完成：${before.toLocaleString("zh-CN")} → 约 ${after.toLocaleString("zh-CN")} tokens`;
}

const SKIN_ARTWORK: Readonly<Partial<Record<SkinPreference, string>>> = Object.freeze({
  chenxi: chenxiArtwork,
  dingyang: dingyangArtwork,
  xuri: xuriArtwork,
  yuehua: yuehuaArtwork,
  kuroshitsuji: kuroshitsujiArtwork,
  jojo: jojoArtwork,
  qihun: qihunArtwork,
});

const ARTWORK_IDENTITIES = new Set<SkinPreference>(["xuri", "yuehua", "kuroshitsuji", "jojo", "qihun"]);

function SkinBackdrop({ skin, customArtwork }: { readonly skin: SkinPreference; readonly customArtwork?: SkinArtworkDescriptor }) {
  const artwork = customArtwork?.url ?? SKIN_ARTWORK[skin];
  const definition = skinDefinition(skin);
  return (
    <div className="stellar-backdrop" aria-hidden="true">
      {artwork && <img className={`stellar-backdrop__art stellar-backdrop__art--${skin}`} src={artwork} alt="" />}
      {ARTWORK_IDENTITIES.has(skin) && (
        <span className={`stellar-backdrop__identity stellar-backdrop__identity--${skin}`}>
          <strong>{definition.label}</strong><small>{definition.subtitle}</small>
        </span>
      )}
      <svg viewBox="0 0 1600 900" preserveAspectRatio="none">
        <path className="stellar-backdrop__orbit" d="M-120 240 C 240 40, 490 90, 710 310 S 1220 580, 1710 180" />
        <path className="stellar-backdrop__trail" d="M180 940 C 310 610, 650 690, 830 510 S 1260 120, 1640 380" />
        <g className="stellar-backdrop__stars"><circle cx="365" cy="105" r="2" /><circle cx="709" cy="309" r="3" /><circle cx="1180" cy="500" r="2" /><circle cx="1410" cy="270" r="3" /><circle cx="830" cy="510" r="2" /></g>
      </svg>
    </div>
  );
}

export function App({ api }: AppProps) {
  const controller = usePiRuntime(api);
  const kanban = useKanban(api);
  const capabilities = useCapabilities(api);
  const executionBackends = useExecutionBackends(api);
  const piVersion = usePiVersion(api);
  const appUpdate = useAppUpdate(api);
  const solMode = useSolMode(api);
  const companionGateway = useCompanionGateway(api);
  const { state } = controller;
  const [preferences, setPreferences, preferencesStorageError] = usePreferences();
  const skinArtwork = useSkinArtwork(api);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarFocusRequest, setSidebarFocusRequest] = useState(0);
  const [inspectorOpen, setInspectorOpen] = useState(() => window.innerWidth >= 1280);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("context");
  const [inspectorWidth, setInspectorWidth] = useState(() => constrainInspectorWidth(preferences.inspectorWidth, window.innerWidth));
  const [composerHeight, setComposerHeight] = useState<number | null>(() => preferences.composerHeight === null
    ? null
    : constrainComposerEditorHeight(preferences.composerHeight, window.innerHeight));
  const [filePreview, setFilePreview] = useState<LocalPathInspection>();
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [modelChanging, setModelChanging] = useState(false);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>("chat");
  const [createProjectRequest, setCreateProjectRequest] = useState(0);
  const [kanbanLocation, setKanbanLocation] = useState<{ readonly path: string; readonly taskId?: string; readonly request: number }>();
  const kanbanNavigation = useRef(0);
  const [createTaskRequest, setCreateTaskRequest] = useState(0);
  const [teamLaunchRequest, setTeamLaunchRequest] = useState(0);
  const [createTaskDraft, setCreateTaskDraft] = useState<PiTaskDraft>();
  const [queueMode, setQueueMode] = useState<"steer" | "followUp">(
    preferences.defaultQueueMode,
  );
  const appliedRetryPreference = useRef<string | undefined>(undefined);
  const capabilitySnapshot = capabilities.state.snapshot;
  const piHealth = capabilitySnapshot?.pi;
  const taskHealth = capabilitySnapshot?.task;
  const bootstrap = state.bootstrap;
  const teamChannel = useTeamChannel(bootstrap?.project.cwd);
  const projects = useProjectRegistry(api, bootstrap?.project.requiresSelection ? undefined : bootstrap?.project.cwd);
  const composerDraft = useSessionComposerDraft(bootstrap, api);
  const nativeSubmissions = useNativeSubmissions(api, bootstrap, controller.notify);
  const compactSidebar = useMediaQuery("(max-width: 1060px)");
  const sidebarCollapsed = preferences.sidebarCollapsed;
  const sidebarVisible = compactSidebar ? sidebarOpen : !sidebarCollapsed;
  const piReady = piHealth?.state === "ready" && Boolean(bootstrap);
  const teamFeaturesEnabled = preferences.teamFeaturesEnabled;
  const activeView: WorkspaceView = !teamFeaturesEnabled && workspaceView === "team"
    ? "kanban"
    : workspaceView;
  const sessionViews = useNativeSessionViews(state, activeView === "chat");
  const sessionFiles = useMemo(() => sessionFileReferences(state.messages), [state.messages]);
  const sessionAddress = bootstrap?.state.sessionFile?.trim() || undefined;

  const reportActionError = (action: string, cause: unknown) => {
    if (isReportedRuntimeError(cause)) return;
    controller.notify(`${action}失败：${errorMessage(cause)}`, "error");
  };

  const runAction = (action: string, operation: () => Promise<unknown>) => {
    void operation().catch((cause: unknown) => reportActionError(action, cause));
  };

  const retryPi = async () => {
    const snapshot = await capabilities.retry("pi");
    if (snapshot.pi.state === "ready") await controller.refresh();
  };

  useEffect(() => {
    if (!skinArtwork.loadError) return;
    controller.notify(`自定义背景加载失败：${skinArtwork.loadError}`, "error");
    skinArtwork.clearLoadError();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- controller/skinArtwork 每次渲染都是新引用；只需在 loadError 变化时提示一次
  }, [skinArtwork.loadError]);

  const runtimeNotify = controller.notify;
  useEffect(() => { if (sessionViews.error) runtimeNotify(sessionViews.error, "error"); }, [sessionViews.error, runtimeNotify]);
  useEffect(() => {
    if (!preferencesStorageError) return;
    runtimeNotify(preferencesStorageError, "error");
  }, [preferencesStorageError, runtimeNotify]);

  useEffect(() => {
    if (preferences.inspectorWidth === inspectorWidth && preferences.composerHeight === composerHeight) return;
    const timeout = window.setTimeout(() => {
      setPreferences(Object.freeze({ ...preferences, inspectorWidth, composerHeight }));
    }, 240);
    return () => window.clearTimeout(timeout);
  }, [composerHeight, inspectorWidth, preferences, setPreferences]);

  useEffect(() => {
    if (teamFeaturesEnabled || workspaceView !== "team") return;
    setWorkspaceView("kanban");
    setSidebarOpen(false);
  }, [teamFeaturesEnabled, workspaceView]);

  const runtimeCommand = controller.command;
  useEffect(() => {
    const bootstrap = state.bootstrap;
    if (state.phase !== "ready" || !bootstrap) return;
    const preferenceKey = `${bootstrap.project.cwd}:${bootstrap.state.sessionId}:${String(preferences.autoRetry)}`;
    if (appliedRetryPreference.current === preferenceKey) return;
    appliedRetryPreference.current = preferenceKey;
    void runtimeCommand({ type: "set_auto_retry", enabled: preferences.autoRetry }).catch(() => {
      if (appliedRetryPreference.current === preferenceKey) appliedRetryPreference.current = undefined;
    });
  }, [runtimeCommand, preferences.autoRetry, state.bootstrap, state.phase]);

  const focusComposer = () => {
    window.setTimeout(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="给 Pi 的消息"]')?.focus(), 0);
  };

  const openFilePreview = (inspection: LocalPathInspection) => {
    setFilePreview(inspection);
    if (sessionViews.key) sessionViews.views.selectFile(sessionViews.key, inspection.canonicalPath);
    setInspectorTab("files");
    if (!inspectorOpen || inspectorTab !== "files") setInspectorWidth((current) => Math.max(current, constrainInspectorWidth(FILE_INSPECTOR_WIDTH, window.innerWidth)));
    setInspectorOpen(true);
  };

  const openInspector = (tab: InspectorTab = "context") => {
    setInspectorTab(tab);
    setInspectorOpen(true);
  };

  useEffect(() => {
    let active = true;
    setFilePreview(undefined);
    const selected = sessionViews.key ? sessionViews.views.view(sessionViews.key).selectedFile : undefined;
    if (!selected) setInspectorTab((current) => current === "files" ? "context" : current);
    else void api.inspectLocalPath(selected).then((inspection) => {
      if (!active) return;
      setFilePreview(inspection);
      setInspectorTab("files");
    }, (cause: unknown) => {
      if (active) runtimeNotify(`上次查看的文件无法恢复：${errorMessage(cause)}。保存的选择未删除。`, "warning");
    });
    return () => { active = false; };
  }, [api, runtimeNotify, sessionViews.key, sessionViews.views]);

  useEffect(() => {
    const constrainCurrentLayout = () => {
      setInspectorWidth((current) => constrainInspectorWidth(current, window.innerWidth));
      setComposerHeight((current) => current === null ? null : constrainComposerEditorHeight(current, window.innerHeight));
    };
    window.addEventListener("resize", constrainCurrentLayout);
    return () => window.removeEventListener("resize", constrainCurrentLayout);
  }, []);

  const copySessionAddress = (address: string): void => {
    runAction("复制 Session 地址", async () => {
      const normalized = address.trim();
      if (!normalized) throw new Error("当前会话尚未生成可追踪的 session 文件");
      await api.copyText(normalized);
      controller.notify(`Session 地址已复制 · ${bootstrap?.state.sessionId.slice(0, 8) ?? "unknown"}`, "success");
    });
  };

  const openSidebar = () => {
    if (compactSidebar) {
      setSidebarOpen(true);
    } else {
      setPreferences(Object.freeze({ ...preferences, sidebarCollapsed: false }));
    }
    setSidebarFocusRequest((request) => request + 1);
  };

  const closeSidebar = () => {
    if (compactSidebar) {
      setSidebarOpen(false);
      window.requestAnimationFrame(() => {
        const trigger = Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-label="打开侧栏"]'))
          .find((button) => button.getClientRects().length > 0 && !button.disabled);
        trigger?.focus();
      });
    } else {
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement && activeElement.closest(".sidebar")) activeElement.blur();
      setPreferences(Object.freeze({ ...preferences, sidebarCollapsed: true }));
      window.requestAnimationFrame(() => {
        const trigger = Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-label="打开侧栏"]'))
          .find((button) => button.getClientRects().length > 0 && !button.disabled);
        trigger?.focus();
      });
    }
  };

  const openSettings = () => {
    closeSidebar();
    setSettingsOpen(true);
  };

  const newSession = async () => {
    if (!bootstrap) {
      controller.notify("Pi Runtime 尚未就绪", "warning");
      return;
    }
    await composerDraft.flush();
    const response = await controller.command({ type: "new_session" }, true);
    if (wasCancelled(responseData(response), "new_session")) {
      controller.notify("新建会话已由 Pi 扩展取消", "warning");
      return;
    }
    setSidebarOpen(false);
    setWorkspaceView("chat");
    focusComposer();
  };

  const newTask = () => {
    if (taskHealth?.state !== "ready") {
      controller.notify("任务数据尚未就绪，请先重试任务数据", "warning");
      return;
    }
    setCreateTaskDraft(undefined);
    setKanbanLocation(undefined);
    setWorkspaceView("kanban");
    setCreateTaskRequest((value) => value + 1);
  };

  const newTeamTask = () => {
    if (!teamFeaturesEnabled) {
      controller.notify("请先在偏好设置中开启“显示团队功能”", "warning");
      openSettings();
      return;
    }
    if (!bootstrap) {
      controller.notify("需要先选择一个可用项目，才能启动团队任务", "warning");
      return;
    }
    setWorkspaceView("team");
    teamChannel.selectTask(undefined);
    setTeamLaunchRequest((value) => value + 1);
  };

  const solidifyCurrentSession = () => {
    if (!bootstrap) {
      controller.notify("Pi Runtime 尚未就绪，无法读取当前会话", "warning");
      return;
    }
    if (taskHealth?.state !== "ready") {
      controller.notify(`Task Control 不可用：${taskHealth?.error ?? taskHealth?.state ?? "尚未初始化"}`, "error");
      return;
    }
    try {
      setCreateTaskDraft(createPiTaskDraft(bootstrap));
      setKanbanLocation(undefined);
      setWorkspaceView("kanban");
      setCreateTaskRequest((value) => value + 1);
    } catch (cause) {
      controller.notify(cause instanceof Error ? cause.message : String(cause), "error");
    }
  };

  const continueTaskSession = async (taskId: string, sessionPath: string) => {
    await composerDraft.flush();
    await controller.openTaskSession({ taskId, sessionPath });
    setWorkspaceView("chat");
    setSidebarOpen(false);
    controller.notify("已切换到所选任务执行会话", "success");
  };

  const openKnownProject = async (path: string, trusted: boolean) => {
    await composerDraft.flush();
    const opened = await controller.openProject(path, trusted);
    if (!opened) return;
    setWorkspaceView("kanban");
    controller.notify(`已打开项目 ${opened.project.name}`, "success");
  };

  const viewProjectTasks = (path: string, taskId?: string) => {
    setKanbanLocation({ path, taskId, request: ++kanbanNavigation.current });
    setWorkspaceView("kanban");
    setSidebarOpen(false);
  };

  const openProjectWorkspace = async (path: string) => {
    if (sameProjectPath(path, bootstrap?.project.cwd) && !bootstrap?.project.requiresSelection) {
      setWorkspaceView("chat");
      setSidebarOpen(false);
      return;
    }
    await composerDraft.flush();
    const trusted = bootstrap?.recentProjects.find((recent) => sameProjectPath(recent.path, path))?.trusted ?? false;
    const opened = await controller.openProject(path, trusted);
    if (!opened) return;
    setWorkspaceView("chat");
    setSidebarOpen(false);
    focusComposer();
  };

  const chooseProject = async () => {
    const selection = await controller.chooseProject();
    if (!selection) return;
    await composerDraft.flush();
    const opened = await controller.openProject(selection.path, selection.requiresTrust);
    if (!opened) return;
    setWorkspaceView("chat");
    setSidebarOpen(false);
    focusComposer();
  };

  const openRecentProject = async (project: RecentProject) => {
    await composerDraft.flush();
    const opened = await controller.openProject(project.path, project.trusted);
    if (!opened) return;
    setWorkspaceView("chat");
    setSidebarOpen(false);
    focusComposer();
  };

  const switchSession = async (session: SessionSummary) => {
    if (session.path === state.bootstrap?.state.sessionFile) {
      setWorkspaceView("chat");
      setSidebarOpen(false);
      focusComposer();
      return;
    }
    await composerDraft.flush();
    const response = await controller.command({ type: "switch_session", sessionPath: session.path }, true);
    if (wasCancelled(responseData(response), "switch_session")) {
      controller.notify("切换会话已由 Pi 扩展取消", "warning");
      return;
    }
    setWorkspaceView("chat");
    setSidebarOpen(false);
    focusComposer();
  };

  const setModel = async (model: ModelSummary) => {
    setModelChanging(true);
    try {
      await controller.command({ type: "set_model", provider: model.provider, modelId: model.id }, true);
      controller.notify(`全局模型已切换到 ${model.name}`, "success");
    } catch (cause) {
      reportActionError("切换模型", cause);
    } finally {
      setModelChanging(false);
    }
  };

  const setThinking = async (level: string) => {
    if (!bootstrap?.thinkingLevels.includes(level as PiThinkingLevel)) throw new Error(`当前模型不支持思考级别: ${level}`);
    await controller.command({ type: "set_thinking_level", level: level as PiThinkingLevel }, true);
  };

  const chooseSkinArtwork = async (skin: SkinId) => {
    try {
      const changed = await skinArtwork.choose(skin);
      if (changed) controller.notify(`${skinDefinition(skin).label} 已使用自定义背景`, "success");
    } catch (cause) {
      controller.notify(`更换背景失败：${cause instanceof Error ? cause.message : String(cause)}`, "error");
    }
  };

  const resetSkinArtwork = async (skin: SkinId) => {
    try {
      await skinArtwork.reset(skin);
      controller.notify(`${skinDefinition(skin).label} 已恢复内置背景`, "success");
    } catch (cause) {
      controller.notify(`恢复背景失败：${cause instanceof Error ? cause.message : String(cause)}`, "error");
    }
  };

  const sendPrompt = async (message: string, images: readonly ComposerImage[]) => {
    const acknowledge = composerDraft.prepareSend();
    await composerDraft.flush();
    const payloadImages = images.map(({ type, data, mimeType }) => ({ type, data, mimeType }));
    const accepted = await nativeSubmissions.submit(
      state.streaming
        ? { type: "prompt", message, images: payloadImages, streamingBehavior: queueMode }
        : { type: "prompt", message, images: payloadImages },
    );
    if (!accepted) return;
    acknowledge();
    try { await composerDraft.flush(); }
    catch (cause) { controller.notify(`Pi 已接收输入，但已发送草稿的清理未保存：${errorMessage(cause)}`, "error"); }
    try { await controller.refresh(); }
    catch (cause) { controller.notify(`Pi 已接收输入，但刷新失败：${errorMessage(cause)}`, "warning"); }
  };

  const fork = async (entryId: string) => {
    const response = await controller.command({ type: "fork", entryId }, true);
    if (wasCancelled(responseData(response), "fork")) {
      controller.notify("创建分支已由 Pi 扩展取消", "warning");
      return;
    }
    controller.notify("已从所选消息创建新分支", "success");
  };

  const cloneSession = async () => {
    const response = await controller.command({ type: "clone" }, true);
    if (wasCancelled(responseData(response), "clone")) {
      controller.notify("克隆会话已由 Pi 扩展取消", "warning");
      return;
    }
    controller.notify("当前分支已克隆为独立会话", "success");
  };

  const compact = async () => {
    const response = await controller.command({ type: "compact" }, true);
    controller.notify(compactionSummary(responseData(response)), "success");
  };

  const exportSession = async () => {
    const response = await controller.command({ type: "export_html" });
    const path = exportedPath(responseData(response));
    try {
      await api.revealPath(path);
      controller.notify(`会话已导出到 ${path}`, "success");
    } catch (cause) {
      controller.notify(`会话已导出到 ${path}，但无法在文件管理器中显示：${errorMessage(cause)}`, "error");
    }
  };

  const exportDiagnostics = async () => {
    const exported = await api.exportNativeDiagnostics({ width: window.innerWidth, height: window.innerHeight,
      inspectorWidth, inspectorOpen, sidebarOpen: sidebarVisible, fontSize: preferences.fontSize });
    if (!exported) return;
    controller.notify(`本机诊断已导出：${exported.path}。未上传任何内容。${exported.revealError ? `无法在文件管理器中显示：${exported.revealError}` : ""}`, exported.revealError ? "warning" : "success");
  };

  const paletteActions = useMemo<readonly PaletteAction[]>(
    () => {
      const actions: PaletteAction[] = [
        { id: "projects", label: "打开项目看板", detail: "整理项目阶段、查看任务进度与待处理事项", icon: FolderOpen, run: () => setWorkspaceView("projects") },
        { id: "kanban", label: "打开任务看板", detail: "管理手工任务、Pi 会话任务与自动执行任务", icon: LayoutDashboard, run: () => setWorkspaceView("kanban") },
        { id: "models", label: "打开模型配置", detail: "连接 Provider、维护自定义模型并选择全局路由", icon: SlidersHorizontal, run: () => setWorkspaceView("models") },
        { id: "skills", label: "打开 Skills 管理", detail: "查看、添加并热加载 Pi Skills", icon: BookOpenCheck, run: () => setWorkspaceView("skills") },
        { id: "project", label: "打开项目", detail: "选择新的本地工作目录", icon: FolderOpen, run: () => runAction("打开项目", chooseProject) },
      ];
      if (teamFeaturesEnabled) {
        actions.push(
          { id: "team", label: "打开团队协作", detail: "在 Task Room 中 @lead 或直接委派 Worker", icon: UsersRound, run: () => setWorkspaceView("team") },
        );
      }
      if (taskHealth?.state === "ready") {
        actions.push({ id: "task", label: "新建看板任务", detail: "可以先记录不归属项目的手工任务", icon: Plus, run: newTask });
      }
      if (!bootstrap) return actions;
      return [
        ...actions,
        { id: "capture-task", label: "固化当前会话为任务", detail: "保存来源会话并创建可手工推进的任务草稿", icon: ListPlus, run: solidifyCurrentSession },
        ...(teamFeaturesEnabled ? [
          { id: "team-task", label: "通过 @LEAD 启动任务", detail: "进入任务启动台并填写可验证验收标准", icon: MessageSquarePlus, run: newTeamTask },
        ] : []),
        { id: "chat", label: "返回当前会话", detail: "与 Pi 直接对话", icon: MessagesSquare, run: () => setWorkspaceView("chat") },
        { id: "new", label: "新建会话", detail: "开始一个干净的 Pi 会话", icon: Plus, run: () => runAction("新建会话", newSession) },
        { id: "terminal", label: "运行命令", detail: "打开本地命令抽屉", icon: TerminalSquare, run: () => setTerminalOpen(true) },
        { id: "tree", label: "查看会话图谱", detail: "检查工具活动与分支结构", icon: GitFork, run: () => { setWorkspaceView("chat"); openInspector("tree"); } },
        ...(!state.streaming && !state.compacting && state.queue.steering.length === 0 && state.queue.followUp.length === 0
          ? [{ id: "compact", label: "压缩上下文", detail: "生成摘要并释放模型窗口", icon: Archive, run: () => runAction("压缩上下文", compact) }]
          : []),
        { id: "export", label: "导出 HTML", detail: "保存当前会话记录", icon: FileOutput, run: () => runAction("导出会话", exportSession) },
        { id: "settings", label: "偏好设置", detail: "外观、队列和 Pi 行为", icon: Settings2, run: openSettings },
      ];
    },
    // 动作闭包读取 bootstrap（messages / sessionFile）与 taskHealth，必须随它们重建，否则固化会话用到旧数据。
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 动作函数每次渲染重建；只需在 bootstrap/taskHealth 变化时重算，其余依赖会导致 memo 失效
    [bootstrap, state.compacting, state.queue.followUp.length, state.queue.steering.length, state.streaming, taskHealth, teamFeaturesEnabled],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const ctrl = event.ctrlKey || event.metaKey;
      if (ctrl && event.key.toLocaleLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen(true);
      }
      if (ctrl && event.key.toLocaleLowerCase() === "n") {
        event.preventDefault();
        if (workspaceView === "projects") setCreateProjectRequest((value) => value + 1);
        else if (workspaceView === "team") newTeamTask();
        else if (workspaceView === "kanban") newTask();
        else runAction("新建会话", newSession);
      }
      if (ctrl && event.key.toLocaleLowerCase() === "l") {
        event.preventDefault();
        if (workspaceView === "projects") document.querySelector<HTMLInputElement>(".project-search input")?.focus();
        else if (workspaceView === "kanban") document.querySelector<HTMLInputElement>(".kanban-search input")?.focus();
        else if (workspaceView === "team") document.querySelector<HTMLInputElement>(".team-channel-search input")?.focus();
        else focusComposer();
      }
      if (ctrl && event.key === "`") {
        event.preventDefault();
        setTerminalOpen((value) => !value);
      }
      if (ctrl && event.key.toLocaleLowerCase() === "i") {
        event.preventDefault();
        if (workspaceView !== "chat") {
          setWorkspaceView("chat");
          openInspector();
        } else {
          setInspectorOpen((value) => !value);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // 快捷键跟随工作区、任务能力和团队开关更新，首次启动也能创建未归属任务。
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 动作函数每次渲染重建；按动作读取的状态更新监听器
  }, [workspaceView, bootstrap, taskHealth, teamFeaturesEnabled]);

  return (
    <div
      className={`app-shell app-shell--${activeView} ${activeView === "chat" && inspectorOpen ? "has-inspector" : ""} ${terminalOpen ? "has-terminal" : ""} ${sidebarVisible ? "" : "sidebar-collapsed"}`}
      style={{ "--inspector-width": `${inspectorWidth}px` } as CSSProperties}
    >
      <SkinBackdrop skin={preferences.skin} customArtwork={skinArtwork.bySkin[preferences.skin]} />
      <div className="titlebar-drag" />
      <WindowControls api={api} />
      <Sidebar
        bootstrap={bootstrap}
        capabilities={capabilitySnapshot}
        skin={preferences.skin}
        open={sidebarVisible}
        focusRequest={sidebarFocusRequest}
        activeView={activeView}
        nativeViews={sessionViews.views}
        teamFeaturesEnabled={teamFeaturesEnabled}
        modelChanging={modelChanging}
        onClose={closeSidebar}
        onNewSession={() => runAction("新建会话", newSession)}
        onNewTask={activeView === "projects" ? () => setCreateProjectRequest((value) => value + 1) : activeView === "kanban" ? newTask : newTeamTask}
        onSwitchView={(view) => {
          if (!teamFeaturesEnabled && view === "team") {
            controller.notify("请先在偏好设置中开启“显示团队功能”", "warning");
            openSettings();
            return;
          }
          setWorkspaceView(view);
          if (view === "kanban") setKanbanLocation(undefined);
          setSidebarOpen(false);
          if (view === "chat") focusComposer();
        }}
        onChooseProject={() => runAction("打开项目", chooseProject)}
        onOpenRecentProject={(project) => runAction("打开最近项目", () => openRecentProject(project))}
        onSwitchSession={(session) => runAction("切换会话", () => switchSession(session))}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenTerminal={() => setTerminalOpen(true)}
        onOpenInspector={() => { setWorkspaceView("chat"); openInspector("context"); setSidebarOpen(false); focusComposer(); }}
        onOpenSettings={openSettings}
        onModelChange={(model) => void setModel(model)}
      />

      {bootstrap?.project.requiresSelection && activeView !== "models" && activeView !== "projects" && activeView !== "kanban" ? (
        <main className="first-run-setup" aria-labelledby="first-run-title">
          <span className="first-run-setup__orbit" aria-hidden="true"><i /><b /><Sparkles size={24} /></span>
          <small>STELLA · FIRST LIGHT</small>
          <h1 id="first-run-title">先选择要工作的项目</h1>
          <p>当前目录只是首次启动占位，不会被当作你的项目保存。选择代码或研究资料所在目录后，Pi 会在该工作区恢复会话、命令与项目资源。</p>
          <div className="first-run-setup__model"><span>当前模型</span><strong>{bootstrap.state.model ? `${bootstrap.state.model.provider} / ${bootstrap.state.model.id}` : "尚未选择"}</strong></div>
          <div className="first-run-setup__actions">
            <button type="button" className="button-primary" onClick={() => runAction("打开项目", chooseProject)}><FolderOpen size={16} />选择项目目录</button>
            <button type="button" className="button-secondary" onClick={() => setWorkspaceView("models")}><SlidersHorizontal size={16} />配置模型</button>
          </div>
        </main>
      ) : activeView === "chat" && bootstrap ? <main className="workspace">
        <Topbar
          bootstrap={bootstrap}
          streaming={state.streaming}
          compacting={state.compacting}
          retrying={state.retrying}
          online={piReady}
          onOpenSidebar={openSidebar}
          onFocusSession={focusComposer}
          onNewSession={() => runAction("新建会话", newSession)}
          sessionAddress={sessionAddress}
          onCopySessionAddress={copySessionAddress}
          onToggleInspector={() => setInspectorOpen((value) => !value)}
          onOpenModels={() => setWorkspaceView("models")}
          onOpenSettings={openSettings}
          onThinkingChange={(level) => runAction("切换思考级别", () => setThinking(level))}
          onAbortRetry={() => runAction("停止自动重试", () => controller.command({ type: "abort_retry" }))}
          onSolidifyTask={piReady && taskHealth?.state === "ready" ? solidifyCurrentSession : undefined}
        />
        <div className="conversation-stage">
          {!piReady && (
            <section className="chat-runtime-banner" role="status" aria-live="polite">
              <span className={`capability-dot capability-dot--${piHealth?.state ?? "loading"}`} />
              <div>
                <strong>{piHealth?.state === "loading" || state.phase === "loading" ? "Pi 正在恢复连接" : "Pi 暂不可用，当前草稿已保留"}</strong>
                <small>{piHealth?.error ?? state.error ?? capabilities.state.error ?? "恢复后即可发送；你仍可编辑消息、添加附件和切换页面。"}</small>
              </div>
              <button type="button" className="button-secondary" disabled={capabilities.state.retrying.includes("pi")} onClick={() => runAction("重试 Pi", retryPi)}>
                <RefreshCw size={14} />{capabilities.state.retrying.includes("pi") ? "正在重试" : "重试连接"}
              </button>
            </section>
          )}
          <Conversation
            scrollMemory={sessionViews.views}
            api={api}
            bootstrap={bootstrap}
            messages={state.messages}
            tools={state.tools}
            streaming={piReady && state.streaming}
            onPrefill={(text) => { composerDraft.setText(text); focusComposer(); }}
            onFork={(entryId) => runAction("创建会话分支", () => fork(entryId))}
            onPreviewFile={openFilePreview}
          />
        </div>
        {(bootstrap.submissionError || nativeSubmissions.receipts.some((receipt) => receipt.status === "unknown" || receipt.status === "pending")) && <div className="submission-warning" role="status">
          <span>{bootstrap.submissionError ?? "有输入的发送结果尚未确认。不会自动重发，请核对会话和提交回执。"}</span>
          <button type="button" className="button-secondary" onClick={() => openInspector("activity")}>查看回执</button>
        </div>}
        <Composer
          key={bootstrap?.state.sessionId}
          draft={composerDraft.text}
          onDraftChange={composerDraft.setText}
          images={composerDraft.images}
          onImagesChange={composerDraft.setImages}
          editorInjection={state.editorInjection}
          onEditorInjectionApplied={controller.consumeEditorInjection}
          commands={bootstrap.commands}
          widgets={state.extensionWidgets}
          streaming={piReady && state.streaming}
          queueMode={queueMode}
          onQueueModeChange={(mode) => {
            setQueueMode(mode);
            setPreferences(Object.freeze({ ...preferences, defaultQueueMode: mode }));
          }}
          onSend={sendPrompt}
          onStop={() => runAction("停止生成", () => controller.command({ type: "abort" }))}
          onOpenTerminal={() => setTerminalOpen(true)}
          onOpenPalette={() => setPaletteOpen(true)}
          onError={(message) => controller.notify(message, "error")}
          sendDisabled={!piReady}
          sendDisabledReason={!piReady ? (piHealth?.state === "loading" || state.phase === "loading" ? "Pi 正在连接，草稿不会丢失" : "Pi 恢复后即可发送") : undefined}
          draftPersistence={composerDraft.persistence}
          height={composerHeight}
          onHeightChange={setComposerHeight}
        />
      </main> : activeView === "chat" ? (
        <main className="workspace capability-workspace">
          <header className="capability-workspace__bar">
            <button type="button" className="icon-button" aria-label="打开侧栏" onClick={openSidebar}><Menu size={18} /></button>
            <div><small>PI WORKSPACE</small><strong>{piHealth?.state === "loading" || state.phase === "loading" ? "正在连接" : "连接已中断"}</strong></div>
            <span className={`capability-state capability-state--${piHealth?.state ?? "loading"}`}>{piHealth?.state ?? "loading"}</span>
          </header>
          <section className="capability-workspace__body">
            {piHealth?.state === "loading" || state.phase === "loading" ? <>
              <div className="startup-screen__loader"><span /><span /><span /></div>
              <h1>正在恢复 Pi 工作区</h1>
              <p>任务看板仍可独立查看；正在恢复会话、模型、命令与项目资源。</p>
            </> : <>
              <span className="startup-screen__error-mark">!</span>
              <h1>Pi 工作区暂不可用</h1>
              <p>{piHealth?.error ?? state.error ?? capabilities.state.error ?? "初始化没有返回工作区状态。"}</p>
              {state.stderr && <details><summary>查看 Pi 诊断输出</summary><pre>{state.stderr}</pre></details>}
              <div className="capability-workspace__actions">
                <button type="button" className="button-primary" disabled={capabilities.state.retrying.includes("pi")} onClick={() => runAction("重试 Pi", retryPi)}><RefreshCw size={15} />{capabilities.state.retrying.includes("pi") ? "正在重试" : "重试 Pi"}</button>
                <button type="button" className="button-secondary" onClick={() => runAction("打开项目", chooseProject)}><FolderOpen size={15} />选择其他项目</button>
                <button type="button" className="button-secondary" onClick={() => setWorkspaceView("kanban")}><LayoutDashboard size={15} />查看任务看板</button>
              </div>
            </>}
          </section>
        </main>
      ) : activeView === "models" ? (
        <ModelConfigurationWorkspace
          api={api}
          bootstrap={bootstrap}
          online={piReady}
          runtimeBusy={state.streaming || state.compacting || state.queue.steering.length > 0 || state.queue.followUp.length > 0}
          modelChanging={modelChanging}
          onOpenSidebar={openSidebar}
          onModelChange={setModel}
          onRuntimeRefresh={controller.refresh}
          onNotify={controller.notify}
        />
      ) : activeView === "skills" ? (
        <SkillsManagementWorkspace
          api={api}
          bootstrap={bootstrap}
          online={piReady}
          runtimeBusy={state.streaming || state.compacting}
          onOpenSidebar={openSidebar}
          onRuntimeRefresh={controller.refresh}
          onNotify={controller.notify}
        />
      ) : activeView === "projects" ? (
        <ProjectBoardWorkspace api={api} controller={projects} kanban={kanban} project={bootstrap?.project}
          taskError={taskHealth?.state === "error" ? taskHealth.error : undefined} onOpenSidebar={openSidebar}
          onViewTasks={viewProjectTasks} onOpenWorkspace={openProjectWorkspace}
          onRetryTasks={() => runAction("重试任务数据", () => capabilities.retry("task"))}
          onError={(message) => controller.notify(message, "error")} createRequest={createProjectRequest} onCreateRequestConsumed={() => setCreateProjectRequest(0)} />
      ) : activeView === "team" && teamFeaturesEnabled ? (
        <TeamWorkspace
          api={api}
          controller={kanban}
          project={bootstrap?.project}
          executionEnabled={piReady}
          executionBackends={executionBackends.state.snapshot}
          onOpenSidebar={openSidebar}
          onNewTask={newTeamTask}
          focusLaunchRequest={teamLaunchRequest}
          selectedTaskId={teamChannel.selectedTaskId}
          onSelectTask={teamChannel.selectTask}
          availableSkillNames={bootstrap?.commands.flatMap((command) => command.source === "skill" && command.name.startsWith("skill:") ? [command.name.slice(6)] : [])}
          modelLabel={bootstrap?.state.model ? `${bootstrap.state.model.provider} / ${bootstrap.state.model.id}` : undefined}
          taskCapabilityError={taskHealth?.error}
          taskCapabilityRetrying={capabilities.state.retrying.includes("task")}
          onRetryTaskCapability={() => void capabilities.retry("task").catch((cause: unknown) => controller.notify(`重试 Task Control 失败：${cause instanceof Error ? cause.message : String(cause)}`, "error"))}
          onContinueTaskSession={(taskId, sessionPath) => continueTaskSession(taskId, sessionPath)}
          onError={(message) => controller.notify(message, "error")}
        />
      ) : activeView === "kanban" ? (
        <KanbanWorkspace
          key={kanbanLocation?.request ?? "current"}
          api={api}
          controller={kanban}
          project={bootstrap?.project}
          projects={projects.snapshot?.projects}
          initialProjectPath={kanbanLocation?.path}
          initialTaskId={kanbanLocation?.taskId}
          executionEnabled={piReady}
          executionBackends={executionBackends.state.snapshot}
          teamFeaturesEnabled={teamFeaturesEnabled}
          taskCapabilityError={taskHealth?.error}
          taskCapabilityRetrying={capabilities.state.retrying.includes("task")}
          onRetryTaskCapability={() => void capabilities.retry("task").catch((cause: unknown) => controller.notify(`重试 Task Control 失败：${cause instanceof Error ? cause.message : String(cause)}`, "error"))}
          createRequest={createTaskRequest}
          createDraft={createTaskDraft}
          onCreateRequestConsumed={() => setCreateTaskRequest(0)}
          onContinueTaskSession={(taskId, sessionPath) => continueTaskSession(taskId, sessionPath)}
          onOpenProject={openKnownProject}
          onOpenSidebar={openSidebar}
          onOpenTerminal={() => setTerminalOpen(true)}
          onError={(message) => controller.notify(message, "error")}
          modelLabel={bootstrap?.state.model ? `${bootstrap.state.model.provider} / ${bootstrap.state.model.id}` : undefined}
        />
      ) : null}

      {activeView === "chat" && bootstrap && <Inspector
        api={api}
        bootstrap={bootstrap}
        open={inspectorOpen}
        tab={inspectorTab}
        width={inspectorWidth}
        tools={state.tools}
        queue={state.queue}
        extensionStatuses={state.extensionStatuses}
        extensionWidgets={state.extensionWidgets}
        submissions={nativeSubmissions.receipts}
        onRefreshSubmissions={() => runAction("刷新提交回执", controller.refresh)}
        onReferenceFile={(text) => { composerDraft.setText((current) => `${current}${current ? "\n\n" : ""}${text}\n`); focusComposer(); }}
        onExportDiagnostics={() => runAction("导出本机诊断", exportDiagnostics)}
        compactDisabled={!piReady || state.streaming || state.compacting || state.queue.steering.length > 0 || state.queue.followUp.length > 0}
        filePreview={filePreview}
        fileReferences={sessionFiles}
        onTabChange={setInspectorTab}
        onWidthChange={setInspectorWidth}
        onSelectFile={(inspection) => { setFilePreview(inspection); if (sessionViews.key) sessionViews.views.selectFile(sessionViews.key, inspection.canonicalPath); }}
        onClose={() => setInspectorOpen(false)}
        onCompact={() => runAction("压缩上下文", compact)}
        onStopBackground={piReady ? () => runAction("停止后台计算", () => controller.command({ type: "abort" })) : undefined}
        onExport={() => runAction("导出会话", exportSession)}
        onClone={() => runAction("克隆会话", cloneSession)}
        onRename={() => setRenameOpen(true)}
        onFork={(entryId) => runAction("创建会话分支", () => fork(entryId))}
      />}

      {bootstrap && piReady && <TerminalDrawer
        open={terminalOpen}
        cwd={bootstrap.project.cwd}
        onClose={() => setTerminalOpen(false)}
        onRun={async (command) => parseBashResult(responseData(await controller.command({ type: "bash", command })))}
        onAbort={async () => {
          try { await controller.command({ type: "abort_bash" }); }
          catch (cause) { reportActionError("停止命令", cause); }
        }}
        onRevealPath={(path) => runAction("显示命令输出", () => api.revealPath(path))}
      />}

      {paletteOpen && (
        <CommandPalette
          commands={bootstrap?.commands ?? []}
          actions={paletteActions}
          onClose={() => setPaletteOpen(false)}
          onInsertCommand={(command: SlashCommandSummary) => { composerDraft.setText(`/${command.name} `); setWorkspaceView("chat"); focusComposer(); }}
        />
      )}
      {state.extensionRequest && <ExtensionDialog request={state.extensionRequest} onRespond={(response) => void controller.respondToExtension(response).catch((cause: unknown) => controller.notify(`回复扩展请求失败：${cause instanceof Error ? cause.message : String(cause)}`, "error"))} onExpire={controller.expireExtensionRequest} />}
      {nativeSubmissions.confirmation && <Modal title="上次发送结果未知" eyebrow="SUBMISSION RECOVERY" onClose={() => nativeSubmissions.confirm(false)}>
        <p>Pi 可能已经接收上一次输入。请先核对当前会话，避免同一任务重复运行。</p>
        <p>继续会创建一条新的输入，不会撤销或恢复上一次请求。</p>
        <code>{nativeSubmissions.confirmation.receipt.id}</code>
        <div className="modal-actions"><button type="button" className="button-secondary" onClick={() => nativeSubmissions.confirm(false)}>返回核对会话</button><button type="button" className="button-primary" onClick={() => nativeSubmissions.confirm(true)}>已核对，发送新输入</button></div>
      </Modal>}
      {renameOpen && bootstrap && <TextPromptDialog title="重命名会话" eyebrow="SESSION NAME" label="会话名称" initialValue={bootstrap.state.sessionName ?? ""} confirmLabel="保存名称" onCancel={() => setRenameOpen(false)} onConfirm={(name) => {
        setRenameOpen(false);
        runAction("重命名会话", () => controller.command({ type: "set_session_name", name }, true));
      }} />}
      {settingsOpen && (
        <SettingsDialog
          appUpdate={{ snapshot: appUpdate.snapshot, error: appUpdate.error, busy: appUpdate.busy,
            onCheck: () => void appUpdate.check(), onDownload: () => void appUpdate.download(), onCancel: () => void appUpdate.cancel(),
            onInstall: () => void appUpdate.install(composerDraft.flushAll), onAutoCheck: (enabled) => void appUpdate.setAutoCheck(enabled),
            onOpenLink: (url) => runAction("打开下载页", () => api.openExternal(url)) }}
          piVersion={{ state: piVersion.state, onCheck: () => void piVersion.check(), onSync: () => void piVersion.sync() }}
          solMode={{ state: solMode.state, models: bootstrap?.models ?? [],
            runtimeBusy: state.streaming || state.compacting || state.queue.steering.length > 0 || state.queue.followUp.length > 0,
            onApply: (config) => void solMode.apply(config, controller.refresh) }}
          bootstrap={bootstrap}
          preferences={preferences}
          customArtwork={skinArtwork.bySkin}
          artworkBusySkin={skinArtwork.busySkin}
          executionBackends={executionBackends.state.snapshot}
          executionBackendBusy={executionBackends.state.busy}
          executionBackendError={executionBackends.state.error}
          companionStatus={companionGateway.state.status}
          companionOffer={companionGateway.state.offer}
          companionBusy={companionGateway.state.busy}
          companionError={companionGateway.state.error}
          onPreferencesChange={setPreferences}
          onChooseSkinArtwork={(skin) => void chooseSkinArtwork(skin)}
          onResetSkinArtwork={(skin) => void resetSkinArtwork(skin)}
          onConfigureExecutionBackend={(backendId, executablePath) => runAction(
            "保存执行环境",
            () => executionBackends.configure({ backendId, executablePath }),
          )}
          onRetryExecutionBackend={(backendId) => runAction("重新探测执行环境", () => executionBackends.retry(backendId))}
          onRefreshCompanion={() => runAction("刷新 Companion", () => companionGateway.refresh())}
          onCreateCompanionOffer={() => runAction("生成 Companion 配对码", () => companionGateway.createOffer())}
          onRevokeCompanionDevice={(deviceId) => runAction("撤销 Companion 设备", () => companionGateway.revoke(deviceId))}
          onCopyCompanionOffer={(value) => runAction("复制 Companion 配对链接", () => api.copyText(value))}
          onAutoCompactionChange={(enabled) => runAction("更新自动压缩设置", () => controller.command({ type: "set_auto_compaction", enabled }, true))}
          onSteeringModeChange={(mode) => runAction("更新 Steering 模式", () => controller.command({ type: "set_steering_mode", mode }, true))}
          onFollowUpModeChange={(mode) => runAction("更新 Follow-up 模式", () => controller.command({ type: "set_follow_up_mode", mode }, true))}
          onRestartTrust={(trusted) => { if (bootstrap) runAction("切换项目信任模式", () => controller.openProject(bootstrap.project.cwd, trusted)); }}
          onOpenLink={(url) => runAction("打开外部链接", () => api.openExternal(url))}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      <ToastStack notices={state.notices} onDismiss={controller.dismissNotice} />
      {piVersion.notice && !settingsOpen && <PiVersionNotice state={piVersion.state} onSettings={() => { piVersion.dismiss(); openSettings(); }} onDismiss={piVersion.dismiss} />}
      {appUpdate.notice && appUpdate.snapshot && !piVersion.notice && !settingsOpen && <AppUpdateNotice snapshot={appUpdate.snapshot} onSettings={() => { appUpdate.dismiss(); openSettings(); }} onDismiss={appUpdate.dismiss} />}
    </div>
  );
}
