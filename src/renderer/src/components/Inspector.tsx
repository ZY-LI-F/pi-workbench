import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock3,
  CopyPlus,
  FileOutput,
  GitFork,
  LoaderCircle,
  PencilLine,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import type { RuntimeBootstrap, SessionTreeSummary, StellaDesktopApi } from "@shared/contracts";
import type { LocalPathInspection } from "@shared/local-path";
import type { RuntimeUiState, ToolExecutionState } from "../lib/runtime-state";
import type { SessionFileReference } from "../lib/session-files";
import {
  constrainInspectorWidth,
  DEFAULT_INSPECTOR_WIDTH,
  FILE_INSPECTOR_WIDTH,
} from "../lib/inspector-layout";
import { FilePreviewPanel } from "./FilePreviewPanel";
import { activeBranchCompactions } from "../lib/session-branch";
import { parseExpandedSkillInvocation, skillInvocationCommand } from "../lib/skill-invocation";
import { formatTokenMillions } from "../lib/token-format";
import { NativeSubmissionPanel } from "./NativeSubmissionPanel";
import type { NativeSubmissionReceipt } from "@shared/native-submission";

interface InspectorProps {
  readonly api: StellaDesktopApi;
  readonly bootstrap: RuntimeBootstrap;
  readonly open: boolean;
  readonly tab: InspectorTab;
  readonly width: number;
  readonly tools: Readonly<Record<string, ToolExecutionState>>;
  readonly queue: RuntimeUiState["queue"];
  readonly extensionStatuses: RuntimeUiState["extensionStatuses"];
  readonly extensionWidgets: RuntimeUiState["extensionWidgets"];
  readonly compactDisabled?: boolean;
  readonly filePreview?: LocalPathInspection;
  readonly fileReferences: readonly SessionFileReference[];
  readonly onTabChange: (tab: InspectorTab) => void;
  readonly onWidthChange: (width: number) => void;
  readonly onSelectFile: (inspection: LocalPathInspection) => void;
  readonly onClose: () => void;
  readonly onCompact: () => void;
  readonly onExport: () => void;
  readonly onClone: () => void;
  readonly onRename: () => void;
  readonly onFork: (entryId: string) => void;
  readonly submissions?: readonly NativeSubmissionReceipt[];
  readonly onRefreshSubmissions?: () => void;
  readonly onReferenceFile?: (text: string) => void;
  readonly onExportDiagnostics?: () => void;
  readonly onStopBackground?: () => void;
}

export type InspectorTab = "context" | "activity" | "tree" | "files";

function entrySummary(node: SessionTreeSummary): string {
  const message = node.entry.message;
  if (!message) return node.label || node.entry.type;
  if (message.role === "system") return "系统上下文";
  if (!("content" in message)) {
    if (message.role === "branchSummary" || message.role === "compactionSummary") return message.summary.slice(0, 72);
    if (message.role === "bashExecution") return message.command.slice(0, 72);
    return node.entry.type;
  }
  const content = message.content;
  if (typeof content === "string") return content.slice(0, 72);
  if (Array.isArray(content)) {
    const text = content.find((block) => block.type === "text");
    if (text?.type === "text") {
      const skill = message.role === "user" ? parseExpandedSkillInvocation(text.text) : undefined;
      return (skill ? skillInvocationCommand(skill) : text.text).slice(0, 72);
    }
  }
  return `${message.role} · ${node.entry.type}`;
}

