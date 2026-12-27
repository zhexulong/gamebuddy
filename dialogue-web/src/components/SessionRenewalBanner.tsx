import { useState } from "react";
import type { Locale } from "../i18n";
import type { SessionRenewalFailedError } from "./session-rotation-coordinator";
import { ShellStatusNotice, type ShellStatusNoticeLabels } from "./ShellStatusNotice";

type BilingualText = Readonly<{ en: string; zh: string }>;

const NOTICE_TEXT = Object.freeze({
  bootstrapEyebrow: { en: "Startup interrupted", zh: "启动中断" },
  bootstrapTitle: { en: "Could not start the session", zh: "暂时无法建立会话" },
  bootstrapMessage: {
    en: "The local service is not ready yet. Your chats and memories were not modified.",
    zh: "本地服务尚未就绪，未修改你的聊天与记忆数据。",
  },
  renewalEyebrow: { en: "Session renewal", zh: "会话续期" },
  renewalTitle: { en: "Could not renew the session", zh: "当前会话续期失败" },
  renewalMessage: {
    en: "Your view and unsent draft are still preserved. Check the local service and retry renewal.",
    zh: "你的界面与未发送内容仍然保留。请检查本地服务状态后重试续期。",
  },
  restartingEyebrow: { en: "Recovering", zh: "正在恢复" },
  restartingTitle: { en: "Local service is restarting", zh: "本地服务正在重启" },
  restartingMessage: { en: "Connection will resume shortly.", zh: "稍候片刻即可恢复连接。" },
  attachedEyebrow: { en: "External instance", zh: "外部实例" },
  attachedTitle: { en: "Attached to a running instance", zh: "正在连接已运行的实例" },
  attachedMessage: {
    en: "This window is attached to another running GameBuddy instance.",
    zh: "当前窗口连接到了另一个已在运行的 GameBuddy 实例。",
  },
  setupEyebrow: { en: "Setup required", zh: "需要设置" },
  setupTitle: { en: "Complete setup first", zh: "请先完成基础设置" },
  setupMessage: { en: "Finish setup to start chatting.", zh: "完成设置后即可开始使用。" },
  causeLabel: { en: "Cause code", zh: "原因代码" },
  requestIdLabel: { en: "Request ID", zh: "请求编号" },
  technicalDetailsLabel: { en: "Technical details", zh: "查看技术详情" },
  retry: { en: "Retry renewal", zh: "重试续期" },
  copyDiagnostic: { en: "Copy diagnostics", zh: "复制诊断信息" },
  diagnosticCopied: { en: "Copied", zh: "已复制" },
  openLogs: { en: "Open logs", zh: "打开日志" },
  openSettings: { en: "Open settings", zh: "前往设置" },
  closeView: { en: "Close", zh: "关闭" },
  restartingProgressAria: { en: "Recovering connection", zh: "正在恢复连接" },
} satisfies Record<string, BilingualText>);

function pick(locale: Locale, text: BilingualText): string {
  return locale === "zh-CN" ? text.zh : text.en;
}

function noticeLabels(locale: Locale): ShellStatusNoticeLabels {
  return {
    notices: {
      bootstrap_failed_409: {
        eyebrow: pick(locale, NOTICE_TEXT.bootstrapEyebrow),
        title: pick(locale, NOTICE_TEXT.bootstrapTitle),
        message: pick(locale, NOTICE_TEXT.bootstrapMessage),
      },
      session_renewal_failed: {
        eyebrow: pick(locale, NOTICE_TEXT.renewalEyebrow),
        title: pick(locale, NOTICE_TEXT.renewalTitle),
        message: pick(locale, NOTICE_TEXT.renewalMessage),
      },
      host_restarting: {
        eyebrow: pick(locale, NOTICE_TEXT.restartingEyebrow),
        title: pick(locale, NOTICE_TEXT.restartingTitle),
        message: pick(locale, NOTICE_TEXT.restartingMessage),
      },
      attached_external_host: {
        eyebrow: pick(locale, NOTICE_TEXT.attachedEyebrow),
        title: pick(locale, NOTICE_TEXT.attachedTitle),
        message: pick(locale, NOTICE_TEXT.attachedMessage),
      },
      setup_required: {
        eyebrow: pick(locale, NOTICE_TEXT.setupEyebrow),
        title: pick(locale, NOTICE_TEXT.setupTitle),
        message: pick(locale, NOTICE_TEXT.setupMessage),
      },
    },
    causeLabel: pick(locale, NOTICE_TEXT.causeLabel),
    requestIdLabel: pick(locale, NOTICE_TEXT.requestIdLabel),
    technicalDetailsLabel: pick(locale, NOTICE_TEXT.technicalDetailsLabel),
    retry: pick(locale, NOTICE_TEXT.retry),
    copyDiagnostic: pick(locale, NOTICE_TEXT.copyDiagnostic),
    diagnosticCopied: pick(locale, NOTICE_TEXT.diagnosticCopied),
    openLogs: pick(locale, NOTICE_TEXT.openLogs),
    openSettings: pick(locale, NOTICE_TEXT.openSettings),
    closeView: pick(locale, NOTICE_TEXT.closeView),
    restartingProgressAria: pick(locale, NOTICE_TEXT.restartingProgressAria),
  };
}

export function SessionRenewalBanner({
  failure,
  locale,
  onRetry,
}: Readonly<{
  failure: SessionRenewalFailedError;
  locale: Locale;
  onRetry: () => Promise<void>;
}>) {
  const [copied, setCopied] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const copy = noticeLabels(locale);

  const handleCopy = (): void => {
    const payload = [
      `code=${failure.reason}`,
      `cause=${failure.causeCode ?? "unspecified"}`,
      ...(failure.requestId === null ? [] : [`requestId=${failure.requestId}`]),
    ].join("\n");
    void navigator.clipboard?.writeText(payload).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };

  return (
    <ShellStatusNotice
      kind="session_renewal_failed"
      copy={copy}
      cause={failure.causeCode ?? failure.reason}
      requestId={failure.requestId}
      copied={copied}
      pendingAction={retrying ? "retry" : null}
      onRetry={() => {
        setRetrying(true);
        void onRetry().finally(() => setRetrying(false));
      }}
      onCopyDiagnostic={handleCopy}
    />
  );
}
