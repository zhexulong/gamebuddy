import { useEffect, useState } from "react";
import type {
  ComposedExtensionCapabilityV1,
  ComposedExtensionRejectionCodeV1,
  ComposedExtensionsDiscoveryV1,
  ComposedReferenceGameBrowserApi,
} from "../composed-reference-game-browser-api";
import type { Locale } from "../i18n";
import { GenericGameSurfaceCard, type GenericGameSurfaceLabels } from "./GenericGameSurfaceCard";

type LocalizedText = Readonly<{ en: string; zh: string }>;

const EXTENSION_LABELS = Object.freeze({
  title: { en: "Installed extensions", zh: "已安装的扩展" },
  intro: {
    en: "Extensions found in this computer's extension folder. They are shown read-only and are not loaded or run yet.",
    zh: "在此电脑的扩展文件夹中找到的扩展。它们仅以只读方式展示，尚未加载或运行。",
  },
  loading: { en: "Reading installed extensions…", zh: "正在读取已安装的扩展…" },
  notConfigured: {
    en: "This build does not read an extension folder.",
    zh: "当前版本不读取扩展文件夹。",
  },
  empty: { en: "No extensions are installed yet.", zh: "尚未安装扩展。" },
  unavailable: {
    en: "Installed extensions could not be read right now.",
    zh: "暂时无法读取已安装的扩展。",
  },
  rejectedTitle: { en: "Folders that cannot be used", zh: "无法使用的文件夹" },
  rejectionReasons: {
    extension_manifest_invalid: {
      en: "The extension manifest is malformed or has invalid fields.",
      zh: "扩展清单格式错误或字段无效。",
    },
    extension_manifest_too_large: {
      en: "The extension manifest is larger than the size limit.",
      zh: "扩展清单超过大小上限。",
    },
    extension_id_mismatch: {
      en: "The extension identifier does not match its folder name.",
      zh: "扩展标识与文件夹名称不一致。",
    },
    extension_path_unsafe: {
      en: "The extension contains an unsafe file path.",
      zh: "扩展包含不安全的文件路径。",
    },
    extension_capability_unknown: {
      en: "The extension asks for something this build does not recognize.",
      zh: "扩展请求了当前版本无法识别的一项能力。",
    },
    extension_protocol_version_unsupported: {
      en: "The extension targets a protocol version this build does not support.",
      zh: "扩展针对当前版本不支持的协议版本。",
    },
    extension_id_conflict: {
      en: "More than one folder claims the same extension identifier.",
      zh: "多个文件夹声明了相同的扩展标识。",
    },
    extension_manifest_missing: {
      en: "The folder has no extension manifest.",
      zh: "该文件夹缺少扩展清单。",
    },
    extension_entrypoint_missing: {
      en: "The extension's entry file is missing.",
      zh: "扩展的入口文件不存在。",
    },
    extension_entrypoint_not_regular_file: {
      en: "The extension's entry path is not a regular file.",
      zh: "扩展的入口路径不是普通文件。",
    },
    extension_read_failed: {
      en: "The extension could not be read.",
      zh: "无法读取该扩展。",
    },
  } satisfies Readonly<Record<ComposedExtensionRejectionCodeV1, LocalizedText>>,
  capabilityLabels: {
    install: { en: "Installs games", zh: "安装游戏" },
    session: { en: "Joins a game", zh: "连接游戏" },
    action: { en: "Acts in the game", zh: "在游戏中操作" },
    observation: { en: "Observes the game", zh: "观察游戏" },
    speech: { en: "Speaks in the game", zh: "在游戏中语音" },
    settings: { en: "Has its own settings", zh: "提供自身设置" },
    presentation: { en: "Changes the display", zh: "调整显示" },
  } satisfies Readonly<Record<ComposedExtensionCapabilityV1, LocalizedText>>,
  card: {
    regionAria: { en: "Extension card", zh: "扩展卡片" },
    status: {
      connected: { en: "Connected", zh: "已连接" },
      idle: { en: "Idle", zh: "空闲" },
      active: { en: "Active", zh: "活动中" },
      stopping: { en: "Stopping", zh: "正在停止" },
      disconnected: { en: "Disconnected", zh: "已断开" },
      setup_required: { en: "Setup required", zh: "需要设置" },
      attached_external_host_active: { en: "External host active", zh: "外部宿主活动中" },
    },
    authorityLabel: { en: "Action permission", zh: "操作权限" },
    authority: {
      available: { en: "Available", zh: "可用" },
      paused: { en: "Paused", zh: "已暂停" },
      read_only: { en: "Read only", zh: "只读" },
      unavailable: { en: "Unavailable", zh: "不可用" },
      external_host: { en: "External host", zh: "外部宿主" },
    },
    latestOutcomeLabel: { en: "Latest outcome", zh: "最近结果" },
    noOutcome: { en: "None yet", zh: "暂无" },
    capabilitiesLabel: { en: "Capabilities", zh: "能力" },
    noCapabilities: { en: "No capabilities declared", zh: "未声明能力" },
    unknownCapability: { en: "Other capability", zh: "其他能力" },
    openSettings: { en: "Open settings", zh: "打开设置" },
    closeView: { en: "Close view", zh: "关闭视图" },
    attachedHostBadge: { en: "Attached", zh: "已附加" },
    attachedHostNote: {
      en: "Another application currently owns this extension.",
      zh: "另一个程序当前拥有此扩展。",
    },
    setupRequiredNote: {
      en: "This extension is not loaded yet. It stays read-only until it is set up.",
      zh: "此扩展尚未加载。在完成设置前保持只读。",
    },
    embeddingDegradedNote: {
      en: "This extension is running with reduced features.",
      zh: "此扩展正以精简功能运行。",
    },
    embeddingDisabledNote: {
      en: "This extension is not running.",
      zh: "此扩展未运行。",
    },
    technicalDetailsLabel: { en: "Technical details", zh: "技术详情" },
    integrationIdLabel: { en: "Integration ID", zh: "集成标识" },
    statusLabel: { en: "Status", zh: "状态" },
    shellOwnershipLabel: { en: "Owner", zh: "归属" },
    shellOwnership: {
      spawned: { en: "Started by GameBuddy", zh: "由 GameBuddy 启动" },
      attached: { en: "Attached", zh: "已附加" },
    },
    embeddingStatusLabel: { en: "Embedding", zh: "嵌入" },
    embeddingStatus: {
      ready: { en: "Ready", zh: "就绪" },
      degraded: { en: "Degraded", zh: "功能精简" },
      disabled: { en: "Disabled", zh: "已停用" },
    },
    capabilityCountLabel: { en: "Capability count", zh: "能力数量" },
  },
});

