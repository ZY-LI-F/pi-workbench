import { cp, copyFile, mkdir, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir, hostname, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import {
  ModelRuntime,
  SessionManager,
  SettingsManager,
  VERSION as PI_VERSION,
  hasTrustRequiringProjectResources,
  loadSkillsFromDir,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain as electronIpcMain,
  net,
  protocol,
  screen,
  shell,
} from "electron";
import type { IpcMainInvokeEvent } from "electron";
import type {
  ModelSummary,
  PiExtensionResponse,
  PiResponse,
  ProjectMeta,
  ProjectSelection,
  RuntimeBootstrap,
  SessionEntrySummary,
  SessionSummary,
  SlashCommandSummary,
} from "../shared/contracts";
import { CAPABILITY_NAMES, type CapabilityHealthSnapshot, type CapabilityName } from "../shared/capabilities";
import {
  AGENT_THINKING_LEVELS,
  EXECUTION_WORKSPACE_STRATEGIES,
  MANUAL_TASK_STAGES,
  TASK_PRIORITIES,
  type BoardBridgeEvent,
  type BoardBootstrap,
  type AutomatedExecutionTarget,
  type CreateAutopilotInput,
  type CreateProjectAgentInput,
  type CreateTaskCommentInput,
  type CreateTaskInput,
  type KanbanTask,
  type LaunchTeamTaskInput,
  type ExecutionTarget,
  type ExecutionWorkspacePreference,
  type CreateSquadInput,
  type ManualTaskStage,
  type OpenTaskSessionInput,
  type ReviewExecutionInput,
  type ResolveGateInput,
  type UpdateTaskInput,
  type UpdateAutopilotInput,
  type UpdateProjectAgentInput,
  type UpdateSquadInput,
} from "../shared/kanban";
import { BUILTIN_ORCHESTRATION_CATALOG } from "../shared/orchestration-catalog";
import { runtimeModelSelectionFromSession, type RuntimeModelSelection } from "../shared/runtime-model";
import { AgentTaskRunner } from "./agent-task-runner";
import { ExecutionBackendRegistry, type ExecutionUseCase } from "./execution-backend-registry";
import { PiRpcExecutionAdapter, type PiRpcExecutionRuntimeFactory } from "./execution-adapters/pi-rpc-execution-adapter";
import { CodexExecExecutionAdapter } from "./execution-adapters/codex-exec-execution-adapter";
import { ClaudePrintExecutionAdapter } from "./execution-adapters/claude-print-execution-adapter";
import { ExecutionBackendSettingsService } from "./execution-backend-settings-service";
import { PiVersionService } from "./pi-version-service";
import { AppUpdateService } from "./app-update-service";
import { AppUpdateInstallGate } from "./app-update-install-gate";
import { createElectronUpdateDriver } from "./electron-update-driver";
import { updateBaseUrl, updateFeedUrl } from "../shared/app-update";
import { SolModeService } from "./sol-mode-service";
import { SOL_LAUNCH_ENV, SOL_STATUS_KEY, parseSolModeConfig } from "../shared/sol-mode";
import type { PiRuntimeStartOptions } from "./pi-rpc-runtime";
import { sessionTreeSummary } from "./session-tree-summary";
import { supervisePiProcess } from "./pi-process-supervisor";
import { NodeCliDiscovery } from "./node-cli-discovery";
import { AgentTaskService } from "./agent-task-service";
import { AgentSkillService } from "./agent-skill-service";
import { AutopilotService } from "./autopilot-service";
import { BoardService } from "./board-service";
import { BoardStore } from "./board-store";
import { CapabilityHealthStore } from "./capability-health";
import { ExecutionReviewService } from "./execution-review-service";
import { InteractiveCommandRouter } from "./interactive-command-router";
import { identifySnapshotMessages } from "./session-message-identity";
import { sameRuntimeScope, type RuntimeScope } from "../shared/runtime-scope";
import { AtomicJsonFile } from "./atomic-json-file";
import { ProjectRegistryService } from "./project-registry-service";
import { discoverKnownProjects } from "./project-discovery";
import { requireTaskProject, UNASSIGNED_PROJECT_NAME } from "../shared/task-project";
import { NativeSubmissionService } from "./native-submission-service";
import { SerialOperationQueue } from "./serial-operation-queue";
import { NativeDiagnostics, validateDiagnosticLayout } from "./native-diagnostics";
import { PiRpcRuntime, piRpcCompactionTimeoutFromEnvironment, piRpcMaxRecordBytesFromEnvironment, piRpcRequestTimeoutFromEnvironment } from "./pi-rpc-runtime";
import { validatedPiCommand } from "./pi-command-validation";
import { mainWindowBounds } from "./window-bounds";
import { ScheduleRunner } from "./schedule-runner";
import { StateStore } from "./state-store";
import { SquadService } from "./squad-service";
import { WorkflowOrchestrator } from "./workflow-orchestrator";
import { WebhookServer, webhookMaxBytesFromEnvironment, webhookPortFromEnvironment } from "./webhook-server";
import { WorkspaceAdmission } from "./workspace-admission";
import { CurrentFolderExecutionWorkspace, IsolatedWorktreeExecutionWorkspace, RoutedExecutionWorkspace } from "./execution-workspace";
import { ExecutionCapacity, executionConcurrencyFromEnvironment } from "./execution-capacity";
import { visibleInteractiveSessions } from "../shared/session-policy";
import { resolveTaskSessionTarget } from "../shared/task-session-bridge";
import {
  assertExecutionProfileTarget,
  executionProfile,
  isConfigurableExecutionBackendId,
  isExecutionBackendId,
  isExecutionProfileId,
  type ConfigureExecutionBackendInput,
  type ExecutionBackendCatalogSnapshot,
  type ExecutionProfileId,
} from "../shared/execution-profile";
import type { ExecutionSessionReference } from "../shared/execution-session";
import {
  isExternalExecutionSourceId,
  type ContinueExternalExecutionInput,
  type ExternalExecutionOrigin,
  type ExternalExecutionScope,
  type ImportExternalExecutionInput,
  type ReadExternalExecutionDetailsInput,
} from "../shared/external-execution";
import { isSkinId, type SkinArtworkDescriptor, type SkinId } from "../shared/skin-artwork";
import { SkinArtworkService, type StoredSkinArtwork } from "./skin-artwork-service";
import {
  FileModelConfigurationStorage,
  ModelConfigurationService,
  type ModelCatalogInspection,
} from "./model-configuration-service";
import { createRemoteModelCatalogDiscovery } from "./model-catalog-discovery";
import { executeModelConfigurationTransaction, type RuntimeSessionResumeTarget } from "./model-configuration-transaction";
import {
  canonicalExecutionProjectPath,
  canonicalExistingPath,
  canonicalPathWithinRoots,
  pathComparisonKey,
} from "./path-security";
import { LocalPathService } from "./local-path-service";
import { LocalFilePreviewService } from "./local-file-preview-service";
import { ArtifactLibraryService } from "./artifact-library-service";
import { ComposerDraftStore } from "./composer-draft-store";
import { ClaudeExternalExecutionSource } from "./claude-external-execution-source";
import { CodexExternalExecutionSource } from "./codex-external-execution-source";
import { ExternalExecutionService } from "./external-execution-service";
import { isPiSkillInstallScope, type PiSkillInstallResult } from "../shared/pi-skill";
import { PiSkillInstaller } from "./pi-skill-installer";
import { MainCompanionControlPlane } from "./companion-control-plane";
import { CompanionGateway, companionPortFromEnvironment } from "./companion-gateway";
import { CompanionPairingStore } from "./companion-pairing-store";
import { CompanionCommandReceiptStore } from "./companion-command-receipt-store";
import { CompanionCommandService, type CompanionAbortExecutionInput } from "./companion-command-service";
import { writeVerifiedClipboardText } from "./clipboard-service";

const rpcEntryPath = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent/rpc-entry"));
const runtimeResources = app.isPackaged ? join(process.resourcesPath, "runtime") : join(app.getAppPath(), "resources", "runtime");
const piRpcRequestTimeoutMs = piRpcRequestTimeoutFromEnvironment(process.env.STELLA_PI_RPC_TIMEOUT_MS);
const piRpcCompactionTimeoutMs = piRpcCompactionTimeoutFromEnvironment(process.env.STELLA_PI_COMPACTION_TIMEOUT_MS);
const piRpcMaxRecordBytes = piRpcMaxRecordBytesFromEnvironment(process.env.STELLA_PI_RPC_MAX_RECORD_BYTES);
const preloadPath = fileURLToPath(new URL("../preload/index.cjs", import.meta.url));
const SKIN_ARTWORK_SCHEME = "stella-artwork";

protocol.registerSchemesAsPrivileged([
  {
    scheme: SKIN_ARTWORK_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

interface CurrentProject {
  readonly cwd: string;
  readonly trusted: boolean;
  readonly implicitDefault: boolean;
}

interface RpcModelsData {
  readonly models: readonly Record<string, unknown>[];
}

interface RpcMessagesData {
  readonly messages: readonly unknown[];
}

interface RpcCommandsData {
  readonly commands: readonly Record<string, unknown>[];
}

interface RpcThinkingLevelsData {
  readonly levels: readonly RuntimeBootstrap["state"]["thinkingLevel"][];
}

interface RpcEntriesData {
  readonly entries: readonly Record<string, unknown>[];
  readonly leafId: string | null;
}


function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${label} 必须是非空字符串`);
  return value;
}

function assertMainWindowFrame(event: IpcMainInvokeEvent): void {
  if (
    !mainWindow
    || mainWindow.isDestroyed()
    || event.sender !== mainWindow.webContents
    || event.senderFrame !== mainWindow.webContents.mainFrame
  ) {
    throw new Error("该敏感操作只能由 Stella 主窗口发起");
  }
}

function validatedExtensionResponse(value: unknown): PiExtensionResponse {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("扩展响应必须是对象");
  }
  const record = value as Record<string, unknown>;
  if (record.type !== "extension_ui_response") throw new Error("扩展响应类型无效");
  requiredString(record.id, "扩展响应 id");
  const validPayload =
    record.cancelled === true ||
    typeof record.confirmed === "boolean" ||
    typeof record.value === "string";
  if (!validPayload) throw new Error("扩展响应缺少 cancelled、confirmed 或 value");
  return value as PiExtensionResponse;
}

let mainWindow: BrowserWindow | null = null;
let appUpdateService: AppUpdateService;
const updateInstallGate = new AppUpdateInstallGate();
// Freeze new renderer requests only during an explicitly confirmed installer handoff.
// Update controls remain readable, and the install request must not count itself as active work.
const ipcMain = {
  handle(channel: string, handler: Parameters<typeof electronIpcMain.handle>[1]): void {
    electronIpcMain.handle(channel, (event, ...args) => channel.startsWith("stella:app-update:")
      ? handler(event, ...args) : updateInstallGate.run(() => handler(event, ...args)));
  },
};
const piVersionService = new PiVersionService({
  guiVersion: app.getVersion(),
  bundledVersion: PI_VERSION,
  discovery: new NodeCliDiscovery({ excludedDirectories: [join(app.getAppPath(), "node_modules", ".bin")] }),
  confirm: async (snapshot) => {
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error("主窗口不可用，无法确认更新 Pi");
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "question",
      title: "同步本机 Pi 版本",
      message: `是否将本机 Pi ${snapshot.localVersion} 同步到 ${snapshot.bundledVersion}？`,
      detail: `GUI ${snapshot.guiVersion} 内置 Pi ${snapshot.bundledVersion}。\n\n命令位置：${snapshot.localPath}\n安装目录：${snapshot.installPrefix}\n\n将通过 npm 安装精确版本，不使用 latest。本机版本较高时会降级到此版本。请先退出终端中正在运行的 Pi。\n\nGUI 内置 Pi 不会改变；不会删除模型配置、Skills 或会话。需要联网及此目录的写入权限，不会自动提权。`,
      buttons: ["暂不更新", "同步到对应版本"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return response === 1;
  },
});
let currentProject: CurrentProject | null = null;
// Recovery target from the interrupted native process, never an instruction to replay input.
let interruptedNativeSession: RuntimeScope | undefined;
let globalModelSelection: RuntimeModelSelection | undefined;
let stateStore: StateStore;
let boardStore: BoardStore;
let boardService: BoardService;
let workflowOrchestrator: WorkflowOrchestrator;
let agentTaskService: AgentTaskService;
let agentSkillService: AgentSkillService;
let piSkillInstaller: PiSkillInstaller;
let agentTaskRunner: AgentTaskRunner;
let executionBackendRegistry: ExecutionBackendRegistry;
let executionBackendSettingsService: ExecutionBackendSettingsService | undefined;
let externalExecutionService: ExternalExecutionService;
let taskCapabilityInitialization: Promise<void> | undefined;
let executionReviewService: ExecutionReviewService;
let squadService: SquadService;
let autopilotService: AutopilotService;
let scheduleRunner: ScheduleRunner;
let webhookServer: WebhookServer;
let skinArtworkService: SkinArtworkService;
let modelConfigurationService: ModelConfigurationService;
let localPathService: LocalPathService;
let localFilePreviewService: LocalFilePreviewService;
let artifactLibraryService: ArtifactLibraryService;
// Native-picker grants are read-only and process-local, never project execution trust.
const artifactReadDirectories = new Set<string>();
let composerDraftStore: ComposerDraftStore;
let nativeSubmissionService: NativeSubmissionService;
const nativeOperations = new SerialOperationQueue();
let projectRegistryService: ProjectRegistryService;
const nativeDiagnostics = new NativeDiagnostics(() => new Date().toISOString());
let companionControlPlane: MainCompanionControlPlane | undefined;
let companionPairingStore: CompanionPairingStore | undefined;
let companionCommandReceiptStore: CompanionCommandReceiptStore | undefined;
let companionCommandService: CompanionCommandService | undefined;
let companionGateway: CompanionGateway | undefined;
const singleInstanceLock = app.requestSingleInstanceLock();

let solModeService: SolModeService;

function broadcast(source: "pi" | "runtime" | "board" | "project" | "capability" | "execution-backend" | "companion" | "sol" | "app-update", payload: unknown, scope?: RuntimeScope): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("stella:event", { source, payload, scope });
}

function emitBoardEvent(event: BoardBridgeEvent): void {
  broadcast("board", event);
  if (event.type !== "snapshot" || !companionControlPlane) return;
  void companionControlPlane.publishCommitted(event.bootstrap.board).catch((cause) => {
    console.error("Companion projection failed after Board commit", cause);
  });
}

const capabilityHealth = new CapabilityHealthStore({
  now: () => new Date().toISOString(),
  emitChanged: (snapshot) => broadcast("capability", { type: "capability-health", snapshot }),
});
const workspaceAdmission = new WorkspaceAdmission();
let interactiveCommandRouter: InteractiveCommandRouter | undefined;

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function assertTaskCapability(): void {
  const health = capabilityHealth.snapshot().task;
  if (health.state !== "ready") throw new Error(`Task Control 不可用：${health.error ?? health.state}`);
}

function assertPiExecutionCapability(): void {
  const health = capabilityHealth.snapshot().pi;
  if (health.state !== "ready") throw new Error(`Pi Runtime 不可用于任务执行：${health.error ?? health.state}`);
}

function validatedCapabilityName(value: unknown): CapabilityName {
  if (typeof value !== "string" || !CAPABILITY_NAMES.includes(value as CapabilityName)) {
    throw new Error(`未知 Capability: ${String(value)}`);
  }
  return value as CapabilityName;
}

const runtime = new PiRpcRuntime({
  executablePath: process.execPath,
  rpcEntryPath,
  launcherPath: join(runtimeResources, "pi-launcher.cjs"),
  superviseProcess: (pid, marker) => supervisePiProcess(pid, marker, runtimeResources),
  spawnProcess: (command, args, options) => spawn(command, [...args], options) as ChildProcessWithoutNullStreams,
  emitPiEvent: (event, scope) => {
    if (event && typeof event === "object" && "type" in event && event.type === "extension_ui_request"
      && "method" in event && event.method === "setStatus" && "statusKey" in event && event.statusKey === SOL_STATUS_KEY
      && "statusText" in event && typeof event.statusText === "string") {
      solModeService?.accept(event.statusText);
      return;
    }
    nativeDiagnostics.event(event, scope);
    interactiveCommandRouter?.handlePiEvent(event);
    broadcast("pi", event, scope);
  },
  emitRuntimeSignal: (signal, scope) => {
    nativeDiagnostics.event(signal, scope);
    interactiveCommandRouter?.handleRuntimeSignal(signal);
    if (signal.type === "runtime_exit") {
      solModeService?.stopped();
      interruptedNativeSession = scope;
      capabilityHealth.set("pi", "error", `Pi RPC 意外退出 (code=${String(signal.code)}, signal=${String(signal.signal)})`);
    } else if (signal.type === "protocol_error") {
      solModeService?.fail(signal.message);
      interruptedNativeSession = scope;
      capabilityHealth.set("pi", "degraded", `Pi RPC 协议错误：${signal.message}`);
    } else if (signal.type === "runtime_ready") {
      interruptedNativeSession = undefined;
    }
    broadcast("runtime", signal, scope);
  },
  requestTimeoutMs: piRpcRequestTimeoutMs,
  emitRequestTrace: (trace, scope) => nativeDiagnostics.request(trace, scope),
  compactionTimeoutMs: piRpcCompactionTimeoutMs,
  maxProtocolRecordBytes: piRpcMaxRecordBytes,
});

interactiveCommandRouter = new InteractiveCommandRouter({ runtime, admission: workspaceAdmission });

async function startInteractiveRuntime(options: PiRuntimeStartOptions): Promise<void> {
  const settings = SettingsManager.create(options.cwd, piAgentDir(), { projectTrusted: options.trusted });
  const launch = solModeService.begin(settings.getCompactionSettings().keepRecentTokens);
  try {
    await runtime.start({ ...options, ...(launch.config.enabled ? {
      extensions: [...(options.extensions ?? []), fileURLToPath(new URL("./sol-mode.js", import.meta.url))],
      extensionEnvironment: { [SOL_LAUNCH_ENV]: JSON.stringify(launch) },
    } : {}) });
    solModeService.ready();
  } catch (cause) {
    interruptedNativeSession = runtime.scope;
    solModeService.fail(errorMessage(cause));
    await runtime.stop();
    throw cause;
  }
}

const agentTaskRuntimeFactory: PiRpcExecutionRuntimeFactory = Object.freeze({
  create: (callbacks: Parameters<PiRpcExecutionRuntimeFactory["create"]>[0]) => new PiRpcRuntime({
    executablePath: process.execPath,
    rpcEntryPath,
    launcherPath: join(runtimeResources, "pi-launcher.cjs"),
    superviseProcess: (pid, marker) => supervisePiProcess(pid, marker, runtimeResources),
    spawnProcess: (command, args, options) => spawn(command, [...args], options) as ChildProcessWithoutNullStreams,
    emitPiEvent: callbacks.emitPiEvent,
    emitRuntimeSignal: callbacks.emitRuntimeSignal,
    requestTimeoutMs: piRpcRequestTimeoutMs,
    compactionTimeoutMs: piRpcCompactionTimeoutMs,
    maxProtocolRecordBytes: piRpcMaxRecordBytes,
  }),
});

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${label} 必须是对象`);
  return value as Record<string, unknown>;
}

function validatedExecutionBackendConfiguration(value: unknown): ConfigureExecutionBackendInput {
  const record = objectValue(value, "执行后端配置");
  if (!isConfigurableExecutionBackendId(record.backendId)) throw new Error(`不可配置的执行后端: ${String(record.backendId)}`);
  if (record.executablePath !== undefined && typeof record.executablePath !== "string") {
    throw new Error("执行后端 executablePath 必须是字符串");
  }
  return Object.freeze({
    backendId: record.backendId,
    executablePath: record.executablePath?.trim() || undefined,
  });
}

function validatedExternalExecutionScope(value: unknown): ExternalExecutionScope {
  const scope = objectValue(value, "外部执行 scope");
  if (scope.kind === "all") return Object.freeze({ kind: "all" });
  if (scope.kind === "project") return Object.freeze({ kind: "project", projectPath: requiredString(scope.projectPath, "projectPath") });
  throw new Error(`无效外部执行 scope: ${String(scope.kind)}`);
}

function validatedExternalExecutionReference(value: unknown): ImportExternalExecutionInput & ContinueExternalExecutionInput & ReadExternalExecutionDetailsInput {
  const reference = objectValue(value, "外部执行引用");
  if (!isExternalExecutionSourceId(reference.sourceId)) throw new Error(`无效外部执行 Source: ${String(reference.sourceId)}`);
  return Object.freeze({ sourceId: reference.sourceId, externalId: requiredString(reference.externalId, "externalId") });
}

function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} 必须是布尔值`);
  return value;
}

function textValue(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} 必须是字符串`);
  return value;
}

