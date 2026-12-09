/**
 * Module lab / activity "tap" opener.
 *
 * NetAcad only marks a "Lab" / "Packet Tracer" / "Activity" block as viewed
 * once its launch control has actually been activated. The walker's generic
 * click guard deliberately blocks `.pdf` / `.pka` / `target="_blank"` anchors,
 * so this module activates them explicitly:
 *
 *   1. the LMS click handler always runs, so its `launch` / xAPI statement is
 *      still sent and the block can reach `is-complete`;
 *   2. a **file** link (`*.pdf` / `*.pka` / `download`) is cancelled with
 *      `preventDefault()` — Chrome used to download those, which was the
 *      reported bug;
 *   3. a plain `target="_blank"` link to the lab player is *not* cancelled: the
 *      real lab opens in its own tab, the way a human tap would do it;
 *   4. no `chrome.tabs.create` / background tab is used any more (the removed
 *      `OPEN_BACKGROUND_TAB` handler was what turned the click into a download);
 *   5. blocks that already carry `is-complete` are skipped, so a finished
 *      module is not re-tapped on every pass.
 */

import { deepHtmlSearch } from './domHelper.js';
import { pace } from './pacing.js';

const MODULE_FILES_VERSION = '1.6.0';

const MAX_TAPS_PER_PASS = 8;
const MAX_TAPS_PER_TARGET = 2;
const TAP_SETTLE_MS = 650;

const BLOCK_SEL = 'block-view, [sgpulse-type="block"], .block';
const COMPLETE_SEL = '.block.is-complete, block-view.is-complete, [sgpulse-type="block"].is-complete, .component.is-complete';

const LAB_BLOCK_RE = /\b(labs?|packet\s*tracer|activity|hands[-\s]?on|practice\s+activity|exercise)\b/i;
const LAUNCH_TEXT_RE =
  /^(open|launch|view|start|access|begin|go\s*to|download|open\s+(the\s+)?(lab|file|activity|document)|launch\s+(the\s+)?lab|view\s+(the\s+)?(lab|file|document))\b/i;
