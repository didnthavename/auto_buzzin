/* ============================================================================
 * popup 逻辑：总开关 + 参数 + 当前页状态
 * ==========================================================================*/
'use strict';

const DEFAULTS = {
  abEnabled: false,
  abMode: 'prebuzz',
  abSpamMs: 15,
  abRetryMs: 1500,
  abPreBuzzMs: 15,
  abPreBuzzJitter: 0,
  abIgnorePenalty: false
};

const LABEL_TEXT = {
  'open':    ['可以抢答', 'ok'],
  'locked':  ['等待老师开放', ''],
  'wait':    ['未进入房间', ''],
  'penalty': ['抢跑惩罚中', 'warn'],
  'buzzed':  ['你已抢到', 'ok'],
  'pending': ['抢答中…', 'warn'],
  'no-api':  ['站点接口未就绪', 'warn'],
  'boot':    ['初始化…', '']
};

const $ = (s) => document.querySelector(s);
let cfg = Object.assign({}, DEFAULTS);
let tabId = null;

/* --------------------------------------------------------------- 初始化 */
chrome.storage.local.get(DEFAULTS, (v) => {
  cfg = Object.assign({}, DEFAULTS, v);
  paint();
});

chrome.storage.onChanged.addListener((changes) => {
  for (const k in changes) {
    if (k in DEFAULTS) cfg[k] = changes[k].newValue;
  }
  paint();
});

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  if (tabs && tabs[0]) tabId = tabs[0].id;
  poll();
  setInterval(poll, 400);
});

/* ----------------------------------------------------------------- 渲染 */
function paint() {
  const on = !!cfg.abEnabled;
  const btn = $('#power');
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.querySelector('.txt').textContent = on ? '已开启' : '已关闭';
  byId('#mode').value = ofMode(cfg.abMode);
  const mode = ofMode(cfg.abMode);
  byId('#preRow').classList.toggle('hide', mode !== 'prebuzz');
  byId('#jitterRow').classList.toggle('hide', mode !== 'prebuzz');
  byId('#spamRow').classList.toggle('hide', mode !== 'spam');
  byId('#retryRow').classList.toggle('hide', mode !== 'edge');
  byId('#preBuzzMs').value = cfg.abPreBuzzMs;
  byId('#preBuzzJitter').value = cfg.abPreBuzzJitter;
  byId('#ignorePenalty').checked = !!cfg.abIgnorePenalty;
  byId('#spamMs').value = cfg.abSpamMs;
  byId('#retryMs').value = cfg.abRetryMs;
}

function ofMode(m) {
  return m === 'prebuzz' ? 'prebuzz' : (m === 'spam' ? 'spam' : 'edge');
}

function byId(s) { return document.querySelector(s); }

/* --------------------------------------------------------------- 状态轮询 */
function poll() {
  if (tabId == null) return;
  chrome.tabs.sendMessage(tabId, { type: 'ab:status' }, (res) => {
    if (chrome.runtime.lastError || !res) {
      setStatus('未生效（请在 buzzin.live 页面刷新一次）', 'bad');
      byId('#hits').textContent = '0';
      return;
    }
    byId('#hits').textContent = String(res.hits || 0);
    if (!res.injected) {
      setStatus('引擎未注入（请刷新页面）', 'bad');
      return;
    }
    const meta = LABEL_TEXT[res.label] || LABEL_TEXT['boot'];
    let text = meta[0];
    if (res.hidden) text += ' · 后台';
    setStatus(text, meta[1]);
  });
}

function setStatus(text, cls) {
  const el = byId('#status');
  el.textContent = text;
  el.className = cls || '';
}

/* --------------------------------------------------------------- 交互 */
$('#power').addEventListener('click', () => {
  chrome.storage.local.set({ abEnabled: !cfg.abEnabled });
});

$('#mode').addEventListener('change', (e) => {
  chrome.storage.local.set({ abMode: ofMode(e.target.value) });
});

$('#preBuzzMs').addEventListener('change', (e) => {
  const n = Math.min(200, Math.max(5, Number(e.target.value) || 15));
  e.target.value = n;
  chrome.storage.local.set({ abPreBuzzMs: n });
});

$('#preBuzzJitter').addEventListener('change', (e) => {
  const n = Math.min(3000, Math.max(0, Number(e.target.value) || 0));
  e.target.value = n;
  chrome.storage.local.set({ abPreBuzzJitter: n });
});

$('#ignorePenalty').addEventListener('change', (e) => {
  chrome.storage.local.set({ abIgnorePenalty: e.target.checked });
});

$('#spamMs').addEventListener('change', (e) => {
  const n = Math.min(500, Math.max(5, Number(e.target.value) || 15));
  e.target.value = n;
  chrome.storage.local.set({ abSpamMs: n });
});

$('#retryMs').addEventListener('change', (e) => {
  const n = Math.min(10000, Math.max(100, Number(e.target.value) || 1500));
  e.target.value = n;
  chrome.storage.local.set({ abRetryMs: n });
});