function TreeNode({
  node,
  leafId,
  depth,
  onFork,
  nodes,
}: {
  readonly node: SessionTreeSummary;
  readonly leafId: string | null;
  readonly depth: number;
  readonly onFork: (entryId: string) => void;
  readonly nodes: ReadonlyMap<string, SessionTreeSummary>;
}) {
  const [open, setOpen] = useState(depth < 2);
  const hasChildren = node.children.length > 0;
  const isLeaf = node.entry.id === leafId;
  return (
    <div className="tree-node" style={{ "--tree-depth": depth } as CSSProperties}>
      <div className={`tree-node__row ${isLeaf ? "is-leaf" : ""}`}>
        <button type="button" className="tree-node__toggle" onClick={() => setOpen((value) => !value)} disabled={!hasChildren}>
          {hasChildren ? (open ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : <span />}
        </button>
        <span className={`tree-node__dot tree-node__dot--${node.entry.message?.role ?? node.entry.type}`} />
        <span className="tree-node__copy" title={entrySummary(node)}>
          <strong>{node.label || entrySummary(node)}</strong>
          <small>{node.entry.message?.role ?? node.entry.type}</small>
        </span>
        {node.entry.message?.role === "user" && (
          <button type="button" className="tree-node__fork" title="从这里分叉" onClick={() => onFork(node.entry.id)}><GitFork size={12} /></button>
        )}
      </div>
      {open && hasChildren && (
        <div className="tree-node__children">
          {node.children.map((id) => nodes.get(id)).filter((child): child is SessionTreeSummary => Boolean(child)).map((child) => <TreeNode key={child.entry.id} node={child} nodes={nodes} leafId={leafId} depth={depth + 1} onFork={onFork} />)}
        </div>
      )}
    </div>
  );
}

function SessionTree({ nodes, leafId, onFork }: { readonly nodes: readonly SessionTreeSummary[]; readonly leafId: string | null; readonly onFork: (id: string) => void }) {
  const byId = useMemo(() => new Map(nodes.map((node) => [node.entry.id, node])), [nodes]);
  const roots = nodes.filter((node) => node.entry.parentId === null || node.entry.parentId === node.entry.id || !byId.has(node.entry.parentId));
  return roots.map((node) => <TreeNode key={node.entry.id} node={node} nodes={byId} leafId={leafId} depth={0} onFork={onFork} />);
}

function ContextPanel({
  bootstrap,
  compactDisabled,
  onCompact,
  onExport,
  onClone,
  onRename,
  onExportDiagnostics,
}: Pick<InspectorProps, "bootstrap" | "compactDisabled" | "onCompact" | "onExport" | "onClone" | "onRename" | "onExportDiagnostics">) {
  const stats = bootstrap.stats;
  const percent = stats.contextUsage?.percent ?? 0;
  const compaction = useMemo(() => activeBranchCompactions(bootstrap), [bootstrap]);
  const autoCompactionEnabled = bootstrap.state.autoCompactionEnabled;
  return (
    <div className="inspector-panel context-panel" id="inspector-panel-context" role="tabpanel" aria-labelledby="inspector-tab-context">
      <div className="context-meter" style={{ "--context-percent": `${Math.max(0, Math.min(100, percent)) * 3.6}deg` } as CSSProperties}>
        <div><strong>{stats.contextUsage?.percent === null || stats.contextUsage?.percent === undefined ? "—" : `${Math.round(stats.contextUsage.percent)}%`}</strong><span>上下文</span></div>
      </div>
      <div className="context-caption">
        <span title={`${stats.contextUsage?.tokens ?? "未知"} / ${stats.contextUsage?.contextWindow ?? "未知"} tokens`}>{formatTokenMillions(stats.contextUsage?.tokens)} / {formatTokenMillions(stats.contextUsage?.contextWindow)} tokens</span>
        <small>{stats.contextUsage?.tokens === null ? "压缩后用量待更新；下一次模型响应后显示" : "当前活动上下文，不是 Session 历史累计值"}</small>
      </div>

      {bootstrap.statsError && <p className="context-stats-error" role="alert">统计刷新失败：{bootstrap.statsError}。当前显示最后一次成功读取的数值。</p>}
      <div className="context-compaction-status" role="status">
        <span className={autoCompactionEnabled ? "is-enabled" : "is-disabled"}>
          {autoCompactionEnabled ? <Check size={13} /> : <CircleAlert size={13} />}
          自动压缩{autoCompactionEnabled ? "已开启" : "已关闭"}
        </span>
        <strong>{compaction.count === undefined ? "压缩次数未知" : `已压缩 ${compaction.count} 次`}</strong>
      </div>
      {compaction.error && <p role="alert">{compaction.error}</p>}
      <p className="context-ledger-note">
        触发阈值由 Pi 的 compaction.reserveTokens 决定。Session JSONL 是追加式历史；压缩会替换活动上下文，但不会删除旧记录或缩小文件。
      </p>

      <div className="metric-grid">
        <div><span>累计输入</span><strong title={`${stats.tokens.input} tokens`}>{formatTokenMillions(stats.tokens.input)}</strong></div>
        <div><span>累计输出</span><strong title={`${stats.tokens.output} tokens`}>{formatTokenMillions(stats.tokens.output)}</strong></div>
        <div><span>累计缓存读取</span><strong title={`${stats.tokens.cacheRead} tokens`}>{formatTokenMillions(stats.tokens.cacheRead)}</strong></div>
        <div><span>累计费用</span><strong>${stats.cost.toFixed(3)}</strong></div>
      </div>

      <section className="inspector-section">
        <div className="inspector-section__title"><span>会话</span><small>{bootstrap.state.sessionId.slice(0, 8)}</small></div>
        <button type="button" className="inspector-action" onClick={onRename}><PencilLine size={15} /><span><strong>重命名</strong><small>{bootstrap.state.sessionName || "未命名会话"}</small></span><ChevronRight size={14} /></button>
        <button type="button" className="inspector-action" onClick={onClone}><CopyPlus size={15} /><span><strong>克隆分支</strong><small>复制当前活动分支</small></span><ChevronRight size={14} /></button>
        <button type="button" className="inspector-action" onClick={onExport}><FileOutput size={15} /><span><strong>导出 HTML</strong><small>生成可分享的只读记录</small></span><ChevronRight size={14} /></button>
        <button type="button" className="inspector-action" disabled={compactDisabled} title={compactDisabled ? "请等待当前生成、压缩或队列处理完成" : undefined} onClick={onCompact}><Archive size={15} /><span><strong>立即压缩</strong><small>{compactDisabled ? "当前回合结束后可压缩" : "保留重点并释放上下文"}</small></span><ChevronRight size={14} /></button>
        {onExportDiagnostics && <button type="button" className="inspector-action" onClick={onExportDiagnostics}><FileOutput size={15} /><span><strong>导出本机诊断</strong><small>版本、会话地址、布局、事件计数与回执；不含对话正文、密钥或原始日志</small></span><ChevronRight size={14} /></button>}
      </section>

      <div className="inspector-signature"><span>Observed by</span><strong>Stella</strong><i /></div>
    </div>
  );
}

function ActivityPanel({
  tools,
  queue,
  extensionStatuses,
  extensionWidgets,
}: Pick<InspectorProps, "tools" | "queue" | "extensionStatuses" | "extensionWidgets">) {
  const toolList = useMemo(() => Object.values(tools).sort((a, b) => b.startedAt - a.startedAt), [tools]);
  return (
    <div className="inspector-panel activity-panel" id="inspector-panel-activity" role="tabpanel" aria-labelledby="inspector-tab-activity">
      <section className="inspector-section">
        <div className="inspector-section__title"><span>活动轨迹</span><small>{toolList.length} 次工具调用</small></div>
        <div className="activity-timeline">
          {toolList.map((tool) => {
            const Icon = tool.status === "running" ? LoaderCircle : tool.status === "error" ? CircleAlert : Check;
            return (
              <div className={`activity-item activity-item--${tool.status}`} key={tool.id}>
                <span className="activity-item__rail"><Icon size={13} className={tool.status === "running" ? "spin" : ""} /></span>
                <div><strong>{tool.name}</strong><small>{new Date(tool.startedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</small></div>
              </div>
            );
          })}
          {toolList.length === 0 && <div className="activity-empty"><Wrench size={18} /><p>工具调用会在这里形成一条可检查的轨迹。</p></div>}
        </div>
      </section>

      {(queue.steering.length > 0 || queue.followUp.length > 0) && (
        <section className="inspector-section">
          <div className="inspector-section__title"><span>消息队列</span><Clock3 size={13} /></div>
          {[...queue.steering.map((message) => ({ mode: "引导", message })), ...queue.followUp.map((message) => ({ mode: "排队", message }))].map((item, index) => (
            <div className="queue-item" key={`${item.mode}-${index}`}><span>{item.mode}</span><p>{item.message}</p></div>
          ))}
        </section>
      )}

      {(Object.keys(extensionStatuses).length > 0 || Object.keys(extensionWidgets).length > 0) && (
        <section className="inspector-section">
          <div className="inspector-section__title"><span>扩展界面</span><Sparkles size={13} /></div>
          {Object.entries(extensionStatuses).map(([key, value]) => <div className="extension-status" key={key}><span>{key}</span><strong>{value}</strong></div>)}
          {Object.entries(extensionWidgets).map(([key, widget]) => <div className="extension-widget" key={key}><strong>{key}</strong><pre>{widget.lines.join("\n")}</pre></div>)}
        </section>
      )}
    </div>
  );
}

export function Inspector({
  api,
  bootstrap,
  open,
  tab,
  width,
  tools,
  queue,
  extensionStatuses,
  extensionWidgets,
  compactDisabled,
  filePreview,
  fileReferences,
  onTabChange,
  onWidthChange,
  onSelectFile,
  onClose,
  onCompact,
  onExport,
  onClone,
  onRename,
  onFork,
  submissions,
  onRefreshSubmissions,
  onReferenceFile,
  onExportDiagnostics,
  onStopBackground,
}: InspectorProps) {
  const resizeStart = useRef<Readonly<{ clientX: number; width: number }> | null>(null);
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    if (!resizing) return;
    const handlePointerMove = (event: PointerEvent) => {
      const start = resizeStart.current;
      if (!start) return;
      onWidthChange(constrainInspectorWidth(start.width + start.clientX - event.clientX, window.innerWidth));
    };
    const stopResizing = () => {
      resizeStart.current = null;
      setResizing(false);
    };
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", stopResizing);
    window.addEventListener("pointercancel", stopResizing);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", stopResizing);
      window.removeEventListener("pointercancel", stopResizing);
    };
  }, [onWidthChange, resizing]);

  const startResizing = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeStart.current = Object.freeze({ clientX: event.clientX, width });
    setResizing(true);
  };

  const resizeWithKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 48 : 16;
    const next = event.key === "ArrowLeft"
      ? width + step
      : event.key === "ArrowRight"
        ? width - step
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? Number.MAX_SAFE_INTEGER
            : undefined;
    if (next === undefined) return;
    event.preventDefault();
    onWidthChange(constrainInspectorWidth(next, window.innerWidth));
  };

  const widthMinimum = constrainInspectorWidth(0, window.innerWidth);
  const widthMaximum = constrainInspectorWidth(Number.MAX_SAFE_INTEGER, window.innerWidth);
  return (
    <aside className={`inspector ${open ? "is-open" : ""}${resizing ? " is-resizing" : ""}${tab === "files" ? " inspector--files" : ""}`} aria-hidden={!open} inert={!open}>
      <div
        className="inspector__resize-handle"
        role="separator"
        tabIndex={open ? 0 : -1}
        aria-label="调整检查器宽度"
        aria-orientation="vertical"
        aria-valuemin={widthMinimum}
        aria-valuemax={widthMaximum}
        aria-valuenow={width}
        title="左右拖动调整宽度；双击恢复推荐宽度"
        onPointerDown={startResizing}
        onKeyDown={resizeWithKeyboard}
        onDoubleClick={() => onWidthChange(constrainInspectorWidth(tab === "files" ? FILE_INSPECTOR_WIDTH : DEFAULT_INSPECTOR_WIDTH, window.innerWidth))}
      />
      <div className="inspector__header">
        <div><small>{tab === "files" ? "LOCAL ARTIFACTS" : "SESSION LENS"}</small><strong>检查器</strong></div>
        <button type="button" className="icon-button" aria-label="关闭检查器" onClick={onClose}><X size={16} /></button>
      </div>
      <div className="inspector-tabs" role="tablist">
        <button type="button" role="tab" id="inspector-tab-context" aria-controls="inspector-panel-context" aria-selected={tab === "context"} className={tab === "context" ? "is-active" : ""} onClick={() => onTabChange("context")}>上下文</button>
        <button type="button" role="tab" id="inspector-tab-activity" aria-controls="inspector-panel-activity" aria-selected={tab === "activity"} className={tab === "activity" ? "is-active" : ""} onClick={() => onTabChange("activity")}>活动</button>
        <button type="button" role="tab" id="inspector-tab-tree" aria-controls="inspector-panel-tree" aria-selected={tab === "tree"} className={tab === "tree" ? "is-active" : ""} onClick={() => onTabChange("tree")}>分支</button>
        <button type="button" role="tab" id="inspector-tab-files" aria-controls="inspector-panel-files" aria-selected={tab === "files"} className={tab === "files" ? "is-active" : ""} onClick={() => onTabChange("files")}><span>文件</span>{fileReferences.length > 0 && <small aria-hidden="true">{fileReferences.length}</small>}</button>
      </div>
      {tab === "context" && <ContextPanel bootstrap={bootstrap} compactDisabled={compactDisabled} onCompact={onCompact} onExport={onExport} onClone={onClone} onRename={onRename} onExportDiagnostics={onExportDiagnostics} />}
      {tab === "activity" && <div className="inspector-panel">
        {onStopBackground && <button type="button" className="inspector-action" onClick={onStopBackground}><CircleAlert size={15} /><span><strong>停止 Pi 与后台计算</strong><small>本次 Pi 运行实例的本机子进程；远程 / 容器任务需另行核查</small></span></button>}
        <ActivityPanel tools={tools} queue={queue} extensionStatuses={extensionStatuses} extensionWidgets={extensionWidgets} />
        <NativeSubmissionPanel api={api} receipts={submissions ?? bootstrap.submissions ?? []} error={bootstrap.submissionError} onRefresh={onRefreshSubmissions ?? (() => undefined)} />
      </div>}
      {tab === "tree" && (
        <div className="inspector-panel tree-panel" id="inspector-panel-tree" role="tabpanel" aria-labelledby="inspector-tab-tree">
          <div className="tree-panel__intro"><GitFork size={15} /><p>会话是追加式树结构。可从任一用户消息创建新的独立分支。</p></div>
          <div className="session-tree">
            <SessionTree nodes={bootstrap.tree} leafId={bootstrap.leafId} onFork={onFork} />
            {bootstrap.tree.length === 0 && <div className="activity-empty"><GitFork size={18} /><p>发送第一条消息后，会话树会出现在这里。</p></div>}
          </div>
        </div>
      )}
      {(tab === "files" || filePreview) && (
        <div className="inspector-file-panel" id="inspector-panel-files" role="tabpanel" aria-labelledby="inspector-tab-files" hidden={tab !== "files"}>
          <FilePreviewPanel key={bootstrap.state.sessionId} api={api} inspection={filePreview} references={fileReferences} onSelect={onSelectFile} onReference={onReferenceFile} />
        </div>
      )}
    </aside>
  );
}
