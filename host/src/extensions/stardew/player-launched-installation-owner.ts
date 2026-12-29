import {
  consumeComposedReferenceGameBrowserLifecycleActivationAdmission,
  type ComposedReferenceGameBrowserLifecycleActivationAdmission,
  type ComposedReferenceGameBrowserLifecycleActivationIssuer,
  type ComposedReferenceGameBrowserRequestHandlerOptions,
} from "../../composed-reference-game-browser.js";
import type {
  GameDiscoveryConfirmCommandV1,
  GameDiscoveryMutationResultV1,
  GameDiscoveryReadResultV1,
} from "../../game-browser-contract/index.js";
import { admitStardewInstallation, STARDEW_REPARSE_POINT_REFUSED } from "./stardew-installation-admission.js";
import {
  publishStardewReadyInstallationRegistration,
  readStardewInstallationRegistration,
} from "./stardew-installation-registration.internal.js";
import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import {
  createWindowsGogDiscoveryProposal,
  createWindowsMicrosoftStoreDiscoveryProposal,
  probeStardewGameRoot,
  requireStardewGameInstalled,
  requireStardewModLoaderInstalled,
  STARDEW_MOD_LOADER_MISSING,
  STARDEW_NOT_A_STARDEW_INSTALL,
} from "../../stardew-game-install/discovery.js";
import {
  deployPublishedCompanionModTo,
  type CompanionGameModDeploymentOutcome,
} from "../../stardew-game-install/desktop-entry-mod-deployment.js";
import {
  createPublishedWindowsReparseInspector,
  type WindowsReparseInspectorCapability,
} from "../../windows-reparse-inspector/index.js";
import {
  createPublishedWindowsStardewFolderPicker,
  selectStardewFolder,
  type StardewFolderPickerResult,
} from "../../windows-stardew-folder-picker/index.js";
import {
  createStardewInstallationDiscoveryProvider,
  createWindowsSteamInstallationSource,
  STARDEW_CANDIDATE_INVALID,
  type StardewInstallationDiscoveryProvider,
  type StardewInstallationDiscoveryProviderResult,
} from "../../windows-stardew-installation-discovery/index.js";

export type PlayerLaunchedInstallationOwnerSeams = Readonly<{
  discovery?: StardewInstallationDiscoveryProvider;
  createInspector?: () => Promise<WindowsReparseInspectorCapability>;
  selectFolder?: () => Promise<StardewFolderPickerResult>;
  deployCompanionMod?: (installRoot: string) => Promise<CompanionGameModDeploymentOutcome>;
}>;

export type PlayerLaunchedInstallationOwnerOptions = Readonly<{
  manifest: HostDeploymentManifest;
  artifactRoot: string;
  seams?: PlayerLaunchedInstallationOwnerSeams;
}>;

export type PlayerLaunchedInstallationOwner = Readonly<{
  bindBrowserAdmissionIssuer(issuer: ComposedReferenceGameBrowserLifecycleActivationIssuer): void;
  gameDiscovery: NonNullable<ComposedReferenceGameBrowserRequestHandlerOptions["gameDiscovery"]>;
}>;

type DiscoveryOperation =
  | "discovery_read"
  | "discovery_confirm"
  | "discovery_retry"
  | "discovery_cancel"
  | "discovery_picker";

function projectCandidateHint(displayPath: string): string | null {
  if (displayPath.length === 0) return null;
  return displayPath.length <= 256 ? displayPath : displayPath.slice(0, 256);
}

function projectDiscoveryResult(result: StardewInstallationDiscoveryProviderResult): GameDiscoveryReadResultV1 {
  return {
    apiVersion: 1 as const,
    candidates: result.candidates.map((candidate) => ({
      candidateId: candidate.candidateId,
      source: candidate.source,
      label: candidate.label,
      hint: projectCandidateHint(candidate.displayPath),
      location: candidate.location,
      status: candidate.status,
      modLoader: candidate.modLoader,
    })),
    diagnostics: result.diagnostics.slice(0, 32),
  };
}

function refusalResult(
  error: unknown,
):
  | Readonly<{ status: "expired" }>
  | Readonly<{ status: "unavailable" }>
  | Readonly<{ status: "refused"; reason: string }> {
  if (!(error instanceof Error)) return { status: "unavailable" };
  if (error.message === STARDEW_CANDIDATE_INVALID) return { status: "expired" };
  if (error.message === STARDEW_MOD_LOADER_MISSING) return { status: "refused", reason: "mod_loader_missing" };
  if (error.message === STARDEW_NOT_A_STARDEW_INSTALL) return { status: "refused", reason: "not_stardew_installation" };
  if (error.message === STARDEW_REPARSE_POINT_REFUSED) return { status: "refused", reason: "reparse_point" };
  return { status: "unavailable" };
}