function stringArrayValue(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new Error(`${label} 必须是字符串数组`);
  return Object.freeze([...value]);
}

function validatedExecutionTarget(value: unknown): ExecutionTarget {
  const target = objectValue(value, "executionTarget");
  if (target.kind === "manual") return Object.freeze({ kind: "manual" });
  if (target.kind === "workflow") {
    return Object.freeze({ kind: "workflow", workflowId: requiredString(target.workflowId, "workflowId") });
  }
  if (target.kind === "agent") {
    return Object.freeze({ kind: "agent", agentId: requiredString(target.agentId, "agentId") });
  }
  if (target.kind === "squad") {
    return Object.freeze({ kind: "squad", squadId: requiredString(target.squadId, "squadId") });
  }
  throw new Error(`不支持的执行目标: ${String(target.kind)}`);
}

function validatedAutomatedExecutionTarget(value: unknown): AutomatedExecutionTarget {
  const target = validatedExecutionTarget(value);
  if (target.kind === "manual") throw new Error("Autopilot 不能使用手工执行目标");
  return target;
}

function validatedExecutionProfileId(value: unknown, target: ExecutionTarget): ExecutionProfileId | undefined {
  const profileId = target.kind === "manual"
    ? undefined
    : value === undefined ? "pi.rpc" : textValue(value, "executionProfileId");
  if (profileId !== undefined && !isExecutionProfileId(profileId)) throw new Error(`无效执行 Profile: ${profileId}`);
  assertExecutionProfileTarget(target, profileId);
  return profileId;
}

function validatedExecutionSession(value: unknown, label: string): ExecutionSessionReference {
  const session = objectValue(value, label);
  if (!isExecutionBackendId(session.backendId)) throw new Error(`${label}.backendId 无效`);
  const sessionId = session.sessionId === undefined ? undefined : textValue(session.sessionId, `${label}.sessionId`);
  const sessionPath = session.sessionPath === undefined ? undefined : textValue(session.sessionPath, `${label}.sessionPath`);
  if (!sessionId?.trim() && !sessionPath?.trim()) throw new Error(`${label} 至少需要 sessionId 或 sessionPath`);
  return Object.freeze({ backendId: session.backendId, sessionId, sessionPath });
}

function validatedExternalOrigin(value: unknown): ExternalExecutionOrigin {
  const origin = objectValue(value, "externalOrigin");
  if (!isExternalExecutionSourceId(origin.sourceId)) throw new Error("externalOrigin.sourceId 无效");
  const importedAt = textValue(origin.importedAt, "externalOrigin.importedAt");
  if (Number.isNaN(Date.parse(importedAt))) throw new Error("externalOrigin.importedAt 不是有效日期");
  return Object.freeze({
    sourceId: origin.sourceId,
    externalId: requiredString(origin.externalId, "externalOrigin.externalId"),
    session: origin.session === undefined ? undefined : validatedExecutionSession(origin.session, "externalOrigin.session"),
    projectPath: requiredString(origin.projectPath, "externalOrigin.projectPath"),
    importedAt,
  });
}

function validatedExecutionWorkspace(value: unknown, target: ExecutionTarget): ExecutionWorkspacePreference | undefined {
  if (value === undefined) return undefined;
  const workspace = objectValue(value, "executionWorkspace");
  if (typeof workspace.strategy !== "string" || !EXECUTION_WORKSPACE_STRATEGIES.includes(workspace.strategy as ExecutionWorkspacePreference["strategy"])) {
    throw new Error("executionWorkspace.strategy 无效");
  }
  if (workspace.strategy === "isolated-worktree") {
    if (target.kind === "manual") throw new Error("手工任务不支持 isolated-worktree");
    return Object.freeze({ strategy: "isolated-worktree", baseRef: requiredString(workspace.baseRef, "executionWorkspace.baseRef") });
  }
  return Object.freeze({ strategy: "current-folder" });
}

function validatedCreateTask(value: unknown): CreateTaskInput {
  const input = objectValue(value, "创建任务参数");
  const priority = textValue(input.priority, "priority");
  if (!TASK_PRIORITIES.includes(priority as CreateTaskInput["priority"])) throw new Error(`无效优先级: ${priority}`);
  const executionTarget = validatedExecutionTarget(input.executionTarget);
  return Object.freeze({
    title: textValue(input.title, "title"),
    description: textValue(input.description, "description"),
    acceptanceCriteria: textValue(input.acceptanceCriteria, "acceptanceCriteria"),
    priority: priority as CreateTaskInput["priority"],
    projectPath: input.projectPath === undefined ? undefined : requiredString(input.projectPath, "projectPath"),
    projectName: textValue(input.projectName, "projectName"),
    trusted: booleanValue(input.trusted, "trusted"),
    executionTarget,
    executionProfileId: validatedExecutionProfileId(input.executionProfileId, executionTarget),
    executionWorkspace: validatedExecutionWorkspace(input.executionWorkspace, executionTarget),
    sourceSession: input.sourceSession === undefined ? undefined : validatedExecutionSession(input.sourceSession, "sourceSession"),
    externalOrigin: input.externalOrigin === undefined ? undefined : validatedExternalOrigin(input.externalOrigin),
  });
}

function validatedOpenTaskSession(value: unknown): OpenTaskSessionInput {
  const input = objectValue(value, "打开任务会话参数");
  return Object.freeze({
    taskId: requiredString(input.taskId, "taskId"),
    sessionPath: requiredString(input.sessionPath, "sessionPath"),
  });
}

