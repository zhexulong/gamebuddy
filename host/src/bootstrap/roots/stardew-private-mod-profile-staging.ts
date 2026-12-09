import { randomUUID } from "node:crypto";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublishedWindowsReparseInspector } from "../../windows-reparse-inspector/index.js";
import {
  readPublishedStardewModPackageContract,
  verifyPublishedStardewModPackage,
} from "../../games/stardew/stardew-mod-package-contract.js";

export type PrivateModProfileStagingDependencies = Readonly<{
  readPackage(): Promise<Readonly<{ root: string; entries: readonly string[] }>>;
  createSecret(): string;
  nowMs(): number;
  /** The companion's display name, when the caller can read it; absent leaves the Mod's own default. */
  readCompanionDisplayName?(): Promise<string | undefined>;
}>;

export function createProductionStagingDependencies(): PrivateModProfileStagingDependencies {
  // This module lives at bootstrap/roots/ inside the immutable generation, so
  // the artifact root is two levels up (the generation root where
  // native/…, the mod-package contract, and production-inventory.json live).
  const artifactRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  return Object.freeze({
    async readPackage() {
      const inspector = await createPublishedWindowsReparseInspector(artifactRoot);
      const contract = await readPublishedStardewModPackageContract(artifactRoot);
      await verifyPublishedStardewModPackage(artifactRoot, contract, inspector);
      return Object.freeze({
        root: resolve(artifactRoot, contract.descriptor.destination.replaceAll("/", sep)),
        entries: contract.entries,
      });
    },
    createSecret: () => `${randomUUID()}${randomUUID()}`,
    nowMs: Date.now,
  });
}