export function createPlayerLaunchedInstallationOwner(
  options: PlayerLaunchedInstallationOwnerOptions,
): PlayerLaunchedInstallationOwner {
  const seams = options.seams ?? {};
  const runtimeRoot = options.manifest.runtimeRoot;
  const provider =
    seams.discovery ??
    createStardewInstallationDiscoveryProvider({
      source: createWindowsSteamInstallationSource(),
      gog: createWindowsGogDiscoveryProposal(),
      microsoftStore: createWindowsMicrosoftStoreDiscoveryProposal(),
      probe: probeStardewGameRoot,
    });
  const createInspector = seams.createInspector ?? (() => createPublishedWindowsReparseInspector(options.artifactRoot));
  const selectFolder =
    seams.selectFolder ??
    (async (): Promise<StardewFolderPickerResult> => {
      const picker = await createPublishedWindowsStardewFolderPicker(options.artifactRoot);
      return await selectStardewFolder(picker);
    });
  const deployCompanionMod =
    seams.deployCompanionMod ??
    ((installRoot: string) => deployPublishedCompanionModTo(options.artifactRoot, installRoot));
  let boundIssuer: ComposedReferenceGameBrowserLifecycleActivationIssuer | undefined;

  const consumeAdmission = async <T>(
    admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    operation: DiscoveryOperation,
    callback: () => Promise<T>,
  ): Promise<T> => {
    if (boundIssuer === undefined) throw new Error("stardew_installation_owner_issuer_unbound");
    const result = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
      boundIssuer,
      admission,
      operation,
      () => callback(),
    );
    if (result === undefined) throw new Error("stardew_installation_owner_admission_invalid");
    return await result;
  };

  const unavailable = (): GameDiscoveryMutationResultV1 =>
    Object.freeze({ apiVersion: 1 as const, status: "unavailable" as const });

  const registerInstallationLocator = async (locator: string): Promise<GameDiscoveryMutationResultV1> => {
    try {
      await requireStardewGameInstalled(locator);
      await requireStardewModLoaderInstalled(locator);
      const inspector = await createInspector();
      await admitStardewInstallation(inspector, locator);
      const current = await readStardewInstallationRegistration(runtimeRoot);
      if (current !== null && (current.state !== "ready" || current.activeAttempt !== null)) return unavailable();
      const expectedRevision = current === null ? null : current.revision;
      const instanceGeneration = current === null ? 0 : current.instanceGeneration;
      const published = await publishStardewReadyInstallationRegistration(
        runtimeRoot,
        expectedRevision,
        locator,
        instanceGeneration,
      );
      const registered = await readStardewInstallationRegistration(runtimeRoot);
      if (
        registered === null ||
        registered.state !== "ready" ||
        registered.locator !== locator ||
        registered.revision !== published.revision
      )
        return unavailable();
      const companionMod = await deployCompanionMod(locator);
      return Object.freeze({
        apiVersion: 1 as const,
        status: "registered" as const,
        companionMod,
      });
    } catch (error) {
      return Object.freeze({ apiVersion: 1 as const, ...refusalResult(error) });
    }
  };

  const gameDiscovery = Object.freeze({
    read: (admission: ComposedReferenceGameBrowserLifecycleActivationAdmission): Promise<GameDiscoveryReadResultV1> =>
      consumeAdmission(admission, "discovery_read", async () => projectDiscoveryResult(await provider.discover())),
    confirm: (
      admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
      command: GameDiscoveryConfirmCommandV1,
    ): Promise<GameDiscoveryMutationResultV1> =>
      consumeAdmission(admission, "discovery_confirm", async () => {
        let locator: string;
        try {
          locator = provider.confirm(command.candidateId);
        } catch (error) {
          return Object.freeze({ apiVersion: 1 as const, ...refusalResult(error) });
        }
        return await registerInstallationLocator(locator);
      }),
    retry: (admission: ComposedReferenceGameBrowserLifecycleActivationAdmission): Promise<GameDiscoveryReadResultV1> =>
      consumeAdmission(admission, "discovery_retry", async () => {
        provider.reset();
        return projectDiscoveryResult(await provider.discover());
      }),
    cancel: (
      admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    ): Promise<GameDiscoveryMutationResultV1> =>
      consumeAdmission(admission, "discovery_cancel", async () =>
        Object.freeze({ apiVersion: 1 as const, status: "cancelled" as const }),
      ),
    manualPicker: (
      admission: ComposedReferenceGameBrowserLifecycleActivationAdmission,
    ): Promise<GameDiscoveryMutationResultV1> =>
      consumeAdmission(admission, "discovery_picker", async () => {
        try {
          const selection = await selectFolder();
          if (selection.status === "cancelled")
            return Object.freeze({ apiVersion: 1 as const, status: "cancelled" as const });
          return await registerInstallationLocator(selection.path);
        } catch (error) {
          return Object.freeze({ apiVersion: 1 as const, ...refusalResult(error) });
        }
      }),
  });

  return Object.freeze({
    bindBrowserAdmissionIssuer: (issuer) => {
      boundIssuer = issuer;
    },
    gameDiscovery,
  });
}
