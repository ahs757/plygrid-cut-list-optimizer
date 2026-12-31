/* core.js: accounts, quota, checkout, analytics. Generic: nothing here names a product.
 * Everything product-specific comes from window.SITE (config.js, generated from project.json).
 * The plan a visitor holds is never read from localStorage: it comes from the
 * `entitlements` row that only the Paddle webhook can write, and every use is
 * counted by the take_use() database function. The browser's numbers are display only.
 */
(function (global) {
  "use strict";
  var S = global.SITE || {};
  var KEY = (S.slug || "site") + ".session";
  var GUEST = (S.slug || "site") + ".guest";
  var session = null, ent = null, usage = null, listeners = [], paddleReady = null;

  function configured() {
    return /^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(S.supabaseUrl || "") && (S.supabaseAnon || "").length > 20;
  }
  function ls(get, k, v) {
    try { if (get === "get") return localStorage.getItem(k); if (get === "set") localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) {}
    return null;
  }
  function load() { try { session = JSON.parse(ls("get", KEY) || "null"); } catch (e) { session = null; } return session; }
  function store(s) { session = s; if (s) ls("set", KEY, JSON.stringify(s)); else ls("del", KEY); if (!s) { ent = null; usage = null; } emit(); }
  function emit() { listeners.forEach(function (fn) { try { fn(); } catch (e) {} }); render(); }

  function api(path, o) {
    o = o || {};
    var h = { apikey: S.supabaseAnon, "Content-Type": "application/json" };
    if (o.token) h.Authorization = "Bearer " + o.token;
    return fetch(S.supabaseUrl + path, { method: o.method || "GET", headers: h, body: o.body ? JSON.stringify(o.body) : undefined, keepalive: !!o.keepalive })
      .then(function (r) {
        return r.text().then(function (t) {
          var d = null; try { d = t ? JSON.parse(t) : null; } catch (e) { d = t; }
          if (!r.ok) { var er = new Error((d && (d.msg || d.message || d.error_description || d.error)) || ("HTTP " + r.status)); er.status = r.status; throw er; }
          return d;
        });
      });
  }
  function rpc(name, body, tokenOverride) {
    return api("/rest/v1/rpc/" + name, { method: "POST", token: tokenOverride || (session && session.access_token), body: body || {} });
  }

  // Tokens last an hour; refresh in the last five minutes. Only a refused refresh token ends the session,
  // a phone that lost signal must not sign the buyer out.
  function refresh() {
    if (!session || !session.refresh_token) return Promise.resolve(session);
    if ((session.expires_at || 0) - Date.now() > 5 * 60 * 1000) return Promise.resolve(session);
    return api("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: session.refresh_token } })
      .then(function (d) { store(Object.assign({}, session, d, { expires_at: Date.now() + (d.expires_in || 3600) * 1000 })); return session; })
      .catch(function (e) { if (e && (e.status === 400 || e.status === 401)) { store(null); return null; } return session; });
  }

  function adopt(d) {
    if (d && d.access_token) { store(Object.assign({}, d, { expires_at: Date.now() + (d.expires_in || 3600) * 1000 })); return pull().then(function () { return { signedIn: true }; }); }
    return Promise.resolve({ signedIn: false, needsConfirm: true });
  }
  function signUp(email, pw) {
    if (!configured()) return Promise.reject(new Error("Accounts are not switched on yet."));
    return api("/auth/v1/signup", { method: "POST", body: { email: email, password: pw } }).then(adopt);
  }
  function signIn(email, pw) {
    if (!configured()) return Promise.reject(new Error("Accounts are not switched on yet."));
    return api("/auth/v1/token?grant_type=password", { method: "POST", body: { email: email, password: pw } }).then(adopt);
  }
  function signOut() { store(null); }
  function recover(email) {
    return api("/auth/v1/recover", { method: "POST", body: { email: email, redirect_to: location.origin + "/reset" } });
  }

  function isPaid() {
    if (!ent) return false;
    var live = (ent.status === "active" || ent.status === "trialing") && (!ent.current_period_end || new Date(ent.current_period_end) > new Date());
    return !!live;
  }
  function pull() {
    if (!session) return Promise.resolve();
    return refresh().then(function () {
      if (!session) return;
      return Promise.all([
        api("/rest/v1/entitlements?select=plan,cycle,status,current_period_end&user_id=eq." + session.user.id, { token: session.access_token })
          .then(function (rows) { ent = rows && rows[0] || null; }).catch(function () {}),
        rpc("usage_state").then(function (u) { usage = u; }).catch(function () {})
      ]);
    }).then(emit);
  }

  // ---- guest allowance: browser-counted on purpose, so it is only a soft limit ----
  function guestUsed() { return parseInt(ls("get", GUEST) || "0", 10) || 0; }

  function use() {
    var capGuest = (S.free && S.free.guest) || 1;
    if (S.demo) { step("use"); return Promise.resolve({ allowed: true, plan: "demo" }); }
    if (!session) {
      var g = guestUsed();
      if (g >= capGuest) return Promise.resolve({ allowed: false, reason: "auth", used: g, cap: capGuest });
      ls("set", GUEST, String(g + 1)); step("use"); emit();
      return Promise.resolve({ allowed: true, plan: "guest", used: g + 1, cap: capGuest });
    }
    return refresh().then(function () { return rpc("take_use"); }).then(function (r) {
      usage = r; if (r && r.allowed) step("use"); emit(); return r;
    });
  }

  // ---- checkout: Paddle overlay, loaded only when someone clicks Buy ----
  function loadPaddle() {
    if (paddleReady) return paddleReady;
    paddleReady = new Promise(function (ok, no) {
      var el = document.createElement("script");
      el.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
      el.onload = function () {
        try {
          if (S.paddle.env === "sandbox") global.Paddle.Environment.set("sandbox");
          global.Paddle.Initialize({ token: S.paddle.token, eventCallback: function (ev) { if (ev && ev.name === "checkout.completed") waitForPlan(); } });
          ok(global.Paddle);
        } catch (e) { no(e); }
      };
      el.onerror = function () { paddleReady = null; no(new Error("Could not load the checkout.")); };
      document.head.appendChild(el);
    });
    return paddleReady;
  }
  function waitForPlan() {
    var n = 0; toast("Payment received. Waiting for confirmation...");
    (function tick() { pull().then(function () { if (isPaid()) { toast("Your plan is active."); return; } if (++n < 30) setTimeout(tick, 2000); else toast("Still confirming. Refresh in a minute; if it stays empty, write to support."); }); })();
  }
  function checkout(planId, cycle) {
    if (!session) return openAuth("Sign in first. Your plan is tied to your account.");
    if (isPaid()) return toast("You already have a plan. Manage it from the link in your Paddle receipt email.");
    var pid = S.paddle && S.paddle.prices && S.paddle.prices[planId + "_" + cycle];
    if (!pid || !S.paddle.token) return toast("Checkout is not open yet.");
    step("checkout_open");
    loadPaddle().then(function (P) {
      P.Checkout.open({ items: [{ priceId: pid, quantity: 1 }], customer: { email: session.user.email }, customData: { user_id: session.user.id } });
    }).catch(function (e) { toast(e.message); });
  }

  // ---- analytics: one anonymous row per step, no cookies; failures are swallowed ----
  // Exclude owner's own machine (?notrack=1 -> persistent localStorage) and AI/automated browsers (ego-browser/Playwright/local preview).
  var NOTRACK_KEY = "harbor_notrack";
  function checkNotrackParam() {
    try {
      var sp = new URLSearchParams(location.search || "");
      if (sp.get("notrack") === "1") {
        ls("set", NOTRACK_KEY, "1");
        sp.delete("notrack");
        var q = sp.toString();
        if (global.history && global.history.replaceState) {
          global.history.replaceState(null, "", location.pathname + (q ? "?" + q : "") + location.hash);
        }
      } else if (sp.get("notrack") === "0") {
        ls("del", NOTRACK_KEY);
      }
    } catch (e) {}
  }
  function isExcludedTraffic() {
    try {
      if (S.demo) return true;
      var proto = location.protocol || "", host = location.hostname || "";
      if (proto === "file:" || host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
      if (ls("get", NOTRACK_KEY) === "1") return true;
      if (navigator.webdriver) return true;
      if (/HeadlessChrome|Playwright|Puppeteer|PhantomJS/i.test(navigator.userAgent || "")) return true;
    } catch (e) {}
    return false;
  }
  checkNotrackParam();

  function sid() {
    var k = (S.slug || "site") + ".sid", v = "";
    try { v = sessionStorage.getItem(k) || ""; } catch (e) {}
    if (v) return v;
    var b = new Uint8Array(12); try { crypto.getRandomValues(b); } catch (e) {}
    v = Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("") || String(Date.now());
    try { sessionStorage.setItem(k, v); } catch (e) {}
    return v;
  }
  function hit(kind, stepName, msg) {
    if (!configured() || isExcludedTraffic()) return;
    try {
      api("/rest/v1/rpc/log_hit", { method: "POST", keepalive: true, body: { p_sid: sid(), p_kind: kind, p_path: location.pathname.slice(0, 120), p_step: stepName || "", p_msg: (msg || "").slice(0, 300) } }).catch(function () {});
    } catch (e) {}
  }
  function step(name) { hit("step", name); }
  global.addEventListener("error", function (e) { hit("error", "", (e && e.message) || "error"); });
  global.addEventListener("unhandledrejection", function (e) { hit("error", "", String(e && e.reason && e.reason.message || e && e.reason || "rejection")); });

  // ---- UI ----
  function $(id) { return document.getElementById(id); }
  var toastTimer;
  function toast(msg) {
    var t = $("toast"); if (!t) return;
    t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 6000);
  }
  function openAuth(msg) {
    var d = $("auth"); if (!d) return;
    $("auth-msg").textContent = msg || ""; step("auth_open");
    if (d.showModal) d.showModal(); else d.setAttribute("open", "");
  }
  function meterText() {
    if (S.demo) return "This is a demo. It is free while we find out whether it is useful.";
    if (!session) { var left = Math.max(0, ((S.free && S.free.guest) || 1) - guestUsed()); return left + " free " + (left === 1 ? "use" : "uses") + " without an account. Sign in for " + ((S.free && S.free.account) || 3) + "."; }
    if (!usage) return session.user.email;
    var who = usage.plan && usage.plan !== "free" ? (usage.plan_name || usage.plan) : "Free";
    return who + ": " + usage.used + " of " + usage.cap + (usage.plan !== "free" ? " this month" : " used");
  }
  var cadence = "month";
  function renderPlans() {
    var box = $("plans"); if (!box || !S.plans) return;
    box.innerHTML = "";
    S.plans.forEach(function (p) {
      var yr = cadence === "year", price = yr ? p.yearly : p.monthly;
      var c = document.createElement("div"); c.className = "plan";
      c.innerHTML = '<h3></h3><p class="price"><span class="n"></span><span class="per"></span></p><p class="quota"></p><button class="btn" type="button"></button>';
      c.querySelector("h3").textContent = p.name;
      c.querySelector(".n").textContent = "$" + price;
      c.querySelector(".per").textContent = yr ? " / year" : " / month";
      c.querySelector(".quota").textContent = p.quota + " uses per month";
      var b = c.querySelector("button"); b.textContent = "Choose " + p.name;
      b.onclick = function () { checkout(p.id, cadence); };
      box.appendChild(c);
    });
  }
  function render() {
    var m = $("meter"); if (m) m.textContent = meterText();
    var a = $("acct"); if (a) a.textContent = session ? "Sign out" : "Sign in";
    var email = $("acct-email"); if (email) email.textContent = session ? session.user.email : "";
  }
  function mount() {
    load();
    var paidEls = document.querySelectorAll("[data-paid]");
    if (S.demo) Array.prototype.forEach.call(paidEls, function (e) { e.hidden = true; });
    var a = $("acct");
    if (a) { if (S.demo || !configured()) a.hidden = true; a.onclick = function (e) { e.preventDefault(); session ? signOut() : openAuth(""); }; }
    var form = $("auth-form");
    if (form) {
      form.onsubmit = function (e) { e.preventDefault(); };
      var run = function (fn, okMsg) {
        var em = $("auth-email").value.trim(), pw = $("auth-pw").value;
        if (!em || pw.length < 8) { $("auth-msg").textContent = "Use an email and a password of at least 8 characters."; return; }
        $("auth-msg").textContent = "Working...";
        fn(em, pw).then(function (r) {
          if (r.signedIn) { $("auth").close && $("auth").close(); toast(okMsg); } else $("auth-msg").textContent = "Check your inbox to confirm the address, then sign in.";
        }).catch(function (er) { $("auth-msg").textContent = er.message; });
      };
      $("auth-in").onclick = function () { run(signIn, "Signed in."); };
      $("auth-up").onclick = function () { run(signUp, "Account created."); };
      $("auth-forgot").onclick = function (e) {
        e.preventDefault();
        var em = $("auth-email").value.trim(); if (!em) { $("auth-msg").textContent = "Type your email first."; return; }
        recover(em).then(function () { $("auth-msg").textContent = "If that address has an account, a reset link is on its way."; }).catch(function (er) { $("auth-msg").textContent = er.message; });
      };
      $("auth-close").onclick = function () { $("auth").close && $("auth").close(); };
    }
    var tg = document.querySelectorAll("[data-cadence]");
    Array.prototype.forEach.call(tg, function (b) {
      b.onclick = function () { cadence = b.getAttribute("data-cadence"); Array.prototype.forEach.call(tg, function (x) { x.setAttribute("aria-pressed", String(x === b)); }); renderPlans(); };
    });
    renderPlans(); render(); mount.tool();
    hit("page", "");
    if (session) pull();
    if (/[?&]paid=1/.test(location.search)) waitForPlan();
  }
  mount.tool = function () { if (global.TOOL && $("tool-root")) global.TOOL.mount ? global.TOOL.mount($("tool-root"), { use: use, toast: toast, openAuth: openAuth }) : defaultTool($("tool-root")); };

  // Default tool UI: text in, text out. A product replaces this by defining TOOL.mount itself.
  function defaultTool(root) {
    var T = global.TOOL;
    root.innerHTML = '<label for="tool-in"></label><textarea id="tool-in" rows="7" spellcheck="false"></textarea><div class="row"><button class="btn" id="tool-run" type="button"></button><span class="status" id="tool-status" role="status"></span></div><label for="tool-out"></label><textarea id="tool-out" rows="7" readonly></textarea>';
    root.querySelector("label[for=tool-in]").textContent = T.inputLabel;
    root.querySelector("label[for=tool-out]").textContent = T.outputLabel;
    $("tool-run").textContent = T.button;
    if (T.exampleInput) $("tool-in").value = T.exampleInput;
    if (T.exampleOutput) $("tool-out").value = T.exampleOutput;
    $("tool-run").onclick = function () {
      var st = $("tool-status"), text = $("tool-in").value;
      if (!text.trim()) { st.textContent = "Paste something first."; return; }
      st.textContent = "Checking...";
      use().then(function (r) {
        if (!r.allowed) {
          st.textContent = r.reason === "auth" ? "That was your free use. Sign in to keep going." : "You reached this period's limit.";
          if (r.reason === "auth") openAuth("Sign in for more free uses."); else { var p = $("pricing"); if (p && p.scrollIntoView) p.scrollIntoView(); }
          return;
        }
        return Promise.resolve(T.run(text)).then(function (out) { $("tool-out").value = out; st.textContent = "Done."; step("result"); });
      }).catch(function (e) { st.textContent = e.message; });
    };
  }

  global.Site = { mount: mount, use: use, step: step, rpc: rpc, signIn: signIn, signOut: signOut, session: function () { return session; }, isPaid: isPaid, checkout: checkout, configured: configured, _api: api, _load: load };
})(typeof window !== "undefined" ? window : globalThis);
