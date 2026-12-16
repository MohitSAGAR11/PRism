import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/playfair-display";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { prefersReducedMotion } from "./motion";
import "./styles/tokens.css";
import "./styles/controls.css";
import "./styles/shell.css";
import "./styles/hero.css";
import "./styles/review.css";
import "./styles/report.css";
import "./styles/sections.css";
import "./styles/landing.css";
import "./styles/dashboard.css";

// Scroll reveals hide content until it enters view, so only opt in when the
// visitor allows motion. Without this class everything renders visible.
if (!prefersReducedMotion()) {
  document.documentElement.classList.add("reveal-ready");
}

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