function localized(text: LocalizedText, locale: Locale): string {
  return locale === "zh-CN" ? text.zh : text.en;
}

function capabilityText(capability: string): LocalizedText {
  const key = capability as ComposedExtensionCapabilityV1;
  return EXTENSION_LABELS.capabilityLabels[key] ?? EXTENSION_LABELS.card.unknownCapability;
}

export function InstalledExtensionsSection({
  ready,
  locale,
  composedApi,
}: Readonly<{
  ready: boolean;
  locale: Locale;
  composedApi: Pick<ComposedReferenceGameBrowserApi, "readExtensions">;
}>) {
  const [discovery, setDiscovery] = useState<ComposedExtensionsDiscoveryV1 | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void (async () => {
      try {
        const result = await composedApi.readExtensions();
        if (!cancelled) {
          setDiscovery(result);
          setUnavailable(false);
        }
      } catch {
        if (!cancelled) setUnavailable(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, composedApi]);

  if (!ready) return null;

  const tr = (text: LocalizedText): string => localized(text, locale);
  const cardCopy: GenericGameSurfaceLabels = {
    regionAria: tr(EXTENSION_LABELS.card.regionAria),
    statusLabels: {
      connected: tr(EXTENSION_LABELS.card.status.connected),
      idle: tr(EXTENSION_LABELS.card.status.idle),
      active: tr(EXTENSION_LABELS.card.status.active),
      stopping: tr(EXTENSION_LABELS.card.status.stopping),
      disconnected: tr(EXTENSION_LABELS.card.status.disconnected),
      setup_required: tr(EXTENSION_LABELS.card.status.setup_required),
      attached_external_host_active: tr(EXTENSION_LABELS.card.status.attached_external_host_active),
    },
    authorityLabel: tr(EXTENSION_LABELS.card.authorityLabel),
    authorityLabels: {
      available: tr(EXTENSION_LABELS.card.authority.available),
      paused: tr(EXTENSION_LABELS.card.authority.paused),
      read_only: tr(EXTENSION_LABELS.card.authority.read_only),
      unavailable: tr(EXTENSION_LABELS.card.authority.unavailable),
      external_host: tr(EXTENSION_LABELS.card.authority.external_host),
    },
    latestOutcomeLabel: tr(EXTENSION_LABELS.card.latestOutcomeLabel),
    noOutcome: tr(EXTENSION_LABELS.card.noOutcome),
    capabilitiesLabel: tr(EXTENSION_LABELS.card.capabilitiesLabel),
    noCapabilities: tr(EXTENSION_LABELS.card.noCapabilities),
    formatCapability: (capability) => tr(capabilityText(capability)),
    openSettings: tr(EXTENSION_LABELS.card.openSettings),
    closeView: tr(EXTENSION_LABELS.card.closeView),
    attachedHostBadge: tr(EXTENSION_LABELS.card.attachedHostBadge),
    attachedHostNote: tr(EXTENSION_LABELS.card.attachedHostNote),
    setupRequiredNote: tr(EXTENSION_LABELS.card.setupRequiredNote),
    embeddingDegradedNote: tr(EXTENSION_LABELS.card.embeddingDegradedNote),
    embeddingDisabledNote: tr(EXTENSION_LABELS.card.embeddingDisabledNote),
    technicalDetailsLabel: tr(EXTENSION_LABELS.card.technicalDetailsLabel),
    integrationIdLabel: tr(EXTENSION_LABELS.card.integrationIdLabel),
    statusLabel: tr(EXTENSION_LABELS.card.statusLabel),
    shellOwnershipLabel: tr(EXTENSION_LABELS.card.shellOwnershipLabel),
    shellOwnershipLabels: {
      spawned: tr(EXTENSION_LABELS.card.shellOwnership.spawned),
      attached: tr(EXTENSION_LABELS.card.shellOwnership.attached),
    },
    embeddingStatusLabel: tr(EXTENSION_LABELS.card.embeddingStatusLabel),
    embeddingStatusLabels: {
      ready: tr(EXTENSION_LABELS.card.embeddingStatus.ready),
      degraded: tr(EXTENSION_LABELS.card.embeddingStatus.degraded),
      disabled: tr(EXTENSION_LABELS.card.embeddingStatus.disabled),
    },
    capabilityCountLabel: tr(EXTENSION_LABELS.card.capabilityCountLabel),
  };

  return (
    <section
      className="game-subpanel"
      data-testid="installed-extensions-section"
      aria-label={tr(EXTENSION_LABELS.title)}
    >
      <h3 className="section-subtitle">{tr(EXTENSION_LABELS.title)}</h3>
      <p className="game-subpanel-note">{tr(EXTENSION_LABELS.intro)}</p>
      {unavailable ? (
        <p className="game-subpanel-note" role="status" data-testid="installed-extensions-unavailable">
          {tr(EXTENSION_LABELS.unavailable)}
        </p>
      ) : discovery === null ? (
        <p className="game-subpanel-note" role="status" data-testid="installed-extensions-loading">
          {tr(EXTENSION_LABELS.loading)}
        </p>
      ) : !discovery.configured ? (
        <p className="game-subpanel-note" data-testid="installed-extensions-not-configured">
          {tr(EXTENSION_LABELS.notConfigured)}
        </p>
      ) : (
        <>
          {discovery.extensions.length === 0 && (
            <p className="game-subpanel-note" data-testid="installed-extensions-empty">
              {tr(EXTENSION_LABELS.empty)}
            </p>
          )}
          {discovery.extensions.length > 0 && (
            <ul className="game-choice-list" data-testid="installed-extensions-list">
              {discovery.extensions.map((extension) => (
                <li key={extension.adapterId}>
                  <GenericGameSurfaceCard
                    integrationId={extension.adapterId}
                    displayName={extension.displayName}
                    status="setup_required"
                    actionAuthority="read_only"
                    capabilities={extension.capabilities}
                    latestOutcome={null}
                    hasSettings={false}
                    headingLevel="h4"
                    copy={cardCopy}
                  />
                </li>
              ))}
            </ul>
          )}
          {discovery.rejected.length > 0 && (
            <>
              <p className="game-subpanel-note" data-testid="installed-extensions-rejected-title">
                {tr(EXTENSION_LABELS.rejectedTitle)}
              </p>
              <ul className="game-choice-list" data-testid="installed-extensions-rejected">
                {discovery.rejected.map((entry) => (
                  <li
                    className="game-choice"
                    key={`${entry.directoryName}:${entry.code}:${entry.field ?? ""}`}
                    data-rejection-code={entry.code}
                    data-rejection-field={entry.field ?? undefined}
                  >
                    <span className="game-choice-label">{entry.directoryName}</span>
                    <span className="installation-source">{tr(EXTENSION_LABELS.rejectionReasons[entry.code])}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}
