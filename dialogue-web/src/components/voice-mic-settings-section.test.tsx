import assert from "node:assert/strict";
import test from "node:test";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { messages, type Messages } from "../i18n";
import {
  validateVoiceDevices,
  validateVoicePreference,
  type TavernVoiceDevicesV1,
  type TavernVoicePreferenceV1,
} from "../management-pipeline-api";
import { VoiceSettingsPanel, type VoiceView } from "./management-panels";
import { VoiceMicSettingsSection, voicePreferenceCommand } from "./VoiceMicSettingsSection";

type ElementWithProps = Readonly<{ type: unknown; props: Record<string, unknown> }>;
type ReadyVoiceView = Extract<VoiceView, { kind: "ready" }>;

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
  inputDevices: [
    { id: "wavein:1", name: "USB Mic", isLoopback: false },
    { id: "wasapi:{0.0.0.00000000}.{abc}", name: "Classic Mic", isLoopback: false },
    { id: "wavein:2", name: "Stereo Mix", isLoopback: true },
  ],
  defaultSelectable: true,
});

function preferenceWith(overrides: Partial<TavernVoicePreferenceV1>): TavernVoicePreferenceV1 {
  return validateVoicePreference({ ...BASE_PREFERENCE, ...overrides });
}

function readyView({
  preference = BASE_PREFERENCE,
  devices = BASE_DEVICES,
  pending = false,
}: Readonly<{
  preference?: TavernVoicePreferenceV1;
  devices?: TavernVoiceDevicesV1 | null;
  pending?: boolean;
}> = {}): ReadyVoiceView {
  return { kind: "ready", preference, devices, pending };
}

function elementsOf(node: ReactNode, found: ElementWithProps[] = []): ElementWithProps[] {
  if (Array.isArray(node)) {
    for (const child of node) elementsOf(child, found);
    return found;
  }
  if (!isValidElement(node)) return found;
  const props = node.props as Record<string, unknown>;
  found.push({ type: node.type, props });
  elementsOf(props.children as ReactNode, found);
  return found;
}

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!isValidElement(node)) return "";
  return textOf((node.props as { children?: ReactNode }).children);
}

function buttonByLabel(tree: ReactNode, label: string): ElementWithProps {
  const found = elementsOf(tree).find(
    (element) => element.type === "button" && textOf(element.props.children as ReactNode) === label,
  );
  if (found === undefined) throw new Error(`button ${JSON.stringify(label)} must render`);
  return found;
}

function selectById(tree: ReactNode, id: string): ElementWithProps {
  const found = elementsOf(tree).find((element) => element.type === "select" && element.props.id === id);
  if (found === undefined) throw new Error(`select ${JSON.stringify(id)} must render`);
  return found;
}

function cloudConsentLabel(labels: Messages, state: "undecided" | "accepted" | "revoked"): string {
  return labels[`voiceConsent${state[0].toUpperCase()}${state.slice(1)}` as keyof Messages];
}

void test("microphone labels are bilingual, distinct from cloud TTS words, and use the default microphone label", () => {
  const en = messages("en");
  const zh = messages("zh-CN");
  assert.equal(en.voiceDefaultInput, "Default system microphone");
  const keys = [
    "voiceMicSettings",
    "voiceMicDisclosure",
    "voiceMicConsent",
    "voiceMicConsentUndecided",
    "voiceMicConsentAccepted",
    "voiceMicConsentRevoked",
    "voiceMicDisclosureVersion",
    "voiceMicDisclosureUndisclosed",
    "voiceMicAccept",
    "voiceMicRevoke",
    "voiceMicInputDevice",
    "voiceDefaultInput",
    "voiceMicPinnedInputUnlisted",
    "voiceMicLoopbackUnsupported",
    "voiceOpenMic",
    "voiceOpenMicEnable",
    "voiceOpenMicDisable",
    "voiceOpenMicConsentRequired",
  ] as const;
  for (const key of keys) {
    assert.notEqual(en[key], zh[key], `${key} must have distinct en and zh-CN labels`);
  }
  assert.notEqual(en.voiceMicConsent, en.voiceConsent);
  assert.notEqual(en.voiceMicAccept, en.voiceAccept);
  assert.notEqual(en.voiceMicRevoke, en.voiceRevoke);
  assert.notEqual(en.voiceMicConsentAccepted, en.voiceConsentAccepted);
  assert.notEqual(en.voiceMicConsentRevoked, en.voiceConsentRevoked);
});

