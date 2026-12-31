/* PlyGrid — Pure Browser 2D Plywood & Sheet Cut List Optimizer (Guillotine / MaxRects + DXF) */
(function (root) {
  const FREE_PART_LIMIT = 15;
  const FREE_PDF_DAILY = 3;

  const PRESETS = {
    mm: [
      { id: 'birch_2440', name: '2440 × 1220 mm (4×8 ft Plywood)', w: 2440, h: 1220, price: 74 },
      { id: 'birch_1525', name: '1525 × 1525 mm (5×5 ft Baltic Birch)', w: 1525, h: 1525, price: 62 },
      { id: 'mdf_2440', name: '2440 × 1220 mm (18mm MDF)', w: 2440, h: 1220, price: 48 },
      { id: 'custom', name: 'Custom Sheet Size', w: 2440, h: 1220, price: 74 }
    ],
    in: [
      { id: 'birch_96', name: '96 × 48 in (4×8 ft Plywood 3/4")', w: 96, h: 48, price: 74 },
      { id: 'birch_60', name: '60 × 60 in (5×5 ft Baltic Birch)', w: 60, h: 60, price: 62 },
      { id: 'mdf_96', name: '96 × 48 in (3/4" MDF)', w: 96, h: 48, price: 48 },
      { id: 'custom', name: 'Custom Sheet Size', w: 96, h: 48, price: 74 }
    ]
  };

  function defaultState() {
    return {
      unit: 'mm',
      preset: 'birch_2440',
      sheetW: 2440,
      sheetH: 1220,
      sheetPrice: 74,
      kerf: 3.2,
      trim: 0,
      grainLock: true,
      method: 'least_waste',
      activeTab: 'parts',
      activeSheet: 0,
      isPro: false,
      parts: [
        { id: 1, label: 'Side Panel', w: 720, h: 560, qty: 4 },
        { id: 2, label: 'Top / Bottom', w: 800, h: 560, qty: 2 },
        { id: 3, label: 'Shelf Board', w: 764, h: 520, qty: 3 },
        { id: 4, label: 'Drawer Front', w: 796, h: 180, qty: 4 }
      ]
    };
  }

  // Expand parts list by qty
  function expandParts(parts) {
    const out = [];
    for (const p of parts) {
      const w = Number(p.w) || 0;
      const h = Number(p.h) || 0;
      const qty = Math.max(0, Math.min(200, Math.floor(Number(p.qty) || 0)));
      if (w <= 0 || h <= 0 || qty <= 0) continue;
      for (let i = 0; i < qty; i++) {
        out.push({
          label: (p.label || 'Part').trim() || 'Part',
          w,
          h,
          area: w * h,
          idx: i + 1,
          totalQty: qty
        });
      }
    }
    return out;
  }

  // Guillotine bin-packing (table-saw friendly straight cuts with kerf)
  function packSheets(cfg) {
    const sheetW = Math.max(10, Number(cfg.sheetW) || 2440);
    const sheetH = Math.max(10, Number(cfg.sheetH) || 1220);
    const kerf = Math.max(0, Number(cfg.kerf) || 0);
    const trim = Math.max(0, Number(cfg.trim) || 0);
    const usableW = Math.max(1, sheetW - trim * 2);
    const usableH = Math.max(1, sheetH - trim * 2);
    const allowRotate = !cfg.grainLock;

    const items = expandParts(cfg.parts);
    // Sort by largest dimension / area descending
    items.sort((a, b) => {
      if (cfg.method === 'rip_first') return (b.h - a.h) || (b.w - a.w);
      return (b.area - a.area) || (Math.max(b.w, b.h) - Math.max(a.w, a.h));
    });

    const sheets = [];
    const unplaced = [];

    function newSheet() {
      return {
        index: sheets.length + 1,
        w: sheetW,
        h: sheetH,
        trim,
        placed: [],
        free: [{ x: trim, y: trim, w: usableW, h: usableH }]
      };
    }

    function findBestRect(sheet, pw, ph) {
      let best = null;
      for (let i = 0; i < sheet.free.length; i++) {
        const r = sheet.free[i];
        // Normal orientation
        if (pw <= r.w + 1e-6 && ph <= r.h + 1e-6) {
          const score = cfg.method === 'rip_first' ? (r.y * 10000 + r.x) : Math.min(r.w - pw, r.h - ph);
          if (!best || score < best.score) {
            best = { freeIdx: i, x: r.x, y: r.y, w: pw, h: ph, rotated: false, score };
          }
        }
        // Rotated 90 deg
        if (allowRotate && ph <= r.w + 1e-6 && pw <= r.h + 1e-6) {
          const score = cfg.method === 'rip_first' ? (r.y * 10000 + r.x) : Math.min(r.w - ph, r.h - pw);
          if (!best || score < best.score) {
            best = { freeIdx: i, x: r.x, y: r.y, w: ph, h: pw, rotated: true, score };
          }
        }
      }
      return best;
    }

    function splitFreeRect(sheet, freeIdx, pw, ph) {
      const r = sheet.free[freeIdx];
      sheet.free.splice(freeIdx, 1);
      const remW = r.w - pw - kerf;
      const remH = r.h - ph - kerf;

      // Guillotine split: horizontal vs vertical
      const horizSplit = cfg.method === 'rip_first' ? true : (remW <= remH);
      if (horizSplit) {
        if (remW > 0.5) sheet.free.push({ x: r.x + pw + kerf, y: r.y, w: remW, h: ph });
        if (remH > 0.5) sheet.free.push({ x: r.x, y: r.y + ph + kerf, w: r.w, h: remH });
      } else {
        if (remH > 0.5) sheet.free.push({ x: r.x, y: r.y + ph + kerf, w: pw, h: remH });
        if (remW > 0.5) sheet.free.push({ x: r.x + pw + kerf, y: r.y, w: remW, h: r.h });
      }
    }

    for (const item of items) {
      const fitsNormal = item.w <= usableW && item.h <= usableH;
      const fitsRot = allowRotate && item.h <= usableW && item.w <= usableH;
      if (!fitsNormal && !fitsRot) {
        unplaced.push(item);
        continue;
      }

      let placed = false;
      for (const s of sheets) {
        const best = findBestRect(s, item.w, item.h);
        if (best) {
          s.placed.push({
            label: item.label,
            x: best.x,
            y: best.y,
            w: best.w,
            h: best.h,
            rotated: best.rotated
          });
          splitFreeRect(s, best.freeIdx, best.w, best.h);
          placed = true;
          break;
        }
      }

      if (!placed) {
        const s = newSheet();
        const best = findBestRect(s, item.w, item.h);
        if (best) {
          s.placed.push({
            label: item.label,
            x: best.x,
            y: best.y,
            w: best.w,
            h: best.h,
            rotated: best.rotated
          });
          splitFreeRect(s, best.freeIdx, best.w, best.h);
          sheets.push(s);
        } else {
          unplaced.push(item);
        }
      }
    }

    const totalSheetArea = sheets.length * sheetW * sheetH;
    let usedArea = 0;
    let totalCutLen = 0;
    for (const s of sheets) {
      let sUsed = 0;
      for (const p of s.placed) {
        sUsed += p.w * p.h;
        totalCutLen += 2 * (p.w + p.h);
      }
      s.yieldPct = totalSheetArea > 0 ? (sUsed / (sheetW * sheetH)) * 100 : 0;
      usedArea += sUsed;
    }

    const yieldPct = totalSheetArea > 0 ? (usedArea / totalSheetArea) * 100 : 0;
    const wastePct = totalSheetArea > 0 ? Math.max(0, 100 - yieldPct) : 0;
    const estCost = sheets.length * (Number(cfg.sheetPrice) || 0);

    return {
      sheets,
      unplaced,
      totalParts: items.length,
      yieldPct,
      wastePct,
      estCost,
      totalCutLen
    };
  }

  // Generate real CNC-ready DXF for all sheets
  function buildDXF(result) {
    const lines = ['0', 'SECTION', '2', 'ENTITIES'];
    let offsetX = 0;
    for (const s of result.sheets) {
      // Sheet boundary on STOCK layer
      const bx = [offsetX, offsetX + s.w, offsetX + s.w, offsetX];
      const by = [0, 0, -s.h, -s.h];
      lines.push('0', 'LWPOLYLINE', '8', 'STOCK_SHEET', '90', '4', '70', '1');
      for (let i = 0; i < 4; i++) lines.push('10', bx[i].toFixed(3), '20', by[i].toFixed(3));

      // Placed parts on CUT_PARTS layer
      for (const p of s.placed) {
        const px = [offsetX + p.x, offsetX + p.x + p.w, offsetX + p.x + p.w, offsetX + p.x];
        const py = [-p.y, -p.y, -(p.y + p.h), -(p.y + p.h)];
        lines.push('0', 'LWPOLYLINE', '8', 'CUT_PARTS', '90', '4', '70', '1');
        for (let i = 0; i < 4; i++) lines.push('10', px[i].toFixed(3), '20', py[i].toFixed(3));
      }
      offsetX += s.w + 120;
    }
    lines.push('0', 'ENDSEC', '0', 'EOF');
    return lines.join('\n');
  }

  // Render crisp SVG for a single sheet
  function renderSheetSVG(sheet, unit) {
    const pad = 28;
    const vw = 760;
    const scale = (vw - pad * 2) / sheet.w;
    const vh = Math.max(260, Math.round(sheet.h * scale + pad * 2));
    const sw = sheet.w * scale;
    const sh = sheet.h * scale;

    const palette = [
      'rgba(219, 234, 254, 1)',
      'rgba(224, 242, 254, 1)',
      'rgba(226, 238, 250, 1)',
      'rgba(232, 240, 248, 1)'
    ];

    let rects = '';
    // Draw offcut/free areas with subtle hatch pattern
    for (const f of sheet.free) {
      if (f.w * scale < 6 || f.h * scale < 6) continue;
      const fx = pad + f.x * scale;
      const fy = pad + f.y * scale;
      const fw = f.w * scale;
      const fh = f.h * scale;
      rects += `<rect x="${fx.toFixed(1)}" y="${fy.toFixed(1)}" width="${fw.toFixed(1)}" height="${fh.toFixed(1)}" fill="url(#offcutHatch)" stroke="rgba(160,174,192,0.8)" stroke-dasharray="4 3" stroke-width="1"/>`;
      if (fw > 70 && fh > 28) {
        rects += `<text x="${(fx + fw / 2).toFixed(1)}" y="${(fy + fh / 2 + 4).toFixed(1)}" text-anchor="middle" font-family="Consolas, monospace" font-size="10" fill="rgba(100,116,139,1)">Offcut ${Math.round(f.w)}×${Math.round(f.h)}</text>`;
      }
    }

    // Draw placed parts
    sheet.placed.forEach((p, idx) => {
      const px = pad + p.x * scale;
      const py = pad + p.y * scale;
      const pw = p.w * scale;
      const ph = p.h * scale;
      const fill = palette[idx % palette.length];
      rects += `<g class="part-box">`;
      rects += `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pw.toFixed(1)}" height="${ph.toFixed(1)}" fill="${fill}" stroke="rgba(71,85,105,0.85)" stroke-width="1.4" rx="2"/>`;
      if (pw > 56 && ph > 30) {
        const lbl = escHtml(p.label.slice(0, 18));
        const dim = `${fmtNum(p.w)}×${fmtNum(p.h)}${p.rotated ? ' ↻' : ''}`;
        rects += `<text x="${(px + pw / 2).toFixed(1)}" y="${(py + ph / 2 - 3).toFixed(1)}" text-anchor="middle" font-family="Segoe UI, sans-serif" font-size="11" font-weight="600" fill="rgba(15,23,42,1)">${lbl}</text>`;
        rects += `<text x="${(px + pw / 2).toFixed(1)}" y="${(py + ph / 2 + 12).toFixed(1)}" text-anchor="middle" font-family="Consolas, monospace" font-size="10" fill="rgba(51,65,85,1)">${dim}</text>`;
      }
      rects += `</g>`;
    });

    return `<svg class="sheet-svg" viewBox="0 0 ${vw} ${vh}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Sheet ${sheet.index} cutting diagram">
      <defs>
        <pattern id="offcutHatch" width="8" height="8" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
          <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(148,163,184,0.35)" stroke-width="1.5" />
        </pattern>
      </defs>
      <text x="${pad}" y="18" font-family="Consolas, monospace" font-size="11" fill="rgba(71,85,105,1)">${fmtNum(sheet.w)} × ${fmtNum(sheet.h)} ${unit}  ·  Sheet #${sheet.index}  ·  Yield ${sheet.yieldPct.toFixed(1)}%</text>
      <rect x="${pad}" y="${pad}" width="${sw.toFixed(1)}" height="${sh.toFixed(1)}" fill="rgba(226,232,240,1)" stroke="rgba(100,116,139,1)" stroke-width="1.8" rx="2"/>
      ${rects}
    </svg>`;
  }

  function escHtml(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmtNum(n) {
    const r = Math.round(Number(n) * 100) / 100;
    return Number.isInteger(r) ? String(r) : String(r);
  }

  // Daily free PDF counter in localStorage
  function getPdfLeft() {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const raw = JSON.parse(localStorage.getItem('plygrid_pdf_quota') || '{}');
      if (raw.day !== today) return FREE_PDF_DAILY;
      return Math.max(0, FREE_PDF_DAILY - (raw.used || 0));
    } catch { return FREE_PDF_DAILY; }
  }
  function consumePdfQuota() {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const raw = JSON.parse(localStorage.getItem('plygrid_pdf_quota') || '{}');
      const used = raw.day === today ? (raw.used || 0) + 1 : 1;
      localStorage.setItem('plygrid_pdf_quota', JSON.stringify({ day: today, used }));
    } catch {}
  }

  // Pre-initialize Paddle as soon as paddle.js loads so Checkout.open() has near-zero latency
  function ensurePaddleInit(onUnlock) {
    const site = root.SITE || {};
    const paddleCfg = site.paddle || {};
    if (!paddleCfg.token || !root.Paddle) return false;
    try {
      if (paddleCfg.env === 'sandbox' && root.Paddle.Environment) root.Paddle.Environment.set('sandbox');
      if (!root.__pgPaddleInited) {
        root.Paddle.Initialize({
          token: paddleCfg.token,
          eventCallback: (ev) => {
            if (ev && ev.name === 'checkout.completed') {
              try { localStorage.setItem('plygrid_pro_active', '1'); } catch {}
              if (typeof onUnlock === 'function') onUnlock();
            }
          }
        });
        root.__pgPaddleInited = true;
      }
      return true;
    } catch { return false; }
  }

  // Open Paddle Checkout or Paywall modal
  function openPaywall(reason, preferredPlan) {
    if (root.Site && typeof root.Site.step === 'function') root.Site.step('paywall_view');
    const dlg = document.getElementById('paywall-dlg');
    const msg = document.getElementById('paywall-reason');
    if (msg) msg.textContent = reason || 'Unlock unlimited parts, clean PDF cut sheets, and CNC-ready DXF exports.';
    if (dlg && typeof dlg.showModal === 'function') {
      dlg.dataset.plan = preferredPlan || 'pro_year';
      dlg.showModal();
    }
    ensurePaddleInit();
  }

  function triggerPaddleCheckout(planKey, onUnlock) {
    if (root.Site && typeof root.Site.step === 'function') root.Site.step('checkout_click_' + planKey);
    const site = root.SITE || {};
    const paddleCfg = site.paddle || {};
    const priceId = paddleCfg.prices && paddleCfg.prices[planKey];
    const status = document.getElementById('paywall-status');
    const dlg = document.getElementById('paywall-dlg');
    if (!paddleCfg.token || !priceId) {
      if (status) status.textContent = `Checkout is initializing (${planKey}).`;
      return;
    }
    const openNow = () => {
      try {
        ensurePaddleInit(onUnlock);
        // Close native <dialog> top-layer BEFORE opening Paddle iframe so dialog never blocks checkout clicks
        if (dlg && dlg.open) dlg.close();
        root.Paddle.Checkout.open({ items: [{ priceId, quantity: 1 }] });
        if (status) status.textContent = '';
      } catch (e) {
        if (status) status.textContent = e && e.message ? e.message : 'Checkout error.';
      }
    };
    if (root.Paddle) { openNow(); return; }
    if (status) status.textContent = 'Opening secure checkout...';
    const existing = document.querySelector('script[src*="paddle.com/paddle/v2/paddle.js"]');
    if (existing) {
      existing.addEventListener('load', openNow, { once: true });
      return;
    }
    const s = document.createElement('script');
    s.src = 'https://cdn.paddle.com/paddle/v2/paddle.js';
    s.onload = openNow;
    s.onerror = () => { if (status) status.textContent = 'Could not load Paddle checkout. Please retry.'; };
    document.head.appendChild(s);
  }

  // Mount interactive UI
  function mount() {
    const host = document.getElementById('tool-root');
    if (!host) return;
    let state = defaultState();
    try { if (localStorage.getItem('plygrid_pro_active') === '1') state.isPro = true; } catch {}
    if (root.__PG_INIT && typeof root.__PG_INIT === 'object') {
      Object.assign(state, root.__PG_INIT);
    }
    const unlockPro = () => { state.isPro = true; render(); };
    // Eagerly warm up Paddle as soon as script finishes loading
    if (root.Paddle) ensurePaddleInit(unlockPro);
    else {
      const ps = document.querySelector('script[src*="paddle.com/paddle/v2/paddle.js"]');
      if (ps) ps.addEventListener('load', () => ensurePaddleInit(unlockPro), { once: true });
    }

    function totalPartCount() {
      return state.parts.reduce((acc, p) => acc + Math.max(0, Math.floor(Number(p.qty) || 0)), 0);
    }

    function render() {
      const res = packSheets(state);
      if (state.activeSheet >= res.sheets.length) state.activeSheet = Math.max(0, res.sheets.length - 1);
      const curSheet = res.sheets[state.activeSheet] || null;
      const pdfLeft = getPdfLeft();
      const totalQty = totalPartCount();
      const presets = PRESETS[state.unit] || PRESETS.mm;

      const sheetTabs = res.sheets.map((s, idx) =>
        `<button type="button" class="sheet-tab ${idx === state.activeSheet ? 'active' : ''}" data-sheet="${idx}">Sheet ${s.index} <span class="num">${s.yieldPct.toFixed(0)}%</span></button>`
      ).join('');

      const partsRows = state.parts.map((p, i) => `
        <tr>
          <td><input type="text" class="cell-in" data-act="edit" data-idx="${i}" data-k="label" value="${escHtml(p.label)}" aria-label="Part name"></td>
          <td><input type="number" class="cell-in num" data-act="edit" data-idx="${i}" data-k="w" value="${fmtNum(p.w)}" min="1" step="any" aria-label="Length"></td>
          <td><input type="number" class="cell-in num" data-act="edit" data-idx="${i}" data-k="h" value="${fmtNum(p.h)}" min="1" step="any" aria-label="Width"></td>
          <td><input type="number" class="cell-in num" data-act="edit" data-idx="${i}" data-k="qty" value="${p.qty}" min="1" max="99" aria-label="Quantity"></td>
          <td><button type="button" class="icon-btn" data-act="del" data-idx="${i}" title="Remove part" aria-label="Remove part">×</button></td>
        </tr>`).join('');

      host.innerHTML = `
        <div class="quota-banner">
          <div class="quota-left">
            <span class="quota-pill">FREE</span>
            <span><strong>${pdfLeft}/${FREE_PDF_DAILY}</strong> PDF exports left today · <strong>${totalQty}/${FREE_PART_LIMIT}</strong> free parts</span>
          </div>
          <button type="button" class="quota-cta" id="btn-pass-banner">Need unlimited parts &amp; DXF? Pro $9/mo or $79/yr (Save 27%) →</button>
        </div>

        <div class="studio-shell">
          <!-- Left Sidebar: Materials / Cut List -->
          <aside class="studio-sidebar">
            <div class="seg-tabs" role="tablist">
              <button type="button" role="tab" class="seg-btn ${state.activeTab === 'parts' ? 'active' : ''}" data-tab="parts">Cut List <span class="num">${totalQty}/${FREE_PART_LIMIT}</span></button>
              <button type="button" role="tab" class="seg-btn ${state.activeTab === 'stock' ? 'active' : ''}" data-tab="stock">Sheet &amp; Blade</button>
            </div>

            <div class="unit-row">
              <span class="field-lbl">Units</span>
              <div class="unit-switch">
                <button type="button" class="unit-btn ${state.unit === 'mm' ? 'active' : ''}" data-unit="mm">Metric (mm)</button>
                <button type="button" class="unit-btn ${state.unit === 'in' ? 'active' : ''}" data-unit="in">Imperial (in)</button>
              </div>
            </div>

            ${state.activeTab === 'stock' ? `
              <div class="form-stack">
                <label class="field-lbl" for="sel-preset">Sheet Preset</label>
                <select id="sel-preset" class="ctrl-in">
                  ${presets.map(pr => `<option value="${pr.id}" ${pr.id === state.preset ? 'selected' : ''}>${escHtml(pr.name)}</option>`).join('')}
                </select>
                <div class="two-fields">
                  <div>
                    <label class="field-lbl" for="in-sw">Length (${state.unit})</label>
                    <input id="in-sw" type="number" class="ctrl-in num" value="${fmtNum(state.sheetW)}" min="10" step="any">
                  </div>
                  <div>
                    <label class="field-lbl" for="in-sh">Width (${state.unit})</label>
                    <input id="in-sh" type="number" class="ctrl-in num" value="${fmtNum(state.sheetH)}" min="10" step="any">
                  </div>
                </div>
                <div class="two-fields">
                  <div>
                    <label class="field-lbl" for="in-kerf">Saw Kerf (${state.unit})</label>
                    <input id="in-kerf" type="number" class="ctrl-in num" value="${fmtNum(state.kerf)}" min="0" step="0.1">
                  </div>
                  <div>
                    <label class="field-lbl" for="in-price">Sheet Price ($)</label>
                    <input id="in-price" type="number" class="ctrl-in num" value="${fmtNum(state.sheetPrice)}" min="0" step="1">
                  </div>
                </div>
                <div class="two-fields">
                  <div>
                    <label class="field-lbl" for="in-trim">Edge Trim (${state.unit})</label>
                    <input id="in-trim" type="number" class="ctrl-in num" value="${fmtNum(state.trim)}" min="0" step="1">
                  </div>
                  <div>
                    <label class="field-lbl" for="sel-method">Nesting Mode</label>
                    <select id="sel-method" class="ctrl-in">
                      <option value="least_waste" ${state.method === 'least_waste' ? 'selected' : ''}>Least Waste</option>
                      <option value="rip_first" ${state.method === 'rip_first' ? 'selected' : ''}>Rip-First (Table Saw)</option>
                    </select>
                  </div>
                </div>
                <label class="check-row">
                  <input id="chk-grain" type="checkbox" ${state.grainLock ? 'checked' : ''}>
                  <span>Lock wood grain direction (no 90° rotation)</span>
                </label>
              </div>
            ` : `
              <div class="parts-wrap">
                <table class="parts-tbl">
                  <colgroup>
                    <col style="width:34%">
                    <col style="width:21%">
                    <col style="width:21%">
                    <col style="width:15%">
                    <col style="width:9%">
                  </colgroup>
                  <thead>
                    <tr>
                      <th>Part</th>
                      <th class="num">L (${state.unit})</th>
                      <th class="num">W (${state.unit})</th>
                      <th class="num">Qty</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>${partsRows}</tbody>
                </table>
                <div class="sidebar-actions">
                  <button type="button" class="btn-sec" id="btn-add-part">+ Add Part</button>
                  <button type="button" class="btn-ghost" id="btn-reset-demo">Reset Demo</button>
                </div>
              </div>
            `}
          </aside>

          <!-- Right Workspace: Metrics + 2D Interactive Canvas -->
          <section class="studio-main">
            <div class="metrics-strip">
              <div class="metric-card">
                <span class="m-lbl">Sheet Yield</span>
                <span class="m-val num accent">${res.yieldPct.toFixed(1)}%</span>
              </div>
              <div class="metric-card">
                <span class="m-lbl">Sheets Needed</span>
                <span class="m-val num">${res.sheets.length}</span>
              </div>
              <div class="metric-card">
                <span class="m-lbl">Est. Cost</span>
                <span class="m-val num">$${res.estCost.toFixed(2)}</span>
              </div>
              <div class="metric-card">
                <span class="m-lbl">Waste</span>
                <span class="m-val num">${res.wastePct.toFixed(1)}%</span>
              </div>
              <div class="export-group">
                <button type="button" class="btn-sec" id="btn-export-pdf">Export PDF</button>
                <button type="button" class="btn-primary" id="btn-export-dxf">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                  Export DXF
                </button>
              </div>
            </div>

            ${res.unplaced.length > 0 ? `<div class="warn-bar">${res.unplaced.length} part(s) exceed the usable sheet size (${fmtNum(state.sheetW - state.trim * 2)} × ${fmtNum(state.sheetH - state.trim * 2)} ${state.unit}).</div>` : ''}

            <div class="canvas-card">
              <div class="canvas-hd">
                <div class="sheet-tabs">${sheetTabs || '<span class="muted">No sheets</span>'}</div>
                <span class="muted num">Kerf: ${fmtNum(state.kerf)} ${state.unit} · ${state.grainLock ? 'Grain Locked' : 'Auto-Rotate'}</span>
              </div>
              <div class="canvas-stage">
                ${curSheet ? renderSheetSVG(curSheet, state.unit) : '<p class="muted">Add parts on the left to generate a cutting layout.</p>'}
              </div>
            </div>
          </section>
        </div>
      `;

      bindEvents(res);
    }

    function bindEvents(res) {
      host.querySelectorAll('[data-tab]').forEach(btn => {
        btn.onclick = () => { state.activeTab = btn.dataset.tab; render(); };
      });
      host.querySelectorAll('[data-sheet]').forEach(btn => {
        btn.onclick = () => { state.activeSheet = Number(btn.dataset.sheet); render(); };
      });
      host.querySelectorAll('[data-unit]').forEach(btn => {
        btn.onclick = () => {
          const nextU = btn.dataset.unit;
          if (nextU === state.unit) return;
          const factor = nextU === 'in' ? (1 / 25.4) : 25.4;
          state.unit = nextU;
          state.preset = PRESETS[nextU][0].id;
          state.sheetW = state.sheetW * factor;
          state.sheetH = state.sheetH * factor;
          state.kerf = state.kerf * factor;
          state.trim = state.trim * factor;
          state.parts = state.parts.map(p => ({
            ...p,
            w: p.w * factor,
            h: p.h * factor
          }));
          render();
        };
      });

      const presetSel = host.querySelector('#sel-preset');
      if (presetSel) {
        presetSel.onchange = () => {
          const pr = (PRESETS[state.unit] || []).find(x => x.id === presetSel.value);
          state.preset = presetSel.value;
          if (pr && pr.id !== 'custom') {
            state.sheetW = pr.w; state.sheetH = pr.h; state.sheetPrice = pr.price;
          }
          render();
        };
      }
      const bindNum = (id, key) => {
        const el = host.querySelector(id);
        if (el) el.onchange = () => { state[key] = Number(el.value) || 0; render(); };
      };
      bindNum('#in-sw', 'sheetW');
      bindNum('#in-sh', 'sheetH');
      bindNum('#in-kerf', 'kerf');
      bindNum('#in-price', 'sheetPrice');
      bindNum('#in-trim', 'trim');

      const methodSel = host.querySelector('#sel-method');
      if (methodSel) methodSel.onchange = () => { state.method = methodSel.value; render(); };
      const grainChk = host.querySelector('#chk-grain');
      if (grainChk) grainChk.onchange = () => { state.grainLock = grainChk.checked; render(); };

      host.querySelectorAll('[data-act="edit"]').forEach(inp => {
        inp.onchange = () => {
          const idx = Number(inp.dataset.idx);
          const k = inp.dataset.k;
          if (!state.parts[idx]) return;
          if (k === 'label') {
            state.parts[idx].label = inp.value;
          } else {
            const val = Number(inp.value) || 1;
            const prev = state.parts[idx][k];
            state.parts[idx][k] = val;
            if (!state.isPro && totalPartCount() > FREE_PART_LIMIT) {
              state.parts[idx][k] = prev;
              openPaywall(`Free tier supports up to ${FREE_PART_LIMIT} parts. Upgrade to unlock unlimited parts and sheets.`, 'pass14');
            }
          }
          render();
        };
      });

      host.querySelectorAll('[data-act="del"]').forEach(btn => {
        btn.onclick = () => {
          state.parts.splice(Number(btn.dataset.idx), 1);
          render();
        };
      });

      const addBtn = host.querySelector('#btn-add-part');
      if (addBtn) {
        addBtn.onclick = () => {
          if (!state.isPro && totalPartCount() >= FREE_PART_LIMIT) {
            openPaywall(`You reached the ${FREE_PART_LIMIT}-part free limit. Upgrade to Pro ($9/mo or $79/yr) for unlimited parts and CNC DXF exports.`, 'pro_year');
            return;
          }
          const defW = state.unit === 'in' ? 24 : 600;
          const defH = state.unit === 'in' ? 16 : 400;
          state.parts.push({ id: Date.now(), label: `Panel ${state.parts.length + 1}`, w: defW, h: defH, qty: 1 });
          render();
        };
      }

      const resetBtn = host.querySelector('#btn-reset-demo');
      if (resetBtn) {
        resetBtn.onclick = () => { state = defaultState(); render(); };
      }

      const passBanner = host.querySelector('#btn-pass-banner');
      if (passBanner) {
        passBanner.onclick = () => openPaywall('Get unlimited parts, clean PDF cut sheets, and CNC-ready DXF exports.', 'pass14');
      }

      const pdfBtn = host.querySelector('#btn-export-pdf');
      if (pdfBtn) {
        pdfBtn.onclick = () => {
          if (!state.isPro && getPdfLeft() <= 0) {
            openPaywall('You used all 3 free PDF exports today. Unlock unlimited PDF & DXF exports.', 'pass14');
            return;
          }
          if (!state.isPro) consumePdfQuota();
          if (root.Site && typeof root.Site.step === 'function') root.Site.step('pdf_export');
          const win = window.open('', '_blank', 'width=960,height=720');
          if (win) {
            const svgs = res.sheets.map(s => `<div style="margin-bottom:24px;page-break-inside:avoid;">${renderSheetSVG(s, state.unit)}</div>`).join('');
            const plgFooter = state.isPro ? '' : `<footer style="margin-top:20px;padding-top:12px;border-top:1px solid #cbd5e1;font-size:12px;color:#475569;display:flex;justify-content:space-between;"><span>Generated free with <strong>PlyGrid</strong> — Browser Plywood Cut List Optimizer</span><span>https://plygrid.pages.dev</span></footer>`;
            win.document.write(`<!doctype html><html><head><title>PlyGrid Cut Plan</title><style>body{font-family:Segoe UI,sans-serif;padding:24px;color:#0f172a}h1{font-size:20px;margin-bottom:8px}</style></head><body><h1>PlyGrid Cutting Plan (${res.sheets.length} Sheets · ${res.yieldPct.toFixed(1)}% Yield · $${res.estCost.toFixed(2)})</h1>${svgs}${plgFooter}<script>window.onload=()=>window.print()<\/script></body></html>`);
            win.document.close();
          }
          render();
        };
      }

      const dxfBtn = host.querySelector('#btn-export-dxf');
      if (dxfBtn) {
        dxfBtn.onclick = () => {
          if (!state.isPro) {
            openPaywall('CNC-ready DXF export is a Pro feature. Upgrade to Pro ($9/mo or $79/yr) to unlock unlimited DXF & PDF exports.', 'pro_year');
            return;
          }
          const dxf = buildDXF(res);
          const blob = new Blob([dxf], { type: 'application/dxf' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'plygrid-cutlist.dxf';
          a.click();
        };
      }
    }

    // Bind paywall modal buttons once
    const closeBtn = document.getElementById('paywall-close');
    if (closeBtn) closeBtn.onclick = () => document.getElementById('paywall-dlg')?.close();
    const buyMo = document.getElementById('buy-pro-mo');
    if (buyMo) buyMo.onclick = () => triggerPaddleCheckout('pro_month', unlockPro);
    const buyPro = document.getElementById('buy-pro-yr');
    if (buyPro) buyPro.onclick = () => triggerPaddleCheckout('pro_year', unlockPro);

    render();
  }

  root.TOOL = {
    run: (input) => packSheets(input || defaultState()),
    demoExample: defaultState,
    mount
  };
})(window);
