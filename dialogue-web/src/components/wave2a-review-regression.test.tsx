// source-invariant: L-1 platform-problem card must keep a working retry action wired to a real root read
// source-expiry: 2027-06-30 — replace with mounted-card recovery assertions when the shell render harness is available
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagementPipelineApi } from "../management-pipeline-api";
import { messages } from "../i18n";
import { characterLabels } from "./character-domain-labels";
import { CharacterWorldBookPanel } from "./CharacterWorldBookPanel";
import { actionPolicySummaryText } from "./GamePlayerSettings";
import { SurfaceDrafts } from "./surface-drafts";

const HERE = import.meta.dirname;

void test("platform-problem card keeps its retry action wired to a root refresh", () => {
  const source = readFileSync(join(HERE, "ComposedReferenceGameApp.tsx"), "utf8");
  assert.match(source, /const retryPlatformProblemView = \(\): void => \{/u);
  assert.match(source, /const refreshed = await readShellRoot\(composedApiRef\.current\);/u);
  const start = source.indexOf('data-testid="platform-problem"');
  assert.ok(start >= 0, "the platform-problem card must exist");
  const end = source.indexOf("</main>", start);
  const branch = source.slice(start, end);
  assert.equal(branch.includes("action={null}"), false, "the platform-problem card must not be a dead end");
  assert.match(branch, /run: retryPlatformProblemView/u);
  assert.match(branch, /labels\(\)\.problemRetryRead/u);
});

void test("world book panel keeps its heading and shows loading text while loading in both locales", () => {
  for (const locale of ["en", "zh-CN"] as const) {
    const character = characterLabels(locale);
    const html = renderToStaticMarkup(
      <SurfaceDrafts>
        <CharacterWorldBookPanel
          api={{} as unknown as ManagementPipelineApi}
          csrfToken="csrf"
          locale={locale}
          read={async () => {
            throw new Error("read is not called during server render");
          }}
        />
      </SurfaceDrafts>,
    );
    assert.match(html, /data-world-book-loading/u);
    assert.ok(html.includes(character.worldBookTitle), `heading present for ${locale}`);
    assert.ok(html.includes(messages(locale).loading), `loading text present for ${locale}`);
  }
});

void test("action policy summary uses the dedicated all-allowed key in both locales", () => {
  for (const locale of ["en", "zh-CN"] as const) {
    const labels = messages(locale);
    assert.equal(actionPolicySummaryText(0, 0, labels), labels.gameSettingsActionPolicyNonePublished);
    assert.equal(
      actionPolicySummaryText(3, 0, labels),
      labels.gameSettingsActionPolicySummaryAllAllowed.replace("{{allowed}}", "3").replace("{{total}}", "3"),
    );
    assert.equal(
      actionPolicySummaryText(3, 1, labels),
      labels.gameSettingsActionPolicySummary
        .replace("{{allowed}}", "2")
        .replace("{{total}}", "3")
        .replace("{{withheld}}", "1"),
    );
    assert.equal(actionPolicySummaryText(3, 0, labels).includes("·"), false);
  }
});
