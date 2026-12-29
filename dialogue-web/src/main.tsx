import { createRoot } from "react-dom/client";
import { ComposedReferenceGameApp, installGlobalErrorCapture } from "./components/ComposedReferenceGameApp";
import "./style.css";
import "./memory-shared-premises.css";
import "./preset-assembly-tree.css";
import "./shell-status-notice.css";
import "./generic-game-surface.css";
import "./generic-game-surface-details.css";
import "./ui-modernization.css";
import "./ui-polish-surfaces.css";
import "./ui-polish-controls.css";
import "./voice-settings.css";
import "./ui-polish-layout.css";
import "./ui-polish-motion.css";
import "./ui-characters-workbench.css";
import "./ui-polish-v8.css";
import "./ui-sessions-drawer.css";
import "./ui-connection-presets.css";
import "./ui-chat-search.css";
import "./ui-polish-v10.css";

installGlobalErrorCapture(window);

/**
 * The one browser entry point.
 *
 * The Host mounts this frontend under a profile fragment
 * (`#profile=<profile-id>&boot=…`); the app keeps the fragment across the
 * one-time bootstrap redeem, and a reload re-selects the app through the
 * session cookie. The profile marker is a generic token rather than a fixed
 * game identity so an installed extension surface can select the same shell;
 * a fragment with no valid token mounts nothing.
 */
const PROFILE_PATTERN = /^[a-z][a-z0-9-]{0,63}$/u;

const rootElement = document.getElementById("root");
if (rootElement) {
  const hashParams = new URLSearchParams(window.location.hash.slice(1));
  const profile = hashParams.get("profile");
  if (profile !== null && PROFILE_PATTERN.test(profile)) {
    createRoot(rootElement).render(<ComposedReferenceGameApp />);
  }
}
