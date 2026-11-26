/* ============================================================================
 * AutoBuzz · buzzin.live 自动抢答 —— 页面主世界(MAIN world)引擎
 *
 * 为什么跑在 MAIN world：
 *   buzzin.live 的 /play.js 是普通脚本，readiness 状态保存在全局变量里
 *   (locked / penalty / wasBuzzed / inGame)，抢答由全局函数 sendBuzz() 发出。
 *   普通内容脚本(隔离世界)看不到这些，必须注入页面主世界才能直接调用。
 *
 * 触发原理（三层，任意一层命中即触发，取最早的那个）：
 *   1. 劫持 window.unlocked()：老师放开抢答时站点会同步调用它，我们在其返回后
 *      立即 fire()，延迟 ≈ 0，且完全不受后台标签页定时器节流影响。
 *   2. MutationObserver 观察 #buzzer 的 class 变化（buzzBackground 出现即放开）。
 *   3. 兜底轮询（8ms / 后台 200ms）：读全局状态判断是否处于可抢窗口。
 *
 * 安全策略：只在"合法可抢窗口"内触发（inGame && !locked && !penalty &&
 *   !wasBuzzed && !pendingBuzz），所以不会触发站点自带的抢跑惩罚(penalty)。
 * ==========================================================================*/
(() => {
  'use strict';
  if (window.__AB_ENGINE__) return;
  window.__AB_ENGINE__ = true;

  const DEFAULTS = {
    enabled: false,       // 总开关
    mode: 'prebuzz',      // prebuzz = 抢先(推荐) | edge = 等解锁瞬间 | spam = 站内连点
    spamMs: 15,           // spam 模式下的连点间隔
    retryMs: 1500,        // edge 模式下，"一直开着"时多久允许补点一次
    preBuzzMs: 15,        // 抢先模式：发包间隔（越小越快，越小也越费流量）
    preBuzzJitter: 0,     // 抢先模式：每轮随机延时上限(ms)，0 = 不延时（越小越像机器人）
    ignorePenalty: false  // true = 检测到抢跑惩罚也不降级，继续预发（等惩罚过期第一拍抢到）
  };

  let cfg = Object.assign({}, DEFAULTS);
  let hits = 0;
  let lastFireAt = 0;
  let wasOpen = false;
  let lastReportKey = '';
  let lastReportAt = 0;
  let hooked = false;

  /* ---------------------------------------------------------------- 状态读取 */
  function snap() {
    const btn = document.getElementById('buzzer');
    const api = typeof window.sendBuzz === 'function';
    const inGame = window.inGame === true;
    const locked = window.locked === true;
    const penalty = window.penalty === true;
    const buzzed = window.wasBuzzed === true;
    const pending = !!window.pendingBuzz;
    // 注意：站点入房后只移除 invisible，startHidden 会一直留着（且无任何 CSS 规则），
    //       所以只能用 invisible 判断按钮是否已显示。
    const visible = !!btn && !btn.classList.contains('invisible');

    const open = api && inGame && visible && !locked && !penalty && !buzzed && !pending;

    let label = 'open';
    if (!api) label = 'no-api';
    else if (!inGame || !visible) label = 'wait';
    else if (penalty) label = 'penalty';
    else if (buzzed) label = 'buzzed';
    else if (locked) label = 'locked';
    else if (pending) label = 'pending';

    return { open, label, btn, api, inGame };
  }

  /* ------------------------------------------------------------------ 抢答 */
  function fire(btn) {
    try {
      if (typeof window.sendBuzz === 'function') {
        // 最优路径：直接调用站点自己的发送函数，无事件派发开销，
        // 且 createdAt 就是此刻的 Date.now()，时间戳最早。
        window.sendBuzz();
      } else if (btn) {
        // 兜底路径：站点改版时的模拟点击序列
        const opts = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
        try {
          btn.dispatchEvent(new PointerEvent('pointerdown', Object.assign({}, opts, { pointerId: 1, isPrimary: true, pointerType: 'touch' })));
          btn.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, opts, { pointerId: 1, isPrimary: true, pointerType: 'touch' })));
        } catch (e) { /* PointerEvent 不可用时忽略 */ }
        btn.dispatchEvent(new MouseEvent('mousedown', opts));
        btn.dispatchEvent(new MouseEvent('mouseup', opts));
        btn.click();
        btn.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: true }));
      } else {
        return false;
      }
    } catch (err) {
      console.warn('[AutoBuzz] 触发失败：', err);
      return false;
    }
    hits += 1;
    lastFireAt = performance.now();
    report(true);
    return true;
  }

  /* -------------------------------------------------------------- 主判断逻辑 */
  function pulse() {
    const s = snap();
    if (cfg.enabled && s.open) {
      const gap = performance.now() - lastFireAt;
      // edge 模式：状态从"不能抢"→"能抢"的那一拍立刻点（gap 判定为 0）
      //           若一直开着，只在 retryMs 之后补点
      // spam 模式：在合法的可抢窗口内按 spamMs 高频连点
      const need = cfg.mode === 'spam' ? cfg.spamMs : (wasOpen ? cfg.retryMs : 0);
      if (gap >= need) fire(s.btn);
    }
    wasOpen = s.open;
    report(false, s);
  }

  /* --------------------------------------------------------- 上报给隔离世界 */
  function report(forced, s) {
    const st = s || snap();
    const now = performance.now();
    const key = st.label + '|' + hits + '|' + (cfg.enabled ? 1 : 0) + '|' + (document.hidden ? 1 : 0);
    if (!forced && key === lastReportKey && now - lastReportAt < 500) return;
    lastReportKey = key;
    lastReportAt = now;
    try {
      window.postMessage({
        __ab: 'state',
        label: st.label,
        open: st.open,
        hits: hits,
        enabled: !!cfg.enabled,
        hidden: !!document.hidden,
        hooked: hooked,
        mode: cfg.mode,
        sent: preSent,
        penaltyBlocked: penaltyBlocked,
        ignorePenalty: cfg.ignorePenalty,
        penaltyHit: penaltyHit,
        lastPenaltyMs: lastPenaltyMs
      }, '*');
    } catch (e) { /* 忽略 */ }
  }

  /* -------------------------------------------------- 第 1 层：劫持 unlocked */
  function wrapGlobal(name) {
    const fn = window[name];
    if (typeof fn !== 'function' || fn.__abHooked) return false;
    const wrapped = function () {
      const r = fn.apply(this, arguments);
      try { pulse(); } catch (e) { /* 忽略 */ }
      return r;
    };
    wrapped.__abHooked = true;
    try { window[name] = wrapped; } catch (e) { return false; }
    return true;
  }

  function tryHook() {
    // 站点里所有"放开抢答"的路径最终都会调用 unlocked()；clear() 是新一题重置。
    const a = wrapGlobal('unlocked');
    const b = wrapGlobal('clear');
    if (a || b) {
      hooked = true;
      pulse();
    }
  }

  /* ------------------------------------ 第 2 层：观察 #buzzer 的 class 变化 */
  const mo = new MutationObserver(() => {
    if (cfg.enabled) schedule();
  });

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      try { pulse(); } catch (e) { /* 忽略 */ }
    });
  }

  function attachObserver() {
    const btn = document.getElementById('buzzer');
    if (!btn || btn.__abObserved) return;
    btn.__abObserved = true;
    mo.observe(btn, { attributes: true, attributeFilter: ['class', 'style', 'disabled', 'aria-disabled'] });
    try { pulse(); } catch (e) { /* 忽略 */ }
  }

  /* -------------------------------------------------------- 第 3 层：轮询 */
  function loop() {
    try { pulse(); } catch (e) { /* 忽略 */ }
    if (document.hidden) {
      setTimeout(loop, 200);   // 后台被节流，主要靠第 1 层触发
    } else {
      setTimeout(loop, 8);
    }
  }

  /* ---------------------------------------------------------------------------
   * 抢先模式（prebuzz）—— 解决"比手点还慢"
   *
   * 实测事实（自建房间测的）：
   *   老师点"解锁" → 服务器立刻解锁；但广播到玩家端要 1354~1797ms。
   *   所以任何"等解锁信号再点"的方案，天然晚对手一整秒；
   *   而人类靠教室里的说话声（≈0ms）出手，反而快。
   *
   * 对策：不等信号。锁定期间就以极短间隔把站内协议包直接发出去，
   *   服务器返回 {ok:false, reason:"locked"} 丢掉就行；
   *   一旦服务器解锁，下一个包（≤preBuzzMs 后）就是全场最早的一包（实测 +245ms）。
   *
   * 为什么不用站内 sendBuzz()：它有 pendingBuzz 门闩，等回包才允许发下一次，
   *   实测只能 ~4 次/秒，所以这里直接 socket.emit 同一套 payload。
   *
   * 安全阀：一旦发现站点回了 penalty（老师开了抢跑惩罚），立即永久降级为 edge 模式。
   * -------------------------------------------------------------------------*/
  let preTimer = 0;
  let preSent = 0;
  let aidSeq = 0;
  let penaltyBlocked = false;
  let penaltyHit = false;
  let penaltyStart = 0;
  let lastPenaltyMs = 0;
  let armAt = 0;
  let lastBuzzed = false;

  function armRound() {
    armAt = performance.now() + (cfg.preBuzzJitter > 0 ? Math.random() * cfg.preBuzzJitter : 0);
  }

  function emitRawBuzz() {
    const sock = window.socket;
    if (!sock || !sock.connected) return false;
    const payload = {
      aid: (window.buzzClientId || 'ab') + '-ab' + (++aidSeq),
      retry: false,
      heldMs: 0
    };
    if (window.buzzRound !== undefined && window.buzzRound !== null) payload.round = window.buzzRound;
    try {
      sock.emit('buzz', payload, function (resp) {
        if (resp && resp.ok) report(true);
      });
    } catch (e) {
      return false;
    }
    preSent += 1;
    return true;
  }

  function prebuzzTick() {
    if (!cfg.enabled || cfg.mode !== 'prebuzz') return;

    // 本轮抢到/被清空 → 状态翻转，重新武装并抽随机延时
    if (!!window.wasBuzzed !== lastBuzzed) {
      lastBuzzed = !!window.wasBuzzed;
      if (!lastBuzzed) armRound();
    }

    if (!window.inGame || typeof window.sendBuzz !== 'function') return;
    if (window.wasBuzzed) return;            // 已经抢到，停手
    if (penaltyBlocked) return;

    /* 抢跑惩罚：站点强制生效（实测每次都被回 reason:"penalty"），
     * 忽略它并不等于能绕过——只是不降级、继续发，好在惩罚过期后的第一拍抢到。*/
    if (window.penalty) {
      if (!penaltyHit) { penaltyHit = true; penaltyStart = performance.now(); report(true); }
      if (!cfg.ignorePenalty) {
        penaltyBlocked = true;               // 默认：保命降级
        cfg.mode = 'edge';
        restartPreTimer();
        report(true);
        return;
      }
      // ignorePenalty：继续发包（服务器会拒绝，不计代价）
    } else if (penaltyHit) {
      penaltyHit = false;                    // 惩罚结束，顺手把实测时长记下来
      lastPenaltyMs = Math.round(performance.now() - penaltyStart);
      report(true);
    }

    if (performance.now() < armAt) return;
    emitRawBuzz();
    if (preSent > 0 && preSent % 32 === 0) report(true);
  }

  function restartPreTimer() {
    if (preTimer) { clearInterval(preTimer); preTimer = 0; }
    if (cfg.enabled && cfg.mode === 'prebuzz') {
      preTimer = setInterval(prebuzzTick, Math.max(5, Math.min(200, cfg.preBuzzMs)));
    }
  }

  /* ------------------------------------------------------------ 配置接收 */
  window.addEventListener('message', (ev) => {
    if (!ev.data || ev.data.__ab !== 'cfg') return;
    // 只接受本窗口的消息（不同 world 下 source 包装器可能不同，故用兼容式判断）
    if (ev.source && ev.source !== window) return;
    const c = ev.data.cfg || {};
    const wasEnabled = cfg.enabled;
    const mode = c.mode === 'prebuzz' ? 'prebuzz' : (c.mode === 'spam' ? 'spam' : 'edge');
    const ignorePenalty = !!c.ignorePenalty;
    if (ignorePenalty) penaltyBlocked = false;   // 用户主动选择忽略惩罚 → 解除降级
    cfg = Object.assign({}, DEFAULTS, {
      enabled: !!c.enabled,
      mode: penaltyBlocked ? 'edge' : mode,
      ignorePenalty: ignorePenalty,
      spamMs: clamp(c.spamMs, 5, 500, DEFAULTS.spamMs),
      retryMs: clamp(c.retryMs, 100, 10000, DEFAULTS.retryMs),
      preBuzzMs: clamp(c.preBuzzMs, 5, 200, DEFAULTS.preBuzzMs),
      preBuzzJitter: clamp(c.preBuzzJitter, 0, 3000, DEFAULTS.preBuzzJitter)
    });
    if (cfg.enabled && !wasEnabled) { wasOpen = false; armRound(); }
    restartPreTimer();
    report(true);
    if (cfg.enabled) schedule();
  });

  function clamp(v, min, max, dflt) {
    const n = Number(v);
    if (!isFinite(n)) return dflt;
    return Math.min(max, Math.max(min, n));
  }

  /* ----------------------------------------------------------------- 启动 */
  function boot() {
    tryHook();
    attachObserver();
  }

  boot();
  document.addEventListener('DOMContentLoaded', boot, { once: true });
  window.addEventListener('load', boot, { once: true });

  // play.js 在我们之后才执行：前 20 秒每 100ms 尝试挂钩，之后每 1s 复查一次
  // （站点可能重建 #buzzer 节点，或热更新后需要重新挂钩）
  let tries = 0;
  setInterval(() => {
    boot();
    tries += 1;
    if (tries > 200) return;
  }, 100);
  setInterval(boot, 1000);

  loop();

  // 调试入口：页面控制台执行 __abDebug() 可查看当前判定状态
  window.__abDebug = () => {
    const s = snap();
    return {
      enabled: cfg.enabled, mode: cfg.mode,
      open: s.open, label: s.label, api: s.api, inGame: s.inGame,
      locked: !!window.locked, penalty: !!window.penalty, wasBuzzed: !!window.wasBuzzed,
      hits: hits, wasOpen: wasOpen, hooked: hooked,
      preSent: preSent, penaltyBlocked: penaltyBlocked, preTimerOn: !!preTimer,
      ignorePenalty: cfg.ignorePenalty, penaltyHit: penaltyHit, lastPenaltyMs: lastPenaltyMs
    };
  };

  console.log('[AutoBuzz] 引擎已注入（主世界）');
})();
