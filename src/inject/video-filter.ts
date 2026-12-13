import type { ClientConfig } from "../shared";

export const qualityDefaults = { sharpen: 0, contrast: 100, saturation: 100, brightness: 100 };
export type QualityKey = keyof typeof qualityDefaults;
const svgNS = "http://www.w3.org/2000/svg";

type Surface = HTMLVideoElement | HTMLCanvasElement;
// The official player reuses this id for its WebRTC video and its Canvas renderer.
const playerId = "WelinkGameVideo";
const selector = "video,canvas#" + playerId;
function isSurface(node: Node): node is Surface {
  return node instanceof HTMLVideoElement || (node instanceof HTMLCanvasElement && node.id === playerId);
}

/** Enhance the active player surface. Report its kind to the panel and restore site CSS on release. */
export function createVideoFilter(status: (text: string) => void) {
  let config = qualityDefaults;
  let observing = false;
  let frame = 0;
  let selected: Surface | null = null;
  let previous = "";
  let priority = "";
  let originalEffect = "";
  let applied = "";
  let requested = "";
  let svg: SVGSVGElement | undefined;
  let matrix: SVGFEConvolveMatrixElement | undefined;
  let lastSharpen = -1;
  let filterId = "endfield-cas-sharpen";
  const surfaces = new Set<Surface>();
  const mediaEvents = ["playing", "pause", "ended", "emptied", "loadeddata", "resize", "fullscreenchange"];
  const resize = new ResizeObserver(schedule);

  function schedule() {
    if (observing && !frame) frame = requestAnimationFrame(updateVideo);
  }

  const mutations = new MutationObserver(records => {
    let refresh = false;
    for (const record of records) {
      if (record.type === "attributes") {
        if (record.attributeName === "id" && isSurface(record.target)) track(record.target);
        // Ignore unrelated class/style churn elsewhere in games with animated DOM.
        for (const surface of surfaces) {
          if (record.target.contains(surface)) { refresh = true; break; }
        }
      } else {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (isSurface(node)) track(node);
          for (const surface of node.querySelectorAll<Surface>(selector)) track(surface);
        }
        if (record.removedNodes.length) {
          for (const surface of surfaces) {
            if (!surface.isConnected) {
              surfaces.delete(surface);
              resize.unobserve(surface);
              refresh = true;
            }
          }
          if (svg && !svg.isConnected) refresh = true;
        }
      }
    }
    if (refresh) schedule();
  });

  function track(surface: Surface) {
    if (surfaces.has(surface)) return;
    surfaces.add(surface);
    resize.observe(surface);
    schedule();
  }

  function release() {
    if (selected && selected.style.filter === applied) {
      if (previous) selected.style.setProperty("filter", previous, priority);
      else selected.style.removeProperty("filter");
    }
    selected = null;
    applied = "";
    requested = "";
  }

  function sharpenFilter() {
    if (!svg) {
      if (document.getElementById(filterId)) filterId += "-" + crypto.randomUUID();
      svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("width", "0");
      svg.setAttribute("height", "0");
      svg.style.cssText = "position:fixed;width:0;height:0;overflow:hidden;pointer-events:none";
      // SVG resources referenced by a light-DOM video must be in its tree scope.
      const filter = document.createElementNS(svgNS, "filter");
      filter.id = filterId;
      // The 3x3 kernel duplicates edge pixels and never paints outside the source.
      filter.setAttribute("x", "0%");
      filter.setAttribute("y", "0%");
      filter.setAttribute("width", "100%");
      filter.setAttribute("height", "100%");
      filter.setAttribute("color-interpolation-filters", "sRGB");
      matrix = document.createElementNS(svgNS, "feConvolveMatrix");
      matrix.setAttribute("order", "3");
      matrix.setAttribute("divisor", "1");
      matrix.setAttribute("edgeMode", "duplicate");
      matrix.setAttribute("preserveAlpha", "true");
      filter.append(matrix);
      svg.append(filter);
    }
    if (!svg.isConnected) document.documentElement.append(svg);
    if (lastSharpen !== config.sharpen) {
      lastSharpen = config.sharpen;
      const a = lastSharpen / 100;
      matrix!.setAttribute("kernelMatrix", [0, -a, 0, -a, 1 + 4 * a, -a, 0, -a, 0].join(" "));
    }
    // Resolve against the document URL even on pages using a <base href> for their assets.
    const url = new URL(location.href);
    url.hash = filterId;
    return 'url("' + url.href.replace(/"/g, "%22") + '")';
  }

  function updateVideo() {
    frame = 0;
    let best: Surface | null = null;
    let largest = 0;
    for (const surface of surfaces) {
      const official = surface.id === playerId;
      if (!official && (!(surface instanceof HTMLVideoElement) || surface.paused ||
          surface.ended || surface.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)) continue;
      const rect = surface.getBoundingClientRect();
      const width = Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left));
      const height = Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
      if (!width || !height || !surface.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      if (official) { best = surface; break; }
      if (width * height > largest) { best = surface; largest = width * height; }
    }
    if (best !== selected) release();
    if (!best) { status("等待可见的游戏画面"); return; }
    if (best !== selected || best.style.filter !== applied) {
      selected = best;
      previous = best.style.filter;
      priority = best.style.getPropertyPriority("filter");
      const base = getComputedStyle(best).filter;
      originalEffect = base === "none" ? "" : base;
    }
    const effects = [originalEffect];
    if (config.sharpen) effects.push(sharpenFilter());
    if (config.contrast !== 100) effects.push("contrast(" + config.contrast + "%)");
    if (config.saturation !== 100) effects.push("saturate(" + config.saturation + "%)");
    if (config.brightness !== 100) effects.push("brightness(" + config.brightness + "%)");
    const filter = effects.filter(Boolean).join(" ");
    if (requested !== filter || best.style.filter !== applied) best.style.setProperty("filter", filter, "important");
    requested = filter;
    applied = best.style.filter;
    status(best instanceof HTMLCanvasElement ? "画质已应用到游戏画布" : "画质已应用到视频");
  }

  return function applyQuality(next: ClientConfig) {
    if (config.sharpen === next.sharpen && config.contrast === next.contrast &&
        config.saturation === next.saturation && config.brightness === next.brightness) return;
    config = next;
    const enabled = config.sharpen !== 0 || config.contrast !== 100 || config.saturation !== 100 || config.brightness !== 100;
    if (enabled && !observing) {
      observing = true;
      mutations.observe(document, {
        subtree: true, childList: true, attributes: true, attributeFilter: ["id", "style", "class", "hidden"],
      });
      for (const surface of document.querySelectorAll<Surface>(selector)) track(surface);
      for (const event of mediaEvents) document.addEventListener(event, schedule, true);
      window.addEventListener("scroll", schedule, { passive: true, capture: true });
    }
    if (!enabled && observing) {
      observing = false;
      cancelAnimationFrame(frame);
      frame = 0;
      mutations.disconnect();
      resize.disconnect();
      surfaces.clear();
      for (const event of mediaEvents) document.removeEventListener(event, schedule, true);
      window.removeEventListener("scroll", schedule, true);
      release();
      status("");
    }
    if (!config.sharpen && svg?.isConnected) svg.remove();
    schedule();
  };
}
