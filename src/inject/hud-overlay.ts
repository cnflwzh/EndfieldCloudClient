import { resolutionSize, type ClientConfig, type HostActions } from "../shared";
import type { createResolution } from "./resolution";
import { createMedia } from "./media";
import { createTelemetry } from "./telemetry";
import { sharpening } from "../preferences";
import { mountSettings } from "./settings";
import type { Background, Command } from "../shared";
import type { createRtc } from "./webrtc-hook";
import { overlayStyle } from "./overlay-style";
import { createVideoFilter, qualityDefaults, type QualityKey } from "./video-filter";

type ConfigPatch = Partial<ClientConfig>;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function label(text: string, id: string) {
  const node = el("label", text);
  node.htmlFor = id;
  return node;
}

function button(id: string, text: string, handle: () => void) {
  const node = el("button", text);
  node.type = "button";
  node.id = id;
  node.addEventListener("click", event => { if (event.isTrusted) handle(); });
  return node;
}

/**
 * Mount the closed, click-through client overlay in the game document. The caller supplies
 * the initial config, its RTC watcher and narrow host actions. Returned toggles handle host
 * shortcuts and update() accepts committed settings from the main process.
 */
export function createOverlay(config: ClientConfig, rtc: ReturnType<typeof createRtc>, actions: HostActions,
  panelVisibility: (open: boolean) => void, resolution: ReturnType<typeof createResolution>) {
  const host = el("div");
  host.id = "endfield-client-overlay";
  host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;margin:0!important;" +
    "padding:0!important;border:0!important;width:auto!important;height:auto!important;max-width:none!important;" +
    "max-height:none!important;background:transparent!important;pointer-events:none!important;z-index:2147483647!important";
  host.style.setProperty("display", "none", "important");
  const shadow = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(overlayStyle);
  shadow.adoptedStyleSheets = [sheet];
  const hud = el("div");
  hud.id = "hud";
  hud.hidden = true;
  const panel = el("dialog");
  panel.id = "panel";
  panel.hidden = true;
  panel.tabIndex = -1;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-labelledby", "settings-title");
  const toast = el("div");
  toast.id = "toast";
  toast.hidden = true;
  toast.setAttribute("role","status");
  let timeout: number | undefined;
  function notify(text: string) {
    if (!text) return;
    toast.textContent = text;
    toast.hidden = false;
    visibility();
    clearTimeout(timeout);
    timeout = window.setTimeout(() => {toast.hidden = true; visibility();}, 4000);
  }
  const mouse = el("div");
  mouse.hidden = true;
  mouse.style.cssText = "position:fixed;bottom:12%;left:50%;transform:translateX(-50%);padding:6px 10px;white-space:pre;background:#09121dde;color:white;font:12px/1.45 monospace";
  shadow.append(hud, panel, toast, mouse);
  let inputTimer: number | undefined;
  function showInput(enabled:boolean) {
    if (enabled === (inputTimer !== undefined)) return;
    if (enabled) {
      inputTimer = window.setInterval(async () => {
        if (!panel.hidden || document.hidden) return;
        const report = await actions.control("input").catch(() => "");
        if (inputTimer === undefined || !panel.hidden) return;
        mouse.textContent = report.split("\n").slice(0,3).join("\n");
        mouse.hidden = !report;
        visibility();
      }, 1000);
    } else {
      window.clearInterval(inputTimer);
      inputTimer = undefined;
      mouse.hidden = true;
      visibility();
    }
  }
  let previousFocus: HTMLElement | null = null;
  let resumeCursor: (() => void) | null = null;
  // The transparent overlay receives the entire click, including the down/up
  // pair. Only resume on click so the game never sees a partial attack.
  const cursorEvents = ["pointerdown","pointerup","mousedown","mouseup","click","dblclick","auxclick",
    "contextmenu","wheel","pointermove","pointerrawupdate","mousemove"];
  function freeCursor(resume: (() => void) | null) {
    if (resume === resumeCursor) return;
    resumeCursor = resume;
    for (const type of cursorEvents) {
      if (resume) window.addEventListener(type, intercept, {capture:true, passive:false});
      else window.removeEventListener(type, intercept, true);
    }
    host.style.setProperty("pointer-events", resume ? "auto" : "none", "important");
    host.style.setProperty("cursor", resume ? "default" : "auto", "important");
    visibility(!!resume);
  }
  function intercept(event: Event) {
    if (!resumeCursor || !panel.hidden || event.target !== host) return;
    event.stopImmediatePropagation();
    if (event.cancelable) event.preventDefault();
    if (event.type === "click" && event.isTrusted && event instanceof MouseEvent && event.button === 0)
      resumeCursor();
  }
  function visibility(raise = false) {
    const visible = !!resumeCursor || !mouse.hidden || !hud.hidden || !panel.hidden || !toast.hidden;
    host.style.setProperty("display", visible ? "block" : "none", "important");
    // Game popovers and native fullscreen can both outrank the largest CSS z-index.
    if (host.isConnected && visible) {
      host.popover = "manual";
      if (raise && host.matches(":popover-open")) host.hidePopover();
      if (!host.matches(":popover-open")) host.showPopover();
    } else if (host.hasAttribute("popover")) {
      if (host.matches(":popover-open")) host.hidePopover();
      host.removeAttribute("popover");
    }
  }
  document.addEventListener("fullscreenchange", () => visibility(true));
  let mountedRoot: HTMLElement | null = null;
  const rootChildren = new MutationObserver(mount);
  function mount() {
    const root = document.documentElement;
    if (!root) return;
    if (root !== mountedRoot) {
      mountedRoot = root;
      rootChildren.disconnect();
      rootChildren.observe(root, { childList: true });
    }
    if (host.parentNode !== root) {
      root.append(host);
      visibility();
    }
  }
  new MutationObserver(mount).observe(document, { childList: true });
  mount();

  function setHud(visible: boolean) {
    if (hud.hidden === !visible) return;
    hud.hidden = !visible;

    visibility();

  }

  const title = el("h2", "客户端设置");
  title.id = "settings-title";
  const close = button("close", "×", togglePanel);
  close.setAttribute("aria-label", "关闭设置 (F12)");
  const header = el("header");
  header.append(title, close);
  panel.append(header);
  const notice = el("p");
  notice.id = "notice";
  notice.setAttribute("role", "status");

  // Keep cheap slider feedback local while serializing and coalescing disk writes.
  // A late save response must never move a slider back under the user's pointer.
  const filterStatus = el("p");
  filterStatus.id = "filter-status";
  const applyQuality = createVideoFilter(text => { filterStatus.textContent = text; });
  const media = createMedia(config,actions,notify);
  const telemetry = createTelemetry(config,rtc,hud,notify,live=>actions.stream(live),()=>applyQuality.metrics(),actions);
  let state:Background = 'active';
  function background(next:Background) {
    state = next;
    const eco = saved.energy === 'eco' ? state !== 'active' : saved.energy === 'balanced' && state === 'minimized';
    media.background(next);
    telemetry.background(eco);
    applyQuality.background(eco);
  }
  let saved = config;
  let inflight: ConfigPatch = {};
  let pending: ConfigPatch = {};
  let saving: Promise<boolean> | null = null;
  function effective(): ClientConfig { return { ...saved, ...inflight, ...pending }; }
  function sync() {
    const next = effective();
    for (const [key, input, output] of sliders) {
      input.value = String(next[key]);
      const auto = key === "sharpen" && !next.sharpen && sharpening(next.upscale, 0);
      output.value = auto ? "自动" + auto : next[key] + "%";
    }
    for (const [value, control] of codecButtons) control.setAttribute("aria-pressed", String(value === next.codec));
    if (displayedResolution !== next.resolution) {
      displayedResolution = next.resolution;
      const size = resolutionSize(next.resolution);
      widthInput.value = size ? String(size.width) : "";
      heightInput.value = size ? String(size.height) : "";
      for (const [value, control] of sizeButtons) control.setAttribute("aria-pressed", String(value === next.resolution));
    }
    settings.sync(next);
    showInput(next.inputDiagnostics && panel.hidden);
    hudSetting.checked = next.showHud;
    addressBar.checked = next.showAddressBar;
    keepAlive.checked = next.keepAlive;
    keepAliveHint.hidden = !next.keepAlive;
    setHud(next.showHud);
    takeover.checked = next.fullscreenTakeover;
    if (shadow.activeElement !== target) target.value = next.targetUrl;
    applyQuality(next);
  }
  async function drain() {
    let ok = true;
    while (Object.keys(pending).length) {
      inflight = pending;
      pending = {};
      try {
        saved = await actions.save(inflight);
      } catch (error) {
        ok = false;
        notice.textContent = "保存失败 · " + (error instanceof Error ? error.message : String(error));
      }
      inflight = {};
      sync();
    }
    return ok;
  }
  let saveTimer: number | undefined;
  function flush() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!saving && Object.keys(pending).length) saving = drain().finally(() => { saving = null; });
    return saving ?? Promise.resolve(true);
  }
  function persist(patch: ConfigPatch) {
    Object.assign(pending, patch);
    sync();
    return flush();
  }
  const game = el("div");
  const picture = el("div");
  const sliders: Array<[QualityKey, HTMLInputElement, HTMLOutputElement]> = [];
  const qualityNames: Array<[QualityKey, string]> = [
    ["sharpen", "锐化"], ["contrast", "对比度"], ["saturation", "饱和度"], ["brightness", "亮度"],
  ];
  for (const [key, name] of qualityNames) {
    const row = el("div");
    row.className = "slider";
    const input = el("input");
    input.type = "range";
    input.id = key;
    input.min = key === "sharpen" ? "0" : "50";
    input.max = key === "sharpen" ? "100" : "150";
    const output = el("output");
    output.htmlFor.add(key);
    input.addEventListener("input", event => {
      if (!event.isTrusted) return;
      pending[key] = input.valueAsNumber;
      sync();
      clearTimeout(saveTimer);
      saveTimer = window.setTimeout(flush, 200);
    });
    input.addEventListener("change", () => { void flush(); });
    sliders.push([key, input, output]);
    row.append(label(name, key), input, output);
    picture.append(row);
  }
  picture.append(filterStatus, button("reset", "恢复默认画质", () => { void persist({ ...qualityDefaults,gamma:100,temperature:0,shadows:0,highlights:0,upscale:"native",fit:"original" }); }));

  const stream = el("div");
  function row(parent: HTMLElement, text: string, control: HTMLElement) {
    const wrap = el("div");
    wrap.className = "row";
    wrap.append(label(text, control.id), control);
    parent.append(wrap);
  }
  const codec = el("div");
  codec.id = "codec";
  codec.setAttribute("role", "group");
  codec.setAttribute("aria-label", "优先编码");
  const codecButtons = new Map<ClientConfig["codec"], HTMLButtonElement>();
  const choices: Array<[ClientConfig["codec"], string]> = [
    ["auto", "Auto"], ["AV1", "AV1"], ["H265", "H.265"], ["H264", "H.264"], ["VP9", "VP9"],
  ];
  for (const [value, text] of choices) {
    const option = button("codec-" + value, text, () => {
      if (effective().codec === value) return;
      notice.textContent = "编码偏好将在下次协商时生效，可立即重连。";
      void persist({ codec: value });
    });
    codecButtons.set(value, option);
    codec.append(option);
  }
  row(stream, "优先编码", codec);
  const codecStatus = el("p");
  codecStatus.id = "codec-status";
  function showCodecs() {
    const { local, offered } = rtc.codecStatus();
    for (const [value, control] of codecButtons) {
      control.disabled = value !== "auto" && local.length > 0 && !local.includes(value);
      control.title = control.disabled ? "本机未报告此编码的接收能力" : "";
    }
    codecStatus.textContent = offered.length ? "本次远端提供：" + offered.join("、") : "等待远端视频协商。";
    if (offered.length === 1) codecStatus.textContent += "。本局只能接收此编码。";
  }
  stream.append(codecStatus, button("apply-codec", "按此偏好重新连接", () => {
    void (async () => {
      if (!await flush()) return;
      await actions.reload(true);
    })().catch(() => { notice.textContent = "重连失败，可按 Ctrl+F5 重试。"; });
  }));
  function checkbox(parent: HTMLElement, key: "lowLatency" | "fullscreenTakeover" | "showHud" | "showAddressBar" | "keepAlive", name: string) {
    const input = el("input");
    input.type = "checkbox";
    input.id = key;
    input.addEventListener("change", event => {
      if (event.isTrusted) void persist({ [key]: input.checked });
    });
    row(parent, name, input);
    return input;
  }

  const hudSetting = checkbox(game, "showHud", "显示性能 HUD");
  const layout = el("div");
  const addressBar = checkbox(layout, "showAddressBar", "显示当前地址栏");
  const takeover = checkbox(layout, "fullscreenTakeover", "窗口接管全屏");
  const keepAlive = checkbox(game, "keepAlive", "防断线");
  const keepAliveHint = el("p", "防断线会定时发送空格，可能触发游戏动作。");
  keepAliveHint.id = "keep-alive-hint";
  keepAlive.setAttribute("aria-describedby", keepAliveHint.id);
  const idleOptions = el("div");
  game.append(keepAliveHint);
  const dimensions = el("div");
  const presets = el("div");
  presets.id = "resolution-presets";
  const sizeButtons = new Map<string, HTMLButtonElement>();
  let displayedResolution = "";
  for (const [value, name] of [["auto", "自动"], ["1280x720", "720p"], ["1920x1080", "1080p"],
      ["2560x1440", "1440p"], ["3840x2160", "4K"]] as const) {
    const control = button("size-" + value, name, () => {
      displayedResolution = "";
      void persist({ resolution: value });
    });
    sizeButtons.set(value, control);
    presets.append(control);
  }
  function pixels(name: string) {
    const input = el("input");
    input.type = "number";
    input.placeholder = name;
    input.setAttribute("aria-label", name + "（像素）");
    input.min = "1"; input.max = "8192"; input.step = "1"; input.required = true;
    return input;
  }
  const widthInput = pixels("宽度"), heightInput = pixels("高度");
  const custom = el("div");
  custom.className = "dimensions";
  custom.append(widthInput, el("span", "×"), heightInput, button("apply-size", "应用", () => {
    if (!widthInput.reportValidity() || !heightInput.reportValidity()) return;
    const value = widthInput.valueAsNumber + "x" + heightInput.valueAsNumber;
    if (resolutionSize(value)) void persist({ resolution: value });
  }));
  const sizeStatus = el("p");
  sizeStatus.id = "resolution-status";
  sizeStatus.setAttribute("role", "status");
  dimensions.append(presets, custom, sizeStatus);
  const endpoint = el("div");
  const target = el("input");
  target.id = "targetUrl";
  target.type = "url";
  target.required = true;
  target.maxLength = 4096;
  target.spellcheck = false;
  target.setAttribute("aria-label", "目标 URL");
  target.addEventListener("input", () => target.setCustomValidity(""));
  function commitUrl() {
    const url = target.value.trim();
    target.setCustomValidity("");
    if (url && target.validity.valid) {
      const parsed = URL.parse(url);
      if (parsed?.protocol !== "https:" || parsed.username || parsed.password)
        target.setCustomValidity("请输入不含账号或密码的 HTTPS 游戏地址。");
      else if (parsed.href.length > target.maxLength) target.setCustomValidity("规范化后的游戏地址过长。");
    }
    if (!target.reportValidity()) return Promise.resolve(false);
    if (effective().targetUrl !== url) return persist({ targetUrl: url });
    return flush();
  }
  target.addEventListener("change", event => { if (event.isTrusted) void commitUrl(); });
  async function reload() {
    try {
      if (await commitUrl()) await actions.reload();
    } catch (error) {
      notice.textContent = "重载失败 · " + (error instanceof Error ? error.message : String(error));
    }
  }
  const address = el("div");
  address.className = "endpoint";
  address.append(target, button("reload", "重载", () => { void reload(); }));
  endpoint.append(address);
  const diagnostics = el("div");
  const tools = [["devtools", "开发者工具"], ["gpu", "GPU 诊断"], ["webrtc-internals", "WebRTC 诊断"]] as const;
  for (const [tool, name] of tools) {
    diagnostics.append(button("open-" + tool, name, () => {
      void actions.diagnostic(tool).catch(() => { notice.textContent = "无法打开" + name; });
    }));
  }
  function command(cmd:Command) {
    if (cmd === 'panel' && !panel.hidden) togglePanel();
    if (cmd === "compare" || cmd === "original-end") applyQuality.compare(cmd === "compare");
    if (cmd === "shot" || cmd === "record" || cmd === "replay") {
      if (cmd === "shot" && !panel.hidden) togglePanel();
      void media.command(cmd);
    }
  }
  const settings = mountSettings({panel,game,picture,stream,dimensions,endpoint,diagnostics,layout,idleOptions,actions,telemetry,media,
    command,notify,effective,persist,flush,
    preview(patch) {
      Object.assign(pending,patch);
      sync();
      clearTimeout(saveTimer);
      saveTimer=window.setTimeout(flush,200);
    }
  });
  panel.append(notice);
  function togglePanel() {
    panel.hidden = !panel.hidden;
    showInput(effective().inputDiagnostics && panel.hidden);
    if (!panel.hidden) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      panelVisibility(true);
      telemetry.panel(true);
      settings.open(true);
      showCodecs();
      rtc.onNegotiation(showCodecs);
      resolution.watch(text => { sizeStatus.textContent = text; });
      visibility(true);
      // Only a new modal can receive input above a page's existing modal dialog.
      // In ordinary gameplay the surrounding overlay stays click-through.
      if (document.querySelector("dialog:modal")) panel.showModal();
      else panel.show();
      panel.focus({ preventScroll: true });
    } else {
      void flush();
      panel.close();
      rtc.onNegotiation(null);
      resolution.watch(null);
      panelVisibility(false);
      telemetry.panel(false);
      settings.open(false);
      visibility();
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    }
  }
  // Keep the panel toggle and pointer-lock guard in sync when Chromium handles Escape.
  panel.addEventListener("cancel", event => event.preventDefault());
  for (const name of ["keydown", "keyup", "keypress", "pointerdown", "pointerup", "click", "input", "change", "wheel"]) {
    panel.addEventListener(name, event => {
      if (!(event instanceof KeyboardEvent && event.key === "Escape")) event.stopPropagation();
    });
  }
  sync();
  return { togglePanel, command, background, notify, freeCursor, panelOpen: () => !panel.hidden,
    update(next: ClientConfig) {
      const energyChanged = saved.energy !== next.energy;
      saved = next;
      sync();
      media.update(next);
      telemetry.update(next);
      if (energyChanged) background(state);
    }
  };
}
