# PlyGrid — Free Browser 2D Plywood Cut List Optimizer

**Live App (Zero Signup):** https://plygrid.pages.dev/

PlyGrid is a fast, 100% client-side 2D guillotine nesting and sheet-goods cut list optimizer built for woodworkers, cabinet makers, and CNC router shops.

## Direct Presets & Calculators

- **4×8 Plywood Cut Calculator (96×48 in + 1/8" Kerf):** https://plygrid.pages.dev/4x8-plywood-cut-calculator.html
- **Cabinet Cut List Optimizer:** https://plygrid.pages.dev/cabinet-cut-list-optimizer.html
- **Table Saw Rip-First Sheet Layout:** https://plygrid.pages.dev/table-saw-sheet-layout.html
- **CNC DXF Sheet Nesting (6.35mm bit kerf + clamp margin):** https://plygrid.pages.dev/cnc-dxf-sheet-nesting.html

## Core Features

- **Table-Saw Friendly Guillotine Cuts:** Edge-to-edge straight cuts (`Least Waste` and `Rip-First` modes)
- **Zero-Drift Imperial & Metric Units:** Switch seamlessly between `in` and `mm` with full internal floating-point precision
- **Blade Kerf & Edge Trim:** Account for saw blade thickness and factory sheet edge squaring
- **Wood Grain Lock:** Prevent unwanted 90° part rotation on veneered plywood
- **Print PDF & CNC DXF Export:** Printable shop cutting maps + layered DXF (`STOCK_SHEET` + `CUT_PARTS`) for VCarve, Fusion 360, and LightBurn

## Source code

This repository contains the full static site served at https://plygrid.pages.dev/:

- `index.html` — landing page and optimizer UI
- `core.js` / `tool.js` — guillotine nesting engine and UI logic (100% client-side)
- `site.css`, `config.js`, `favicon.svg`, `llms.txt`
- Landing pages for common searches: `4x8-plywood-cut-calculator.html`, `cabinet-cut-list-optimizer.html`, `table-saw-sheet-layout.html`, `cnc-dxf-sheet-nesting.html`, `plygrid-vs-cutlist-optimizer.html`, plus Spanish and French versions

Deploy on any static host (Cloudflare Pages, GitHub Pages, Netlify) with no build step.
