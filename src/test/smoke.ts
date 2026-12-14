import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow } from 'electron';
import type { PageWindow } from '../main/page-window';
import { win32Input } from './win32-input';

interface InspectedNode {
  nodeId: number;
  nodeValue: string;
  nodeName: string;
  attributes?: string[];
  children?: InspectedNode[];
  shadowRoots?: InspectedNode[];
  shadowRootType?: string;
}

function byId(root: InspectedNode, id: string): InspectedNode | undefined {
  const attrs = root.attributes ?? [];
  for (let index = 0; index < attrs.length; index += 2) {
    if (attrs[index] === 'id' && attrs[index + 1] === id) return root;
  }
  for (const child of [...(root.children ?? []), ...(root.shadowRoots ?? [])]) {
    const match = byId(child, id);
    if (match) return match;
  }
}

function textOf(node: InspectedNode): string {
  return node.nodeValue + (node.children ?? []).map(textOf).join(' ');
}

async function until(label: string, ready: () => Promise<unknown> | unknown, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await ready()) return;
    await delay(100);
  }
  throw new Error('等待超时：' + label);
}

/**
 * Drive a visible, isolated --test --smoke window after its initial load.
 * Uses the same shortcuts and trusted mouse input as the desktop client.
 * Resolves after all assertions, throws on failure; the caller owns app exit.
 */