void test("microphone consent renders independently from cloud TTS consent", () => {
  const labels = messages("en");
  const calls: unknown[][] = [];
  const cloudRevokedMicUndecided = readyView({
    preference: preferenceWith({
      consent: "revoked",
      disclosureVersion: null,
      decidedAtMs: 10,
      micConsent: "undecided",
      micDisclosureVersion: null,
      micDecidedAtMs: null,
    }),
  });
  const tree = VoiceMicSettingsSection({
    voiceView: cloudRevokedMicUndecided,
    labels,
    onVoiceAction: (...args) => calls.push(args),
  });
  const accept = buttonByLabel(tree, labels.voiceMicAccept);
  assert.equal(accept.props.disabled, false);
  const status = elementsOf(tree).find((element) => element.props["data-voice-mic-consent"] !== undefined);
  assert.ok(status !== undefined, "microphone consent status must render");
  assert.equal(status.props["data-voice-mic-consent"], "undecided");
  assert.equal(textOf(status.props.children as ReactNode), labels.voiceMicConsentUndecided);
  (accept.props.onClick as () => void)();
  assert.deepEqual(calls, [["acceptMicConsent"]]);
  assert.deepEqual(voicePreferenceCommand("acceptMicConsent", 3), {
    expectedRevision: 3,
    action: "acceptMicConsent",
    disclosureVersion: "mic-open-v1",
  });

  const revokedHtml = renderToStaticMarkup(
    <VoiceSettingsPanel
      voiceView={cloudRevokedMicUndecided}
      labels={labels}
      onAccept={() => {}}
      onRevoke={() => {}}
      onSelectDevice={() => {}}
      onSelectPersona={() => {}}
      onMicAction={() => {}}
    />,
  );
  assert.ok(revokedHtml.includes(cloudConsentLabel(labels, "revoked")));
  assert.ok(revokedHtml.includes(labels.voiceMicConsentUndecided));
  assert.equal(revokedHtml.includes(labels.voiceMicConsentAccepted), false);

  const micAcceptedCloudUndecided = readyView({
    preference: preferenceWith({
      consent: "undecided",
      disclosureVersion: null,
      decidedAtMs: null,
      micConsent: "accepted",
      micDisclosureVersion: "mic-open-v1",
      micDecidedAtMs: 20,
    }),
  });
  const acceptedHtml = renderToStaticMarkup(
    <VoiceSettingsPanel
      voiceView={micAcceptedCloudUndecided}
      labels={labels}
      onAccept={() => {}}
      onRevoke={() => {}}
      onSelectDevice={() => {}}
      onSelectPersona={() => {}}
      onMicAction={() => {}}
    />,
  );
  assert.ok(acceptedHtml.includes(cloudConsentLabel(labels, "undecided")));
  assert.ok(acceptedHtml.includes(labels.voiceMicConsentAccepted));
  assert.ok(acceptedHtml.includes("mic-open-v1"));
  assert.equal(acceptedHtml.includes(labels.voiceMicConsentUndecided), false);
});

void test("clicking microphone accept and revoke emits exact independent consent actions", () => {
  const labels = messages("en");
  const calls: unknown[][] = [];
  const cloudAcceptedMicAccepted = readyView({
    preference: preferenceWith({
      consent: "accepted",
      disclosureVersion: "mimo-cloud-tts-v1",
      decidedAtMs: 1,
      micConsent: "accepted",
      micDisclosureVersion: "mic-open-v1",
      micDecidedAtMs: 2,
    }),
  });
  const tree = VoiceMicSettingsSection({
    voiceView: cloudAcceptedMicAccepted,
    labels,
    onVoiceAction: (...args) => calls.push(args),
  });
  (buttonByLabel(tree, labels.voiceMicAccept).props.onClick as () => void)();
  (buttonByLabel(tree, labels.voiceMicRevoke).props.onClick as () => void)();
  assert.deepEqual(calls, [["acceptMicConsent"], ["revokeMicConsent"]]);
  assert.deepEqual(voicePreferenceCommand("revokeMicConsent", 4), {
    expectedRevision: 4,
    action: "revokeMicConsent",
  });
});

