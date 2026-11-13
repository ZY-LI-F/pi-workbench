import type {
  AgentSessionEvent,
  RpcCommand,
  RpcExtensionUIRequest,
  RpcExtensionUIResponse,
  RpcResponse,
  RpcSessionState,
  SessionStats,
} from "@earendil-works/pi-coding-agent";
import type {
  BoardBootstrap,
  BoardBridgeEvent,
  CreateAutopilotInput,
  CreateProjectAgentInput,
  CreateTaskCommentInput,
  CreateSquadInput,
  CreateTaskInput,
  LaunchTeamTaskInput,
  ManualTaskStage,
  OpenTaskSessionInput,
  ReviewExecutionInput,
  ResolveGateInput,
  UpdateTaskInput,
  UpdateAutopilotInput,
  UpdateProjectAgentInput,
  UpdateSquadInput,
} from "./kanban";
import type { CapabilityHealthSnapshot, CapabilityName } from "./capabilities";
import type { PiVersionSnapshot, PiVersionSyncResult } from "./pi-version";
import type { SolModeConfig, SolModeSnapshot } from "./sol-mode";
import type { AppUpdateSnapshot } from "./app-update";
import type {
  ConfigureExecutionBackendInput,
  ExecutionBackendCatalogSnapshot,
  ExecutionBackendId,
} from "./execution-profile";
import type { SkinArtworkDescriptor, SkinId } from "./skin-artwork";
import type {
  DiscoverPiModelsInput,
  PiModelConfigurationProviderInput,
  PiModelConfigurationSnapshot,
  PiApiKeyRevealResult,
  PiModelDiscoveryResult,
  PiModelConnectionTestResult,
  SavePiApiKeyInput,
  SavePiProviderSetupInput,
  TestPiModelConnectionInput,
} from "./model-configuration";
import type { LocalPathInspection } from "./local-path";
import type { LocalFilePreviewData } from "./file-preview";
import type { ArtifactDirectory, ArtifactLink, ArtifactLinkRequest } from "./artifact-library";
import type { ComposerDraftSnapshot, SaveComposerDraftInput } from "./composer-draft";
import type { PiSkillInstallResult, PiSkillInstallScope } from "./pi-skill";
import type { RuntimeScope } from "./runtime-scope";
import type { NativeSubmissionInput, NativeSubmissionReceipt, NativeSubmissionResult } from "./native-submission";
import type { NativeDiagnosticLayout, NativeDiagnosticExportResult } from "./native-diagnostics";
import type {
  ContinueExternalExecutionInput,
  ContinueExternalExecutionResult,
  ExternalExecutionCatalogSnapshot,
  ExternalExecutionDetails,
  ExternalExecutionScope,
  ImportExternalExecutionInput,
  ImportExternalExecutionResult,
  ReadExternalExecutionDetailsInput,
} from "./external-execution";
import type {
  CompanionGatewayStatus,
  CompanionPairingOffer,
} from "./companion-protocol";
import type { AddProjectInput, ProjectRegistrySnapshot, UpdateProjectInput } from "./project-registry";

type WithoutRequestId<T> = T extends { id?: string } ? Omit<T, "id"> : never;

export type PiCommand = WithoutRequestId<RpcCommand>;
export type PiResponse = RpcResponse;
export type PiExtensionResponse = RpcExtensionUIResponse;
export type PiThinkingLevel = RpcSessionState["thinkingLevel"];

export interface ModelSummary {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  readonly contextWindow: number;
  readonly reasoning: boolean;
}

export interface SlashCommandSummary {
  readonly name: string;
  readonly description?: string;
  readonly source: "extension" | "prompt" | "skill";
  readonly location?: string;
  readonly path?: string;
}

export interface SessionSummary {
  readonly path: string;
  readonly id: string;
  readonly cwd: string;
  readonly name?: string;
  readonly parentSessionPath?: string;
  readonly created: string;
  readonly modified: string;
  readonly messageCount: number;
  readonly firstMessage: string;
}

export interface RecentProject {
  readonly path: string;
  readonly trusted: boolean;
  readonly lastOpened: string;
}