export async function runSmoke(win: PageWindow): Promise<void> {
  const wc = win.pageContents;
  const evaluate = <T>(script: string): Promise<T> => wc.executeJavaScript(script);
  const log = (message: string) => console.log('[smoke] ' + message);
  async function focus() {
    win.show();
    win.focus();
    wc.focus();
    await until('本地回环主窗口获取输入焦点', () => win.isFocused());
  }
  const key = (keyCode: string, modifiers: Electron.KeyboardInputEvent['modifiers'] = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  };
  const onPage = (label: string, expression: string, timeout?: number) =>
    until(label, () => evaluate<boolean>(expression), timeout);
  async function ready() {
    await onPage('Canvas 视频经两个 PeerConnection 传输并解码', `
      (async () => {
        if (window.mock?.error) throw Error(mock.error);
        return !!window.mock?.received && !!mock.sdp && (await mock.received())?.frames >= 4
          && document.querySelector('video').videoWidth === 640;
      })()`, 30000);
  }
  async function inspect() {
    const { root } = await wc.debugger.sendCommand('DOM.getDocument', { depth: -1, pierce: true });
    const host = byId(root as InspectedNode, 'endfield-client-overlay');
    assert(host, '缺少页内 HUD 宿主');
    const closed = host.shadowRoots?.find(node => node.shadowRootType === 'closed');
    assert(closed, 'HUD 必须使用 closed Shadow DOM');
    return closed;
  }
  async function control(id: string) {
    const node = byId(await inspect(), id);
    assert(node, '设置面板缺少 #' + id);
    return node;
  }
  async function clickNode(nodeId: number) {
    await wc.debugger.sendCommand('DOM.scrollIntoViewIfNeeded', { nodeId });
    const { model } = await wc.debugger.sendCommand('DOM.getBoxModel', { nodeId });
    const vertices: number[] = model.content;
    const x = Math.round((vertices[0] + vertices[4]) / 2);
    const y = Math.round((vertices[1] + vertices[5]) / 2);
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  }
  async function clickFixture(id: string) {
    const { root } = await wc.debugger.sendCommand('DOM.getDocument', { depth: 1 });
    const { nodeId } = await wc.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#' + id });
    assert(nodeId, 'fixture 控件不可用：' + id);
    await clickNode(nodeId);
  }
  async function reload(redirect: boolean) {
    const before = await evaluate<string>('mock.id');
    if (redirect) {
      await evaluate("location.replace(location.pathname + '?redirect=1&noCodecApi=1'); void 0");
    } else {
      wc.reload();
    }
    await until('新文档的首个页面脚本已运行', async () => {
      if (wc.isLoading()) return false;
      const id = await evaluate<string | undefined>('window.mock?.id');
      return id && id !== before;
    });
    await ready();
  }
  async function savedSharpen(): Promise<number> {
    const raw = await readFile(join(app.getPath('userData'), 'config.json'), 'utf8');
    return JSON.parse(raw).sharpen;
  }
  async function checkNegotiation(mode: string) {
    const media = await evaluate<{codec: string; frames: number; decoder?: string; efficient?: boolean}>('mock.received()');
    assert.match(media.codec, /^video\/VP9$/i, '应按照测试配置协商 VP9');
    const codecCheck = await evaluate<{rtx: boolean; first: string; low: boolean; supported: boolean}>(`
      (() => {
        const lines = mock.sdp.split(/\\r?\\n/);
        const payloads = lines.find(line => line.startsWith('m=video ')).split(/ +/).slice(3);
        const codecs = new Map(lines.flatMap(line => {
          const match = /^a=rtpmap:(\\d+) ([^/]+)/i.exec(line);
          return match ? [[match[1], match[2].toUpperCase()]] : [];
        }));
        const rtx = lines.some(line => {
          const match = /^a=fmtp:(\\d+) .*?apt=(\\d+)(?:;|$)/i.exec(line);
          return match && codecs.get(match[1]) === 'RTX' && codecs.get(match[2]) === 'VP9';
        });
        const receiver = mock.peers[1].getReceivers().find(receiver => receiver.track?.kind === 'video');
        const hints = ['playoutDelayHint','jitterBufferTarget'].filter(name => name in receiver);
        return {rtx, first: codecs.get(payloads[0]), low: hints.every(name => receiver[name] === 0),
          supported: hints.length > 0 && mock.staticOk && mock.receiver === receiver};
      })()`);
    assert.equal(codecCheck.first, 'VP9');
    assert(codecCheck.rtx, '协商 SDP 缺少与 VP9 关联的 RTX apt');
    assert(codecCheck.supported && codecCheck.low, '接收器原型、静态 API 或零缓冲配置异常');
    log(mode + ' 真实视频 ' + JSON.stringify(media) + '，首选 VP9、关联 RTX 与接收缓冲已确认');
  }
  async function lockPointer() {
    // 系统通过 Escape 解锁后 Chromium 可能短暂拒绝再次锁定。只通过页面按钮重试。
    for (let attempt = 0; attempt < 6; attempt++) {
      if (await evaluate<boolean>("document.pointerLockElement === document.querySelector('video')")) return;
      await clickFixture('lock');
      await delay(450);
    }
    assert(await evaluate<boolean>("document.pointerLockElement === document.querySelector('video')"), '真实鼠标锁定失败');
  }
  let nativeInput: ReturnType<typeof win32Input> | undefined;
  async function testCapture() {
    await lockPointer();
    const blinkLocked = await evaluate<boolean>(`Object.getOwnPropertyDescriptor(
      Document.prototype, 'pointerLockElement').get.call(document) !== null`);
    if (process.platform !== 'win32') {
      console.warn('[smoke] LIMIT 此次使用 ' + process.platform + ' / Blink Pointer Lock，未验证 Windows 宿主原始鼠标输入');
      return;
    }
    assert(!blinkLocked, 'Windows 自测页应使用宿主锁鼠；当前已回退到 Blink，无法保证首次 Esc 送达');
    nativeInput = win32Input(win);
    assert(nativeInput.confined(), '锁定期间 Win32 光标应限制在 1 个物理像素');
    const anchor = nativeInput.cursor();
    await evaluate('mock.mouse.length = 0');
    nativeInput.move(13, 7);
    await onPage('首帧 WM_INPUT 位移精确送达锁定目标',
      "mock.mouse.some(e => e.type === 'mousemove' && e.x === 13 && e.y === 7)");
    assert.deepEqual(nativeInput.cursor(), anchor, '接收真实原始位移时屏幕光标移出了锚点');
    nativeInput.click();
    nativeInput.wheel();
    await onPage('视频元素接收可信的左键按下、释放和向上滚轮',
      "mock.mouse.some(e => e.type === 'mousedown' && e.button === 0) && " +
      "mock.mouse.some(e => e.type === 'mouseup' && e.button === 0) && mock.mouse.some(e => e.type === 'wheel' && e.wheel < 0)");
    nativeInput.leftDown();
    try {
      nativeInput.move(-25, -13);
      await onPage('持续按下左键时反向转动保持精确位移和按键状态',
        "['mousemove','pointermove'].every(type => mock.mouse.some(e => e.type === type && e.buttons === 1 && e.x === -25 && e.y === -13))");
    } finally { nativeInput.leftUp(); }
    // Win32 SendInput returns before Chromium dispatches the release. Drain it
    // before the next press so it cannot be mistaken for an interrupted hold.
    await onPage('上一轮左键已松开', "mock.mouse.filter(e => e.type === 'mouseup' && e.button === 0).length === 2");
    log('Win32 鼠标移动 (13,7)、左键及滚轮真实投递到锁定目标；光标保持 ' +
      JSON.stringify(anchor) + '。页面事件 ' + JSON.stringify(await evaluate('mock.mouse')));
  }
  async function testToolbar() {
    const bar = win.webContents;
    let downloads = 0;
    const block = (event: Electron.Event) => { event.preventDefault(); downloads++; };
    bar.session.on('will-download', block);
    try {
      for (const muted of [true, false]) {
        const {x,y} = await bar.executeJavaScript(`(() => {
          const r = document.querySelector('.audio').getBoundingClientRect();
          return {x: Math.floor(r.left+r.width/2), y: Math.floor(r.top+r.height/2)};
        })()`);
        for (const type of ['mouseDown','mouseUp'] as const)
          bar.sendInputEvent({type, x, y, button:'left', clickCount:1, modifiers:['alt']});
        await until('Alt 点击顶栏静音切换', () => bar.executeJavaScript(
          "document.body.classList.contains('muted') === " + muted));
      }
      assert.equal(downloads, 0);
      log('Alt 点击顶栏静音和恢复均生效，无下载请求');
    } finally { bar.session.removeListener('will-download', block); }
  }
  async function testCursor() {
    if (!nativeInput) return;
    const mouse = nativeInput;
    for (const click of [false, true]) {
      await evaluate('mock.mouse.length = 0');
      if (!click) mouse.leftDown();
      try {
        if (!click) await onPage('长按中释放鼠标前收到左键', "mock.mouse.some(e => e.type === 'mousedown' && e.buttons === 1)");
        key('Home');
        await onPage('Home 释放游戏鼠标', '!document.pointerLockElement');
        await until('解除 Win32 光标限制', () => !mouse.confined());
      } finally { if (!click) mouse.leftUp(); }
      assert(win.isFullScreen() && await evaluate('!!document.fullscreenElement'));
      if (!click) {
        const other = new BrowserWindow({width:320,height:200,show:false});
        try {
          await other.loadURL('about:blank');
          other.show();
          other.focus();
          await until('切到另一窗口', () => other.isFocused() && !win.isFocused());
          await focus();
        } finally { other.destroy(); }
        await onPage('回到游戏窗口', 'document.hasFocus()');
      }
      assert.equal(await evaluate(`document.querySelector('video').requestPointerLock()
        .then(() => 'locked', e => e.name)`), 'NotAllowedError');
      assert(!mouse.confined());
      await evaluate('mock.mouse.length = 0');
      if (click) {
        const {x,y} = await evaluate<{x:number,y:number}>(`(() => {
          const r = document.querySelector('video').getBoundingClientRect();
          return {x: Math.floor(r.left+r.width/2), y: Math.floor(r.top+r.height/2)};
        })()`);
        for (const type of ['mouseDown','mouseUp'] as const)
          wc.sendInputEvent({type,x,y,button:'left',clickCount:1});
      } else key('Home');
      await onPage('恢复原视频目标', "document.pointerLockElement === document.querySelector('video')");
      assert(mouse.confined() && win.isFullScreen());
      mouse.move(11, 4);
      await onPage('恢复后原始位移', "mock.mouse.some(e => e.type === 'mousemove' && e.x === 11 && e.y === 4 && e.buttons === 0)");
      assert.equal(await evaluate("mock.mouse.some(e => ['mousedown','mouseup'].includes(e.type))"), false);
      log((click ? '首次点击' : '切换窗口后 Home ') + '恢复视角，未抢锁、未误攻击、全屏保持');
    }
  }
  async function testHeldButton() {
    if (!nativeInput) return;
    const mouse = nativeInput;
    await evaluate('mock.mouse.length = 0');
    mouse.leftDown();
    try {
      await onPage('收到长按起点', "mock.mouse.some(e => e.type === 'mousedown' && e.buttons === 1)");
      // No second physical down event is sent when the player reacquires capture.
      await evaluate(`(async () => {
        document.exitPointerLock();
        await document.querySelector('video').requestPointerLock();
      })()`);
      await onPage('长按期间重新锁定视频', "document.pointerLockElement === document.querySelector('video')");
      assert(mouse.confined());
      for (let i = 0; i < 24; i++) {
        if (i === 12) await delay(1000);
        const count = await evaluate<number>("mock.mouse.filter(e => e.type === 'mousemove').length");
        mouse.move(i % 2 ? 7 : -7, 3);
        await onPage('持续长按移动', `mock.mouse.filter(e => e.type === 'mousemove').length > ${count}`);
        const unexpected = await evaluate(`mock.mouse.find(e => e.type === 'mouseup' ||
          (['mousemove','pointermove'].includes(e.type) && !(e.buttons & 1)))`);
        assert(!unexpected, '实际松开前左键状态异常 ' + JSON.stringify(unexpected));
      }
    } finally { mouse.leftUp(); }
    await onPage('物理松开送达视频', "mock.mouse.some(e => e.type === 'mouseup' && e.buttons === 0)");
    mouse.move(9, 5);
    await onPage('松开后移动不携带左键', "mock.mouse.some(e => e.type === 'mousemove' && e.x === 9 && e.buttons === 0)");
    assert.deepEqual(await evaluate("mock.mouse.filter(e => ['mousedown','mouseup'].includes(e.type)).map(e => e.type)"), ['mousedown','mouseup']);
    log('Win32 左键跨重新锁鼠、停顿和 24 次移动保持按下，松开后无残留，仅一对按下/松开');
  }
  async function escapeWithLock(hold: boolean) {
    await lockPointer();
    await evaluate('mock.keys.length = 0');
    if (nativeInput) nativeInput.escapeDown();
    else wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    try {
      if (hold) {
        await delay(1200);
        if (nativeInput) nativeInput.escapeDown();
        else wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape', modifiers: ['isautorepeat'] });
      }
    } finally {
      if (nativeInput) nativeInput.escapeUp();
      else wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    }
    await delay(250);
    const observed = await evaluate<{trustedEvents: string[]; pointerLocked: boolean; virtualFullscreen: boolean}>(`({
      trustedEvents: mock.keys.filter(k => k.key === 'Escape' && k.trusted).map(k => k.type + (k.repeat ? '(repeat)' : '')),
      pointerLocked: !!document.pointerLockElement, virtualFullscreen: !!document.fullscreenElement
    })`);
    log('全屏且锁鼠时 ' + (hold ? '长按' : '短按') + ' Escape ' +
      JSON.stringify({ ...observed, hostFullscreen: win.isFullScreen() }));
    const expected = hold ? ['keydown', 'keydown(repeat)', 'keyup'] : ['keydown', 'keyup'];
    if (nativeInput) {
      assert.deepEqual(observed.trustedEvents, expected, '宿主捕获时 Escape 可信事件序列不完整');
      assert(observed.pointerLocked && nativeInput.confined(), '宿主捕获时 Escape 意外释放了鼠标');
    } else if (JSON.stringify(observed.trustedEvents) !== JSON.stringify(expected)) {
      console.warn('[smoke] LIMIT 原生 Pointer Lock 优先处理 Escape，页面未收到完整按键序列');
    }
    assert(win.isFullScreen(), '真实 Pointer Lock 下 Escape 导致宿主退出全屏');
    assert(await evaluate<boolean>('!!document.fullscreenElement'), '真实 Pointer Lock 下虚拟全屏状态丢失');
  }
  async function checkHudSources() {
    // Hidden Chromium windows can suspend requestAnimationFrame. Keep the
    // fixture's source changing without activating the desktop or sending input.
    async function hiddenReady() {
      await evaluate(`(() => {
        const source = document.querySelector('canvas');
        const ctx = source.getContext('2d');
        const timer = setInterval(() => {
          ctx.fillStyle = 'hsl(' + Math.floor(performance.now() / 10 % 360) + ' 80% 60%)';
          ctx.fillRect(0,0,80,80);
        }, 50);
        addEventListener('pagehide', () => clearInterval(timer), { once:true });
      })()`);
      try { await ready(); }
      catch (error) {
        log('回环状态 ' + await evaluate(`(async()=>JSON.stringify([mock.phase,mock.peers.map(pc=>pc.connectionState),
          await mock.received?.(), document.querySelector('video')?.videoWidth]))()`));
        throw error;
      }
    }
    let hudText = '';
    await hiddenReady();
    await until('启动时已开启 HUD 的 WebRTC 采样', async () => /VP9/.test(textOf(await control('hud'))));
    log('启动时 WebRTC HUD ' + textOf(await control('hud')));
    // Exercise the second transport without a live peer or HTML video.
    await evaluate(`(() => {
      for (const peer of mock.peers) peer.close();
      document.querySelector('video').remove();
      document.querySelector('canvas').id = 'WelinkGameVideo';
      window.WelinkCloudGame = class {
        _handleRtcReportDataList(report) { this.calls = (this.calls || 0) + 1; return report; }
      };
      const player = mock.player = new WelinkCloudGame();
      mock.sdkTimer = setInterval(() => {
        const data = {frameWidth:1920,frameHeight:1080,fpsReal:60,renderFps:59,
          bandWidth:2500000,udpDelay:23,packetLossRate:0,decodeTime:4};
        if (player._handleRtcReportDataList(data) !== data) mock.badReturn = true;
      }, 500);
    })()`);
    await until('Canvas 播放器独立报告分辨率、帧率、码率和延迟', async () => {
      hudText = textOf(await control('hud'));
      return /播放器统计/.test(hudText) && /1920×1080 @ 60fps/.test(hudText) &&
        /20.0 Mbps/.test(hudText) && /RTT 23 ms/.test(hudText);
    }, 10000);
    assert(await evaluate('mock.player.calls > 0 && !mock.badReturn'));
    log('Canvas HUD ' + hudText);
    await evaluate('clearInterval(mock.sdkTimer)');
    await until('停止上报后不保留旧帧', async () => /串流已中断/.test(textOf(await control('hud'))), 8500);
    log('Canvas 上报过期已清除');
    await wc.loadURL(wc.getURL());
    await hiddenReady();
    await until('恢复 WebRTC 后 HUD 自动重新采样', async () => /VP9/.test(textOf(await control('hud'))));
    log('Canvas 过期与重新进入 WebRTC 后的 HUD 恢复均已确认');
  }
  let blinkFullscreenEvents = 0;
  const blinkEntry = () => { blinkFullscreenEvents++; };
  wc.on('enter-html-full-screen', blinkEntry);
  wc.debugger.attach('1.3');
  try {
    if (process.argv.includes('--hud-only')) return await checkHudSources();
    await focus();
    await ready();
    log('本机视频接收能力 ' + await evaluate(
      "[...new Set(RTCRtpReceiver.getCapabilities('video').codecs.map(c => c.mimeType))].join(', ')"
    ));
    await checkNegotiation('setCodecPreferences');

    await testToolbar();
    // Game character selection and other bare function keys must reach the page unchanged.
    await evaluate('mock.keys.length = 0');
    const gameKeys = Array.from({ length: 10 }, (_, i) => 'F' + (i + 1));
    for (const gameKey of gameKeys) key(gameKey);
    await onPage('F1 到 F10 的按下和释放均送达游戏', 'mock.keys.length >= 20');
    const viewport = await evaluate<string>('innerWidth + "x" + innerHeight');
    key('F11');
    await until('F11 进入宿主全屏', () => win.isFullScreen());
    key('F11');
    await until('F11 退出宿主全屏', () => !win.isFullScreen());
    // Native fullscreen events can precede the renderer's resize. Wait for the
    // original viewport before calculating trusted mouse click coordinates.
    await until('退出全屏后游戏视口恢复', async () =>
      await evaluate<string>('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(innerWidth + "x" + innerHeight))))') === viewport);
    const passed = await evaluate<string[]>("mock.keys.filter(e => e.trusted).map(e => e.type + ':' + e.key)");
    assert.deepEqual(passed, gameKeys.flatMap(name => ['keydown:' + name, 'keyup:' + name]));
    assert.equal(await evaluate('mock.statsCalls'), 0, '隐藏 HUD 不应采样');
    key('F12');
    await clickNode((await control('group-game')).nodeId);
    await clickNode((await control('showHud')).nodeId);
    await until('HUD 开关已写入独立配置', async () =>
      JSON.parse(await readFile(join(app.getPath('userData'), 'config.json'), 'utf8')).showHud === true);
    key('F12');
    await onPage('开启 HUD 后多轮采样', 'mock.statsCalls >= 4', 8000);
    let hudText = '';
    await until('HUD 显示实际协商编码与 640×360', async () => {
      hudText = textOf(await control('hud')).replace(/\s+/g, ' ').trim();
      return /VP9/i.test(hudText) && /640\s*[x×]\s*360/i.test(hudText);
    });
    log('HUD ' + hudText);
    key('F12');
    await clickNode((await control('showHud')).nodeId);
    key('F12');
    await onPage('隐藏 HUD 宿主退出布局', `getComputedStyle(document.querySelector('#endfield-client-overlay')).display === 'none'`);
    const calls = await evaluate<number>('mock.statsCalls');
    await delay(2200);
    assert.equal(await evaluate('mock.statsCalls'), calls, '关闭 HUD 后仍在调用 getStats');
    log('HUD 隐藏后跨两个采样周期保持零调用');

    await clickFixture('full');
    await until('窗口级全屏', () => win.isFullScreen());
    await onPage('虚拟全屏元素与事件', `document.fullscreenElement === document.querySelector('video')
      && document.webkitFullscreenElement === document.fullscreenElement && mock.fullscreenEvents > 0 && !document.querySelector(':fullscreen')`);
    await evaluate('mock.keys.length = 0');
    key('Escape');
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await delay(1200);
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape', modifiers: ['isautorepeat'] });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await onPage('短按与长按 Escape 的按下/重复/释放', `mock.keys.filter(k => k.key === 'Escape' && k.trusted).length >= 5`);
    const sequence = await evaluate<string[]>(`mock.keys.filter(k => k.key === 'Escape').map(k => k.type)`);
    assert.deepEqual(sequence, ['keydown', 'keyup', 'keydown', 'keydown', 'keyup']);
    assert(win.isFullScreen());
    assert.equal(blinkFullscreenEvents, 0, 'Blink 进入了 HTML 全屏');
    log('短按与长按 Escape 均送达页面；宿主保持全屏，Blink 全屏进入次数为 0');

    await testCapture();
    await testCursor();
    for (let round = 0; round < 5; round++) await testHeldButton();
    await escapeWithLock(false);
    await escapeWithLock(true);
    if (nativeInput) {
      await evaluate(`window.mock.menu = 'closed';
        window.mock.menuKey = async event => {
          if (event.key !== 'Escape' || event.repeat) return;
          if (mock.menu === 'closed') {
            mock.menu = 'open';
            document.exitPointerLock();
          } else {
            await document.querySelector('video').requestPointerLock({unadjustedMovement: true});
            mock.menu = 'closed';
          }
        };
        addEventListener('keydown', mock.menuKey); void 0`);
      nativeInput.escapeDown(); nativeInput.escapeUp();
      await onPage('一次 Esc 打开模拟游戏菜单并释放光标', "mock.menu === 'open' && !document.pointerLockElement");
      await onPage('此前点击的瞬时激活已过期', '!navigator.userActivation.isActive');
      nativeInput.escapeDown(); nativeInput.escapeUp();
      await onPage('一次 Esc 关闭模拟菜单后重新锁定原游戏目标',
        "mock.menu === 'closed' && document.pointerLockElement === document.querySelector('video')");
      assert(nativeInput.confined());
      await evaluate("removeEventListener('keydown', mock.menuKey)");
      log('模拟游戏菜单一次 Esc 打开并释放，再按一次 Esc 关闭并恢复 Win32 锁鼠，全程无需补点鼠标');
    }
    await lockPointer();
    key('F12');
    await onPage('F12 打开面板时释放鼠标', 'document.pointerLockElement === null');
    if (nativeInput) assert(!nativeInput.confined(), 'F12 后 Win32 光标仍被限制');
    await clickNode((await control('group-picture')).nodeId);
    await clickNode((await control('sharpen')).nodeId);
    await onPage('锐化滑块真实输入应用于视频', `getComputedStyle(document.querySelector('video')).filter.includes('endfield-cas-sharpen')`);
    await until('设置写入临时配置文件', async () => await savedSharpen() > 0);
    log('F12 释放 Pointer Lock；锐化滑块更新视频滤镜并保存至 config.json');
    key('F12');
    await clickFixture('lock');
    await onPage('重新锁定鼠标', '!!document.pointerLockElement');
    key('Q', ['control', 'shift']);
    await until('紧急释放与退出窗口全屏', () => !win.isFullScreen());
    await onPage('页面同步退出全屏与锁鼠', '!document.fullscreenElement && !document.pointerLockElement');
    if (nativeInput) assert(!nativeInput.confined(), '紧急退出后 Win32 光标仍被限制');

    await reload(false);
    await onPage('刷新后恢复视频滤镜', `getComputedStyle(document.querySelector('video')).filter.includes('endfield-cas-sharpen')`);
    await reload(true);
    assert.equal(new URL(wc.getURL()).searchParams.get('redirect'), '1', '未完成测试页重定向');
    assert.equal(await evaluate("typeof RTCRtpTransceiver.prototype.setCodecPreferences"), 'undefined');
    await checkNegotiation('SDP fallback');
    await inspect();
    key('F12');
    await clickNode((await control('group-picture')).nodeId);
    await clickNode((await control('reset')).nodeId);
    await onPage('恢复默认画质后清除 filter', "getComputedStyle(document.querySelector('video')).filter === 'none'");
    await until('恢复默认值已写入', async () => await savedSharpen() === 0);
    key('F12');
    assert.match(await evaluate<string>('mock.received().then(r => r.codec)'), /^video\/VP9$/i);
    log('刷新、页面重定向后重建回环与 HUD；持久化画质和默认直通均已验证');

    for (const [shortcut, hostname] of [['G', 'gpu'], ['W', 'webrtc-internals']]) {
      await focus();
      if (nativeInput && hostname === 'gpu') await lockPointer();
      key(shortcut, ['control', 'shift']);
      const diagnostic = () => BrowserWindow.getAllWindows().find(child => child !== win
        && child.webContents.getURL().startsWith('chrome://' + hostname + '/'));
      await until('诊断窗口加载 chrome://' + hostname, () => {
        const child = diagnostic();
        return child && !child.webContents.isLoadingMainFrame();
      });
      const child = diagnostic()!;
      assert.equal(await child.webContents.executeJavaScript('location.hostname'), hostname);
      if (nativeInput && hostname === 'gpu') {
        child.focus();
        await until('独立诊断窗口获取输入焦点', () => child.isFocused() && !win.isFocused());
        await onPage('游戏窗口失焦后释放鼠标', 'document.pointerLockElement === null');
        assert(!nativeInput.confined(), '失焦后 Win32 光标仍被限制');
        log('游戏窗口失焦后已解除系统光标限制并同步页面锁鼠状态');
      }
      child.close();
      await until('诊断窗口关闭', () => child.isDestroyed());
      assert(!win.isDestroyed() && !wc.isDestroyed());
      await ready();
      log('chrome://' + hostname + ' 已加载并关闭，主窗口视频仍在解码');
    }
  } finally {
    if (!wc.isDestroyed()) {
      wc.removeListener('enter-html-full-screen', blinkEntry);
      if (wc.debugger.isAttached()) wc.debugger.detach();
    }
  }
}
