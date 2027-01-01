import * as THREE from "three";
import { applyPlasticVariant, DEFAULT_PLASTIC_VARIANT, PLASTIC_VARIANTS, PlasticVariant } from "./materials";

export function initialPlasticVariant(): PlasticVariant {
  const requested = new URLSearchParams(window.location.search).get("plastic");
  return PLASTIC_VARIANTS.find((v) => v.id === requested)
    ?? PLASTIC_VARIANTS.find((v) => v.id === DEFAULT_PLASTIC_VARIANT)!;
}

// Temporary comparison control, only mounted by the preview page.
export function mountPlasticSwitcher(mat: THREE.MeshPhysicalMaterial, redraw: () => void): void {
  const style = document.createElement("style");
  style.textContent = `
    .plastic-switcher {
      position: fixed; z-index: 5;
      top: max(10px, env(safe-area-inset-top));
      left: 50%; transform: translateX(-50%);
      display: flex; gap: 2px; padding: 3px;
      width: max-content; max-width: calc(100vw - 16px);
      border: 1px solid rgba(255,255,255,.14); border-radius: 12px;
      background: rgba(18,18,21,.86);
      backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
      box-shadow: 0 4px 16px rgba(0,0,0,.25);
    }
    .plastic-switcher button {
      appearance: none; border: 0; border-radius: 9px;
      min-height: 34px; padding: 6px 11px;
      background: transparent; color: rgba(240,239,234,.76);
      font: 500 12px/1.2 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      white-space: nowrap; cursor: pointer; touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
    }
    .plastic-switcher button[aria-pressed="true"] {
      background: #e8e6df; color: #171719;
    }
    .plastic-switcher button:focus-visible {
      outline: 2px solid #9ec5ff; outline-offset: 1px;
    }
  `;
  document.head.appendChild(style);

  const panel = document.createElement("div");
  panel.className = "plastic-switcher";
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "Материал кейкапов");

  const buttons = PLASTIC_VARIANTS.map((variant) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = variant.label;
    button.dataset.plastic = variant.id;
    button.addEventListener("click", () => select(variant, true));
    panel.appendChild(button);
    return button;
  });

  function select(variant: PlasticVariant, updateUrl: boolean): void {
    applyPlasticVariant(mat, variant);
    buttons.forEach((button, i) => {
      button.setAttribute("aria-pressed", String(PLASTIC_VARIANTS[i].id === variant.id));
    });
    if (updateUrl) {
      const url = new URL(window.location.href);
      url.searchParams.set("plastic", variant.id);
      window.history.replaceState(null, "", url);
    }
    redraw();
  }

  select(initialPlasticVariant(), false);
  document.body.appendChild(panel);
}