void test("input device selector maps default and specific devices and blocks loopback selection", () => {
  const labels = messages("en");
  const calls: unknown[][] = [];
  const tree = VoiceMicSettingsSection({
    voiceView: readyView(),
    labels,
    onVoiceAction: (...args) => calls.push(args),
  });
  const select = selectById(tree, "voice-input-device");
  const options = elementsOf(tree).filter((element) => element.type === "option");
  const defaultOption = options.find((element) => element.props.value === "");
  assert.ok(defaultOption !== undefined, "default microphone option must render");
  assert.equal(textOf(defaultOption.props.children as ReactNode), labels.voiceDefaultInput);
  const specificOption = options.find((element) => element.props.value === "wavein:1");
  assert.ok(specificOption !== undefined, "specific microphone option must render");
  assert.equal(specificOption.props.disabled, false);
  assert.equal(textOf(specificOption.props.children as ReactNode), "USB Mic");
  const loopbackOption = options.find((element) => element.props.value === "wavein:2");
  assert.ok(loopbackOption !== undefined, "loopback microphone option must stay visible");
  assert.equal(loopbackOption.props.disabled, true);
  assert.equal(textOf(loopbackOption.props.children as ReactNode), `Stereo Mix${labels.voiceMicLoopbackUnsupported}`);
  const onChange = select.props.onChange as (event: { target: { value: string } }) => void;
  onChange({ target: { value: "" } });
  onChange({ target: { value: "wavein:1" } });
  onChange({ target: { value: "wavein:2" } });
  onChange({ target: { value: "wavein:99" } });
  assert.deepEqual(calls, [
    ["setInputDevice", null],
    ["setInputDevice", "wavein:1"],
  ]);
});

void test("an unlisted pinned input device stays visible and disabled while the selection keeps it", () => {
  const labels = messages("en");
  const tree = VoiceMicSettingsSection({
    voiceView: readyView({ preference: preferenceWith({ inputDevice: "wavein:9" }) }),
    labels,
    onVoiceAction: () => {},
  });
  const select = selectById(tree, "voice-input-device");
  assert.equal(select.props.value, "wavein:9");
  const options = elementsOf(tree).filter((element) => element.type === "option");
  assert.ok(options.some((element) => element.props.value === ""));
  const pinned = options.find((element) => element.props.value === "wavein:9");
  assert.ok(pinned !== undefined, "pinned microphone option must stay visible");
  assert.equal(pinned.props.disabled, true);
  assert.equal(textOf(pinned.props.children as ReactNode), labels.voiceMicPinnedInputUnlisted);
});

void test("microphone controls disable while pending and render in both locales", () => {
  for (const locale of ["en", "zh-CN"] as const) {
    const labels = messages(locale);
    const tree = VoiceMicSettingsSection({
      voiceView: readyView({ pending: true }),
      labels,
      onVoiceAction: () => {},
    });
    const buttons = elementsOf(tree).filter((element) => element.type === "button");
    assert.equal(buttons.length, 3);
    for (const button of buttons) assert.equal(button.props.disabled, true);
    assert.equal(selectById(tree, "voice-input-device").props.disabled, true);
    const label = elementsOf(tree).find(
      (element) => element.type === "label" && element.props.htmlFor === "voice-input-device",
    );
    assert.ok(label !== undefined, "microphone input label must point at the select id");
    assert.equal(textOf(label.props.children as ReactNode), labels.voiceMicInputDevice);
    const html = renderToStaticMarkup(
      <VoiceMicSettingsSection voiceView={readyView()} labels={labels} onVoiceAction={() => {}} />,
    );
    assert.ok(html.includes(labels.voiceMicSettings));
    assert.ok(html.includes(labels.voiceMicDisclosure));
    assert.ok(html.includes(labels.voiceMicConsent));
    assert.ok(html.includes(labels.voiceMicInputDevice));
  }
});

void test("open-mic toggle is disabled until microphone consent is accepted and names the refusal", () => {
  for (const locale of ["en", "zh-CN"] as const) {
    const labels = messages(locale);
    for (const micConsent of ["undecided", "revoked"] as const) {
      const tree = VoiceMicSettingsSection({
        voiceView: readyView({ preference: preferenceWith({ micConsent }) }),
        labels,
        onVoiceAction: () => {},
      });
      const toggle = elementsOf(tree).find(
        (element) => element.type === "button" && element.props["data-voice-open-mic-toggle"] !== undefined,
      );
      assert.ok(toggle !== undefined, "open-mic toggle must render");
      assert.equal(toggle.props.disabled, true);
      assert.equal(toggle.props["aria-pressed"], false);
      assert.equal(textOf(toggle.props.children as ReactNode), labels.voiceOpenMicEnable);
      assert.match(String(toggle.props["aria-label"]), new RegExp(labels.voiceOpenMicConsentRequired));
      assert.equal(toggle.props.title, labels.voiceOpenMicConsentRequired);
    }
  }
});

