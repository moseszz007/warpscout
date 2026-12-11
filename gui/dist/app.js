/* WarpScout for Windows — front-end */
(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const tauri = window.__TAURI__;
  const invoke = tauri?.core?.invoke;
  const listen = tauri?.event?.listen;
  const hasTauri = typeof invoke === "function";

  const LS = "warpscout.settings.v1";
  const LTHEME = "warpscout.theme.v1";

  const DEFAULTS = {
    proto: "awg",
    tun: true,
    speed: false,
    ipv6: false,
    dme: true,
    full: false,
    sample: 5,
    timeout: 2,
    jobs: 10,
    i1: "",
    sni: "",
    nodes: "",
    countries: "",
    exclude: "DME",
    target: "",
    note: "",
  };

  const state = {
    info: null,
    settings: loadSettings(),
    scan: {
      running: false,
      started: 0,
      timer: null,
      phase: "",
      done: 0,
      total: 0,
      live: new Map(),
      result: null,
      torn: [],
      log: "",
    },
    sort: { key: null, dir: 1 },
    best: null,
    conf: { endpoint: null, text: "", format: "native" },
    registering: false,
  };

  /* ---------- helpers ---------- */
  function loadSettings() {
    try {
      return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(LS) || "{}") };
    } catch {
      return { ...DEFAULTS };
    }
  }
  function saveSettings() {
    try { localStorage.setItem(LS, JSON.stringify(state.settings)); } catch {}
  }
  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function countryCode(v) {
    return typeof v === "string" && /^[A-Za-z]{2}$/.test(v) ? v.toUpperCase() : "";
  }
  function ccBadge(v) {
    const c = countryCode(v);
    return c ? `<span class="pill">${c}</span>` : `<span class="muted">—</span>`;
  }
  function fmtMs(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return `<span class="muted">—</span>`;
    const n = Math.round(v);
    const cls = n < 60 ? "ping-good" : n < 140 ? "ping-mid" : "ping-bad";
    return `<span class="mono ${cls}">${n}</span><span class="muted" style="font-size:10px"> ms</span>`;
  }
  function fmtLoss(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return `<span class="muted">—</span>`;
    const n = Math.round(v);
    const cls = n === 0 ? "ping-good" : n <= 5 ? "ping-mid" : "ping-bad";
    return `<span class="mono ${cls}">${n}%</span>`;
  }
  function fmtSpeed(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return `<span class="muted">—</span>`;
    return `<span class="mono">${v.toFixed(1)}</span>`;
  }
  function nodeBadge(node) {
    if (!node) return `<span class="node-badge unknown">???</span>`;
    const cls = node === "DME" ? "dme" : "";
    return `<span class="node-badge ${cls}">${escapeHtml(node)}</span>`;
  }
  function endpointRow(ep, idx, best) {
    const city = ep.node_city || "";
    const cc = countryCode(ep.node_country);
    const loc = [city, cc].filter(Boolean).join(" · ") || "—";
    const star = best ? `<svg class="best-flag"><use href="#i-star"/></svg>` : "";
    return `<tr class="${best ? "best" : ""}" data-endpoint="${escapeHtml(ep.endpoint)}">
      <td class="idx">${idx}</td>
      <td>${nodeBadge(ep.node)}${star}</td>
      <td><div class="loc"><b>${escapeHtml(loc)}</b><span>${escapeHtml(ep.ip || "")}</span></div></td>
      <td><span class="seen">${ccBadge(ep.seen_as)}</span></td>
      <td class="num">${fmtMs(ep.ping_ms)}</td>
      <td class="num">${fmtMs(ep.tun_ping_ms)}</td>
      <td class="num">${fmtLoss(ep.loss_pct)}</td>
      <td class="num">${fmtSpeed(ep.speed_mbps)}</td>
      <td class="th-act"><div class="row-actions">
        <button class="icon-btn" data-act="copy" title="Копировать адрес"><svg><use href="#i-copy"/></svg></button>
        <button class="icon-btn" data-act="conf" title="Сохранить конфиг"><svg><use href="#i-save"/></svg></button>
      </div></td>
    </tr>`;
  }

  /* ---------- toasts ---------- */
  function toast(title, text = "", kind = "info", ms = 4200) {
    const host = $("#toasts");
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    const icon = kind === "ok" ? "i-check" : kind === "err" ? "i-alert" : "i-activity";
    el.innerHTML = `<svg><use href="#${icon}"/></svg><div class="t-body"><strong>${escapeHtml(title)}</strong>${text ? `<span>${escapeHtml(text)}</span>` : ""}</div>`;
    host.appendChild(el);
    setTimeout(() => {
      el.classList.add("out");
      setTimeout(() => el.remove(), 240);
    }, ms);
  }

  /* ---------- theme / nav ---------- */
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(LTHEME, theme);
  }
  applyTheme(localStorage.getItem(LTHEME) || (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"));
  $("#themeBtn").addEventListener("click", () => {
    applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  });

  const VIEW_META = {
    scan: ["Сканирование endpoint'ов", "Найдите рабочий узел Cloudflare WARP и получите готовый конфиг."],
    account: ["Аккаунт WARP", "Один аккаунт для всех туннелей: создаётся локально и никуда не отправляется."],
    about: ["О программе", "WarpScout для Windows — удобная оболочка для сканера Cloudflare WARP."],
  };
  function showView(view) {
    $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
    $$(".view").forEach((v) => (v.hidden = v.id !== `view-${view}`));
    const meta = VIEW_META[view] || VIEW_META.scan;
    $("#pageTitle").textContent = meta[0];
    $("#pageSub").textContent = meta[1];
  }
  $$(".nav-item").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));

  /* ---------- settings <-> ui ---------- */
  const S = state.settings;
  function syncControls() {
    $$("#protoSeg button").forEach((b) => b.classList.toggle("active", b.dataset.proto === S.proto));
    $("#optTun").checked = S.tun;
    $("#optSpeed").checked = S.speed;
    $("#optIpv6").checked = S.ipv6;
    $("#optDme").checked = S.dme;
    $("#optFull").checked = S.full;
    $("#optSample").value = S.sample;
    $("#optSampleVal").textContent = S.sample;
    $("#optTimeout").value = S.timeout;
    $("#optTimeoutVal").textContent = S.timeout;
    $("#optJobs").value = S.jobs;
    $("#optJobsVal").textContent = S.jobs;
    $("#optI1").value = S.i1;
    $("#optSni").value = S.sni;
    $("#optNodes").value = S.nodes;
    $("#optCountries").value = S.countries;
    $("#optExcludeNodes").value = S.exclude;
    $("#optTarget").value = S.target;
    $("#optNote").value = S.note;
    $("#sniField").hidden = !S.proto.startsWith("masque");
  }
  function bindSettings() {
    $$("#protoSeg button").forEach((b) => b.addEventListener("click", () => {
      S.proto = b.dataset.proto;
      syncControls();
      saveSettings();
    }));
    const binds = [
      ["#optTun", "tun", "checked"], ["#optSpeed", "speed", "checked"], ["#optIpv6", "ipv6", "checked"],
      ["#optDme", "dme", "checked"], ["#optFull", "full", "checked"],
      ["#optSample", "sample", "value"], ["#optTimeout", "timeout", "value"], ["#optJobs", "jobs", "value"],
      ["#optI1", "i1", "value"], ["#optSni", "sni", "value"], ["#optNodes", "nodes", "value"],
      ["#optCountries", "countries", "value"], ["#optExcludeNodes", "exclude", "value"],
      ["#optTarget", "target", "value"], ["#optNote", "note", "value"],
    ];
    for (const [sel, key, prop] of binds) {
      const el = $(sel);
      if (!el) continue;
      el.addEventListener("input", () => {
        S[key] = prop === "checked" ? el.checked : prop === "value" && (el.type === "range") ? Number(el.value) : el.value;
        if (el.type === "range") {
          const out = $(`${sel}Val`);
          if (out) out.textContent = el.value;
        }
        saveSettings();
      });
    }
    $("#advBtn").addEventListener("click", () => {
      const open = $("#advanced").classList.toggle("open");
      $("#advBtn").classList.toggle("open", open);
    });
    $("#resetBtn").addEventListener("click", () => {
      state.settings = { ...DEFAULTS };
      Object.assign(S, DEFAULTS);
      syncControls();
      saveSettings();
      toast("Настройки сброшены", "", "ok", 2000);
    });
  }

  function buildOpts() {
    let exclude = (S.exclude || "").trim();
    const parts = exclude.split(",").map((x) => x.trim()).filter(Boolean);
    const hasDme = parts.some((x) => x.toUpperCase() === "DME");
    if (S.dme && !hasDme) parts.push("DME");
    if (!S.dme && hasDme) {
      const i = parts.findIndex((x) => x.toUpperCase() === "DME");
      parts.splice(i, 1);
    }
    return {
      proto: S.proto,
      tun: !!S.tun,
      speed: !!S.speed,
      ipv6: !!S.ipv6,
      full: !!S.full,
      sample: Number(S.sample) || 5,
      timeout: Number(S.timeout) || 2,
      jobs: Number(S.jobs) || 10,
      i1: S.i1 || "",
      sni: S.sni || "",
      nodes: S.nodes || "",
      countries: S.countries || "",
      excludeNodes: parts.join(","),
      target: S.target || "",
      note: S.note || "",
    };
  }

  /* ---------- app info ---------- */
  async function refreshInfo() {
    if (!hasTauri) {
      state.info = {
        gui: "0.1.0",
        warpscout: "0.19.0",
        account: true,
        account_path: "%LOCALAPPDATA%\\WarpScout\\warpscout-account.json",
        dir: "%LOCALAPPDATA%\\WarpScout",
      };
      renderInfo();
      return;
    }
    try {
      state.info = await invoke("app_info");
      renderInfo();
    } catch (e) {
      toast("Не удалось получить состояние", String(e), "err");
    }
  }
  function renderInfo() {
    const i = state.info || {};
    $("#versionLine").textContent = `WarpScout GUI ${i.gui || "0.1.0"}`;
    $("#wsVersionLine").textContent = i.warpscout ? `warpscout ${i.warpscout}` : "warpscout не найден";
    $("#aboutGui").textContent = i.gui || "0.1.0";
    $("#aboutWs").textContent = i.warpscout || "не найден";
    $("#accWs").textContent = i.warpscout || "не найден";
    $("#accPath").textContent = i.account_path || "—";
    $("#accDir").textContent = i.dir || "—";
    const ok = !!i.account;
    $("#accountDot").className = `dot ${ok ? "ok" : "bad"}`;
    $("#accountText").textContent = ok
      ? "Аккаунт создан. Можно сканировать."
      : "Аккаунта нет. Создайте его один раз.";
    $("#accountAction").textContent = ok ? "Аккаунт готов" : "Создать аккаунт";
    $("#accountAction").disabled = ok;
    $("#accStatus").textContent = ok ? "Готов" : "Не создан";
    $("#accStatus").style.color = ok ? "var(--good)" : "var(--bad)";
    $("#scanBtn").disabled = false;
  }

  /* ---------- scan ---------- */
  const PHASES = {
    ports: ["Поиск портов", "Проверяем, какие порты пропускает сеть"],
    tunnels: ["Проверка туннелей", "Поднимаем туннель и смотрим узел выхода"],
    speed: ["Замер скорости", "Скачиваем тестовый файл через каждый узел"],
  };
  function resetScanUI() {
    state.scan.live.clear();
    state.scan.result = null;
    state.scan.torn = [];
    state.scan.phase = "";
    state.scan.done = 0;
    state.scan.total = 0;
    state.scan.log = "";
    $("#rows").innerHTML = "";
    $("#tornCard").hidden = true;
    $("#bestCard").hidden = true;
    $("#resultCount").textContent = "0";
    $("#sortHint").textContent = "сортировка: как нашёл сканер";
    $("#csvBtn").disabled = true;
    $("#emptyState").style.display = "";
    $("#barFill").style.width = "0%";
    $("#progressCount").textContent = "0 / 0";
    $("#progressFound").textContent = "0";
    $("#progressTime").textContent = "00:00";
    $("#progressLog").textContent = "Готовим сканирование…";
    $("#phaseLabel").textContent = "Подготовка";
    $("#phaseSub").textContent = "Проверяем аккаунт и движок warpscout";
  }
  function setRunning(on) {
    state.scan.running = on;
    const btn = $("#scanBtn");
    btn.classList.toggle("primary", !on);
    btn.classList.toggle("danger", on);
    btn.innerHTML = on
      ? `<svg><use href="#i-stop"/></svg><span>Остановить</span>`
      : `<svg><use href="#i-play"/></svg><span>Сканировать</span>`;
    $("#progressCard").hidden = !on && !state.scan.result;
    $("#cancelBtn").hidden = !on;
    if (on) {
      state.scan.started = Date.now();
      state.scan.timer = setInterval(tickTime, 500);
      tickTime();
    } else if (state.scan.timer) {
      clearInterval(state.scan.timer);
      state.scan.timer = null;
    }
  }
  function tickTime() {
    const s = Math.floor((Date.now() - state.scan.started) / 1000);
    $("#progressTime").textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }
  function setPhase(phase) {
    if (!phase || state.scan.phase === phase) return;
    state.scan.phase = phase;
    const [label, sub] = PHASES[phase] || ["Сканирование", ""];
    $("#phaseLabel").textContent = label;
    $("#phaseSub").textContent = sub;
  }
  function updateProgress(done, total) {
    state.scan.done = done;
    state.scan.total = total;
    const pct = total > 0 ? Math.min(100, (done / total) * 100) : 0;
    $("#barFill").style.width = `${pct}%`;
    $("#progressCount").textContent = `${done} / ${total}`;
  }
  function updateFound() {
    const n = state.scan.live.size;
    $("#progressFound").textContent = String(n);
    $("#resultCount").textContent = String(n);
  }

  async function startScan() {
    if (state.scan.running) return cancelScan();
    if (state.info && state.info.account === false) {
      toast("Сначала создайте аккаунт", "Он нужен для проверки узлов через туннель.", "err");
      showView("account");
      return;
    }
    resetScanUI();
    setRunning(true);
    $("#progressCard").hidden = false;
    setPhase("ports");
    $("#progressLog").textContent = "Запускаем warpscout…";
    const opts = buildOpts();
    if (!hasTauri) return mockScan(opts);
    try {
      await invoke("start_scan", { opts });
    } catch (e) {
      setRunning(false);
      toast("Не удалось запустить сканирование", String(e), "err");
    }
  }

  async function cancelScan() {
    if (!state.scan.running) return;
    if (hasTauri) {
      try { await invoke("cancel_scan"); } catch {}
    } else {
      state.scan.mockAbort = true;
    }
    setRunning(false);
    $("#progressLog").textContent = "Остановлено пользователем";
    toast("Сканирование остановлено", "", "info", 2500);
  }

  function finishScan(result, code) {
    state.scan.result = result || null;
    state.scan.torn = result?.torn || [];
    state.scan.live.clear();
    (result?.working || []).forEach((ep) => state.scan.live.set(ep.endpoint, ep));
    setRunning(false);
    $("#progressCard").hidden = false;
    if (result) {
      $("#barFill").style.width = "100%";
      $("#progressCount").textContent = `${result.total} / ${result.total}`;
      $("#phaseLabel").textContent = "Готово";
      $("#phaseSub").textContent = `${result.working_count} рабочих из ${result.total} проверенных`;
      $("#progressLog").textContent = `Протокол ${result.proto.toUpperCase()} · лучший ${result.best || "—"}`;
      renderResults();
      renderBest();
      renderTorn();
      $("#tableWrap").scrollTop = 0;
      $("#progressFound").textContent = String(result.working_count);
      $("#csvBtn").disabled = !(result.working || []).length;
    }
    if (code !== undefined && code !== 0 && !result) {
      toast("Сканирование завершилось с ошибкой", `Код выхода ${code}`, "err");
    }
  }

  function sortRows(rows) {
    const { key, dir } = state.sort;
    if (!key) return rows;
    const val = (ep) => {
      switch (key) {
        case "node": return ep.node || "";
        case "city": return (ep.node_city || "") + (ep.node_country || "");
        case "seen": return ep.seen_as || "";
        case "ping": return ep.ping_ms ?? 1e9;
        case "tun": return ep.tun_ping_ms ?? 1e9;
        case "loss": return ep.loss_pct ?? 1e9;
        case "speed": return ep.speed_mbps ?? -1;
        default: return 0;
      }
    };
    return rows.slice().sort((a, b) => {
      const va = val(a), vb = val(b);
      if (typeof va === "string" || typeof vb === "string") {
        return String(va).localeCompare(String(vb), "ru") * dir;
      }
      return (va - vb) * dir;
    });
  }

  function currentRows() {
    if (state.scan.result?.working?.length) return state.scan.result.working;
    return Array.from(state.scan.live.values());
  }

  function renderResults() {
    const rows = sortRows(currentRows());
    if (!rows.length) {
      $("#rows").innerHTML = "";
      $("#emptyState").style.display = "";
      $("#bestCard").hidden = true;
      return;
    }
    $("#emptyState").style.display = "none";
    const best = state.scan.result?.best || "";
    const frag = document.createDocumentFragment();
    rows.forEach((ep, i) => {
      const tmp = document.createElement("tbody");
      tmp.innerHTML = endpointRow(ep, i + 1, ep.endpoint === best);
      frag.appendChild(tmp.firstElementChild);
    });
    $("#rows").innerHTML = "";
    $("#rows").appendChild(frag);
    $("#resultCount").textContent = String(rows.length);
    $("#sortHint").textContent = state.sort.key
      ? `сортировка: ${({ node: "узел", city: "локация", seen: "регион", ping: "ping", tun: "туннель", loss: "потери", speed: "Mbps" })[state.sort.key]} ${state.sort.dir > 0 ? "↑" : "↓"}`
      : "сортировка: как нашёл сканер";
  }

  function renderBest() {
    const best = state.scan.result?.best;
    if (!best) { $("#bestCard").hidden = true; return; }
    const ep = (state.scan.result.working || []).find((x) => x.endpoint === best) || {};
    $("#bestAddr").textContent = best;
    const bits = [];
    if (ep.node) bits.push(ep.node);
    if (ep.node_city) bits.push(ep.node_city);
    if (ep.seen_as) bits.push(`видно как ${ep.seen_as}`);
    if (ep.tun_ping_ms != null) bits.push(`${Math.round(ep.tun_ping_ms)} ms`);
    if (ep.loss_pct != null) bits.push(`потери ${Math.round(ep.loss_pct)}%`);
    $("#bestMeta").textContent = bits.join(" · ");
    state.best = ep;
    $("#bestCard").hidden = false;
  }

  function renderTorn() {
    const torn = state.scan.result?.torn || [];
    $("#tornCount").textContent = String(torn.length);
    $("#tornCard").hidden = !torn.length;
    if (!torn.length) { $("#tornList").innerHTML = ""; return; }
    $("#tornList").innerHTML = torn.slice(0, 80).map((ep) => `<div class="torn-row">
      ${nodeBadge(ep.node)}
      <span class="mono">${escapeHtml(ep.endpoint)}</span>
      <span class="muted">${escapeHtml([ep.node_city, countryCode(ep.node_country)].filter(Boolean).join(" · "))}</span>
    </div>`).join("");
  }

  /* row actions */
  $("#rows").addEventListener("click", async (ev) => {
    const btn = ev.target.closest("button[data-act]");
    if (!btn) return;
    const tr = btn.closest("tr");
    const endpoint = tr?.dataset.endpoint;
    const ep = currentRows().find((x) => x.endpoint === endpoint);
    if (!ep) return;
    if (btn.dataset.act === "copy") {
      await copyText(ep.endpoint);
      toast("Адрес скопирован", ep.endpoint, "ok", 2200);
    } else if (btn.dataset.act === "conf") {
      openConfig(ep);
    }
  });

  /* sorting */
  $$("table.results thead th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      if (state.sort.key === key) {
        state.sort.dir *= -1;
        if (state.sort.dir === 1 && key === state.sort.key) {
          // third click returns to the engine order
          state.sort.key = null;
          state.sort.dir = 1;
        }
      } else {
        state.sort.key = key;
        state.sort.dir = 1;
      }
      $$("table.results thead th").forEach((x) => x.classList.remove("sorted-asc", "sorted-desc"));
      if (state.sort.key) th.classList.add(state.sort.dir > 0 ? "sorted-asc" : "sorted-desc");
      renderResults();
    });
  });

  /* buttons */
  $("#scanBtn").addEventListener("click", startScan);
  $("#emptyScan").addEventListener("click", startScan);
  $("#cancelBtn").addEventListener("click", cancelScan);
  $("#bestCopy").addEventListener("click", async () => {
    if (!state.best?.endpoint) return;
    await copyText(state.best.endpoint);
    toast("Адрес скопирован", state.best.endpoint, "ok", 2200);
  });
  $("#bestSave").addEventListener("click", () => { if (state.best?.endpoint) openConfig(state.best); });

  /* clipboard */
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch {}
      ta.remove();
      return true;
    }
  }

  /* ---------- config modal ---------- */
  function openConfig(ep) {
    state.conf.endpoint = ep;
    state.conf.text = "";
    state.conf.format = $("#confFormat").value || "native";
    $("#confPreview").textContent = "Нажмите «Сгенерировать», чтобы увидеть конфиг.";
    $("#saveConfBtn").disabled = true;
    $("#copyConfBtn").disabled = true;
    $("#configSub").textContent = `${ep.endpoint}${ep.node ? " · " + ep.node : ""}`;
    $("#configOverlay").hidden = false;
  }
  function closeOverlay(el) { el.hidden = true; }
  $$("[data-close]").forEach((b) => b.addEventListener("click", () => closeOverlay(b.closest(".overlay"))));
  $("#configOverlay").addEventListener("click", (e) => { if (e.target === $("#configOverlay")) closeOverlay($("#configOverlay")); });
  $("#confFormat").addEventListener("change", () => {
    state.conf.format = $("#confFormat").value;
    $("#saveConfBtn").disabled = true;
    $("#copyConfBtn").disabled = true;
    $("#confPreview").textContent = "Формат изменён — сгенерируйте конфиг заново.";
  });

  $("#genConfBtn").addEventListener("click", async () => {
    const ep = state.conf.endpoint;
    if (!ep) return;
    const btn = $("#genConfBtn");
    btn.disabled = true;
    $("#confPreview").textContent = "Генерируем конфиг…";
    try {
      if (!hasTauri) {
        state.conf.text = mockConfig(ep, state.conf.format);
      } else {
        const res = await invoke("save_config", {
          opts: buildOpts(),
          endpoint: ep.endpoint,
          ip: ep.ip,
          port: ep.port,
          format: state.conf.format,
        });
        state.conf.text = typeof res === "string" ? res : res?.content || "";
      }
      $("#confPreview").textContent = state.conf.text || "Пусто";
      $("#saveConfBtn").disabled = !state.conf.text;
      $("#copyConfBtn").disabled = !state.conf.text;
    } catch (e) {
      $("#confPreview").textContent = `Ошибка: ${String(e)}`;
      toast("Не удалось собрать конфиг", String(e), "err");
    } finally {
      btn.disabled = false;
    }
  });

  $("#copyConfBtn").addEventListener("click", async () => {
    if (!state.conf.text) return;
    await copyText(state.conf.text);
    toast("Конфиг скопирован", "Вставьте его в клиент AmneziaWG / WireGuard", "ok");
  });

  $("#saveConfBtn").addEventListener("click", async () => {
    if (!state.conf.text) return;
    const ext = state.conf.format === "native" ? (state.settings.proto.startsWith("masque") ? "json" : "conf") : "txt";
    const name = `warp-${state.conf.endpoint?.replace(/[^a-z0-9.:-]/gi, "_") || "config"}.${ext}`;
    if (!hasTauri) {
      downloadText(name, state.conf.text);
      toast("Конфиг сохранён", name, "ok");
      return;
    }
    try {
      const path = await invoke("pick_save_path", { defaultName: name });
      if (!path) return;
      await invoke("write_text_file", { path, content: state.conf.text });
      toast("Конфиг сохранён", path, "ok");
      closeOverlay($("#configOverlay"));
    } catch (e) {
      toast("Не удалось сохранить", String(e), "err");
    }
  });

  /* ---------- CSV ---------- */
  $("#csvBtn").addEventListener("click", async () => {
    const rows = currentRows();
    if (!rows.length) return;
    const head = ["endpoint", "ip", "port", "node", "node_city", "node_country", "seen_as", "ping_ms", "tun_ping_ms", "loss_pct", "speed_mbps"];
    const csv = [head.join(",")].concat(rows.map((r) => head.map((k) => {
      const v = r[k];
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(","))).join("\r\n");
    if (!hasTauri) {
      downloadText("warpscout-results.csv", csv);
      return;
    }
    try {
      const path = await invoke("pick_save_path", { defaultName: "warpscout-results.csv" });
      if (!path) return;
      await invoke("write_text_file", { path, content: "\uFEFF" + csv });
      toast("CSV сохранён", path, "ok");
    } catch (e) {
      toast("Не удалось сохранить CSV", String(e), "err");
    }
  });

  function downloadText(name, text) {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------- account ---------- */
  async function register() {
    if (state.registering) return;
    state.registering = true;
    showView("account");
    $("#regLog").hidden = false;
    $("#regLog").textContent = "Запускаем регистрацию…\n";
    const btn = $("#registerBtn");
    btn.disabled = true;
    if (!hasTauri) {
      await sleep(1200);
      $("#regLog").textContent += "Готово (демо).\n";
      state.info.account = true;
      renderInfo();
      state.registering = false;
      btn.disabled = false;
      return;
    }
    try {
      await invoke("register");
    } catch (e) {
      toast("Регистрация не запустилась", String(e), "err");
      state.registering = false;
      btn.disabled = false;
    }
  }
  $("#registerBtn").addEventListener("click", register);
  $("#accountAction").addEventListener("click", () => { if (!state.info?.account) register(); else showView("account"); });
  $("#openDirBtn").addEventListener("click", () => {
    if (hasTauri && state.info?.dir) invoke("open_path", { path: state.info.dir }).catch(() => {});
    else toast("Каталог", state.info?.dir || "—", "info");
  });

  /* ---------- about ---------- */
  $("#upstreamLink").addEventListener("click", (e) => {
    e.preventDefault();
    if (hasTauri) invoke("open_url", { url: "https://github.com/vernette/warpscout" }).catch(() => {});
    else window.open("https://github.com/vernette/warpscout", "_blank", "noopener");
  });
  $("#releasesBtn").addEventListener("click", () => {
    if (hasTauri) invoke("open_url", { url: "https://github.com/vernette/warpscout/releases" }).catch(() => {});
    else window.open("https://github.com/vernette/warpscout/releases", "_blank", "noopener");
  });

  function showDemoBanner() {
    const main = document.querySelector(".main");
    const topbar = main?.querySelector(".topbar");
    if (!main || !topbar || document.querySelector(".demo-banner")) return;
    const b = document.createElement("div");
    b.className = "demo-banner";
    b.innerHTML = `<span class="demo-dot"></span><div><strong>Демо в браузере</strong><span>Реальное сканирование — в Windows-приложении: браузер не может открывать UDP/QUIC и запускать локальный движок warpscout. Здесь интерфейс работает на примерах данных.</span></div><a class="btn small primary" href="https://github.com/moseszz007/warpscout/releases/latest" target="_blank" rel="noreferrer">Скачать для Windows</a>`;
    topbar.insertAdjacentElement("afterend", b);
  }

  /* ---------- backend events ---------- */
  function wireEvents() {
    if (!hasTauri || !listen) return;
    listen("scan-event", (ev) => {
      const e = ev.payload;
      if (!e || !e.event) return;
      if (e.event === "progress") {
        setPhase(e.phase);
        updateProgress(e.done, e.total);
      } else if (e.event === "endpoint") {
        const ep = e.endpoint;
        const skip = new Set((buildOpts().excludeNodes || "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean));
        if (ep && ep.node && !ep.torn && !skip.has(ep.node.toUpperCase())) {
          state.scan.live.set(ep.endpoint, ep);
          updateFound();
          renderResults();
        }
      } else if (e.event === "done") {
        finishScan(e.result);
      } else if (e.event === "error") {
        toast("Ошибка сканирования", e.error || "неизвестная", "err", 6000);
        $("#progressLog").textContent = e.error || "ошибка";
      }
    });
    listen("scan-log", (ev) => {
      const line = String(ev.payload || "").trim();
      if (!line) return;
      state.scan.log = line;
      const el = $("#progressLog");
      if (el) el.textContent = line;
    });
    listen("scan-done", (ev) => {
      const p = ev.payload || {};
      if (!state.scan.result) finishScan(null, p.code);
      else setRunning(false);
      if (p.code !== 0 && p.code !== undefined) {
        toast("warpscout завершился", `Код выхода ${p.code}`, "err", 6000);
      }
    });
    listen("register-log", (ev) => {
      const log = $("#regLog");
      if (!log) return;
      log.hidden = false;
      log.textContent += String(ev.payload ?? "") + "\n";
      log.scrollTop = log.scrollHeight;
    });
    listen("register-done", (ev) => {
      const ok = ev.payload?.success;
      state.registering = false;
      $("#registerBtn").disabled = false;
      if (ok) {
        toast("Аккаунт готов", "Можно запускать сканирование", "ok");
        refreshInfo();
      } else {
        toast("Регистрация не удалась", ev.payload?.message || "смотрите лог", "err", 7000);
      }
    });
  }

  /* ---------- mock mode (browser preview) ---------- */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function mockEndpoints() {
    const nodes = [
      ["FRA", "Frankfurt", "DE", "DE", 24, 41, 0, 96.4],
      ["ARN", "Stockholm", "SE", "SE", 31, 38, 0, 88.1],
      ["HEL", "Helsinki", "FI", "FI", 36, 47, 0, 72.5],
      ["AMS", "Amsterdam", "NL", "NL", 42, 55, 0, 110.2],
      ["WAW", "Warsaw", "PL", "PL", 48, 63, 1, 64.8],
      ["LHR", "London", "GB", "GB", 55, 69, 0, 81.3],
      ["CDG", "Paris", "FR", "FR", 58, 74, 0, 77.9],
      ["IST", "Istanbul", "TR", "TR", 71, 92, 2, 52.2],
      ["DME", "Moscow", "RU", "RU", 12, 19, 0, 41.0],
    ];
    return nodes.map(([node, city, cc, seen, ping, tun, loss, sp], i) => ({
      endpoint: `188.114.9${i % 9}.${20 + i}:2408`,
      ip: `188.114.9${i % 9}.${20 + i}`,
      port: 2408,
      seen_as: seen,
      node,
      node_city: city,
      node_country: cc,
      ping_ms: ping,
      tun_ping_ms: tun,
      loss_pct: loss,
      speed_mbps: sp,
      measured: true,
      torn: false,
    }));
  }
  function mockResult() {
    const working = mockEndpoints();
    return {
      proto: "awg",
      total: 384,
      working_count: working.length,
      best: working[0].endpoint,
      picks: [working[0]],
      working,
      torn: [
        { endpoint: "162.159.192.7:500", node: "DME", node_city: "Moscow", node_country: "RU", torn: true },
        { endpoint: "162.159.192.9:1701", node: "DME", node_city: "Moscow", node_country: "RU", torn: true },
      ],
    };
  }
  async function mockScan(opts) {
    const total = 120;
    for (let i = 0; i <= total; i += 4) {
      if (state.scan.mockAbort) { state.scan.mockAbort = false; return; }
      updateProgress(i, total);
      await sleep(70);
    }
    setPhase("tunnels");
    const eps = mockEndpoints();
    for (let i = 0; i < eps.length; i++) {
      state.scan.live.set(eps[i].endpoint, eps[i]);
      updateFound();
      renderResults();
      await sleep(260);
    }
    const res = mockResult();
    res.working = eps;
    res.best = eps[0].endpoint;
    finishScan(res);
  }
  function mockConfig(ep, format) {
    if (format === "native") {
      return `[Interface]\nPrivateKey = <ключ аккаунта>\nAddress = 172.16.0.2/32\nDNS = 1.1.1.1, 1.0.0.1\nMTU = 1280\nJc = 4\nJmin = 40\nJmax = 70\nS1 = 30\nS2 = 40\nH1 = 1234567\n\n[Peer]\nPublicKey = bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=\nEndpoint = ${ep.endpoint}\nAllowedIPs = 0.0.0.0/0, ::/0\nPersistentKeepalive = 25\n`;
    }
    return `# ${format} конфиг для ${ep.endpoint}\n# Сгенерируется движком warpscout в приложении.`;
  }

  /* ---------- boot ---------- */
  bindSettings();
  syncControls();
  wireEvents();
  refreshInfo();
  if (!hasTauri) {
    // Browser preview: show a populated table so the design can be reviewed.
    showDemoBanner();
    state.scan.result = mockResult();
    state.scan.live = new Map(mockEndpoints().map((e) => [e.endpoint, e]));
    renderResults();
    renderBest();
    renderTorn();
    $("#csvBtn").disabled = false;
    $("#resultCount").textContent = String(state.scan.result.working.length);
    state.info = { gui: "0.1.0", warpscout: "0.19.0", account: true, account_path: "%LOCALAPPDATA%\\WarpScout\\warpscout-account.json", dir: "%LOCALAPPDATA%\\WarpScout" };
    renderInfo();
  }
})();