function validatedUpdateTask(value: unknown): UpdateTaskInput {
  const input = objectValue(value, "更新任务参数");
  const priority = textValue(input.priority, "priority");
  if (!TASK_PRIORITIES.includes(priority as UpdateTaskInput["priority"])) throw new Error(`无效优先级: ${priority}`);
  const executionTarget = validatedExecutionTarget(input.executionTarget);
  return Object.freeze({
    taskId: requiredString(input.taskId, "taskId"),
    title: textValue(input.title, "title"),
    description: textValue(input.description, "description"),
    acceptanceCriteria: textValue(input.acceptanceCriteria, "acceptanceCriteria"),
    priority: priority as UpdateTaskInput["priority"],
    executionTarget,
    executionProfileId: validatedExecutionProfileId(input.executionProfileId, executionTarget),
    executionWorkspace: validatedExecutionWorkspace(input.executionWorkspace, executionTarget),
  });
}

function validatedManualStage(value: unknown): ManualTaskStage {
  if (typeof value !== "string" || !MANUAL_TASK_STAGES.includes(value as ManualTaskStage)) {
    throw new Error(`不支持的手动任务阶段: ${String(value)}`);
  }
  return value as ManualTaskStage;
}

function validatedGate(value: unknown): ResolveGateInput {
  const input = objectValue(value, "人工关卡参数");
  if (input.decision !== "approve" && input.decision !== "reject") throw new Error("decision 必须是 approve 或 reject");
  return Object.freeze({
    taskId: requiredString(input.taskId, "taskId"),
    runId: input.runId === undefined ? undefined : requiredString(input.runId, "runId"),
    stepId: input.stepId === undefined ? undefined : requiredString(input.stepId, "stepId"),
    decision: input.decision,
    comment: textValue(input.comment, "comment"),
  });
}

function validatedExecutionReview(value: unknown): ReviewExecutionInput {
  const input = objectValue(value, "执行验收参数");
  if (input.executionKind !== "workflow" && input.executionKind !== "agent-task") {
    throw new Error(`不支持的 executionKind: ${String(input.executionKind)}`);
  }
  if (input.decision !== "accept" && input.decision !== "revision-requested" && input.decision !== "reject") {
    throw new Error(`不支持的验收决定: ${String(input.decision)}`);
  }
  return Object.freeze({
    taskId: requiredString(input.taskId, "taskId"),
    executionKind: input.executionKind,
    executionId: requiredString(input.executionId, "executionId"),
    decision: input.decision,
    comment: textValue(input.comment, "comment"),
  });
}

function validatedTaskComment(value: unknown): CreateTaskCommentInput {
  const input = objectValue(value, "任务评论参数");
  return Object.freeze({
    taskId: requiredString(input.taskId, "taskId"),
    body: textValue(input.body, "body"),
    dispatchMentions: input.dispatchMentions === undefined ? undefined : booleanValue(input.dispatchMentions, "dispatchMentions"),
  });
}

function validatedTeamLaunch(value: unknown): LaunchTeamTaskInput {
  const input = objectValue(value, "团队启动参数");
  return Object.freeze({
    body: textValue(input.body, "body"),
    acceptanceCriteria: textValue(input.acceptanceCriteria, "acceptanceCriteria"),
  });
}

function validatedProjectAgent(value: unknown): CreateProjectAgentInput {
  const input = objectValue(value, "自定义 Agent 参数");
  if (input.workspaceAccess !== "read" && input.workspaceAccess !== "write") throw new Error("workspaceAccess 必须是 read 或 write");
  const thinking = textValue(input.thinking, "thinking");
  if (!AGENT_THINKING_LEVELS.includes(thinking as CreateProjectAgentInput["thinking"])) throw new Error(`不支持的 thinking: ${thinking}`);
  return Object.freeze({
    name: textValue(input.name, "name"),
    callsign: textValue(input.callsign, "callsign"),
    responsibility: textValue(input.responsibility, "responsibility"),
    instructions: textValue(input.instructions, "instructions"),
    workspaceAccess: input.workspaceAccess,
    allowedTools: stringArrayValue(input.allowedTools, "allowedTools"),
    requiredSkills: input.requiredSkills === undefined ? undefined : stringArrayValue(input.requiredSkills, "requiredSkills"),
    thinking: thinking as CreateProjectAgentInput["thinking"],
    provider: input.provider === undefined ? undefined : textValue(input.provider, "provider"),
    model: input.model === undefined ? undefined : textValue(input.model, "model"),
    disableExtensions: booleanValue(input.disableExtensions, "disableExtensions"),
    disableSkills: booleanValue(input.disableSkills, "disableSkills"),
    disablePromptTemplates: booleanValue(input.disablePromptTemplates, "disablePromptTemplates"),
    disableContextFiles: booleanValue(input.disableContextFiles, "disableContextFiles"),
    projectPath: textValue(input.projectPath, "projectPath"),
  });
}

function validatedUpdateProjectAgent(value: unknown): UpdateProjectAgentInput {
  const input = objectValue(value, "更新自定义 Agent 参数");
  return Object.freeze({ ...validatedProjectAgent(input), agentId: requiredString(input.agentId, "agentId") });
}

async function createProjectAgentForCurrentProject(value: unknown): Promise<BoardBootstrap> {
  assertTaskCapability();
  if (!currentProject) throw new Error("尚未选择项目");
  const input = validatedProjectAgent(value);
  if (!sameProject(input.projectPath, currentProject.cwd)) throw new Error("自定义 Agent 必须属于当前主进程工作区");
  return boardService.createProjectAgent(Object.freeze({ ...input, projectPath: currentProject.cwd }));
}

async function updateProjectAgentForCurrentProject(value: unknown): Promise<BoardBootstrap> {
  assertTaskCapability();
  if (!currentProject) throw new Error("尚未选择项目");
  const input = validatedUpdateProjectAgent(value);
  if (!sameProject(input.projectPath, currentProject.cwd)) throw new Error("自定义 Agent 必须属于当前主进程工作区");
  return boardService.updateProjectAgent(Object.freeze({ ...input, projectPath: currentProject.cwd }));
}

function validatedCreateSquad(value: unknown): CreateSquadInput {
  const input = objectValue(value, "创建 Squad 参数");
  return Object.freeze({
    name: textValue(input.name, "name"),
    description: textValue(input.description, "description"),
    leaderAgentId: textValue(input.leaderAgentId, "leaderAgentId"),
    memberAgentIds: stringArrayValue(input.memberAgentIds, "memberAgentIds"),
    leaderInstructions: textValue(input.leaderInstructions, "leaderInstructions"),
  });
}

function validatedUpdateSquad(value: unknown): UpdateSquadInput {
  const input = objectValue(value, "更新 Squad 参数");
  return Object.freeze({ ...validatedCreateSquad(input), squadId: requiredString(input.squadId, "squadId") });
}

function validatedAutopilotTemplate(value: unknown): CreateAutopilotInput["taskTemplate"] {
  const template = objectValue(value, "Autopilot taskTemplate");
  const priority = textValue(template.priority, "taskTemplate.priority");
  if (!TASK_PRIORITIES.includes(priority as CreateAutopilotInput["taskTemplate"]["priority"])) {
    throw new Error(`无效优先级: ${priority}`);
  }
  return Object.freeze({
    title: textValue(template.title, "taskTemplate.title"),
    description: textValue(template.description, "taskTemplate.description"),
    acceptanceCriteria: textValue(template.acceptanceCriteria, "taskTemplate.acceptanceCriteria"),
    priority: priority as CreateAutopilotInput["taskTemplate"]["priority"],
  });
}

function validatedCreateAutopilotTrigger(value: unknown): CreateAutopilotInput["trigger"] {
  const trigger = objectValue(value, "Autopilot trigger");
  if (trigger.kind === "manual") return Object.freeze({ kind: "manual" });
  if (trigger.kind === "webhook") return Object.freeze({ kind: "webhook" });
  if (trigger.kind === "schedule") {
    const intervalMinutes = trigger.intervalMinutes;
    if (typeof intervalMinutes !== "number" || !Number.isInteger(intervalMinutes) || intervalMinutes <= 0) {
      throw new Error("trigger.intervalMinutes 必须是正整数");
    }
    return Object.freeze({
      kind: "schedule",
      intervalMinutes,
      nextRunAt: textValue(trigger.nextRunAt, "trigger.nextRunAt"),
    });
  }
  throw new Error(`不支持的 Autopilot 触发类型: ${String(trigger.kind)}`);
}

function validatedCreateAutopilot(value: unknown): CreateAutopilotInput {
  const input = objectValue(value, "创建 Autopilot 参数");
  const executionTarget = validatedAutomatedExecutionTarget(input.executionTarget);
  const executionProfileId = validatedExecutionProfileId(input.executionProfileId, executionTarget);
  if (!executionProfileId) throw new Error("Autopilot 必须选择执行 Profile");
  if (executionProfileId === "codex.review") throw new Error("Autopilot 不能使用 codex.review");
  return Object.freeze({
    name: textValue(input.name, "name"),
    enabled: booleanValue(input.enabled, "enabled"),
    trigger: validatedCreateAutopilotTrigger(input.trigger),
    taskTemplate: validatedAutopilotTemplate(input.taskTemplate),
    projectPath: textValue(input.projectPath, "projectPath"),
    projectName: textValue(input.projectName, "projectName"),
    trusted: booleanValue(input.trusted, "trusted"),
    executionTarget,
    executionProfileId,
  });
}

function validatedUpdateAutopilot(value: unknown): UpdateAutopilotInput {
  const input = objectValue(value, "更新 Autopilot 参数");
  const base = validatedCreateAutopilot(input);
  const rawTrigger = objectValue(input.trigger, "Autopilot trigger");
  let trigger: UpdateAutopilotInput["trigger"];
  if (rawTrigger.kind === "webhook") {
    trigger = Object.freeze({ kind: "webhook", token: requiredString(rawTrigger.token, "trigger.token") });
  } else if (rawTrigger.kind === "manual") {
    trigger = Object.freeze({ kind: "manual" });
  } else if (rawTrigger.kind === "schedule") {
    const schedule = validatedCreateAutopilotTrigger(rawTrigger);
    if (schedule.kind !== "schedule") throw new Error("Autopilot schedule trigger 解析失败");
    trigger = schedule;
  } else {
    throw new Error(`不支持的 Autopilot 触发类型: ${String(rawTrigger.kind)}`);
  }
  return Object.freeze({ ...base, autopilotId: requiredString(input.autopilotId, "autopilotId"), trigger });
}

async function createAutopilotForCurrentProject(value: unknown): Promise<BoardBootstrap> {
  assertTaskCapability();
  if (!currentProject) throw new Error("尚未选择项目");
  const input = validatedCreateAutopilot(value);
  if (!sameProject(input.projectPath, currentProject.cwd)) throw new Error("Autopilot 项目必须与当前主进程工作区一致");
  const project = await getProjectMeta(currentProject);
  const bootstrap = await autopilotService.create(Object.freeze({
    ...input,
    projectPath: project.cwd,
    projectName: project.name,
    trusted: project.trusted,
  }));
  await notifyScheduleCapability();
  return bootstrap;
}

async function updateAutopilotForCurrentProject(value: unknown): Promise<BoardBootstrap> {
  assertTaskCapability();
  if (!currentProject) throw new Error("尚未选择项目");
  const input = validatedUpdateAutopilot(value);
  if (!sameProject(input.projectPath, currentProject.cwd)) throw new Error("Autopilot 项目必须与当前主进程工作区一致");
  await assertCurrentProjectAutopilot(input.autopilotId);
  const project = await getProjectMeta(currentProject);
  const bootstrap = await autopilotService.update(Object.freeze({
    ...input,
    projectPath: project.cwd,
    projectName: project.name,
    trusted: project.trusted,
  }));
  await notifyScheduleCapability();
  return bootstrap;
}

async function deleteAutopilot(autopilotId: string): Promise<BoardBootstrap> {
  assertTaskCapability();
  await assertCurrentProjectAutopilot(autopilotId);
  const bootstrap = await autopilotService.delete(autopilotId);
  await notifyScheduleCapability();
  return bootstrap;
}

async function createBoardTaskForCurrentProject(value: unknown): Promise<BoardBootstrap> {
  assertTaskCapability();
  const input = validatedCreateTask(value);
  if (input.projectPath === undefined) return boardService.createTask({ ...input, projectName: UNASSIGNED_PROJECT_NAME, trusted: false });
  if (!currentProject || currentProject.implicitDefault) throw new Error("尚未选择项目");
  if (!sameProject(input.projectPath, currentProject.cwd)) {
    throw new Error("任务项目必须与当前主进程工作区一致");
  }
  const project = await getProjectMeta(currentProject);
  return boardService.createTask(Object.freeze({
    ...input,
    projectPath: project.cwd,
    projectName: project.name,
    trusted: project.trusted,
  }));
}

async function launchTeamTaskForCurrentProject(value: unknown): Promise<BoardBootstrap> {
  assertTaskCapability();
  assertPiExecutionCapability();
  if (!currentProject) throw new Error("尚未选择项目");
  const input = validatedTeamLaunch(value);
  const project = await getProjectMeta(currentProject);
  const bootstrap = await agentTaskService.launchTeamTask(Object.freeze({
    ...input,
    projectPath: project.cwd,
    projectName: project.name,
    trusted: project.trusted,
  }));
  agentTaskRunner.notify();
  return bootstrap;
}

async function dispatchBoardTask(taskId: string): Promise<BoardBootstrap> {
  return updateInstallGate.run(() => dispatchAdmittedBoardTask(taskId));
}