void test("open-mic toggle is enabled with accepted mic consent and reports explicit user toggles", () => {
  const labels = messages("en");
  const calls: boolean[] = [];
  const accepted = readyView({
    preference: preferenceWith({ micConsent: "accepted", micDisclosureVersion: "mic-open-v1", micDecidedAtMs: 1 }),
  });
  const offTree = VoiceMicSettingsSection({
    voiceView: accepted,
    labels,
    onVoiceAction: () => {},
    openMicEnabled: false,
    onOpenMicToggle: (next) => calls.push(next),
  });
  const off = elementsOf(offTree).find(
    (element) => element.type === "button" && element.props["data-voice-open-mic-toggle"] !== undefined,
  );
  assert.ok(off !== undefined);
  assert.equal(off.props.disabled, false);
  assert.equal(off.props["aria-pressed"], false);
  assert.equal(off.props["aria-label"], labels.voiceOpenMicEnable);
  assert.equal(textOf(off.props.children as ReactNode), labels.voiceOpenMicEnable);
  (off.props.onClick as () => void)();
  assert.deepEqual(calls, [true]);

  const onTree = VoiceMicSettingsSection({
    voiceView: accepted,
    labels,
    onVoiceAction: () => {},
    openMicEnabled: true,
    onOpenMicToggle: (next) => calls.push(next),
  });
  const on = elementsOf(onTree).find(
    (element) => element.type === "button" && element.props["data-voice-open-mic-toggle"] !== undefined,
  );
  assert.ok(on !== undefined);
  assert.equal(on.props.disabled, false);
  assert.equal(on.props["aria-pressed"], true);
  assert.equal(on.props["aria-label"], labels.voiceOpenMicDisable);
  assert.equal(textOf(on.props.children as ReactNode), labels.voiceOpenMicDisable);
  (on.props.onClick as () => void)();
  assert.deepEqual(calls, [true, false]);
});

void test("settings voice panel forwards open-mic toggle state and handler into the microphone section", () => {
  const labels = messages("en");
  const toggles: boolean[] = [];
  const panelTree = VoiceSettingsPanel({
    voiceView: readyView({
      preference: preferenceWith({ micConsent: "accepted", micDisclosureVersion: "mic-open-v1", micDecidedAtMs: 1 }),
    }),
    labels,
    onAccept: () => {},
    onRevoke: () => {},
    onSelectDevice: () => {},
    onSelectPersona: () => {},
    onMicAction: () => {},
    openMicEnabled: false,
    onOpenMicToggle: (next) => toggles.push(next),
  });
  const micElement = elementsOf(panelTree).find((element) => element.type === VoiceMicSettingsSection);
  assert.ok(micElement !== undefined);
  assert.equal(micElement.props.openMicEnabled, false);
  const section = VoiceMicSettingsSection(micElement.props as unknown as Parameters<typeof VoiceMicSettingsSection>[0]);
  const toggle = elementsOf(section).find(
    (element) => element.type === "button" && element.props["data-voice-open-mic-toggle"] !== undefined,
  );
  assert.ok(toggle !== undefined);
  (toggle.props.onClick as () => void)();
  assert.deepEqual(toggles, [true]);
});

void test("settings voice panel hands microphone actions to the independent section, never cloud consent callbacks", () => {
  const labels = messages("en");
  const micCalls: unknown[][] = [];
  const cloudCalls: string[] = [];
  const panelTree = VoiceSettingsPanel({
    voiceView: readyView(),
    labels,
    onAccept: () => cloudCalls.push("accept"),
    onRevoke: () => cloudCalls.push("revoke"),
    onSelectDevice: () => cloudCalls.push("setOutputDevice"),
    onSelectPersona: () => cloudCalls.push("setPersona"),
    onMicAction: (...args) => micCalls.push(args),
  });
  const micElement = elementsOf(panelTree).find((element) => element.type === VoiceMicSettingsSection);
  assert.ok(micElement !== undefined, "Settings voice region must mount the microphone section");
  const sectionTree = VoiceMicSettingsSection(
    micElement.props as unknown as Parameters<typeof VoiceMicSettingsSection>[0],
  );
  (buttonByLabel(sectionTree, labels.voiceMicAccept).props.onClick as () => void)();
  (buttonByLabel(sectionTree, labels.voiceMicRevoke).props.onClick as () => void)();
  assert.deepEqual(micCalls, [["acceptMicConsent"], ["revokeMicConsent"]]);
  assert.deepEqual(cloudCalls, []);
});