export interface ProjectMeta {
  readonly cwd: string;
  readonly name: string;
  readonly branch?: string;
  readonly trusted: boolean;
  readonly requiresTrust: boolean;
  /** True only for the non-persisted placeholder workspace shown before first explicit project selection. */
  readonly requiresSelection: boolean;
}

export interface ProjectSelection {
  readonly path: string;
  readonly name: string;
  readonly requiresTrust: boolean;
}

export interface SessionEntrySummary {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: string;
  readonly timestamp: string;
  readonly message?: SerializableMessage;
}

export interface SessionTreeSummary {
  readonly entry: SessionEntrySummary;
  /** Flat IDs keep long sessions below Electron contextBridge's nesting limit. */
  readonly children: readonly string[];
  readonly label?: string;
}

export type SerializableContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thinking"; readonly thinking: string; readonly redacted?: boolean }
  | {
      readonly type: "toolCall";
      readonly id: string;
      readonly name: string;
      readonly arguments: Readonly<Record<string, unknown>>;
    }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string };

export type SerializableMessage = {
  /** Renderer identity only; never persisted back to the official Pi session. */
  readonly stella?: { readonly key: string; readonly entryId?: string; readonly liveScope?: string; readonly startSequence?: number; readonly endSequence?: number };
} & (
  | {
      readonly role: "system";
      readonly content: string | readonly Extract<SerializableContentBlock, { type: "text" }>[];
      readonly timestamp: number;
    }
  | {
      readonly role: "user";
      readonly content: string | readonly SerializableContentBlock[];
      readonly timestamp: number;
    }
  | {
      readonly role: "assistant";
      readonly content: readonly SerializableContentBlock[];
      readonly provider: string;
      readonly model: string;
      readonly stopReason: string;
      readonly rawStopReason?: string;
      readonly errorMessage?: string;
      readonly timestamp: number;
      readonly usage?: {
        readonly input: number;
        readonly output: number;
        readonly cacheRead: number;
        readonly cacheWrite: number;
        readonly totalTokens: number;
        readonly cost?: { readonly total: number };
      };
    }
  | {
      readonly role: "toolResult";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly content: readonly SerializableContentBlock[];
      readonly isError: boolean;
      readonly timestamp: number;
    }
  | {
      readonly role: "bashExecution";
      readonly command: string;
      readonly output: string;
      readonly exitCode?: number;
      readonly cancelled: boolean;
      readonly truncated: boolean;
      readonly fullOutputPath?: string;
      readonly timestamp: number;
    }
  | {
      readonly role: "custom";
      readonly customType: string;
      readonly content: string | readonly SerializableContentBlock[];
      readonly display: boolean;
      readonly details?: unknown;
      readonly timestamp: number;
    }
  | {
      readonly role: "branchSummary";
      readonly summary: string;
      readonly fromId: string;
      readonly timestamp: number;
    }
  | {
      readonly role: "compactionSummary";
      readonly summary: string;
      readonly tokensBefore: number;
      readonly timestamp: number;
    });

export interface RuntimeBootstrap {
  readonly scope?: RuntimeScope;
  readonly messageSequence?: number;
  readonly stateSequence?: number;
  readonly statsSequence?: number;
  readonly statsError?: string;
  readonly submissions?: readonly NativeSubmissionReceipt[];
  readonly submissionError?: string;
  readonly project: ProjectMeta;
  readonly recentProjects: readonly RecentProject[];
  readonly state: RpcSessionState;
  readonly messages: readonly SerializableMessage[];
  readonly models: readonly ModelSummary[];
  readonly thinkingLevels: readonly PiThinkingLevel[];
  readonly commands: readonly SlashCommandSummary[];
  readonly sessions: readonly SessionSummary[];
  readonly stats: SessionStats;
  readonly entries: readonly SessionEntrySummary[];
  readonly tree: readonly SessionTreeSummary[];
  readonly leafId: string | null;
  readonly piVersion: string;
}

export type RuntimeSignal =
  | { readonly type: "background_stopped"; readonly count: number }
  | { readonly type: "runtime_starting"; readonly cwd: string }
  | { readonly type: "runtime_ready"; readonly cwd: string }
  | { readonly type: "runtime_stderr"; readonly message: string }
  | { readonly type: "runtime_exit"; readonly code: number | null; readonly signal: string | null }
  | { readonly type: "protocol_error"; readonly message: string; readonly record: string };