async function dispatchAdmittedBoardTask(taskId: string): Promise<BoardBootstrap> {
  assertTaskCapability();
  const state = await boardStore.read();
  const task = state.tasks.find((candidate) => candidate.id === taskId);
  if (!task) throw new Error(`找不到任务: ${taskId}`);
  if (task.executionTarget.kind === "manual") throw new Error("手工任务由用户推进；如需自动执行，请编辑任务并选择 Workflow、Agent 或 Squad");
  if (!task.executionProfileId) throw new Error(`任务 ${task.id} 未选择执行 Profile`);
  const useCase = task.executionTarget.kind === "workflow"
    ? "workflow-step"
    : task.executionTarget.kind === "squad"
      ? "squad"
      : task.executionTarget.agentId === "lead" ? "coordinator" : "direct-agent";
  assertExecutionProfileAvailable(task.executionProfileId, useCase);
  if (task.executionTarget.kind === "workflow") return workflowOrchestrator.dispatch(taskId);
  if (task.executionTarget.kind === "agent") {
    const bootstrap = await agentTaskService.dispatchDirect(taskId);
    agentTaskRunner.notify();
    return bootstrap;
  }
  const bootstrap = await agentTaskService.dispatchSquad(taskId);
  agentTaskRunner.notify();
  return bootstrap;
}

function assertExecutionProfileAvailable(profileId: ExecutionProfileId, useCase: ExecutionUseCase): void {
  if (profileId === "pi.rpc") assertPiExecutionCapability();
  executionBackendRegistry.assertCompatible(profileId, useCase);
  executionBackendRegistry.resolve(profileId);
}

async function prepareAutopilotExecution(
  profileId: ExecutionProfileId,
  target: AutomatedExecutionTarget,
): Promise<void> {
  const settings = executionBackendSettingsService;
  if (!settings) throw new Error("执行环境设置服务尚未初始化");
  const definition = executionProfile(profileId);
  let snapshot: ExecutionBackendCatalogSnapshot;
  if (definition.backendId === "pi") {
    assertPiExecutionCapability();
    snapshot = settings.snapshot();
  } else {
    snapshot = await settings.retry(definition.backendId);
  }
  broadcast("execution-backend", snapshot);
  const useCase: ExecutionUseCase = target.kind === "workflow"
    ? "workflow-step"
    : target.kind === "squad"
      ? "squad"
      : target.agentId === "lead" ? "coordinator" : "autopilot";
  assertExecutionProfileAvailable(profileId, useCase);
}

async function dispatchCurrentProjectTask(taskId: string): Promise<BoardBootstrap> {
  await currentProjectTask(taskId);
  return dispatchBoardTask(taskId);
}

async function abortBoardTask(taskId: string): Promise<BoardBootstrap> {
  assertTaskCapability();
  const task = await currentProjectTask(taskId);
  if (task.activeRunId) return workflowOrchestrator.abort(taskId);
  if (task.activeAgentTaskId) return agentTaskRunner.abortTask(taskId);
  throw new Error("任务当前没有可中止的执行");
}

async function abortCompanionExecution(input: CompanionAbortExecutionInput): Promise<BoardBootstrap> {
  const state = await boardStore.read();
  const task = state.tasks.find((candidate) => candidate.id === input.taskId);
  if (!task) throw new Error(`找不到任务: ${input.taskId}`);
  const activeId = input.executionKind === "workflow" ? task.activeRunId : task.activeAgentTaskId;
  if (activeId !== input.executionId) throw new Error("active execution 已变化，请刷新 Task Room 后重试");
  return input.executionKind === "workflow"
    ? workflowOrchestrator.abort(input.taskId, input.executionId)
    : agentTaskRunner.abortTask(input.taskId, input.executionId);
}

function dataFromResponse<T>(response: PiResponse, command: string): T {
  if (!response.success) throw new Error(response.error);
  if (!("data" in response)) throw new Error(`Pi RPC 命令 ${command} 没有返回 data`);
  return response.data as T;
}

function numberValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function mapModel(model: Record<string, unknown>): ModelSummary {
  const provider = stringValue(model.provider);
  const id = stringValue(model.id);
  return Object.freeze({
    provider,
    id,
    name: stringValue(model.name) || id,
    contextWindow: numberValue(model.contextWindow),
    reasoning: Boolean(model.reasoning),
  });
}

function mapCommand(command: Record<string, unknown>): SlashCommandSummary {
  const sourceInfo =
    typeof command.sourceInfo === "object" && command.sourceInfo !== null
      ? (command.sourceInfo as Record<string, unknown>)
      : {};
  const rawSource = stringValue(command.source);
  const source = rawSource === "extension" || rawSource === "skill" ? rawSource : "prompt";
  return Object.freeze({
    name: stringValue(command.name),
    description: typeof command.description === "string" ? command.description : undefined,
    source,
    location: typeof sourceInfo.location === "string"
      ? sourceInfo.location
      : typeof sourceInfo.scope === "string"
        ? sourceInfo.scope
        : undefined,
    path: typeof sourceInfo.path === "string" ? sourceInfo.path : undefined,
  });
}

function mapSessionEntry(entry: Record<string, unknown>): SessionEntrySummary {
  return Object.freeze({
    id: stringValue(entry.id),
    parentId: typeof entry.parentId === "string" ? entry.parentId : null,
    type: stringValue(entry.type),
    timestamp: stringValue(entry.timestamp),
    message:
      typeof entry.message === "object" && entry.message !== null
        ? (entry.message as SessionEntrySummary["message"])
        : undefined,
  });
}


function mapSession(session: Awaited<ReturnType<typeof SessionManager.list>>[number]): SessionSummary {
  return Object.freeze({
    path: session.path,
    id: session.id,
    cwd: session.cwd,
    name: session.name,
    parentSessionPath: session.parentSessionPath,
    created: session.created.toISOString(),
    modified: session.modified.toISOString(),
    messageCount: session.messageCount,
    firstMessage: session.firstMessage,
  });
}

async function readGitBranch(cwd: string): Promise<string | undefined> {
  const dotGitPath = join(cwd, ".git");
  let headPath = join(dotGitPath, "HEAD");
  try {
    const dotGit = await stat(dotGitPath);
    if (dotGit.isFile()) {
      const pointer = (await readFile(dotGitPath, "utf8")).trim();
      if (!pointer.startsWith("gitdir:")) throw new Error(`${dotGitPath} 不是有效的 gitdir 指针`);
      headPath = join(resolve(cwd, pointer.slice("gitdir:".length).trim()), "HEAD");
    }
    const head = (await readFile(headPath, "utf8")).trim();
    return head.startsWith("ref: refs/heads/") ? head.slice("ref: refs/heads/".length) : head.slice(0, 8);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function getProjectMeta(project: CurrentProject): Promise<ProjectMeta> {
  return Object.freeze({
    cwd: project.cwd,
    name: basename(project.cwd) || project.cwd,
    branch: await readGitBranch(project.cwd),
    trusted: project.trusted,
    requiresTrust: hasTrustRequiringProjectResources(project.cwd),
    requiresSelection: project.implicitDefault,
  });
}

async function hydrate(): Promise<RuntimeBootstrap> {
  if (!currentProject) throw new Error("尚未选择项目");
  if (!runtime.running) {
    const interrupted = interruptedNativeSession;
    if (interrupted?.sessionId && sameProject(interrupted.cwd, currentProject.cwd)) {
      return restartRuntimePreservingSession(interrupted.sessionFile, interrupted.sessionId);
    }
    await startInteractiveRuntime(currentProject);
  }
  const selectedProject = currentProject;
  const scope = runtime.scope;
  if (!scope) throw new Error("Pi Runtime 没有可读取的运行代际");

  const [stateResponse, messagesResponse, modelsResponse, thinkingLevelsResponse, commandsResponse, statsResponse, entriesResponse] =
    await Promise.all([
      runtime.send({ type: "get_state" }),
      runtime.send({ type: "get_messages" }),
      runtime.send({ type: "get_available_models" }),
      runtime.send({ type: "get_available_thinking_levels" }),
      runtime.send({ type: "get_commands" }),
      runtime.send({ type: "get_session_stats" }),
      runtime.send({ type: "get_entries" }),
    ]);

  const state = dataFromResponse<RuntimeBootstrap["state"]>(stateResponse, "get_state");
  const messages = dataFromResponse<RpcMessagesData>(messagesResponse, "get_messages").messages;
  const models = dataFromResponse<RpcModelsData>(modelsResponse, "get_available_models").models.map(mapModel);
  const thinkingLevels = dataFromResponse<RpcThinkingLevelsData>(thinkingLevelsResponse, "get_available_thinking_levels").levels;
  const commands = dataFromResponse<RpcCommandsData>(commandsResponse, "get_commands").commands.map(mapCommand);
  const stats = dataFromResponse<RuntimeBootstrap["stats"]>(statsResponse, "get_session_stats");
  const entriesData = dataFromResponse<RpcEntriesData>(entriesResponse, "get_entries");
  const entries = Object.freeze(entriesData.entries.map(mapSessionEntry));
  const [sessions, persisted, project] = await Promise.all([
    SessionManager.list(selectedProject.cwd),
    stateStore.read(),
    getProjectMeta(selectedProject),
  ]);

  if (currentProject !== selectedProject || !runtime.scope || !sameRuntimeScope(scope, runtime.scope)) {
    throw new Error("会话在读取快照期间已切换，请刷新当前会话");
  }
  let submissions: RuntimeBootstrap["submissions"];
  let submissionError: string | undefined;
  try { submissions = await nativeSubmissionService.list(state.sessionId); }
  catch (cause) { submissionError = `提交回执无法读取：${errorMessage(cause)}`; }
  if (currentProject !== selectedProject || !runtime.scope || !sameRuntimeScope(scope, runtime.scope)) {
    throw new Error("会话在加载回执期间已切换，请刷新当前会话");
  }
  globalModelSelection = runtimeModelSelectionFromSession(state.model);

  return Object.freeze({
    scope: { ...scope, sessionId: state.sessionId, sessionFile: state.sessionFile },
    messageSequence: runtime.responseScope(messagesResponse)?.sequence,
    stateSequence: runtime.responseScope(stateResponse)?.sequence,
    statsSequence: runtime.responseScope(statsResponse)?.sequence,
    submissions,
    submissionError,
    project,
    recentProjects: persisted.recentProjects,
    state,
    messages: identifySnapshotMessages(messages as RuntimeBootstrap["messages"], entriesData.entries as unknown as SessionEntry[], entriesData.leafId, state.sessionId),
    models: Object.freeze(models),
    thinkingLevels: Object.freeze([...thinkingLevels]),
    commands: Object.freeze(commands),
    sessions: visibleInteractiveSessions(sessions.map(mapSession)),
    stats,
    entries,
    tree: sessionTreeSummary(entries, entriesData.entries),
    leafId: entriesData.leafId,
    piVersion: PI_VERSION,
  });
}

async function initializeRuntime(): Promise<RuntimeBootstrap> {
  capabilityHealth.set("pi", "loading");
  try {
    if (!currentProject) {
      const persisted = await stateStore.read();
      const requestedPath = resolve(persisted.lastProject ?? (app.isPackaged ? app.getPath("documents") : process.cwd()));
      const cwd = await canonicalProjectDirectory(requestedPath);
      const remembered = persisted.recentProjects.find(
        (project) => canonicalSessionPath(project.path) === canonicalSessionPath(requestedPath),
      );
      const identityUnchanged = canonicalSessionPath(requestedPath) === canonicalSessionPath(cwd);
      currentProject = Object.freeze({
        cwd,
        trusted: identityUnchanged && (remembered?.trusted ?? false),
        implicitDefault: persisted.lastProject === undefined,
      });
    }
    const bootstrap = await hydrate();
    capabilityHealth.set("pi", "ready");
    return bootstrap;
  } catch (cause) {
    capabilityHealth.set("pi", "error", errorMessage(cause));
    throw cause;
  }
}

function validatedSkinId(value: unknown): SkinId {
  if (!isSkinId(value)) throw new Error(`不支持的皮肤: ${String(value)}`);
  return value;
}

function skinArtworkDescriptor(record: StoredSkinArtwork): SkinArtworkDescriptor {
  return Object.freeze({
    skin: record.skin,
    url: `${SKIN_ARTWORK_SCHEME}://skin/${record.skin}?v=${encodeURIComponent(String(record.updatedAt))}`,
    updatedAt: record.updatedAt,
  });
}

async function initializeSkinArtwork(): Promise<readonly SkinArtworkDescriptor[]> {
  const records = await skinArtworkService.list();
  return Object.freeze(records.map(skinArtworkDescriptor));
}

async function chooseSkinArtwork(value: unknown): Promise<SkinArtworkDescriptor | null> {
  const skin = validatedSkinId(value);
  const options: Electron.OpenDialogOptions = {
    title: `为 ${skin} 皮肤选择背景图片`,
    buttonLabel: "使用此图片",
    properties: ["openFile"],
    filters: [{ name: "背景图片（最大 25 MB）", extensions: ["png", "jpg", "jpeg", "webp"] }],
  };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);
  const path = result.filePaths[0];
  if (result.canceled || !path) return null;
  return skinArtworkDescriptor(await skinArtworkService.install(skin, path));
}

function registerSkinArtworkProtocol(): void {
  protocol.handle(SKIN_ARTWORK_SCHEME, async (request) => {
    if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
    const url = new URL(request.url);
    const skinValue = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    if (url.hostname !== "skin" || !isSkinId(skinValue)) {
      return new Response("Invalid skin artwork request", { status: 400 });
    }
    const artwork = await skinArtworkService.find(skinValue);
    if (!artwork) return new Response("Skin artwork not found", { status: 404 });
    return net.fetch(pathToFileURL(artwork.path).toString());
  });
}

async function chooseProject(): Promise<ProjectSelection | null> {
  const options: Electron.OpenDialogOptions = {
    title: "选择 Pi 工作目录",
    buttonLabel: "打开项目",
    properties: ["openDirectory", "createDirectory"],
  };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);
  const selectedPath = result.filePaths[0];
  if (result.canceled || !selectedPath) return null;
  const path = await canonicalProjectDirectory(selectedPath);
  return Object.freeze({
    path,
    name: basename(path) || path,
    requiresTrust: hasTrustRequiringProjectResources(path),
  });
}

