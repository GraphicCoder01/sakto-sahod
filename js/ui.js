// Small UI helpers: no framework, no build step.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** h('div', {class:'card', onclick: fn}, 'text', childNode, [more]) */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const pesoFmt = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 2 });
export const peso = (n) => pesoFmt.format(Number(n || 0));

const TZ = 'Asia/Manila';
export const fmtDate = (d, opts = { month: 'short', day: 'numeric', year: 'numeric' }) =>
  new Date(typeof d === 'string' && d.length === 10 ? d + 'T00:00:00+08:00' : d).toLocaleDateString('en-PH', { timeZone: TZ, ...opts });
export const fmtTime = (d) => new Date(d).toLocaleTimeString('en-PH', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
export const fmtDateTime = (d) => `${fmtDate(d, { month: 'short', day: 'numeric' })}, ${fmtTime(d)}`;
export const todayPH = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ }); // YYYY-MM-DD

export const maskAccount = (a) => (a ? '•••• ' + String(a).replace(/\D/g, '').slice(-4) : '—');
export const CHANNELS = { gcash: 'GCash', maya: 'Maya', bank: 'Bank', none: 'On hold' };
export const channelLabel = (c) => CHANNELS[c] || c || '—';

export function toast(msg, kind = 'info') {
  let wrap = $('#toasts');
  if (!wrap) { wrap = h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.append(wrap); }
  const t = h('div', { class: `toast ${kind}` }, msg);
  wrap.append(t);
  setTimeout(() => t.classList.add('out'), 3800);
  setTimeout(() => t.remove(), 4300);
}

/** Bottom sheet / modal. Returns { el, close }. */
export function sheet(title, body, { onClose } = {}) {
  const close = () => { back.remove(); document.body.classList.remove('noscroll'); onClose?.(); };
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'sheet-head' }, h('h3', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, '✕')),
      h('div', { class: 'sheet-body' }, body)));
  document.body.append(back);
  document.body.classList.add('noscroll');
  return { el: back, close };
}

/** Run an async action with a busy button; shows errors as toasts. */
export async function busy(btn, fn) {
  const label = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span>'; }
  try { return await fn(); }
  catch (e) { console.error(e); toast(e.message || String(e), 'error'); return undefined; }
  finally { if (btn) { btn.disabled = false; btn.innerHTML = label; } }
}

export const badge = (text, kind = '') => h('span', { class: `badge ${kind}` }, text);
export const empty = (text) => h('div', { class: 'empty' }, text);
export const row = (label, value, cls = '') => h('div', { class: `kv ${cls}` }, h('span', {}, label), h('strong', {}, value));

let payoutProvider = 'simulated';
/** Set once per page from businesses.payout_provider. */
export const setPayoutProvider = (p) => { payoutProvider = p || 'simulated'; };
export function simulatedBanner() {
  if (payoutProvider === 'paymongo') {
    return h('div', { class: 'sim-banner' }, 'PAYMONGO TEST MODE · sent through PayMongo (BSP-licensed EMI) sandbox. ',
      'No real money moves in the demo.');
  }
  return h('div', { class: 'sim-banner' }, 'SIMULATED PAYOUT · demo only, no real money moves. ',
    'Production routes through a BSP-licensed partner.');
}

/** replaceChildren that skips null/false (avoids stray "null" text). */
export const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