export type BridgeEvent =
  | { readonly source: "app-update"; readonly payload: AppUpdateSnapshot }
  | { readonly source: "sol"; readonly payload: SolModeSnapshot }
  | { readonly source: "pi"; readonly payload: AgentSessionEvent | RpcExtensionUIRequest; readonly scope?: RuntimeScope }
  | { readonly source: "runtime"; readonly payload: RuntimeSignal; readonly scope?: RuntimeScope }
  | { readonly source: "board"; readonly payload: BoardBridgeEvent }
  | { readonly source: "project"; readonly payload: { readonly type: "changed" } }
  | { readonly source: "capability"; readonly payload: { readonly type: "capability-health"; readonly snapshot: CapabilityHealthSnapshot } }
  | { readonly source: "execution-backend"; readonly payload: ExecutionBackendCatalogSnapshot }
  | { readonly source: "companion"; readonly payload: { readonly type: "gateway-status"; readonly status: CompanionGatewayStatus } };

export interface StellaDesktopApi {
  appUpdateGet(): Promise<AppUpdateSnapshot>;
  appUpdateCheck(): Promise<AppUpdateSnapshot>;
  appUpdateDownload(): Promise<AppUpdateSnapshot>;
  appUpdateCancel(): Promise<AppUpdateSnapshot>;
  appUpdateInstall(): Promise<AppUpdateSnapshot>;
  appUpdateSetAutoCheck(enabled: boolean): Promise<AppUpdateSnapshot>;
  solModeGet(): Promise<SolModeSnapshot>;
  solModeApply(config: SolModeConfig): Promise<SolModeSnapshot>;
  piVersionCheck(): Promise<PiVersionSnapshot>;
  piVersionSync(): Promise<PiVersionSyncResult>;
  capabilities(): Promise<CapabilityHealthSnapshot>;
  retryCapability(name: CapabilityName): Promise<CapabilityHealthSnapshot>;
  executionBackendsInitialize(): Promise<ExecutionBackendCatalogSnapshot>;
  executionBackendConfigure(input: ConfigureExecutionBackendInput): Promise<ExecutionBackendCatalogSnapshot>;
  executionBackendRetry(backendId: ExecutionBackendId): Promise<ExecutionBackendCatalogSnapshot>;
  companionGatewayStatus(): Promise<CompanionGatewayStatus>;
  companionCreatePairingOffer(): Promise<CompanionPairingOffer>;
  companionRevokeDevice(deviceId: string): Promise<CompanionGatewayStatus>;
  externalExecutionsRefresh(scope: ExternalExecutionScope): Promise<ExternalExecutionCatalogSnapshot>;
  externalExecutionImport(input: ImportExternalExecutionInput): Promise<ImportExternalExecutionResult>;
  externalExecutionContinue(input: ContinueExternalExecutionInput): Promise<ContinueExternalExecutionResult>;
  externalExecutionDetails(input: ReadExternalExecutionDetailsInput): Promise<ExternalExecutionDetails>;
  initialize(): Promise<RuntimeBootstrap>;
  command(command: PiCommand): Promise<PiResponse>;
  submitNativeTurn(input: NativeSubmissionInput): Promise<NativeSubmissionResult>;
  nativeSubmissions(sessionId: string): Promise<readonly NativeSubmissionReceipt[]>;
  exportNativeDiagnostics(layout: NativeDiagnosticLayout): Promise<NativeDiagnosticExportResult | null>;
  refresh(): Promise<RuntimeBootstrap>;
  respondToExtension(response: PiExtensionResponse): Promise<void>;
  chooseProject(): Promise<ProjectSelection | null>;
  projectsInitialize(): Promise<ProjectRegistrySnapshot>;
  projectsAdd(input: AddProjectInput): Promise<ProjectRegistrySnapshot>;
  projectsUpdate(input: UpdateProjectInput): Promise<ProjectRegistrySnapshot>;
  skinArtworkInitialize(): Promise<readonly SkinArtworkDescriptor[]>;
  chooseSkinArtwork(skin: SkinId): Promise<SkinArtworkDescriptor | null>;
  resetSkinArtwork(skin: SkinId): Promise<void>;
  openProject(path: string, trusted: boolean): Promise<RuntimeBootstrap | null>;
  inspectLocalPath(path: string): Promise<LocalPathInspection>;
  readLocalFilePreview(path: string): Promise<LocalFilePreviewData>;
  chooseArtifactDirectory(): Promise<LocalPathInspection | null>;
  listArtifactDirectory(path: string): Promise<ArtifactDirectory>;
  resolveArtifactLink(request: ArtifactLinkRequest): Promise<ArtifactLink>;
  openPath(path: string): Promise<void>;
  revealPath(path: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  copyText(value: string): Promise<void>;
  composerDraftLoad(key: string): Promise<ComposerDraftSnapshot | undefined>;
  composerDraftSave(input: SaveComposerDraftInput): Promise<void>;
  installPiSkillFolder(scope: PiSkillInstallScope): Promise<PiSkillInstallResult>;
  modelConfigurationInitialize(): Promise<PiModelConfigurationSnapshot>;
  modelConfigurationRevealApiKey(providerId: string): Promise<PiApiKeyRevealResult>;
  modelConfigurationTestConnection(input: TestPiModelConnectionInput): Promise<PiModelConnectionTestResult>;
  modelConfigurationDiscoverModels(input: DiscoverPiModelsInput): Promise<PiModelDiscoveryResult>;
  modelConfigurationSaveApiKey(input: SavePiApiKeyInput): Promise<PiModelConfigurationSnapshot>;
  modelConfigurationDeleteCredential(providerId: string): Promise<PiModelConfigurationSnapshot>;
  modelConfigurationUpsertProvider(input: PiModelConfigurationProviderInput): Promise<PiModelConfigurationSnapshot>;
  modelConfigurationSaveProviderSetup(input: SavePiProviderSetupInput): Promise<PiModelConfigurationSnapshot>;
  modelConfigurationDeleteProvider(providerId: string): Promise<PiModelConfigurationSnapshot>;
  boardInitialize(): Promise<BoardBootstrap>;
  boardCreateTask(input: CreateTaskInput): Promise<BoardBootstrap>;
  boardAssignTaskProject(taskId: string, projectPath: string): Promise<BoardBootstrap>;
  boardLaunchTeamTask(input: LaunchTeamTaskInput): Promise<BoardBootstrap>;
  boardUpdateTask(input: UpdateTaskInput): Promise<BoardBootstrap>;
  boardMoveTask(taskId: string, stage: ManualTaskStage): Promise<BoardBootstrap>;
  boardDeleteTask(taskId: string): Promise<BoardBootstrap>;
  boardAddComment(input: CreateTaskCommentInput): Promise<BoardBootstrap>;
  boardCreateAgent(input: CreateProjectAgentInput): Promise<BoardBootstrap>;
  boardUpdateAgent(input: UpdateProjectAgentInput): Promise<BoardBootstrap>;
  boardDeleteAgent(agentId: string): Promise<BoardBootstrap>;
  boardCreateSquad(input: CreateSquadInput): Promise<BoardBootstrap>;
  boardUpdateSquad(input: UpdateSquadInput): Promise<BoardBootstrap>;
  boardDeleteSquad(squadId: string): Promise<BoardBootstrap>;
  boardCreateAutopilot(input: CreateAutopilotInput): Promise<BoardBootstrap>;
  boardUpdateAutopilot(input: UpdateAutopilotInput): Promise<BoardBootstrap>;
  boardDeleteAutopilot(autopilotId: string): Promise<BoardBootstrap>;
  boardTriggerAutopilot(autopilotId: string): Promise<BoardBootstrap>;
  boardDispatchTask(taskId: string): Promise<BoardBootstrap>;
  boardResolveGate(input: ResolveGateInput): Promise<BoardBootstrap>;
  boardReviewExecution(input: ReviewExecutionInput): Promise<BoardBootstrap>;
  boardAbortTask(taskId: string): Promise<BoardBootstrap>;
  openTaskSession(input: OpenTaskSessionInput): Promise<RuntimeBootstrap>;
  windowAction(action: "minimize" | "maximize" | "close"): Promise<void>;
  onEvent(listener: (event: BridgeEvent) => void): () => void;
}