async function confirmTrustEscalation(resolvedPath: string): Promise<boolean | null> {
  const persisted = await stateStore.read();
  const remembered = persisted.recentProjects.find(
    (project) => canonicalSessionPath(project.path) === canonicalSessionPath(resolvedPath),
  );
  if (remembered?.trusted) return true;
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("无法显示项目信任确认窗口，已拒绝信任模式启动");
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "确认信任项目",
    message: "以信任模式打开该项目？",
    detail: `${resolvedPath}\n\n信任模式会让 Pi 以 --approve 运行，自动执行该项目内的命令与扩展。请仅对来源可信的项目启用。`,
    buttons: ["取消", "以受限模式打开", "信任并打开"],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  });
  if (response === 0) return null;
  return response === 2;
}

async function openProject(path: string, trusted: boolean): Promise<RuntimeBootstrap> {
  const resolvedPath = await canonicalProjectDirectory(path);
  capabilityHealth.set("pi", "loading");
  try {
    interruptedNativeSession = undefined;
    await runtime.stop();
    interactiveCommandRouter?.release();
    await stateStore.recordProject(resolvedPath, trusted);
    currentProject = Object.freeze({ cwd: resolvedPath, trusted, implicitDefault: false });
    if (capabilityHealth.snapshot().task.state === "ready") {
      await boardService.updateProjectTrust(resolvedPath, trusted);
      if (!trusted) await revokeProjectExecutions(resolvedPath);
    }
    await startInteractiveRuntime(currentProject);
    const bootstrap = await hydrate();
    capabilityHealth.set("pi", "ready");
    return bootstrap;
  } catch (cause) {
    capabilityHealth.set("pi", "error", errorMessage(cause));
    throw cause;
  }
}

function canonicalSessionPath(path: string): string {
  return pathComparisonKey(path);
}

function sameProject(left: string, right: string): boolean {
  return pathComparisonKey(resolve(left)) === pathComparisonKey(resolve(right));
}

async function resolveProjectTrust(projectPath: string): Promise<boolean> {
  if (currentProject && sameProject(currentProject.cwd, projectPath)) return currentProject.trusted;
  const persisted = await stateStore.read();
  return persisted.recentProjects.find((project) => sameProject(project.path, projectPath))?.trusted ?? false;
}

function assertCurrentProjectPath(projectPath: string, subject: string): void {
  if (!currentProject) throw new Error("尚未选择项目");
  if (!sameProject(projectPath, currentProject.cwd)) throw new Error(`${subject}不属于当前项目，请先打开对应项目`);
}

async function currentProjectTask(taskId: string): Promise<KanbanTask> {
  const state = await boardStore.read();
  const task = state.tasks.find((candidate) => candidate.id === taskId);
  if (!task) throw new Error(`找不到任务: ${taskId}`);
  if (task.projectPath) assertCurrentProjectPath(task.projectPath, "任务");
  return task;
}

async function assertCurrentProjectAutopilot(autopilotId: string): Promise<void> {
  const state = await boardStore.read();
  const autopilot = state.autopilots.find((candidate) => candidate.id === autopilotId);
  if (!autopilot) throw new Error(`找不到 Autopilot: ${autopilotId}`);
  assertCurrentProjectPath(autopilot.projectPath, "Autopilot");
}

async function revokeProjectExecutions(projectPath: string): Promise<void> {
  const state = await boardStore.read();
  const activeTasks = state.tasks.filter((task) => task.projectPath && sameProject(task.projectPath, projectPath));
  for (const task of activeTasks) {
    if (task.activeRunId) await workflowOrchestrator.abort(task.id);
    else if (task.activeAgentTaskId) await agentTaskRunner.abortTask(task.id);
  }
}

async function canonicalProjectDirectory(path: string): Promise<string> {
  const canonical = await canonicalExistingPath(path);
  const metadata = await stat(canonical);
  if (!metadata.isDirectory()) throw new Error(`项目路径不是目录: ${canonical}`);
  return canonical;
}

function piAgentDir(): string {
  const override = process.env.PI_CODING_AGENT_DIR;
  if (override) return resolve(override.replace(/^~(?=$|[\\/])/, homedir()));
  return join(homedir(), ".pi", "agent");
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (cause) {
    if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT") return false;
    throw cause;
  }
}

function inspectPiSkillFolder(path: string) {
  const result = loadSkillsFromDir({ dir: path, source: "stella-folder-import" });
  const manifest = join(path, "SKILL.md");
  const skill = result.skills.find((candidate) => pathComparisonKey(candidate.filePath) === pathComparisonKey(manifest));
  if (!skill) {
    const detail = result.diagnostics.map((diagnostic) => diagnostic.message).join("；");
    throw new Error(`SKILL.md 未通过 Pi 校验${detail ? `：${detail}` : ""}`);
  }
  return Object.freeze({ name: skill.name, description: skill.description });
}

let builtinModelProviderIdsPromise: Promise<ReadonlySet<string>> | undefined;

function builtinModelProviderIds(): Promise<ReadonlySet<string>> {
  builtinModelProviderIdsPromise ??= ModelRuntime.create({ modelsPath: null, allowModelNetwork: false })
    .then((modelRuntime) => new Set(modelRuntime.getProviders().map((provider) => provider.id)));
  return builtinModelProviderIdsPromise;
}

async function inspectModelCatalog(): Promise<ModelCatalogInspection> {
  const agentDir = piAgentDir();
  const [modelRuntime, builtInIds] = await Promise.all([
    ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
      allowModelNetwork: false,
    }),
    builtinModelProviderIds(),
  ]);
  const credentials = new Map((await modelRuntime.listCredentials()).map((credential) => [credential.providerId, credential.type]));
  return Object.freeze({
    providers: Object.freeze(modelRuntime.getProviders().map((provider) => {
      const status = modelRuntime.getProviderAuthStatus(provider.id);
      return Object.freeze({
        id: provider.id,
        name: provider.name,
        builtIn: builtInIds.has(provider.id),
        configured: status.configured,
        authSource: status.source,
        authLabel: status.label ?? provider.auth.apiKey?.name ?? provider.auth.oauth?.name,
        credentialType: credentials.get(provider.id),
        supportsApiKey: Boolean(provider.auth.apiKey),
        supportsOAuth: Boolean(provider.auth.oauth),
        catalogModelCount: modelRuntime.getModels(provider.id).length,
      });
    })),
    error: modelRuntime.getError(),
  });
}

async function captureCurrentSession(): Promise<RuntimeSessionResumeTarget | undefined> {
  if (!currentProject || !runtime.running) return undefined;
  const session = dataFromResponse<RuntimeBootstrap["state"]>(
    await runtime.send({ type: "get_state" }),
    "get_state",
  );
  if (session.isStreaming || session.isCompacting || session.pendingMessageCount > 0) {
    throw new Error("Pi 正在生成、压缩上下文或处理队列消息；请等待当前操作完成后再修改模型配置");
  }
  return Object.freeze({
    ...(session.sessionFile ? { sessionPath: session.sessionFile } : {}),
    ...(session.sessionId ? { sessionId: session.sessionId } : {}),
  });
}

async function restartRuntimePreservingSession(sessionPath: string | undefined, sessionId?: string, selection?: Pick<PiRuntimeStartOptions, "provider" | "model" | "thinking">): Promise<RuntimeBootstrap> {
  if (!currentProject) throw new Error("尚未选择项目");
  capabilityHealth.set("pi", "loading");
  try {
    // Pi reports the future JSONL path even before an empty session has written
    // its first record. Passing that non-existent path via --session creates a
    // new ID, so resume unsaved sessions by their exact ID instead.
    const persistedSessionPath = sessionPath && await pathExists(sessionPath) ? sessionPath : undefined;
    await runtime.stop();
    interactiveCommandRouter?.release();
    await startInteractiveRuntime({
      ...currentProject,
      ...selection,
      sessionPath: persistedSessionPath,
      sessionId: persistedSessionPath ? undefined : sessionId,
    });
    const bootstrap = await hydrate();
    capabilityHealth.set("pi", "ready");
    return bootstrap;
  } catch (cause) {
    capabilityHealth.set("pi", "error", errorMessage(cause));
    throw cause;
  }
}

async function restartRuntimeAfterModelConfigurationChange(session: RuntimeSessionResumeTarget | undefined): Promise<void> {
  await restartRuntimePreservingSession(session?.sessionPath, session?.sessionId);
}

async function chooseInstallAndReloadPiSkill(event: IpcMainInvokeEvent, scopeValue: unknown): Promise<PiSkillInstallResult> {
  assertMainWindowFrame(event);
  assertPiExecutionCapability();
  if (!isPiSkillInstallScope(scopeValue)) throw new Error(`不支持的 Skill 安装范围：${String(scopeValue)}`);
  if (!currentProject || currentProject.implicitDefault) throw new Error("请先选择项目，再添加 Pi Skill");
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Stella 主窗口不可用，无法选择 Skill 文件夹");
  const selectedProject = currentProject;

  const selection = await dialog.showOpenDialog(mainWindow, {
    title: "选择包含 SKILL.md 的 Skill 文件夹",
    buttonLabel: "选择 Skill 文件夹",
    properties: ["openDirectory"],
  });
  if (selection.canceled) return Object.freeze({ cancelled: true });
  const sourceFolder = selection.filePaths[0];
  if (!sourceFolder) throw new Error("文件夹选择器没有返回路径");

  return nativeOperations.run(async () => {
    if (currentProject !== selectedProject) throw new Error("选择 Skill 文件夹期间项目已切换；尚未安装，请在当前项目重新选择");
    assertPiExecutionCapability();
    const project = selectedProject;
    const lease = await workspaceAdmission.acquireInteractive(project.cwd, {
      id: randomUUID(),
      kind: "interactive",
      label: "Pi Skill 安装与热加载",
    });
    try {
      const sessionState = dataFromResponse<RuntimeBootstrap["state"]>(
        await runtime.send({ type: "get_state" }),
        "get_state",
      );
      if (sessionState.isStreaming || sessionState.isCompacting || sessionState.pendingMessageCount > 0) {
        throw new Error("Pi 正在生成或压缩上下文；请等待当前操作完成后再添加 Skill");
      }
      const existing = await agentSkillService.discover(project.cwd, project.trusted);
      const skill = await piSkillInstaller.installFolder({
        sourceFolder,
        scope: scopeValue,
        projectPath: project.cwd,
        projectTrusted: project.trusted,
        existingSkillNames: existing.names,
      });
      await restartRuntimePreservingSession(sessionState.sessionFile, sessionState.sessionId);
      return Object.freeze({
        cancelled: false,
        skill,
        reloadedAt: new Date().toISOString(),
      });
    } finally {
      lease.release();
    }
  });
}

async function mutateModelConfiguration(mutation: () => Promise<void>) {
  return nativeOperations.run(async () => {
    if (!interactiveCommandRouter) throw new Error("Interactive command router 尚未初始化");
    return interactiveCommandRouter.runRuntimeMaintenance(() => (
      executeModelConfigurationTransaction(
        {
          createCheckpoint: () => modelConfigurationService.createCheckpoint(),
          restoreCheckpoint: (checkpoint, expectedCurrent) =>
            modelConfigurationService.restoreCheckpoint(checkpoint, expectedCurrent),
          captureSession: captureCurrentSession,
          restartRuntime: restartRuntimeAfterModelConfigurationChange,
          snapshot: () => modelConfigurationService.snapshot(),
        },
        mutation,
      )
    ));
  });
}

function allowedRevealRoots(): readonly string[] {
  const roots = [piAgentDir(), app.getPath("userData"), tmpdir(), ...artifactReadDirectories];
  if (currentProject) roots.push(currentProject.cwd);
  return Object.freeze(roots);
}

async function openTaskSession(value: unknown): Promise<RuntimeBootstrap> {
  assertTaskCapability();
  assertPiExecutionCapability();
  const state = await boardStore.read();
  const input = validatedOpenTaskSession(value);
  const task = state.tasks.find((candidate) => candidate.id === input.taskId);
  if (!task) throw new Error(`找不到任务: ${input.taskId}`);
  assertCurrentProjectPath(requireTaskProject(task), "任务");
  const target = resolveTaskSessionTarget(state, input, canonicalSessionPath);
  const trusted = await resolveProjectTrust(target.projectPath);
  const requestedProjectPath = resolve(target.projectPath);
  const projectPath = await canonicalExecutionProjectPath(requestedProjectPath, trusted);
  const project = await stat(projectPath);
  if (!project.isDirectory()) throw new Error(`任务项目路径不是目录: ${projectPath}`);
  const sessionPath = await canonicalExistingPath(target.sessionPath);
  const session = await stat(sessionPath);
  if (!session.isFile()) throw new Error(`任务 session 不是文件: ${sessionPath}`);
  capabilityHealth.set("pi", "loading");
  try {
    await runtime.stop();
    interactiveCommandRouter?.release();
    currentProject = Object.freeze({ cwd: projectPath, trusted, implicitDefault: false });
    await stateStore.recordProject(currentProject.cwd, currentProject.trusted);
    await boardService.updateProjectTrust(projectPath, trusted);
    if (!trusted) await revokeProjectExecutions(projectPath);
    await startInteractiveRuntime({ ...currentProject, sessionPath });
    const bootstrap = await hydrate();
    capabilityHealth.set("pi", "ready");
    return bootstrap;
  } catch (cause) {
    capabilityHealth.set("pi", "error", errorMessage(cause));
    throw cause;
  }
}

