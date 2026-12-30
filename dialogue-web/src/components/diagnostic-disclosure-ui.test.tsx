import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { clearClientDiagnostics, recordClientDiagnostic } from "../client-diagnostics";
import { writeTextToClipboard } from "../clipboard";
import { messages } from "../i18n";
import { validateVoiceDevices, validateVoicePreference, validateVoiceProviderState } from "../management-pipeline-api";
import { resolveVoiceFailureHint, voiceFailureHintKind } from "../voice-failure-hints";
import { ProblemView } from "./ProblemView";
import { VoiceMicSettingsSection } from "./VoiceMicSettingsSection";
import { VoiceProvidersSettingsSection } from "./VoiceProvidersSettingsSection";

const BASE_PROVIDERS = validateVoiceProviderState({
  revision: 2,
  tts: {
    mode: "builtin_mimo",
    baseUrl: "",
    model: "",
    voice: "",
    locale: "auto",
    allowLoopbackHttp: false,
    hasApiKey: false,
    apiKeyMask: null,
  },
  stt: {
    mode: "builtin_groq",
    baseUrl: "",
    model: "",
    locale: "auto",
    allowLoopbackHttp: false,
    hasApiKey: false,
    apiKeyMask: null,
  },
});

const BASE_PREFERENCE = validateVoicePreference({
  revision: 3,
  disclosureVersion: null,
  consent: "undecided",
  decidedAtMs: null,
  outputDevice: null,
  inputDevice: null,
  micDisclosureVersion: null,
  micConsent: "undecided",
  micDecidedAtMs: null,
  persona: null,
});

const BASE_DEVICES = validateVoiceDevices({
  devices: [],
  inputDevices: [{ id: "wavein:1", name: "USB Mic", isLoopback: false }],
  defaultSelectable: true,
});

void test("ProblemView renders collapsed sanitized diagnostics, log hint, copy control, and no secrets", () => {
  const labels = messages("en");
  clearClientDiagnostics();
  recordClientDiagnostic({
    atMs: 1_700_000_000_000,
    source: "voice_providers",
    code: "voice_providers_read_failed",
    causeCode: "runtime_unavailable",
    requestId: "req-1",
    status: 503,
    summary:
      "Authorization: Bearer top-secret-token gsk_abc123 sk-proj-secret mimo_secret https://example.test/v1?api_key=secret-value",
  });
  const html = renderToStaticMarkup(
    <ProblemView
      title={labels.problemInternalErrorTitle}
      detail={labels.failure}
      stepLine={null}
      action={{ label: labels.problemRetryRead, run: () => undefined }}
      labels={labels}
    />,
  );
  assert.ok(html.includes('data-testid="problem-retry-read"'));
  assert.ok(html.includes('data-testid="client-diagnostics-disclosure"'));
  const detailsTag = /<details[^>]*data-testid="client-diagnostics-disclosure"[^>]*>/u.exec(html)?.[0] ?? "";
  assert.ok(detailsTag.length > 0, "diagnostics disclosure must render");
  assert.equal(/\sopen(?:=|\s|>)/u.test(detailsTag), false, "diagnostics disclosure must be collapsed by default");
  assert.ok(html.includes("req-1"));
  assert.ok(html.includes("runtime_unavailable"));
  assert.ok(html.includes("503"));
  assert.ok(html.includes("[redacted]"));
  assert.ok(html.includes("logs/desktop.log"));
  assert.ok(html.includes("logs/host-diagnostics.jsonl"));
  assert.ok(html.includes(labels.clientDiagnosticsCopy));
  for (const secret of ["top-secret-token", "gsk_abc123", "sk-proj-secret", "mimo_secret", "secret-value"]) {
    assert.equal(html.includes(secret), false, `diagnostics UI leaked ${secret}`);
  }
  clearClientDiagnostics();
});

void test("clipboard copy reports success, missing clipboard, and rejected clipboard without throwing", async () => {
  const written: string[] = [];
  const success = await writeTextToClipboard("diagnostic bundle", {
    clipboard: {
      writeText: async (text) => {
        written.push(text);
      },
    },
    document: null,
  });
  assert.equal(success, true);
  assert.deepEqual(written, ["diagnostic bundle"]);

  assert.equal(await writeTextToClipboard("diagnostic bundle", { clipboard: null, document: null }), false);
  assert.equal(
    await writeTextToClipboard("diagnostic bundle", {
      clipboard: {
        writeText: async () => {
          throw new Error("permission denied");
        },
      },
      document: null,
    }),
    false,
  );

  let appended = 0;
  let removed = 0;
  let selected = false;
  const field = {
    value: "",
    setAttribute: () => undefined,
    style: { position: "", inset: "", opacity: "" },
    select: () => {
      selected = true;
    },
    remove: () => {
      removed += 1;
    },
  };
  const fakeDocument = {
    createElement: () => field,
    body: {
      append: () => {
        appended += 1;
      },
    },
    execCommand: (command: string) => command === "copy",
  } as unknown as Document;
  assert.equal(
    await writeTextToClipboard("diagnostic bundle", {
      clipboard: {
        writeText: async () => {
          throw new Error("permission denied");
        },
      },
      document: fakeDocument,
    }),
    true,
  );
  assert.equal(field.value, "diagnostic bundle");
  assert.equal(selected, true);
  assert.equal(appended, 1);
  assert.equal(removed, 1);
});

