export const overlayStyle = `
  :host { color-scheme: dark }
  *, *::before, *::after { box-sizing: border-box }
  [hidden] { display: none !important }
  #hud, #panel {
    color: #f0f2f2;
    font: 13px/1.5 "Segoe UI", "Microsoft YaHei UI", sans-serif;
    -webkit-font-smoothing: antialiased;
    letter-spacing: normal;
    text-align: start;
  }
  #hud {
    position: fixed; top: 0; left: 0;
    display: flex; align-items: baseline; gap: 6px;
    max-width: 100%; overflow: hidden; padding: 0 3px;
    background: transparent;
    font: 11px/15px Consolas, "Microsoft YaHei UI", monospace;
    text-shadow: 0 1px 2px #000a, 0 0 1px #0008;
    font-variant-numeric: tabular-nums; white-space: nowrap; pointer-events: none;
  }
  #hud span { flex: none }
  #hud span:first-child { color: #ffdf72 }
  #hud .warn { color: #ffd36e }
  #hud .bad { color: #ff9686 }
  #panel {
    position: fixed; left: auto; bottom: auto; right: 14px; top: 46px; margin: 0;
    width: min(350px, calc(100vw - 28px)); max-height: calc(100dvh - 60px);
    overflow: auto; overscroll-behavior: contain; scrollbar-width: thin;
    pointer-events: auto; user-select: none; accent-color: #f3d65f;
    border: 1px solid #485052; border-radius: 12px; background: #171c1e;
    box-shadow: 0 10px 36px #0007; padding: 0 16px 15px;
  }
  #panel:focus { outline: none }
  #panel::backdrop { background: transparent }
  header, .row { display: flex; align-items: center; justify-content: space-between; gap: 10px }
  header { position: sticky; top: 0; z-index: 1; padding: 14px 0 10px; background: #171c1e }
  h2 { margin: 0; font-size: 16px; font-weight: 650 }
  details { border-top: 1px solid #343d3e }
  summary { padding: 10px 2px; cursor: pointer; font-weight: 600 }
  summary::marker { color: #9ba7a9 }
  summary:hover, details[open] > summary { color: #f3d65f }
  summary:focus-visible { outline: 2px solid #f3d65f; outline-offset: -2px }
  .section-body { padding: 0 2px 12px }
  .diagnostics { display: flex; flex-wrap: wrap; gap: 6px }
  .row { min-height: 29px }
  .slider { display: grid; grid-template-columns: 56px 1fr 40px; align-items: center; gap: 10px; min-height: 30px }
  .slider output { text-align: right; color: #d6dede; font: 12px/1.5 Consolas, monospace }
  button, input, select { font: inherit; color: inherit; margin: 0 }
  button, select, input[type=url] {
    border: 1px solid #4d5859; background: #262d2f; border-radius: 5px;
    padding: 4px 8px;
  }
  select, button, input[type=checkbox], input[type=range] { cursor: pointer }
  button:hover, select:hover { background: #354041 }
  button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid #f3d65f; outline-offset: 2px }
  #close { padding: 0 8px; font-size: 18px }
  #reset { font-size: 12px }
  #codec { display: flex; gap: 3px; flex-wrap: wrap; justify-content: end }
  #codec button { font-size: 12px; padding: 3px 5px }
  #codec button[aria-pressed=true], #resolution-presets button[aria-pressed=true] { color: #15191a; background: #f3d65f }
  #codec button:disabled { opacity: .55; cursor: default }
  #codec-status, #filter-status, #resolution-status, #keep-alive-hint { margin: 5px 0; color: #c4cdd0; font-size: 12px }
  #resolution-presets, .dimensions { display: flex; align-items: center; gap: 5px; margin: 5px 0 }
  .dimensions input { min-width: 0; flex: 1; background: #262d2f; border: 1px solid #4d5859; border-radius: 5px; padding: 4px 6px }
  #filter-status:empty { display: none }
  input[type=checkbox] { width: 16px; height: 16px }
  input[type=range] { width: 100%; min-width: 0; height: 18px }
  .endpoint { display: flex; gap: 6px }
  .endpoint input { min-width: 0; flex: 1; user-select: text }
  .endpoint button { flex: none }
  #notice { margin: 0; font-size: 12px; color: #f2d986; overflow-wrap: anywhere }
  #notice:empty { display: none }
`;