async function refreshPiCapability(): Promise<RuntimeBootstrap> {
  try {
    const bootstrap = await hydrate();
    capabilityHealth.set("pi", "ready");
    return bootstrap;
  } catch (cause) {
    capabilityHealth.set("pi", "error", errorMessage(cause));
    throw cause;
  }
}

async function startScheduleCapability(): Promise<void> {
  if (capabilityHealth.snapshot().task.state !== "ready") {
    capabilityHealth.set("schedule", "error", "Task Control 未就绪，Schedule 无法启动");
    return;
  }
  await capabilityHealth.run("schedule", () => scheduleRunner.start());
}

async function notifyScheduleCapability(): Promise<void> {
  if (capabilityHealth.snapshot().schedule.state !== "ready") return;
  try {
    await scheduleRunner.notify();
  } catch (cause) {
    capabilityHealth.set("schedule", "error", errorMessage(cause));
  }
}

async function startWebhookCapability(): Promise<void> {
  if (capabilityHealth.snapshot().task.state !== "ready") {
    capabilityHealth.set("webhook", "error", "Task Control 未就绪，Webhook 无法启动");
    return;
  }
  await capabilityHealth.run("webhook", async () => { await webhookServer.start(); });
}

async function initializeTaskCapability(): Promise<void> {
  capabilityHealth.set("task", "loading");
  try {
    await companionGateway?.stop();
    boardStore = new BoardStore(join(app.getPath("userData"), "board", "board.json"));
    await boardStore.initialize();
    companionCommandReceiptStore = new CompanionCommandReceiptStore(join(app.getPath("userData"), "companion", "command-receipts.json"));
    await companionCommandReceiptStore.initialize();
    companionPairingStore = new CompanionPairingStore(join(app.getPath("userData"), "companion", "devices.json"));
    await companionPairingStore.initialize(hostname());
    const companionHost = await companionPairingStore.host(app.getVersion());
    companionCommandService = new CompanionCommandService({
      repository: boardStore,
      catalog: BUILTIN_ORCHESTRATION_CATALOG,
      receipts: companionCommandReceiptStore,
      handlers: {
        addComment: (input) => updateInstallGate.run(async () => {
          const bootstrap = await agentTaskService.addComment(input);
          agentTaskRunner.notify();
          return bootstrap;
        }),
        resolveGate: (input) => updateInstallGate.run(() => workflowOrchestrator.resolveGate(input)),
        reviewExecution: (input) => updateInstallGate.run(() => executionReviewService.review(input)),
        abortExecution: (input) => updateInstallGate.run(() => abortCompanionExecution(input)),
      },
    });
    companionControlPlane = new MainCompanionControlPlane({
      repository: boardStore,
      host: companionHost,
      commands: companionCommandService,
    });
    companionGateway = new CompanionGateway({
      controlPlane: companionControlPlane,
      pairingStore: companionPairingStore,
      host: companionHost,
      port: companionPortFromEnvironment(process.env.STELLA_COMPANION_PORT),
      emitChanged: (status) => broadcast("companion", { type: "gateway-status", status }),
    });
    const emitSnapshot = (bootstrap: BoardBootstrap): void => emitBoardEvent({ type: "snapshot", bootstrap });
    boardService = new BoardService({
      repository: boardStore,
      catalog: BUILTIN_ORCHESTRATION_CATALOG,
      emitChanged: emitSnapshot,
      projectIdentity: pathComparisonKey,
    });
    executionBackendRegistry = new ExecutionBackendRegistry({
      backends: [
        new PiRpcExecutionAdapter({
          runtimeFactory: agentTaskRuntimeFactory,
          globalModel: () => globalModelSelection,
          coordinatorExtensionPath: join(app.getAppPath(), "resources", "extensions", "coordinator-action.ts"),
          skills: agentSkillService,
          backendVersion: () => PI_VERSION,
        }),
        new CodexExecExecutionAdapter({ copyText: (value) => clipboard.writeText(value) }),
        new ClaudePrintExecutionAdapter({ copyText: (value) => clipboard.writeText(value) }),
      ],
    });
    executionBackendSettingsService = new ExecutionBackendSettingsService({
      stateStore,
      registry: executionBackendRegistry,
    });
    const executionBackendSnapshot = await executionBackendSettingsService.initialize();
    broadcast("execution-backend", executionBackendSnapshot);
    externalExecutionService = new ExternalExecutionService({
      sources: [
        new ClaudeExternalExecutionSource({
          configuration: () => {
            const settings = executionBackendSettingsService;
            if (!settings) throw new Error("Claude CLI 设置尚未初始化");
            return settings.configuration("claude");
          },
          copyText: (value) => clipboard.writeText(value),
          cwd: app.getPath("home"),
        }),
        new CodexExternalExecutionSource({
          configuration: () => {
            const settings = executionBackendSettingsService;
            if (!settings) throw new Error("Codex CLI 设置尚未初始化");
            return settings.configuration("codex");
          },
          copyText: (value) => clipboard.writeText(value),
          cwd: app.getPath("home"),
        }),
      ],
      repository: boardStore,
      boardService,
      resolveProjectTrust,
    });
    companionControlPlane.attachExternalExecutions(externalExecutionService);
    const currentFolderExecutionWorkspace = new CurrentFolderExecutionWorkspace({
      admission: workspaceAdmission,
      resolveProjectTrust,
      resolveProjectPath: canonicalExecutionProjectPath,
    });
    const isolatedWorktreeExecutionWorkspace = new IsolatedWorktreeExecutionWorkspace({
      workspaceRoot: join(app.getPath("userData"), "execution-worktrees"),
      resolveProjectTrust,
      resolveProjectPath: canonicalExecutionProjectPath,
    });
    const executionWorkspace = new RoutedExecutionWorkspace(
      currentFolderExecutionWorkspace,
      isolatedWorktreeExecutionWorkspace,
    );
    const executionCapacity = new ExecutionCapacity(executionConcurrencyFromEnvironment());
    workflowOrchestrator = new WorkflowOrchestrator({
      repository: boardStore,
      catalog: BUILTIN_ORCHESTRATION_CATALOG,
      backendRegistry: executionBackendRegistry,
      emitBoardEvent,
      workspace: executionWorkspace,
      capacity: executionCapacity,
    });
    agentTaskService = new AgentTaskService({
      repository: boardStore,
      catalog: BUILTIN_ORCHESTRATION_CATALOG,
      emitChanged: emitSnapshot,
      skills: agentSkillService,
      assertExecutionProfileAvailable,
    });
    executionReviewService = new ExecutionReviewService({
      repository: boardStore,
      catalog: BUILTIN_ORCHESTRATION_CATALOG,
      emitChanged: emitSnapshot,
    });
    squadService = new SquadService({
      repository: boardStore,
      catalog: BUILTIN_ORCHESTRATION_CATALOG,
      emitChanged: emitSnapshot,
      projectIdentity: pathComparisonKey,
    });
    autopilotService = new AutopilotService({
      repository: boardStore,
      catalog: BUILTIN_ORCHESTRATION_CATALOG,
      dispatchTask: dispatchBoardTask,
      prepareExecution: prepareAutopilotExecution,
      emitChanged: emitSnapshot,
    });
    scheduleRunner = new ScheduleRunner({
      repository: boardStore,
      autopilotService,
      emitBoardEvent,
    });
    webhookServer = new WebhookServer({
      autopilotService,
      emitBoardEvent,
      port: webhookPortFromEnvironment(process.env.STELLA_WEBHOOK_PORT),
      maxBodyBytes: webhookMaxBytesFromEnvironment(process.env.STELLA_WEBHOOK_MAX_BYTES),
    });
    agentTaskRunner = new AgentTaskRunner({
      service: agentTaskService,
      backendRegistry: executionBackendRegistry,
      emitBoardEvent,
      workspace: executionWorkspace,
      capacity: executionCapacity,
    });
    if (currentProject) await boardService.updateProjectTrust(currentProject.cwd, currentProject.trusted);
    agentTaskRunner.start();
    try {
      await companionGateway.start();
    } catch (cause) {
      console.error("Companion Gateway failed to start; Task Control remains available", cause);
    }
    capabilityHealth.set("task", "ready");
    await Promise.all([startScheduleCapability(), startWebhookCapability()]);
  } catch (cause) {
    const message = errorMessage(cause);
    capabilityHealth.set("task", "error", message);
    capabilityHealth.set("schedule", "error", `Task Control 初始化失败：${message}`);
    capabilityHealth.set("webhook", "error", `Task Control 初始化失败：${message}`);
  }
}

async function retryCapability(name: CapabilityName): Promise<CapabilityHealthSnapshot> {
  if (name === "pi") {
    try {
      await nativeOperations.run(initializeRuntime);
    } catch {
      // initializeRuntime 已把精确错误写入 Capability Health。
    }
  } else if (name === "task") {
    taskCapabilityInitialization = initializeTaskCapability();
    await taskCapabilityInitialization;
  } else if (name === "schedule") {
    await startScheduleCapability();
  } else {
    await startWebhookCapability();
  }
  return capabilityHealth.snapshot();
}

async function executionBackendSettings(): Promise<ExecutionBackendSettingsService> {
  await taskCapabilityInitialization;
  if (!executionBackendSettingsService) {
    const health = capabilityHealth.snapshot().task;
    throw new Error(`执行后端设置尚未就绪：${health.error ?? health.state}`);
  }
  return executionBackendSettingsService;
}

async function companionGatewayService(): Promise<CompanionGateway> {
  await taskCapabilityInitialization;
  if (!companionGateway) throw new Error("Companion Gateway 尚未初始化");
  return companionGateway;
}

