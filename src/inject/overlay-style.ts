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
    position:fixed; display:flex; align-items:baseline; flex-wrap:wrap; overflow:hidden;
    padding:4px 9px; gap:2px 0; color:#edf4f7; background:rgba(12,17,22,.86);
    border:1px solid #ffffff21; border-radius:7px; box-shadow:0 2px 9px #0003;
    font:11px/1.55 Consolas,"Microsoft YaHei UI",monospace; font-variant-numeric:tabular-nums;
    white-space:nowrap; pointer-events:none
  }
  #hud span {max-width:100%;overflow:hidden;text-overflow:ellipsis}
  #hud span:first-child {color:#ffe079;font-weight:600}
  #hud:not([data-mode=pro]) span+span {padding-left:9px;margin-left:9px;border-left:1px solid #ffffff30}
  #hud[data-mode=compact] {padding:3px 8px}
  #hud[data-mode=pro] {
    width:max-content;min-width:min(332px,90vw);flex-direction:column;align-items:stretch;
    flex-wrap:nowrap;white-space:normal;padding:10px 12px;gap:3px
  }
  #hud[data-mode=pro] span:first-child {border-bottom:1px solid #ffffff26;padding-bottom:5px;margin-bottom:2px}
  #hud canvas {margin-top:5px}
  #hud span.warn {color:#ffce72}
  #hud span.bad {color:#ff9987}
  #panel {position:fixed;overscroll-behavior:contain;pointer-events:auto;user-select:none;accent-color:#ffdb61}
  #panel:focus { outline: none }
  #panel::backdrop { background: transparent }
  header, .row { display: flex; align-items: center; justify-content: space-between; gap: 10px }
  header { position: sticky; top: 0; z-index: 1; padding: 14px 0 10px; background: #171c1e }
  h2 { margin: 0; font-size: 16px; font-weight: 650 }
  summary { cursor: pointer; font-weight: 600 }
  summary:hover, details[open] > summary { color: #f3d65f }
  summary:focus-visible { outline: 2px solid #f3d65f; outline-offset: -2px }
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
  input[type=checkbox] {
    appearance:none; flex:none; width:34px; height:19px; padding:2px; border:1px solid #59636e;
    border-radius:15px; background:#323b44; transition:background-color .14s
  }
  input[type=checkbox]::before {
    content:"";display:block;width:13px;height:13px;border-radius:50%;background:#cdd5de;transition:transform .14s
  }
  input[type=checkbox]:checked {background:#ffda61;border-color:#ffda61}
  input[type=checkbox]:checked::before {transform:translateX(15px);background:#21252a}
  @media(forced-colors:active) {input[type=checkbox] {appearance:auto} input[type=checkbox]::before {display:none}}
  @media(prefers-reduced-motion:reduce) {input[type=checkbox],input[type=checkbox]::before {transition:none}}
  .segments {display:flex;gap:2px;background:#0e1318;padding:3px;border:1px solid #323941;border-radius:8px;max-width:100%;flex-wrap:wrap}
  .segments button {flex:1 0 auto;font-size:12px;border:none;background:none;color:#b7c2cb;padding:4px 10px}
  .segments button:hover {background:#28323b;color:white}
  .segments button[aria-pressed=true] {color:#ffe17a;background:#39362b;box-shadow:inset 0 0 0 1px #ffdc643b}
  input:disabled {opacity:.5;cursor:default}
  input[type=range] { width: 100%; min-width: 0; height: 18px }
  .endpoint { display: flex; gap: 6px }
  .endpoint input { min-width: 0; flex: 1; user-select: text }
  .endpoint button { flex: none }
  #notice { margin: 0; font-size: 12px; color: #f2d986; overflow-wrap: anywhere }
  #notice:empty { display: none }
  #panel {
    inset: 0; margin:auto; width:min(724px,calc(100vw - 32px)); height:min(610px,calc(100dvh - 44px));
    max-height:calc(100dvh - 44px); overflow:hidden; padding:0; border:1px solid #41484c;
    background:#151a1e; box-shadow:0 20px 72px #0009; border-radius:12px;
    display:grid; grid-template-columns:158px minmax(0,1fr);grid-template-rows:56px minmax(0,1fr) auto;
  }
  #panel header {grid-column:1/-1; padding:0 16px 0 22px; border-bottom:1px solid #30373d}
  h2 {display:flex;align-items:center;gap:10px}
  h2::before {content:"";width:6px;height:17px;transform:skew(-12deg);background:#f6d956}
  #close {border:none;background:transparent;width:32px;height:32px;font-size:23px;color:#c2cbd0}
  #close:hover {background:#9d403d;color:white}
  nav,.settings-body {overflow:auto;scrollbar-width:thin;scrollbar-color:#525b64 transparent;overscroll-behavior:contain}
  nav {padding:10px 8px 14px;background:#11161a;border-right:1px solid #30373d}
  nav button {display:flex;align-items:center;gap:9px;width:100%;text-align:left;padding:12px 10px;background:none;color:#b4bfc8;border:0;margin-bottom:2px}
  nav svg {width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linejoin:round;stroke-linecap:round}
  nav button:hover {background:#202830;color:#f0f4f7}
  nav button[aria-pressed=true] {background:#353329;color:#ffe476;font-weight:650;box-shadow:inset 3px 0 #f6d956}
  .settings-body {padding:18px 24px 24px}
  .settings-body h3 {margin:0 0 10px;font-size:17px}
  section>.options {margin-bottom:14px}
  .options>button {margin:5px 6px 4px 0;padding:6px 11px}
  details>.options {padding:0 12px 12px}
  details {background:#1b2229;border:1px solid #303841;border-radius:8px;margin:7px 0}
  details[open] {border-color:#4b5359}
  summary:hover {background:#ffffff05;border-radius:8px}
  summary {display:flex;align-items:center;justify-content:space-between;padding:10px 12px;list-style:none}
  summary::after {content:"";width:6px;height:6px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg);margin-right:3px}
  details[open]>summary::after {transform:rotate(225deg)}
  #resolution-presets {flex-wrap:wrap}
  .row,.slider {min-height:40px;gap:10px}
  .slider {grid-template-columns:90px 1fr 57px}
  .row select,.row input[type=number],.row input[type=text],textarea {font:inherit;min-width:0;max-width:60%;padding:5px 8px;color:#e6edf2;background:#22292f;border:1px solid #3c464f;border-radius:5px}
  .row input[type=number],.row input[type=text] {width:110px}
  textarea {width:100%;max-width:100%;resize:vertical;user-select:text}
  .hint {white-space:pre-line;color:#abb8c0;font-size:12px;line-height:1.65;margin:8px 0}
  .hint:empty {display:none}
  #notice {grid-column:1/-1;padding:8px 18px;background:#24261f}
  #toast {position:fixed;bottom:22px;left:50%;transform:translateX(-50%);background:#14191df5;
    color:#fff4cc;font:13px/1.5 "Segoe UI","Microsoft YaHei UI",sans-serif;padding:9px 18px;
    border:1px solid #766a3e;border-radius:7px;max-width:80vw;pointer-events:none;z-index:2147483647}
  @media(max-width:620px){
    #panel {grid-template-columns:minmax(0,1fr);grid-template-rows:44px 44px minmax(0,1fr) auto; width:calc(100vw - 12px);height:calc(100dvh - 12px);max-height:none}
    nav {display:flex;padding:2px 5px;overflow-x:auto}
    nav button {flex:none;width:auto;padding:6px 8px}
    nav svg {display:none}
    .segments button {padding:4px 7px}
    .settings-body {padding:12px}
    .row {flex-wrap:wrap}
    .slider {grid-template-columns:75px 1fr 48px}
  }
`;
