# OrbitGuard Design System Specification (`DESIGN.md`)

## 1. Color & Surface Tokens (Golden Ratio HSB from `#149CB8`)
Generated deterministically via `design-math` (`--scale 1.25 --format css`), avoiding pure `#000000` or `#FFFFFF` grounds:

- **Dominant Canvas (60%):**
  - `--color-surface-dark`: `#131617` paired with `--color-on-surface-dark`: `#F8FAFC` (`17.38:1` AAA)
  - `--color-brand-dark`: `#083C46` paired with `--color-on-brand-dark`: `#F8FAFC` (`11.50:1` AAA)
- **Structural UI (30%):**
  - `--color-brand-main`: `#149CB8` paired with `--color-on-brand-main`: `#0B0F14` (`5.93:1` AA)
  - `--color-brand-light`: `#8BC7D3` paired with `--color-on-brand-light`: `#0B0F14` (`10.26:1` AAA)
- **Primary High-Signal Accent (10%):**
  - `--color-brand-accent`: `#F2D81A` paired with `--color-on-brand-accent`: `#0B0F14` (`13.37:1` AAA)

## 2. Typography & Scale
- **Scale:** Fluid `clamp()` modular ratio `1.25` (`--text-sm` through `--text-4xl`).
- **Pairing:** System geometric sans stack (`ui-sans-serif, system-ui`) for telemetry labels and headings, paired with system monospace (`ui-monospace, SFMono-Regular, Menlo, monospace`) for Stellar StrKeys (`G...` / `C...`), ledger numbers, stroop amounts, and XDR payloads.

## 3. Geometry & Icons
- **Optical Border-Radius Nesting:** `inner_radius = max(4px, outer_radius - padding)`:
  - `32px` (`rounded-panel`) outer sections with `16px` (`p-4`) padding contain `16px` (`rounded-2xl`) nested cards and inputs.
  - `24px` (`rounded-kpi`) KPI tiles with `16px` (`p-4`) padding contain `8px` (`rounded-lg`) inner controls and meters.
  - `16px` (`rounded-2xl`) sub-cards with `8px` (`p-2`) padding contain `8px` (`rounded-lg`) action buttons and badges.
- **Icons:** Explicitly scoped `lucide-react` stroke icons (`16px`–`24px`) for security status, wallet actions, and external explorer links.
- **Async & Edge States:** Layout-matched skeleton blocks for pending RPC reads, dedicated `404` and `500` views, explicit empty allowlist state, and `@media (prefers-reduced-motion: reduce)` support.