function registerIpcHandlers(): void {
  ipcMain.handle("stella:app-update:get", (event) => { assertMainWindowFrame(event); return appUpdateService.snapshot(); });
  ipcMain.handle("stella:app-update:check", (event) => { assertMainWindowFrame(event); return appUpdateService.check(); });
  ipcMain.handle("stella:app-update:download", (event) => { assertMainWindowFrame(event); return appUpdateService.download(); });
  ipcMain.handle("stella:app-update:cancel", (event) => { assertMainWindowFrame(event); return appUpdateService.cancelDownload(); });
  ipcMain.handle("stella:app-update:install", (event) => { assertMainWindowFrame(event); return appUpdateService.install(); });
  ipcMain.handle("stella:app-update:auto-check", (event, value: unknown) => { assertMainWindowFrame(event); return appUpdateService.setAutoCheck(value); });
  ipcMain.handle("stella:sol:get", (event) => {
    assertMainWindowFrame(event);
    return solModeService.snapshot();
  });
  ipcMain.handle("stella:sol:apply", (event, value: unknown) => {
    assertMainWindowFrame(event);
    const config = parseSolModeConfig(value);
    // Reject before joining the operation queue: never apply a user's old choice later after a long bash finishes.
    interactiveCommandRouter?.assertMaintenanceAvailable();
    return nativeOperations.run(async () => {
      if (!interactiveCommandRouter || !currentProject) throw new Error("请先打开 Pi 工作区");
      return interactiveCommandRouter.runRuntimeMaintenance(async () => {
        const session = await captureCurrentSession();
        const before = runtime.running ? dataFromResponse<RuntimeBootstrap["state"]>(await runtime.send({ type: "get_state" }), "get_state") : undefined;
        if (config.enabled && config.evidencePreservingReducer && runtime.running) {
          const available = dataFromResponse<RpcModelsData>(await runtime.send({ type: "get_available_models" }), "get_available_models").models;
          if (!available.some((model) => model.provider === config.reducerProvider && model.id === config.reducerModel)) {
            throw new Error("辅助模型不在当前 Pi 可用模型列表中；请先在模型配置页完成配置");
          }
        }
        await solModeService.configure(config);
        const target = session ?? (interruptedNativeSession ? { sessionPath: interruptedNativeSession.sessionFile, sessionId: interruptedNativeSession.sessionId } : undefined);
        await restartRuntimePreservingSession(target?.sessionPath, target?.sessionId, before ? {
          ...runtimeModelSelectionFromSession(before.model), thinking: before.thinkingLevel,
        } : undefined);
        return solModeService.snapshot();
      });
    });
  });
  ipcMain.handle("stella:capabilities", () => capabilityHealth.snapshot());
  ipcMain.handle("stella:pi-version:check", (event) => {
    assertMainWindowFrame(event);
    return piVersionService.check();
  });
  ipcMain.handle("stella:pi-version:sync", (event) => {
    assertMainWindowFrame(event);
    return piVersionService.sync();
  });
  ipcMain.handle("stella:capability:retry", (_event, name: unknown) => retryCapability(validatedCapabilityName(name)));
  ipcMain.handle("stella:execution-backends:initialize", async () => (await executionBackendSettings()).snapshot());
  ipcMain.handle("stella:execution-backends:configure", async (_event, input: unknown) => {
    const snapshot = await (await executionBackendSettings()).configure(validatedExecutionBackendConfiguration(input));
    broadcast("execution-backend", snapshot);
    return snapshot;
  });
  ipcMain.handle("stella:execution-backends:retry", async (_event, backendId: unknown) => {
    if (!isExecutionBackendId(backendId)) throw new Error(`未知执行后端: ${String(backendId)}`);
    const snapshot = await (await executionBackendSettings()).retry(backendId);
    broadcast("execution-backend", snapshot);
    return snapshot;
  });
  ipcMain.handle("stella:companion:status", async () => (await companionGatewayService()).status());
  ipcMain.handle("stella:companion:create-pairing-offer", async (event) => {
    assertMainWindowFrame(event);
    return (await companionGatewayService()).createPairingOffer();
  });
  ipcMain.handle("stella:companion:revoke-device", async (event, deviceId: unknown) => {
    assertMainWindowFrame(event);
    return (await companionGatewayService()).revokeDevice(requiredString(deviceId, "Companion deviceId"));
  });
  ipcMain.handle("stella:external-executions:refresh", async (_event, value: unknown) => {
    assertTaskCapability();
    const requested = validatedExternalExecutionScope(value);
    const scope = requested.kind === "all"
      ? requested
      : Object.freeze({ kind: "project" as const, projectPath: await canonicalExistingPath(requested.projectPath) });
    return externalExecutionService.refresh(scope);
  });
  ipcMain.handle("stella:external-executions:import", async (_event, value: unknown) => {
    assertTaskCapability();
    return externalExecutionService.import(validatedExternalExecutionReference(value));
  });
  ipcMain.handle("stella:external-executions:continue", async (_event, value: unknown) => {
    assertTaskCapability();
    return externalExecutionService.continue(validatedExternalExecutionReference(value));
  });
  ipcMain.handle("stella:external-executions:details", async (_event, value: unknown) => {
    assertTaskCapability();
    return externalExecutionService.details(validatedExternalExecutionReference(value));
  });
  ipcMain.handle("stella:initialize", () => nativeOperations.run(initializeRuntime));
  ipcMain.handle("stella:refresh", () => nativeOperations.run(refreshPiCapability));
  ipcMain.handle("stella:command", (event, value: unknown) => {
    assertMainWindowFrame(event);
    const command = validatedPiCommand(value);
    const execute = async () => {
      assertPiExecutionCapability();
      if (!currentProject) throw new Error("尚未选择项目");
      if (!interactiveCommandRouter) throw new Error("Interactive command router 尚未初始化");
      return interactiveCommandRouter.send(command, currentProject.cwd);
    };
    // Cancellation must interrupt a long bash/compaction; it cannot wait behind it.
    return command.type === "abort" || command.type === "abort_bash" || command.type === "abort_retry" || command.type === "get_session_stats"
      ? execute() : nativeOperations.run(execute);
  });
  ipcMain.handle("stella:native-submit", (event, value: unknown) => nativeOperations.run(async () => {
    assertMainWindowFrame(event);
    assertPiExecutionCapability();
    const input = objectValue(value, "原生提交");
    const command = validatedPiCommand(input.command);
    if (command.type !== "prompt" && command.type !== "steer" && command.type !== "follow_up") throw new Error("原生提交只允许对话输入");
    return nativeSubmissionService.submit({ id: requiredString(input.id, "提交 ID"), sessionId: requiredString(input.sessionId, "Session ID"), command });
  }));
  ipcMain.handle("stella:native-submissions", (event, sessionId: unknown) => {
    assertMainWindowFrame(event);
    return nativeSubmissionService.list(requiredString(sessionId, "Session ID"));
  });
  ipcMain.handle("stella:native-diagnostics:export", async (event, value: unknown) => {
    assertMainWindowFrame(event);
    const layout = validateDiagnosticLayout(value);
    const scope = runtime.scope ?? interruptedNativeSession;
    const receipts = scope?.sessionId ? await nativeSubmissionService.list(scope.sessionId) : [];
    const snapshot = { ...nativeDiagnostics.snapshot(app.getVersion(), PI_VERSION, scope, layout, receipts), runtimeConnected: runtime.running };
    const choice = await dialog.showSaveDialog({ title: "导出本机诊断（不包含对话正文或密钥）", defaultPath: `stella-diagnostics-${new Date().toISOString().replace(/[:.]/g, "-")}.json`, filters: [{ name: "JSON 诊断", extensions: ["json"] }] });
    if (choice.canceled || !choice.filePath) return null;
    await new AtomicJsonFile(choice.filePath).write(snapshot);
    // This exact path was authorized by the native save dialog. Reveal it here;
    // do not widen the renderer's general-purpose project path permissions.
    try { shell.showItemInFolder(choice.filePath); }
    catch (cause) { return { path: choice.filePath, revealError: errorMessage(cause) }; }
    return { path: choice.filePath };
  });
  ipcMain.handle("stella:extension-response", (_event, response: unknown) => {
    assertPiExecutionCapability();
    return runtime.respondToExtension(validatedExtensionResponse(response));
  });
  ipcMain.handle("stella:choose-project", () => chooseProject());
  ipcMain.handle("stella:projects:initialize", (event) => {
    assertMainWindowFrame(event);
    return projectRegistryService.initialize();
  });
  ipcMain.handle("stella:projects:add", (event, input: unknown) => {
    assertMainWindowFrame(event);
    return projectRegistryService.add(input);
  });
  ipcMain.handle("stella:projects:update", (event, input: unknown) => {
    assertMainWindowFrame(event);
    return projectRegistryService.update(input);
  });
  ipcMain.handle("stella:skin-artwork:initialize", () => initializeSkinArtwork());
  ipcMain.handle("stella:skin-artwork:choose", (_event, skin: unknown) => chooseSkinArtwork(skin));
  ipcMain.handle("stella:skin-artwork:reset", async (_event, skin: unknown) => {
    await skinArtworkService.reset(validatedSkinId(skin));
  });
  ipcMain.handle("stella:open-project", async (_event, path: unknown, trusted: unknown) => {
    if (typeof trusted !== "boolean") throw new Error("项目 trusted 参数必须是布尔值");
    const projectPath = await canonicalProjectDirectory(requiredString(path, "项目路径"));
    const trustDecision = trusted ? await confirmTrustEscalation(projectPath) : false;
    if (trustDecision === null) return null;
    const grantTrust = trustDecision;
    return nativeOperations.run(() => openProject(projectPath, grantTrust));
  });
  ipcMain.handle("stella:local-path:inspect", (event, path: unknown) => {
    assertMainWindowFrame(event);
    return localPathService.inspect(path);
  });
  ipcMain.handle("stella:local-file:preview", (event, path: unknown) => {
    assertMainWindowFrame(event);
    return localFilePreviewService.read(path);
  });
  ipcMain.handle("stella:artifact-directory:choose", (event) => {
    assertMainWindowFrame(event);
    return artifactLibraryService.choose();
  });
  ipcMain.handle("stella:artifact-directory:list", (event, path: unknown) => {
    assertMainWindowFrame(event);
    return artifactLibraryService.list(path);
  });
  ipcMain.handle("stella:artifact-link:resolve", (event, request: unknown) => {
    assertMainWindowFrame(event);
    return artifactLibraryService.resolveLink(request);
  });
  ipcMain.handle("stella:open-path", (event, path: unknown) => {
    assertMainWindowFrame(event);
    return localPathService.open(path);
  });
  ipcMain.handle("stella:reveal-path", (event, path: unknown) => {
    assertMainWindowFrame(event);
    return localPathService.reveal(path);
  });
  ipcMain.handle("stella:open-external", async (event, url: unknown) => {
    assertMainWindowFrame(event);
    const parsed = new URL(requiredString(url, "外部链接"));
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(`不允许打开协议 ${parsed.protocol}`);
    }
    await shell.openExternal(parsed.toString());
  });
  ipcMain.handle("stella:copy-text", (event, value: unknown) => {
    assertMainWindowFrame(event);
    writeVerifiedClipboardText(clipboard, textValue(value, "待复制文本"));
  });
  ipcMain.handle("stella:composer-draft:load", (event, key: unknown) => {
    assertMainWindowFrame(event);
    return composerDraftStore.load(key);
  });
  ipcMain.handle("stella:composer-draft:save", (event, input: unknown) => {
    assertMainWindowFrame(event);
    return composerDraftStore.save(input);
  });
  ipcMain.handle("stella:skills:install-folder", (event, scope: unknown) =>
    chooseInstallAndReloadPiSkill(event, scope),
  );
  ipcMain.handle("stella:model-configuration:initialize", () => modelConfigurationService.snapshot());
  ipcMain.handle("stella:model-configuration:reveal-api-key", (event, providerId: unknown) => {
    assertMainWindowFrame(event);
    return modelConfigurationService.revealApiKey(providerId);
  });
  ipcMain.handle("stella:model-configuration:test-connection", (event, input: unknown) => {
    assertMainWindowFrame(event);
    return modelConfigurationService.testConnection(input as Parameters<ModelConfigurationService["testConnection"]>[0]);
  });
  ipcMain.handle("stella:model-configuration:discover-models", (event, input: unknown) => {
    assertMainWindowFrame(event);
    return modelConfigurationService.discoverAvailableModels(input as Parameters<ModelConfigurationService["discoverAvailableModels"]>[0]);
  });
  ipcMain.handle("stella:model-configuration:save-api-key", (_event, input: unknown) =>
    mutateModelConfiguration(() => modelConfigurationService.saveApiKey(input as Parameters<ModelConfigurationService["saveApiKey"]>[0])),
  );
  ipcMain.handle("stella:model-configuration:delete-credential", (_event, providerId: unknown) =>
    mutateModelConfiguration(() => modelConfigurationService.deleteCredential(providerId)),
  );
  ipcMain.handle("stella:model-configuration:upsert-provider", (_event, input: unknown) =>
    mutateModelConfiguration(() => modelConfigurationService.upsertProvider(input as Parameters<ModelConfigurationService["upsertProvider"]>[0])),
  );
  ipcMain.handle("stella:model-configuration:save-provider-setup", (event, input: unknown) => {
    assertMainWindowFrame(event);
    return mutateModelConfiguration(() => modelConfigurationService.saveProviderSetup(input as Parameters<ModelConfigurationService["saveProviderSetup"]>[0]));
  });
  ipcMain.handle("stella:model-configuration:delete-provider", (_event, providerId: unknown) =>
    mutateModelConfiguration(() => modelConfigurationService.deleteProvider(providerId)),
  );
  ipcMain.handle("stella:board:initialize", async () => {
    assertTaskCapability();
    const bootstrap = await boardService.bootstrap();
    webhookServer.emitStatus();
    return bootstrap;
  });
  ipcMain.handle("stella:board:create-task", (_event, input: unknown) => createBoardTaskForCurrentProject(input));
  ipcMain.handle("stella:board:assign-task-project", (event, taskId: unknown, projectPath: unknown) => {
    assertMainWindowFrame(event);
    const id = requiredString(taskId, "taskId");
    const expectedPath = requiredString(projectPath, "projectPath");
    return nativeOperations.run(async () => {
      assertTaskCapability();
      if (!currentProject || currentProject.implicitDefault) throw new Error("请先打开要绑定的项目工作区");
      if (!sameProject(currentProject.cwd, expectedPath)) throw new Error("当前工作区已变化，请核对要绑定的项目后重试");
      const project = await getProjectMeta(currentProject);
      const path = await canonicalExecutionProjectPath(project.cwd, project.trusted);
      return boardService.assignTaskProject(id, { path, name: project.name, trusted: project.trusted });
    });
  });
  ipcMain.handle("stella:board:launch-team-task", (_event, input: unknown) => launchTeamTaskForCurrentProject(input));
  ipcMain.handle("stella:board:update-task", async (_event, input: unknown) => {
    assertTaskCapability();
    const validated = validatedUpdateTask(input);
    await currentProjectTask(validated.taskId);
    return boardService.updateTask(validated);
  });
  ipcMain.handle("stella:board:move-task", async (_event, taskId: unknown, status: unknown) => {
    assertTaskCapability();
    const validatedId = requiredString(taskId, "taskId");
    await currentProjectTask(validatedId);
    return boardService.moveTask(validatedId, validatedManualStage(status));
  });
  ipcMain.handle("stella:board:delete-task", async (_event, taskId: unknown) => {
    assertTaskCapability();
    const validatedId = requiredString(taskId, "taskId");
    await currentProjectTask(validatedId);
    return boardService.deleteTask(validatedId);
  });
  ipcMain.handle("stella:board:add-comment", async (_event, input: unknown) => {
    assertTaskCapability();
    const validated = validatedTaskComment(input);
    await currentProjectTask(validated.taskId);
    const bootstrap = await agentTaskService.addComment(validated);
    agentTaskRunner.notify();
    return bootstrap;
  });
  ipcMain.handle("stella:board:create-agent", (_event, input: unknown) => createProjectAgentForCurrentProject(input));
  ipcMain.handle("stella:board:update-agent", (_event, input: unknown) => updateProjectAgentForCurrentProject(input));
  ipcMain.handle("stella:board:delete-agent", async (_event, agentId: unknown) => {
    assertTaskCapability();
    if (!currentProject) throw new Error("尚未选择项目");
    const validatedId = requiredString(agentId, "agentId");
    const state = await boardStore.read();
    const agent = state.customAgents.find((candidate) => candidate.id === validatedId);
    if (!agent) throw new Error(`找不到自定义 Agent: ${validatedId}`);
    if (!sameProject(agent.projectPath, currentProject.cwd)) throw new Error("只能删除当前项目的自定义 Agent");
    return boardService.deleteProjectAgent(validatedId);
  });
  ipcMain.handle("stella:board:create-squad", (_event, input: unknown) => {
    assertTaskCapability();
    if (!currentProject) throw new Error("尚未选择项目");
    return squadService.create(validatedCreateSquad(input), currentProject.cwd);
  });
  ipcMain.handle("stella:board:update-squad", (_event, input: unknown) => {
    assertTaskCapability();
    if (!currentProject) throw new Error("尚未选择项目");
    return squadService.update(validatedUpdateSquad(input), currentProject.cwd);
  });
  ipcMain.handle("stella:board:delete-squad", (_event, squadId: unknown) => {
    assertTaskCapability();
    if (!currentProject) throw new Error("尚未选择项目");
    return squadService.delete(requiredString(squadId, "squadId"), currentProject.cwd);
  });
  ipcMain.handle("stella:board:create-autopilot", (_event, input: unknown) =>
    createAutopilotForCurrentProject(input),
  );
  ipcMain.handle("stella:board:update-autopilot", (_event, input: unknown) =>
    updateAutopilotForCurrentProject(input),
  );
  ipcMain.handle("stella:board:delete-autopilot", (_event, autopilotId: unknown) =>
    deleteAutopilot(requiredString(autopilotId, "autopilotId")),
  );
  ipcMain.handle("stella:board:trigger-autopilot", async (_event, autopilotId: unknown) => {
    assertTaskCapability();
    assertPiExecutionCapability();
    const validatedId = requiredString(autopilotId, "autopilotId");
    await assertCurrentProjectAutopilot(validatedId);
    return autopilotService.trigger({ autopilotId: validatedId, triggerKind: "manual" });
  });
  ipcMain.handle("stella:board:dispatch-task", (_event, taskId: unknown) =>
    dispatchCurrentProjectTask(requiredString(taskId, "taskId")),
  );
  ipcMain.handle("stella:board:resolve-gate", async (_event, input: unknown) => {
    assertTaskCapability();
    const validated = validatedGate(input);
    await currentProjectTask(validated.taskId);
    return workflowOrchestrator.resolveGate(validated);
  });
  ipcMain.handle("stella:board:review-execution", async (_event, input: unknown) => {
    assertTaskCapability();
    const validated = validatedExecutionReview(input);
    await currentProjectTask(validated.taskId);
    return executionReviewService.review(validated);
  });
  ipcMain.handle("stella:board:abort-task", (_event, taskId: unknown) =>
    abortBoardTask(requiredString(taskId, "taskId")),
  );
  ipcMain.handle("stella:board:open-session", (_event, input: unknown) => nativeOperations.run(() => openTaskSession(input)));
  ipcMain.handle("stella:window-action", (_event, action: unknown) => {
    if (!mainWindow) return;
    if (action === "minimize") mainWindow.minimize();
    if (action === "maximize") {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    }
    if (action === "close") mainWindow.close();
    if (action !== "minimize" && action !== "maximize" && action !== "close") {
      throw new Error(`不支持的窗口操作: ${String(action)}`);
    }
  });
}