const FILE_EXT_RE = /\.(pdf|pka|pkt|pcap|zip|docx?|pptx?|xlsx?|txt|csv)(\?|#|$)/i;
const SKIP_HREF_RE = /^(javascript:|#|mailto:|tel:)/i;

/** target key -> tap count for the current walk */
const tapCounts = new Map();

const norm = (value) => (value == null ? '' : String(value)).replace(/\s+/g, ' ').trim();

function closestAcrossShadow(el, selector) {
  let current = el;
  while (current) {
    if (typeof current.closest === 'function') {
      const match = current.closest(selector);
      if (match) return match;
    }
    const root = current.getRootNode ? current.getRootNode() : null;
    if (root && root.host) current = root.host;
    else break;
  }
  return null;
}

function isVisible(el) {
  if (!el || !el.isConnected) return false;
  try {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (!style) return true;
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  } catch (e) {
    return true;
  }
}

/** True when the element (or its enclosing block) is already marked complete. */
function isAlreadyComplete(el) {
  if (!el) return true;
  if (el.classList?.contains('is-complete')) return true;
  return !!closestAcrossShadow(el, COMPLETE_SEL);
}

function pushTarget(list, seen, el, rank) {
  if (!el || !el.isConnected || seen.has(el)) return false;
  if (!isVisible(el)) return false;
  seen.add(el);
  list.push({ el, rank });
  return true;
}

/** Lab / Activity / Packet Tracer blocks inside the page view. */
function collectBlockTargets(root) {
  const targets = [];
  const seen = new Set();

  const blocks = (deepHtmlSearch(root, BLOCK_SEL, false, Infinity) || []).filter((b) => b && b.isConnected);

  for (const block of blocks) {
    if (isAlreadyComplete(block)) continue;

    const blockText = norm(block.textContent).slice(0, 2000);
    if (!LAB_BLOCK_RE.test(blockText)) continue;

    const anchors = (deepHtmlSearch(block, 'a[href]', false, Infinity) || []).filter((anchor) => {
      const href = anchor?.getAttribute?.('href') || '';
      if (!href || SKIP_HREF_RE.test(href)) return false;
      return !isAlreadyComplete(anchor);
    });

    let pushed = 0;

    for (const anchor of anchors) {
      const href = anchor.getAttribute('href') || '';
      const text = norm(anchor.textContent);

      // A direct file link (or an explicit download link) is the strongest
      // signal that this block is "opened" by clicking it.
      if (anchor.hasAttribute?.('download') || FILE_EXT_RE.test(href)) {
        if (pushTarget(targets, seen, anchor, 0)) pushed++;
      } else if (FILE_EXT_RE.test(text)) {
        if (pushTarget(targets, seen, anchor, 1)) pushed++;
      } else if (LAUNCH_TEXT_RE.test(text) || /^(lab|packet\s*tracer|activity)\b/i.test(text)) {
        if (pushTarget(targets, seen, anchor, 2)) pushed++;
      }
    }

    const buttons = (deepHtmlSearch(block, 'button, [role="button"]', false, Infinity) || []).filter(Boolean);
    for (const button of buttons) {
      const text = norm(button.textContent || button.getAttribute?.('aria-label'));
      if (!text || text.length > 60) continue;
      if (!LAUNCH_TEXT_RE.test(text) && !/\b(lab|file|document|activity)\b/i.test(text)) continue;
      if (button.type === 'submit' || button.disabled) continue;
      if (pushTarget(targets, seen, button, 3)) pushed++;
    }

    // Last resort for a block whose only affordance is a single plain anchor.
    if (pushed === 0 && anchors.length > 0) {
      pushTarget(targets, seen, anchors[0], 4);
    }
  }

  return targets;
}

/** Fallback for markup without block-view (older authoring output). */
function collectLooseTargets(root) {
  const targets = [];
  const seen = new Set();

  const els = deepHtmlSearch(root, 'a[href], button, [role="button"]', false, Infinity) || [];

  for (const el of els) {
    const text = norm(el.textContent || el.getAttribute?.('aria-label'));
    if (!text || text.length > 90) continue;
    if (!/\b(labs?|packet\s*tracer|activity)\b/i.test(text)) continue;
    if (!LAUNCH_TEXT_RE.test(text) && !/^(lab|packet\s*tracer|activity)\b/i.test(text)) continue;

    const href = el.getAttribute?.('href') || '';
    if (href && SKIP_HREF_RE.test(href)) continue;

    const container = closestAcrossShadow(el, '.component, [sgpulse-type="component"], block-view, .block');
    if (container && isAlreadyComplete(container)) continue;

    pushTarget(targets, seen, el, 5);
  }

  return targets;
}

/**
 * Fires the LMS click handler in place.
 *
 * `preventDefault` is applied only when the click would actually download or
 * navigate this tab away:
 *   • file links (`*.pdf`, `*.pka`, ...) or any `download` attribute — Chrome
 *     would download them, which is exactly the bug v1.2.2 fixes;
 *   • same-tab links — navigating would unload the module page and kill the
 *     walker.
 * A plain `target="_blank"` link to the lab player is left alone, so the real
 * lab opens in its own tab (the LMS marks the block complete there) while this
 * page keeps walking.
 */
function tapInPlace(el, { allowNewTab = false } = {}) {
  if (!el || !el.isConnected) return false;

  const prevent = (event) => {
    if (allowNewTab) return;
    try { event.preventDefault(); } catch (e) { }
  };

  try { el.addEventListener('click', prevent, { capture: true }); } catch (e) { }
  if (!allowNewTab) {
    try { document.addEventListener('click', prevent, { capture: true }); } catch (e) { }
  }

  const mouseOpts = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };

  try {
    try {
      el.dispatchEvent(new PointerEvent('pointerdown', { ...mouseOpts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    } catch (e) { }
    try { el.dispatchEvent(new MouseEvent('mousedown', mouseOpts)); } catch (e) { }
    try {
      el.dispatchEvent(new PointerEvent('pointerup', { ...mouseOpts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    } catch (e) { }
    try { el.dispatchEvent(new MouseEvent('mouseup', mouseOpts)); } catch (e) { }

    if (typeof el.click === 'function') el.click();
    else el.dispatchEvent(new MouseEvent('click', mouseOpts));

    return true;
  } catch (e) {
    return false;
  } finally {
    setTimeout(() => {
      try { el.removeEventListener('click', prevent, { capture: true }); } catch (e) { }
      try { document.removeEventListener('click', prevent, { capture: true }); } catch (e) { }
    }, 0);
  }
}

/** Clears the per-walk memory of already tapped labs. */
export function resetModuleFileHistory() {
  tapCounts.clear();
}

/**
 * @param {Element|Document} root  page-view to scan
 * @param {object} ctx             { isAbort, wait, log }
 * @returns {{ opened: number, tapped: number, candidates: number }}
 */
export async function openModuleFiles({ root, ctx } = {}) {
  if (!root) return { opened: 0, tapped: 0, candidates: 0 };

  const log = ctx?.log || ((msg, data) => console.log(`NetAcad Solver v${MODULE_FILES_VERSION}: ${msg}`, data ?? ''));
  const isAbort = ctx?.isAbort || (() => false);
  const wait = ctx?.wait || ((ms) => new Promise((resolve) => setTimeout(resolve, pace(ms))));

  let targets = collectBlockTargets(root);
  if (targets.length === 0) targets = collectLooseTargets(root);

  if (targets.length === 0) {
    log('no lab / activity launch control found on this page');
    return { opened: 0, tapped: 0, candidates: 0 };
  }

  let tapped = 0;

  for (const { el, rank } of targets) {
    if (isAbort() || tapped >= MAX_TAPS_PER_PASS) break;

    const href = el.getAttribute?.('href') || '';
    const label = norm(el.textContent || el.getAttribute?.('aria-label')).slice(0, 90);
    const key = href ? `href:${href}` : `el:${label}`;
    const count = tapCounts.get(key) || 0;

    if (count >= MAX_TAPS_PER_TARGET) continue;
    tapCounts.set(key, count + 1);

    // A non-file link that explicitly opens the lab in its own tab is a real
    // "open the lab" action: let that navigation happen. Only downloads and
    // same-tab navigations are suppressed.
    const isFile = FILE_EXT_RE.test(href) || el.hasAttribute?.('download');
    const opensInNewTab = (el.getAttribute?.('target') || '').toLowerCase() === '_blank';
    const allowNewTab = !isFile && opensInNewTab;

    try {
      el.scrollIntoView?.({ behavior: 'auto', block: 'center' });
    } catch (e) { }

    log(allowNewTab ? 'tapping lab / activity (opens its own tab)' : 'tapping lab / activity in place (no download)', {
      label,
      href: href.slice(0, 120),
      tag: el.tagName?.toLowerCase() || '',
      rank,
      attempt: count + 1
    });

    if (!tapInPlace(el, { allowNewTab })) {
      log('lab tap failed', { label });
      continue;
    }

    tapped++;
    await wait(TAP_SETTLE_MS);

    const block = closestAcrossShadow(el, BLOCK_SEL);
    if (block) {
      log('lab block complete after tap', { label, complete: isAlreadyComplete(block) });
    }
  }

  if (tapped > 0) log('lab taps sent', tapped);

  return { opened: tapped, tapped, candidates: targets.length };
}