void test("voice failure hints map rate limit and capture codes honestly in both locales", () => {
  const en = messages("en");
  const zh = messages("zh-CN");
  assert.equal(voiceFailureHintKind({ status: 429 }), "rate_limited");
  assert.equal(voiceFailureHintKind({ code: "rate_limited" }), "rate_limited");
  assert.equal(voiceFailureHintKind({ code: "quota_exceeded" }), "rate_limited");
  assert.equal(voiceFailureHintKind({ code: "cooldown" }), "rate_limited");
  assert.equal(voiceFailureHintKind({ code: "windows_capture_start_failed:wavein_open_32" }), "capture_start_failed");
  assert.equal(voiceFailureHintKind({ code: "wavein_open_4" }), "capture_start_failed");
  assert.equal(voiceFailureHintKind({ code: "endpoint_not_found" }), "capture_start_failed");
  assert.equal(voiceFailureHintKind({ code: "input_device_loopback_rejected" }), "loopback_rejected");

  for (const locale of ["en", "zh-CN"] as const) {
    const labels = messages(locale);
    const rate = resolveVoiceFailureHint({ status: 429 }, labels);
    const capture = resolveVoiceFailureHint({ code: "windows_capture_start_failed:wavein_open_32" }, labels);
    const endpoint = resolveVoiceFailureHint({ code: "endpoint_not_found" }, labels);
    const loopback = resolveVoiceFailureHint({ code: "input_device_loopback_rejected" }, labels);
    assert.equal(rate, labels.voiceFailureHintRateLimited);
    assert.equal(capture, labels.voiceFailureHintCaptureStartFailed);
    assert.equal(endpoint, labels.voiceFailureHintCaptureStartFailed);
    assert.equal(loopback, labels.voiceFailureHintLoopbackRejected);
    assert.ok(rate && !rate.includes("rate_limited") && !rate.includes("429"));
    assert.ok(loopback && !loopback.includes("input_device_loopback_rejected"));
  }
  assert.notEqual(en.voiceFailureHintRateLimited, zh.voiceFailureHintRateLimited);
  assert.notEqual(en.voiceFailureHintCaptureStartFailed, zh.voiceFailureHintCaptureStartFailed);
  assert.notEqual(en.voiceFailureHintLoopbackRejected, zh.voiceFailureHintLoopbackRejected);
});

void test("zh/en hints render in ProblemView and voice settings while raw codes stay in technical details", () => {
  const cases: readonly Readonly<{
    code: string;
    status?: number;
    label: "voiceFailureHintRateLimited" | "voiceFailureHintCaptureStartFailed" | "voiceFailureHintLoopbackRejected";
  }>[] = [
    { code: "rate_limited", status: 429, label: "voiceFailureHintRateLimited" },
    { code: "windows_capture_start_failed:wavein_open_32", label: "voiceFailureHintCaptureStartFailed" },
    { code: "endpoint_not_found", label: "voiceFailureHintCaptureStartFailed" },
    { code: "input_device_loopback_rejected", label: "voiceFailureHintLoopbackRejected" },
  ];
  for (const locale of ["en", "zh-CN"] as const) {
    const labels = messages(locale);
    for (const entry of cases) {
      clearClientDiagnostics();
      recordClientDiagnostic({
        source: "voice_test",
        code: entry.code,
        ...(entry.status === undefined ? {} : { status: entry.status }),
      });
      const html = renderToStaticMarkup(
        <ProblemView
          title={labels.problemInternalErrorTitle}
          detail={labels.failure}
          stepLine={null}
          action={null}
          labels={labels}
        />,
      );
      const hintHtml = /<p[^>]*data-testid="problem-voice-hint"[^>]*>([\s\S]*?)<\/p>/u.exec(html)?.[1] ?? "";
      assert.ok(
        hintHtml.includes(labels[entry.label]),
        `${locale} ProblemView missing ${entry.label} for ${entry.code}`,
      );
      assert.equal(hintHtml.includes(entry.code), false, "hint text must not print the raw diagnostic code");
      assert.ok(html.includes(entry.code), "raw diagnostic code must remain inside technical details");
    }
  }

  const zh = messages("zh-CN");
  clearClientDiagnostics();
  recordClientDiagnostic({ source: "voice_providers", code: "rate_limited", status: 429 });
  const providersHtml = renderToStaticMarkup(
    <VoiceProvidersSettingsSection
      providersView={{ kind: "ready", state: BASE_PROVIDERS, pending: false }}
      labels={zh}
    />,
  );
  assert.ok(providersHtml.includes(zh.voiceFailureHintRateLimited));
  assert.ok(providersHtml.includes('data-testid="client-diagnostics-disclosure"'));
  assert.ok(providersHtml.includes("logs/desktop.log"));

  clearClientDiagnostics();
  recordClientDiagnostic({ source: "voice_capture", code: "windows_capture_start_failed:wavein_open_32" });
  const micHtml = renderToStaticMarkup(
    <VoiceMicSettingsSection
      voiceView={{ kind: "ready", preference: BASE_PREFERENCE, devices: BASE_DEVICES, pending: false }}
      labels={zh}
      onVoiceAction={() => undefined}
    />,
  );
  assert.ok(micHtml.includes(zh.voiceFailureHintCaptureStartFailed));
  clearClientDiagnostics();
});