function isAllowedAppNavigation(url: string): boolean {
  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  try {
    const parsed = new URL(url);
    if (devServerUrl) return parsed.origin === new URL(devServerUrl).origin;
    if (parsed.protocol !== "file:") return false;
    const rendererIndexPath = join(dirname(preloadPath), "../renderer/index.html");
    return canonicalSessionPath(fileURLToPath(parsed)) === canonicalSessionPath(rendererIndexPath);
  } catch {
    return false;
  }
}

function createWindow(): void {
  const bounds = mainWindowBounds(screen.getPrimaryDisplay().workAreaSize);
  mainWindow = new BrowserWindow({
    ...bounds,
    show: false,
    backgroundColor: "#0c1021",
    title: "Stella · Pi Workbench",
    titleBarStyle: "hidden",
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") void shell.openExternal(parsed.toString());
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedAppNavigation(url)) event.preventDefault();
  });
  mainWindow.webContents.on("will-redirect", (event, url) => {
    if (!isAllowedAppNavigation(url)) event.preventDefault();
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(dirname(preloadPath), "../renderer/index.html"));
  }
}

async function configureAppUpdates(): Promise<void> {
  let baseUrl: string | undefined;
  let feedUrl: string | undefined;
  let unavailableReason: string | undefined;
  let driver: ReturnType<typeof createElectronUpdateDriver> | undefined;
  try {
    const metadata = JSON.parse(await readFile(join(app.getAppPath(), "package.json"), "utf8")) as Record<string, unknown>;
    baseUrl = updateBaseUrl(metadata.stellaUpdateBaseUrl ?? undefined);
    if (!app.isPackaged) unavailableReason = "开发模式不执行应用更新；请使用包含更新源的正式安装包。";
    else if (!baseUrl) unavailableReason = "此安装包未配置更新源。发布者需要在打包时配置 HTTPS 下载地址。";
    else {
      feedUrl = updateFeedUrl(baseUrl, process.platform, process.arch);
      driver = createElectronUpdateDriver(feedUrl);
    }
  } catch (cause) { unavailableReason = `应用更新配置无效：${errorMessage(cause)}`; }
  appUpdateService = new AppUpdateService({
    currentVersion: app.getVersion(), platform: process.platform, arch: process.arch,
    feedUrl, downloadPageUrl: baseUrl, unavailableReason,
    driver,
    storage: new AtomicJsonFile(join(app.getPath("userData"), "app-update-preferences.json")),
    now: () => new Date().toISOString(), emit: (snapshot) => broadcast("app-update", snapshot),
    confirmInstall: async (version) => {
      if (!mainWindow || mainWindow.isDestroyed()) throw new Error("主窗口不可用，无法确认安装更新");
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: "question", title: "安装 Stella 更新", message: `关闭应用并安装 v${version}？`,
        detail: "将再次检查 Pi 和团队任务是否空闲。运行中的任务不会被强制结束。会话、模型配置和 Skills 保留在本机；本机 Pi 命令行不会被更改。",
        buttons: ["暂不安装", "安装并重启"], defaultId: 0, cancelId: 0, noLink: true,
      });
      return response === 1;
    },
    installWhenIdle: async (install) => {
      await taskCapabilityInitialization;
      const releases: (() => void)[] = [];
      try {
        releases.push(updateInstallGate.acquire());
        if (agentTaskRunner) releases.push(agentTaskRunner.pauseForUpdate());
        if (workflowOrchestrator) releases.push(workflowOrchestrator.pauseForUpdate());
        if (!interactiveCommandRouter) throw new Error("Pi 状态尚不可检查，未安装更新");
        await interactiveCommandRouter.runRuntimeMaintenance(async () => {
          await captureCurrentSession();
          if (boardStore) {
            const board = await boardStore.read();
            if (board.agentTasks.some((task) => ["queued", "running"].includes(task.status))
              || board.runs.some((run) => ["queued", "running"].includes(run.status))) {
              throw new Error("看板仍有运行或排队中的任务，未安装更新；请完成或明确停止这些任务后重试");
            }
          }
          await composerDraftStore.drain();
          await install();
        });
        // Keep admission closed until the existing before-quit cleanup finishes.
      } catch (cause) {
        for (const release of releases.reverse()) release();
        throw cause;
      }
    },
  });
}

if (!singleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  void app.whenReady().then(async () => {
    stateStore = new StateStore(join(app.getPath("userData"), "stella-state.json"));
    solModeService = new SolModeService(new AtomicJsonFile(join(app.getPath("userData"), "sol-mode.json")), (snapshot) => broadcast("sol", snapshot));
    await solModeService.initialize();
    projectRegistryService = new ProjectRegistryService({
      storage: new AtomicJsonFile(join(app.getPath("userData"), "projects.json")),
      now: () => new Date().toISOString(),
      id: randomUUID,
      emitChanged: () => broadcast("project", { type: "changed" }),
      discover: async () => {
        const state = await stateStore.read();
        const health = capabilityHealth.snapshot().task;
        const board = health.state === "ready" ? await boardStore.read() : undefined;
        return { projects: discoverKnownProjects(state.recentProjects, board, currentProject ? {
          cwd: currentProject.cwd, name: basename(currentProject.cwd), requiresSelection: currentProject.implicitDefault,
        } : undefined), warning: health.state === "ready" ? undefined : `历史任务项目尚未完整读取：${health.error ?? health.state}` };
      },
      inspectDirectory: async (path) => {
        try { return { state: "available", canonicalPath: await canonicalProjectDirectory(path) }; }
        catch (cause) {
          const code = (cause as NodeJS.ErrnoException).code;
          return { state: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unavailable", detail: `无法访问目录 ${path}：${errorMessage(cause)}` };
        }
      },
    });
    skinArtworkService = new SkinArtworkService({
      directory: join(app.getPath("userData"), "skin-artwork"),
      storage: Object.freeze({
        mkdir: async (path: string) => { await mkdir(path, { recursive: true }); },
        readFile,
        copyFile,
        readdir: async (path: string) => readdir(path),
        stat,
        remove: async (path: string) => { await rm(path, { force: true }); },
      }),
    });
    modelConfigurationService = new ModelConfigurationService({
      agentDir: piAgentDir(),
      storage: new FileModelConfigurationStorage(),
      inspect: inspectModelCatalog,
      discoverModels: createRemoteModelCatalogDiscovery((url, init) => net.fetch(url, init)),
    });
    localPathService = new LocalPathService({
      allowedRoots: allowedRevealRoots,
      canonicalizeWithinRoots: (path, roots) => canonicalPathWithinRoots(path, roots, { pinnedRootPaths: [...artifactReadDirectories] }),
      inspectPath: stat,
      openWithSystem: (path) => shell.openPath(path),
      revealWithSystem: (path) => shell.showItemInFolder(path),
    });
    localFilePreviewService = new LocalFilePreviewService({
      inspectLocalPath: (path) => localPathService.inspect(path),
      readFile,
    });
    artifactLibraryService = new ArtifactLibraryService({
      inspect: (path) => localPathService.inspect(path),
      readDirectory: (path) => readdir(path),
      realpath,
      isDirectory: async (path) => (await stat(path)).isDirectory(),
      grantReadDirectory: (path) => { artifactReadDirectories.add(path); },
      chooseDirectory: async () => {
        if (!mainWindow || mainWindow.isDestroyed()) throw new Error("主窗口不可用");
        const selection = await dialog.showOpenDialog(mainWindow, {
          title: "选择只读产物或证据目录（不会授予代码执行信任）", properties: ["openDirectory"],
        });
        return selection.canceled ? undefined : selection.filePaths[0];
      },
    });
    composerDraftStore = new ComposerDraftStore(join(app.getPath("userData"), "composer-drafts"));
    nativeSubmissionService = new NativeSubmissionService({
      storage: new AtomicJsonFile(join(app.getPath("userData"), "native-submissions.json")),
      now: () => new Date().toISOString(),
      scope: () => runtime.scope,
      send: (command, cwd, requestId) => {
        if (!interactiveCommandRouter) throw new Error("Interactive command router 尚未初始化");
        return interactiveCommandRouter.send(command, cwd, requestId);
      },
    });
    agentSkillService = new AgentSkillService();
    piSkillInstaller = new PiSkillInstaller({
      agentDir: piAgentDir(),
      id: randomUUID,
      inspectSkillFolder: inspectPiSkillFolder,
      storage: Object.freeze({
        realpath,
        stat,
        exists: pathExists,
        mkdir: async (path: string) => { await mkdir(path, { recursive: true }); },
        copyDirectory: async (source: string, destination: string) => {
          await cp(source, destination, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true });
        },
        rename,
        removeDirectory: async (path: string) => { await rm(path, { recursive: true, force: true }); },
      }),
    });
    registerSkinArtworkProtocol();
    await configureAppUpdates();
    registerIpcHandlers();
    createWindow();
    taskCapabilityInitialization = initializeTaskCapability();
    void taskCapabilityInitialization;
    void appUpdateService.initialize();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    dialog.showErrorBox("Stella 启动失败", message);
    app.quit();
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

let shutdownStarted = false;
let shutdownComplete = false;
app.on("before-quit", (event) => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (shutdownStarted) return;
  shutdownStarted = true;
  void Promise.all([runtime.stop(), composerDraftStore?.drain(), workflowOrchestrator?.shutdown(), agentTaskRunner?.shutdown(), scheduleRunner?.stop(), webhookServer?.stop(), externalExecutionService?.shutdown(), companionGateway?.stop()])
    .then(() => {
      interactiveCommandRouter?.release();
      workspaceAdmission.shutdown();
      shutdownComplete = true;
      app.quit();
    })
    .catch((cause: unknown) => {
      interactiveCommandRouter?.release();
      workspaceAdmission.shutdown();
      const message = cause instanceof Error ? cause.stack ?? cause.message : String(cause);
      dialog.showErrorBox("Stella 关闭失败", message);
      shutdownComplete = true;
      app.exit(1);
    });
});
