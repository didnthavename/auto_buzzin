/* ============================================================================
 * AutoBuzz · buzzin.live 自动抢答 —— 隔离世界脚本
 *   职责：① 开关状态桥接（chrome.storage → 页面主世界引擎）
 *         ② 页面内 HUD 显示当前状态
 *         ③ 响应 popup 的状态查询
 * ==========================================================================*/
(() => {
  'use strict';
  if (window.__AB_CONTENT__) return;
  window.__AB_CONTENT__ = true;

  const DEFAULTS = {
    abEnabled: false,
    abMode: 'prebuzz',
    abSpamMs: 15,
    abRetryMs: 1500,
    abPreBuzzMs: 15,
    abPreBuzzJitter: 0,
    abIgnorePenalty: false,
    abHud: true
  };

  let cfg = Object.assign({}, DEFAULTS);
  let page = { label: 'boot', hits: 0, open: false, enabled: false, hidden: false, hooked: false };
  let gotState = false;

  /* ------------------------------------------------------------- 配置下发 */
  function pushCfg() {
    window.postMessage({
      __ab: 'cfg',
      cfg: {
        enabled: !!cfg.abEnabled,
        mode: cfg.abMode,
        spamMs: cfg.abSpamMs,
        retryMs: cfg.abRetryMs,
        preBuzzMs: cfg.abPreBuzzMs,
        preBuzzJitter: cfg.abPreBuzzJitter,
        ignorePenalty: !!cfg.abIgnorePenalty
      }
    }, '*');
  }

  chrome.storage.local.get(DEFAULTS, (v) => {
    cfg = Object.assign({}, DEFAULTS, v);
    pushCfg();
    render();
  });

  chrome.storage.onChanged.addListener((changes) => {
    let touched = false;
    for (const k in changes) {
      if (k in DEFAULTS) {
        cfg[k] = changes[k].newValue;
        touched = true;
      }
    }
    if (touched) {
      pushCfg();
      render();
    }
  });

  /* ------------------------------------------------------------- 状态接收 */
  window.addEventListener('message', (ev) => {
    if (!ev.data || ev.data.__ab !== 'state') return;
    if (ev.source && ev.source !== window) return;
    page = ev.data;
    gotState = true;
    render();
  });

  /* ----------------------------------------------------------------- HUD */
  const LABELS = {
    'open':    { text: '可以抢答！', cls: 'ok' },
    'locked':  { text: '老师未开放', cls: 'idle' },
    'wait':    { text: '等待进入房间', cls: 'idle' },
    'penalty': { text: '抢跑惩罚中', cls: 'warn' },
    'buzzed':  { text: '你已抢到', cls: 'ok' },
    'pending': { text: '抢答中…', cls: 'busy' },
    'no-api':  { text: '未识别到站点接口', cls: 'warn' },
    'boot':    { text: '初始化…', cls: 'idle' }
  };

  let hud = null;
  let shadow = null;
  let els = {};

  function buildHud() {
    if (hud || !document.body) return;
    // 只在玩家页面显示 HUD（buzzin.live/play），首页/主持页不打扰
    const onPlay = /(^|\/)play\b/.test(location.pathname) || !!document.getElementById('buzzer');
    if (!onPlay) return;
    hud = document.createElement('div');
    hud.id = 'autobuzz-hud';
    hud.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483647;width:0;height:0;';
    shadow = hud.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        * { box-sizing: border-box; font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }
        .box {
          position: fixed; right: 14px; bottom: 14px; width: 208px;
          background: rgba(18, 20, 26, .92); color: #e8ecf4;
          border: 1px solid rgba(255,255,255,.12); border-radius: 12px;
          padding: 10px 12px; font-size: 12px; line-height: 1.5;
          box-shadow: 0 8px 24px rgba(0,0,0,.35); backdrop-filter: blur(6px);
          user-select: none; transition: opacity .15s;
        }
        .box.off { opacity: .55; }
        .row { display: flex; align-items: center; gap: 8px; }
        .dot { width: 9px; height: 9px; border-radius: 50%; background: #6b7280; flex: none; }
        .dot.on { background: #22c55e; box-shadow: 0 0 8px rgba(34,197,94,.9); }
        .name { font-weight: 700; letter-spacing: .2px; flex: 1; }
        .sw {
          width: 34px; height: 18px; border-radius: 9px; background: #3b4150;
          position: relative; cursor: pointer; flex: none; transition: background .15s;
        }
        .sw::after {
          content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px;
          border-radius: 50%; background: #fff; transition: transform .15s;
        }
        .sw.on { background: #22c55e; }
        .sw.on::after { transform: translateX(16px); }
        .state { margin-top: 6px; display: flex; align-items: center; gap: 6px; }
        .pill {
          padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600;
          background: #2a2f3a; color: #c9d1e0;
        }
        .pill.ok { background: rgba(34,197,94,.18); color: #4ade80; }
        .pill.warn { background: rgba(245,158,11,.18); color: #fbbf24; }
        .pill.busy { background: rgba(59,130,246,.18); color: #60a5fa; }
        .sub { margin-top: 4px; color: #94a0b4; font-size: 11px; }
        .sub b { color: #e8ecf4; font-weight: 600; }
        .hint { margin-top: 4px; color: #fbbf24; font-size: 11px; display: none; }
      </style>
      <div class="box off">
        <div class="row">
          <span class="dot"></span>
          <span class="name">AutoBuzz</span>
          <span class="sw" title="总开关"></span>
        </div>
        <div class="state"><span class="pill">初始化…</span></div>
        <div class="sub">命中 <b class="hits">0</b> 次<span class="sent"></span></div>
        <div class="hint"></div>
      </div>
    `;
    document.documentElement.appendChild(hud);

    els = {
      box: shadow.querySelector('.box'),
      dot: shadow.querySelector('.dot'),
      sw: shadow.querySelector('.sw'),
      pill: shadow.querySelector('.pill'),
      hits: shadow.querySelector('.hits'),
      sent: shadow.querySelector('.sent'),
      hint: shadow.querySelector('.hint')
    };

    els.sw.addEventListener('click', (e) => {
      e.stopPropagation();
      chrome.storage.local.set({ abEnabled: !cfg.abEnabled });
    });
  }

  function render() {
    buildHud();
    if (!els.box) return;
    const on = !!cfg.abEnabled;
    els.box.classList.toggle('off', !on);
    els.dot.classList.toggle('on', on);
    els.sw.classList.toggle('on', on);

    let key = page.label || 'boot';
    if (!gotState) key = 'boot';
    const meta = LABELS[key] || LABELS['boot'];
    els.pill.textContent = meta.text;
    els.pill.className = 'pill ' + meta.cls;
    els.hits.textContent = String(page.hits || 0);
    if (page.mode === 'prebuzz') {
      els.sent.textContent = ' · 预发 ' + (page.sent || 0) + ' 包';
    } else {
      els.sent.textContent = '';
    }

    const hints = [];
    if (!gotState) hints.push('引擎未注入，请刷新本页面');
    if (gotState && page.hidden) hints.push('标签页在后台，预发会被节流');
    if (gotState && page.penaltyBlocked) hints.push('老师开了抢跑惩罚，已自动降级');
    if (gotState && page.ignorePenalty && page.penaltyHit) hints.push('惩罚中（已忽略），等惩罚过期自动受理');
    if (gotState && page.lastPenaltyMs > 0) hints.push('上次惩罚 ' + (page.lastPenaltyMs / 1000).toFixed(1) + ' 秒');
    els.hint.textContent = hints.join(' · ');
    els.hint.style.display = hints.length ? 'block' : 'none';
  }

  /* ------------------------------------------------------- popup 状态查询 */
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'ab:status') return;
    sendResponse({
      ok: true,
      injected: gotState,
      enabled: !!cfg.abEnabled,
      hits: page.hits || 0,
      label: page.label || 'boot',
      open: !!page.open,
      hidden: !!page.hidden,
      hooked: !!page.hooked
    });
    return true;
  });

  /* ------------------------------------------------------------- 启动收尾 */
  document.addEventListener('DOMContentLoaded', () => { buildHud(); render(); }, { once: true });
  window.addEventListener('load', () => { buildHud(); render(); }, { once: true });
  buildHud();
  render();
})();
