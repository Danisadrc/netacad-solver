import { deepHtmlSearch, getRoot } from "./domHelper.js";
import { onStealthModeChange } from "./stealth-manager.js";
import { runAutoSolveAdvanceLoop, stopSolveAllLoop } from "./solve-all-engine.js";
import { pace } from "./pacing.js";

const browser = chrome;
const WALKER_VERSION = '1.6.0';

/**
 * The CYU solver is loaded lazily on purpose. A static import meant that a
 * single missing/404 module (e.g. extension not reloaded after a manifest
 * change) killed this whole file, so the Module Walker never initialised.
 */
let cyuSolverPromise = null;

async function loadCyuSolver() {
  if (cyuSolverPromise) return cyuSolverPromise;

  cyuSolverPromise = (async () => {
    const hrefs = [];
    try { hrefs.push(browser.runtime.getURL('content/cyu-solver.js')); } catch (e) { }
    try { hrefs.push(new URL('./cyu-solver.js', import.meta.url).href); } catch (e) { }

    for (const href of hrefs) {
      try {
        const mod = await import(href);
        if (mod?.solveCheckYourUnderstandings) return mod;
      } catch (err) {
        console.warn(`NetAcad Solver v${WALKER_VERSION}: CYU module not loadable from ${href}`, err?.message || err);
      }
    }

    console.warn(
      `NetAcad Solver v${WALKER_VERSION}: running without the CYU solver. ` +
      'Reload the extension in chrome://extensions so content/cyu-solver.js is registered.'
    );
    return null;
  })();

  const mod = await cyuSolverPromise;
  if (!mod) cyuSolverPromise = null;
  return mod;
}

/** Local copy of the CYU-block test, so the walker never depends on the import. */
function looksLikeCyuContainer(el) {
  if (!el) return false;
  const block = closestAcrossShadow(el, 'block-view, [sgpulse-type="block"], .block, article-view');
  if (!block) return false;
  if (/check\s*your\s*understanding|quick\s*check|knowledge\s*check/i.test(block.textContent || '')) return true;

  const article = closestAcrossShadow(el, 'article-view');
  return !!(article && deepHtmlSearch(article, 'adaptive-start-screen-view, assessmentresults-view', false, Infinity).length);
}

/* ─── CYU auto-answer arming ────────────────────────────────────────────────
 * The actual watchdog lives in `cyu-solver.js` so every frame can run it.
 * Clicking "Start" often mounts the assessment a few seconds later, after the
 * walker already moved on, so answering must continue after the walk.
 */
async function armCyuWatchdog(maxMs) {
  const solver = await loadCyuSolver();
  if (!solver?.startCyuWatchdog) return;
  solver.setCyuWatchdogBusyCheck?.(() => isPageWalking);
  solver.armCyuAutoSolve(maxMs);
}

async function disarmCyuWatchdog() {
  const solver = await loadCyuSolver();
  solver?.disarmCyuAutoSolve?.();
}

const FORBIDDEN_WALKER_SELECTOR = [
  'a.download-file',
  'a[href$=".pka"]',
  'a[href$=".pdf"]',
  'a[target="_blank"]',
  'button.assessmentResults__retry-btn',
  '.js-assessment-retry-btn',
  'button#reset',
  '.btn__reset',
  '.btn__show-answer',
  '.btn__model-answer',
  '#skip-question',
  '#skip-all-question',
  '.abs__skip-button',
  '.abs__skip-all-button',
  '.meowcad-actions',
  '.meowcad-solve-btn'
].join(', ');

const NON_COMPLETABLE_TAGS = new Set(['blank-view', 'quicknav-view']);

let initialized = false;
let isPageWalking = false;
let abortRequested = false;
let activeWalkToken = 0;
const processedWalkIds = new Set();
const processedQuizStartButtons = new WeakSet();

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const shouldAbort = (token) => abortRequested || token !== activeWalkToken || !isPageWalking;

/* Setiap jeda worker halaman lewat `pace()` → seluruh navigasi, scroll, dan
 * sweep kuis ikut melambat. Klik yang terlalu cepat tidak dicatat NetAcad. */
const abortableSleep = async (ms, token) => {
  const total = pace(ms);
  const step = 80;
  let elapsed = 0;
  while (elapsed < total) {
    if (shouldAbort(token)) return false;
    const wait = Math.min(step, total - elapsed);
    await sleep(wait);
    elapsed += wait;
  }
  return !shouldAbort(token);
};

function closestAcrossShadow(el, selector) {
  let current = el;
  while (current) {
    if (typeof current.closest === 'function') {
      const match = current.closest(selector);
      if (match) return match;
    }
    const root = current.getRootNode ? current.getRootNode() : null;
    if (root && root.host) {
      current = root.host;
    } else {
      break;
    }
  }
  return null;
}

/**
 * Strict safety guard: never click download links (.pka / .pdf / target="_blank")
 * or quiz Reset / Retry / Show Answer buttons.
 */
export function isForbiddenWalkerElement(el) {
  if (!el) return true;
  if (el.matches?.(FORBIDDEN_WALKER_SELECTOR) || closestAcrossShadow(el, FORBIDDEN_WALKER_SELECTOR)) {
    return true;
  }

  const tag = el.tagName?.toLowerCase() || '';
  if (tag === 'a') {
    const href = (el.getAttribute?.('href') || '').toLowerCase();
    const target = (el.getAttribute?.('target') || '').toLowerCase();
    if (target === '_blank' || href.endsWith('.pka') || href.endsWith('.pdf') || href.includes('.pka?') || href.includes('.pdf?')) {
      return true;
    }
  }

  const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  if (/^(reset|retry|try\s*again|show\s*(correct\s*)?answer)$/i.test(text)) {
    return true;
  }

  return false;
}

export function isComponentComplete(compEl) {
  if (!compEl) return true;
  if (compEl.classList?.contains('is-complete')) return true;

  const innerComplete = deepHtmlSearch(compEl, '.component.is-complete, .component__inner.is-complete');
  if (innerComplete) return true;

  const parentBlock = closestAcrossShadow(compEl, '.block');
  if (parentBlock?.classList?.contains('is-complete')) return true;

  return false;
}

function safeClick(el) {
  if (!el || !el.isConnected || isForbiddenWalkerElement(el)) return false;
  if (el.disabled || el.getAttribute?.('aria-disabled') === 'true' || el.classList?.contains('is-disabled')) {
    return false;
  }

  try {
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'auto', block: 'center' });
    }
  } catch (e) { }

  /* Klik dengan jejak event manusia kalau tersedia. */
  try {
    if (window.NACHuman?.click) {
      if (window.NACHuman.click(el)) return true;
    }
  } catch (e) { }

  if (typeof el.click === 'function') {
    el.click();
  } else {
    el.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window })
    );
  }
  return true;
}

function isElementVisible(el) {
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

function isProgressCheckAlertVisible() {
  const alerts = deepHtmlSearch(document, '[role="alert"], .loading-message, sgpulse-loader', false, Infinity);
  for (const el of alerts) {
    const txt = (el?.textContent || '').trim();
    if (/checking\s+for\s+course\s+progress/i.test(txt)) {
      try {
        const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
        if (!style || (style.display !== 'none' && style.visibility !== 'hidden')) {
          return true;
        }
      } catch (e) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Waits until `<page-view>` is mounted with content blocks and any initial progress alert clears.
 */
async function waitForPageReady(token) {
  const start = Date.now();
  while (Date.now() - start < 5000) {
    if (shouldAbort(token)) return null;
    const pageView = deepHtmlSearch(document, 'page-view');
    const hasContent = pageView && (
      deepHtmlSearch(pageView, 'block-view') ||
      deepHtmlSearch(pageView, '.component')
    );
    if (hasContent && !isProgressCheckAlertVisible()) {
      return pageView;
    }
    await sleep(180);
  }
  return deepHtmlSearch(document, 'page-view');
}

/**
 * Step A: Natural step-scroll across `document.documentElement` to trigger Adapt `inview` completion.
 */
async function performNaturalStepScroll(pageView, token) {
  const docEl = document.documentElement;
  const viewH = window.innerHeight || 700;
  const stepPx = Math.max(200, Math.floor(viewH * 0.6));

  /* Bacaan manusiawi: scroll bertahap dengan jeda acak + gerak mouse.
     Adapt/xAPI mencatat "content viewed" dari pola ini (bukan dari lompatan
     scrollTop sebesar 60% layar tiap 260 ms). */
  let humanRead = false;
  try {
    if (window.NACHuman?.read) {
      humanRead = await window.NACHuman.read({ maxMs: 20000 });
      console.log(`NetAcad Solver v${WALKER_VERSION}: human read pass`, { reachedBottom: humanRead });
    }
  } catch (e) { }
  if (shouldAbort(token)) return;
  if (humanRead) {
    await abortableSleep(700, token);
  }

  if (docEl && !humanRead) {
    const totalHeight = Math.max(docEl.scrollHeight || 0, document.body?.scrollHeight || 0);
    const deadline = Date.now() + 20000;
    let y = 0;

    while (y <= totalHeight && Date.now() < deadline) {
      if (shouldAbort(token)) return;
      try {
        docEl.scrollTop = y;
        if (typeof window.scrollTo === 'function') {
          window.scrollTo(0, y);
        }
      } catch (e) { }
      if (!(await abortableSleep(260, token))) return;
      y += stepPx;
    }

    if (Date.now() >= deadline && y <= totalHeight) {
      console.warn(
        `NetAcad Solver v${WALKER_VERSION}: natural scroll capped at 20s`,
        { reached: y, totalHeight }
      );
    }

    // Ensure bottom is reached
    try {
      docEl.scrollTop = totalHeight;
      if (typeof window.scrollTo === 'function') {
        window.scrollTo(0, totalHeight);
      }
    } catch (e) { }
    await abortableSleep(280, token);
  }

  // Also explicitly bring any still-incomplete block/component into view
  if (pageView && !shouldAbort(token)) {
    const incompleteBlocks = deepHtmlSearch(pageView, '.block:not(.is-complete), .component:not(.is-complete)', false, Infinity);
    for (const el of incompleteBlocks) {
      if (shouldAbort(token)) return;
      try {
        el.scrollIntoView?.({ behavior: 'auto', block: 'center' });
      } catch (e) { }
      await abortableSleep(120, token);
    }
  }
}

/**
 * Returns true when a tab (button, inner label, or child) is already visited.
 */
function isTabVisited(el) {
  if (!el) return false;
  if (el.classList?.contains('is-visited')) return true;

  const innerEls = deepHtmlSearch(el, '.tabs__nav-item-btn-inner', false, Infinity);
  if (innerEls.some(inner => inner.classList?.contains('is-visited'))) return true;

  if (deepHtmlSearch(el, '.is-visited', false, Infinity).length > 0) return true;

  let current = el.parentElement;
  for (let depth = 0; current && depth < 3; depth++) {
    if (current.classList?.contains('is-visited')) return true;
    current = current.parentElement;
  }
  return false;
}

/** Returns true when this tab is the currently selected one. */
function isTabSelected(el) {
  if (!el) return false;
  return el.classList?.contains('isSelected') ||
    el.classList?.contains('is-selected') ||
    el.getAttribute?.('aria-selected') === 'true';
}

async function waitForTabSelected(button, timeoutMs, token) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (shouldAbort(token)) return false;
    if (isTabSelected(button)) return true;
    await abortableSleep(120, token);
  }
  return isTabSelected(button);
}

/** Resolves the real tab button for a label / child element. */
function resolveTabButton(el) {
  if (!el) return null;
  if (el.matches?.('button, [role="tab"]')) return el;
  return closestAcrossShadow(el, 'button, [role="tab"]') ||
    (el.matches?.('.tabs__nav-item-btn-inner') ? el : null);
}

/** Collects every step-tab button on the page, across Shadow DOM and iframes. */
function collectTabButtons(root = document) {
  const found = deepHtmlSearch(
    root,
    [
      'button.tabs__nav-item-btn',
      'button.js-tabs-nav-item-btn-click',
      '.tabs__nav-item-btn-inner'
    ].join(', '),
    false,
    Infinity
  );

  const buttons = [];
  const seen = new Set();

  for (const el of found) {
    const button = resolveTabButton(el);
    if (!button || seen.has(button) || !button.isConnected) continue;

    // Only touch tabs that belong to a tabs component, so unrelated shell
    // tabs (course navigation, dialogs) are never clicked.
    const hasTabClass = button.matches?.(
      '.tabs__nav-item-btn, .js-tabs-nav-item-btn-click, .tabs__nav-item-btn-inner'
    );
    const inTabsComponent = !!closestAcrossShadow(
      button,
      'tabs-view, .tabs, [role="tablist"]'
    );
    if (!hasTabClass && !inTabsComponent) continue;

    seen.add(button);
    buttons.push(button);
  }

  return buttons;
}

/** Finds the panel controlled by a tab (works across Shadow DOM). */
function findTabPanel(button) {
  const panelId = button.getAttribute?.('aria-controls');
  if (panelId) {
    try {
      const byId = deepHtmlSearch(document, `#${CSS.escape(panelId)}`);
      if (byId) return byId;
    } catch (e) { }
  }

  const host = closestAcrossShadow(button, 'tabs-view, .component, .tabs') || button.parentElement;
  if (!host) return null;

  // Prefer the panel that is actually active. Returning the outer
  // `.tabs__content` wrapper would make every tab complete all panels again.
  const activePanel = deepHtmlSearch(
    host,
    '.tabs__content-item.is-active, .tabs__content-item.isSelected, .tabs__content-item[aria-hidden="false"], [role="tabpanel"]:not([hidden])'
  );
  if (activePanel) return activePanel;

  return deepHtmlSearch(
    host,
    '.tabs__content-item.is-active, .tabs__content-item.isSelected, [role="tabpanel"], .tabs__content'
  );
}

/**
 * Dispatches a realistic mouse/pointer sequence then a click.
 * Some Cisco Lit steppers only react to events on the inner label.
 */
function dispatchTabClick(el) {
  if (!el) return;
  const mouseOpts = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };

  try {
    el.dispatchEvent(new PointerEvent('pointerdown', {
      ...mouseOpts, pointerId: 1, pointerType: 'mouse', isPrimary: true
    }));
  } catch (e) { }
  try { el.dispatchEvent(new MouseEvent('mousedown', mouseOpts)); } catch (e) { }
  try {
    el.dispatchEvent(new PointerEvent('pointerup', {
      ...mouseOpts, pointerId: 1, pointerType: 'mouse', isPrimary: true
    }));
  } catch (e) { }
  try { el.dispatchEvent(new MouseEvent('mouseup', mouseOpts)); } catch (e) { }

  try {
    if (typeof el.click === 'function') el.click();
    else el.dispatchEvent(new MouseEvent('click', mouseOpts));
  } catch (e) { }
}

async function waitForTabVisited(button, timeoutMs, token) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (shouldAbort(token)) return false;
    if (isTabVisited(button)) return true;
    await abortableSleep(120, token);
  }
  return isTabVisited(button);
}

/**
 * Clicks one step tab and waits until it becomes the selected tab.
 * Visits (`is-visited`) can persist from previous runs, so selection is the
 * reliable signal that the click actually opened this step's panel.
 */
async function activateTabButton(button, token) {
  if (!button?.isConnected || isForbiddenWalkerElement(button)) return false;

  const label = button.querySelector?.('.tabs__nav-item-btn-inner') || button;
  const labelText = (button.textContent || '').replace(/\s+/g, ' ').trim();
  console.log(`NetAcad Solver v${WALKER_VERSION}: activating tab`, labelText);

  try {
    label.scrollIntoView?.({ behavior: 'auto', block: 'center' });
  } catch (e) { }
  await abortableSleep(120, token);
  if (shouldAbort(token)) return false;

  dispatchTabClick(label);
  await abortableSleep(150, token);

  // Bring the opened panel into view so the visit gets registered.
  const panel = findTabPanel(button);
  if (panel) {
    try {
      panel.scrollIntoView?.({ behavior: 'auto', block: 'center' });
    } catch (e) { }
  }

  if (await waitForTabSelected(button, 1200, token)) {
    await abortableSleep(150, token);
    console.log(`NetAcad Solver v${WALKER_VERSION}: tab selected`, labelText);
    return true;
  }

  // Fallback: click the button itself. Lit may have re-rendered after the
  // first click, so only do this when the original node is still mounted.
  if (button.isConnected && label !== button) {
    dispatchTabClick(button);
    const fallbackPanel = findTabPanel(button);
    if (fallbackPanel) {
      try {
        fallbackPanel.scrollIntoView?.({ behavior: 'auto', block: 'center' });
      } catch (e) { }
    }
  }

  const selected = await waitForTabSelected(button, 1200, token);
  await abortableSleep(150, token);
  console.log(`NetAcad Solver v${WALKER_VERSION}: tab select result`, labelText, selected);
  return selected;
}

/* ─── module files (Lab / Activity) ──────────────────────────────────────── */

let moduleFilesPromise = null;

async function loadModuleFiles() {
  if (moduleFilesPromise) return moduleFilesPromise;

  moduleFilesPromise = (async () => {
    const hrefs = [];
    try { hrefs.push(browser.runtime.getURL('content/module-files.js')); } catch (e) { }
    try { hrefs.push(new URL('./module-files.js', import.meta.url).href); } catch (e) { }

    for (const href of hrefs) {
      try {
        const mod = await import(href);
        if (mod?.openModuleFiles) return mod;
      } catch (err) {
        console.warn(`NetAcad Solver v${WALKER_VERSION}: module-files not loadable from ${href}`, err?.message || err);
      }
    }

    console.warn(
      `NetAcad Solver v${WALKER_VERSION}: running without the module file opener. ` +
      'Reload the extension in chrome://extensions so content/module-files.js is registered.'
    );
    return null;
  })();

  const mod = await moduleFilesPromise;
  if (!mod) moduleFilesPromise = null;
  return mod;
}

/**
 * Taps (in place) the launch control of every Lab / Activity block so NetAcad
 * records the activity as viewed. Nothing is downloaded and no tab is opened:
 * the real work lives in `module-files.js`.
 */
async function openModuleFiles(root, token) {
  if (!root) return 0;

  const mod = await loadModuleFiles();
  if (!mod) return 0;

  const result = await mod.openModuleFiles({
    root,
    ctx: {
      isAbort: () => shouldAbort(token),
      wait: (ms) => abortableSleep(ms, token),
      log: (msg, data) => console.log(`NetAcad Solver v${WALKER_VERSION}: ${msg}`, data ?? '')
    }
  });

  return result?.opened || 0;
}

/**
 * Completes every supported interactive component inside a root element.
 * Used both for the whole page and for each tab panel.
 */
async function completeContentIn(root, token) {
  if (!root || shouldAbort(token)) return;

  const componentCount = deepHtmlSearch(root, '.component', false, Infinity).length;
  console.log(
    `NetAcad Solver v${WALKER_VERSION}: content sweep`,
    {
      root: root.tagName?.toLowerCase() || 'unknown',
      className: String(root.className || '').slice(0, 80),
      components: componentCount
    }
  );

  const genericInteractiveList = deepHtmlSearch(
    root,
    'accordion-view, .component.accordion, flipcard-view, .component.flipcard, hotgraphic-view, .component.hotgraphic, narrative-view, .component.narrative, reveal-view, .component.reveal',
    false,
    Infinity
  );
  for (const widget of genericInteractiveList) {
    if (shouldAbort(token)) return;
    if (!isComponentComplete(widget)) {
      await completeGenericInteractive(widget, token);
    }
  }

  const syntaxList = deepHtmlSearch(root, 'syntax-checker-view, .component.syntax-checker', false, Infinity);
  for (const sc of syntaxList) {
    if (shouldAbort(token)) return;
    if (!isComponentComplete(sc)) {
      await completeSyntaxChecker(sc, token);
    }
  }

  const mediaList = deepHtmlSearch(root, 'media-view, .component.media', false, Infinity);
  for (const media of mediaList) {
    if (shouldAbort(token)) return;
    if (!isComponentComplete(media)) {
      await completeVideoComponent(media, token);
    }
  }

  if (!shouldAbort(token)) {
    await completeModuleQuizzes(root, token);
  }
}

/**
 * Visits every not-yet-visited tab / Step 1-2-3 stepper on the page.
 * Re-queries the DOM on every pass because Lit re-renders the buttons after
 * each selection, and some steppers only enable the next step after the
 * previous one is marked visited.
 */
async function completeAllTabs(token, { force = false } = {}) {
  let buttons = collectTabButtons(document);

  // Tabs can render lazily; wait briefly if a tabs host exists.
  if (buttons.length === 0 && deepHtmlSearch(document, 'tabs-view, .component.tabs, .tabs')) {
    const start = Date.now();
    while (Date.now() - start < 2500 && !shouldAbort(token)) {
      await abortableSleep(200, token);
      buttons = collectTabButtons(document);
      if (buttons.length > 0) break;
    }
  }

  if (buttons.length === 0) {
    console.log(`NetAcad Solver v${WALKER_VERSION}: no step tabs detected on this page`);
    if (deepHtmlSearch(document, 'tabs-view, .component.tabs, .tabs')) {
      console.log(`NetAcad Solver v${WALKER_VERSION}: tab host found, but no step tab buttons matched`);
    }
    return;
  }

  console.log(
    `NetAcad Solver v${WALKER_VERSION}: step tabs found`,
    buttons.length,
    '(visited:', buttons.filter(isTabVisited).length + ')',
    'force:', force,
    buttons.map(btn => (btn.textContent || '').replace(/\s+/g, ' ').trim()).join(' | ')
  );

  for (let pass = 0; pass < 4; pass++) {
    if (shouldAbort(token)) return;

    const allButtons = collectTabButtons(document);
    // First pass of the first sweep clicks every tab even if `is-visited`
    // persisted from a previous run, because that flag does not mean the
    // step's panel content was completed.
    const pending = (force && pass === 0)
      ? allButtons
      : allButtons.filter(btn => !isTabVisited(btn));
    if (pending.length === 0) break;

    let activated = 0;
    for (const button of pending) {
      if (shouldAbort(token)) return;
      if (!button.isConnected) continue;

      const labelText = (button.textContent || '').replace(/\s+/g, ' ').trim();
      const selected = await activateTabButton(button, token);
      if (!selected && !isTabVisited(button)) continue;

      const panel = findTabPanel(button);
      if (panel) {
        console.log(`NetAcad Solver v${WALKER_VERSION}: completing tab panel`, labelText);
        await completeContentIn(panel, token);
        if (shouldAbort(token)) return;
      }

      const liveButton = collectTabButtons(document).find(
        btn => (btn.textContent || '').replace(/\s+/g, ' ').trim() === labelText
      ) || button;
      await waitForTabVisited(liveButton, 1200, token);
      if (selected || isTabVisited(liveButton)) activated++;
    }

    if (activated === 0) break;
    console.log(
      `NetAcad Solver v${WALKER_VERSION}: tab pass ${pass + 1}`,
      {
        pending: pending.length,
        activated,
        visited: collectTabButtons(document).filter(isTabVisited).length,
        total: collectTabButtons(document).length
      }
    );
    if (!(await abortableSleep(350, token))) return;
  }

  const remaining = collectTabButtons(document).filter(btn => !isTabVisited(btn));
  const total = collectTabButtons(document).length;
  console.log(
    `NetAcad Solver v${WALKER_VERSION}: step tabs ${total - remaining.length}/${total} marked visited`
  );
  if (remaining.length > 0) {
    console.warn(
      'NetAcad Solver: some step tabs could not be marked as visited:',
      remaining.map(btn => (btn.textContent || '').replace(/\s+/g, ' ').trim())
    );
  }
}

/**
 * ── Packet Tracer / Lab launcher ─────────────────────────────────────────────
 * Blok PT di NetAcad menampilkan dua tombol (buka aktivitas + unduh berkas) dan
 * baru dianggap "viewed" setelah keduanya diaktifkan — masing-masing membuka
 * tab baru. Walker tidak boleh membiarkan tab itu menumpuk, jadi:
 *   1. background di-arm (`ARM_POPUP_CLOSE`) selama beberapa detik;
 *   2. tombol diklik dengan tab baru DIIZINKAN (handler LMS tetap jalan dan
 *      mencatat completion);
 *   3. background langsung menutup tab yang muncul dari tab ini.
 */
const PT_CONTAINER_SEL = [
  'pt-activity',
  'pt-view',
  '[sgpulse-type="pt-activity"]',
  '[class*="pt-activity"]',
  '[class*="ptactivity"]',
  '[class*="packet-tracer"]',
  '[class*="packet_tracer"]',
  '[class*="packettracer"]'
].join(', ');

const PT_COMPONENT_SEL = 'component-view, .component, block-view, [sgpulse-type="block"]';
const PT_TITLE_RE = /\bpacket\s*tracer\b/i;
const PT_SKIP_RE = /^(reset|retry|try\s*again|show\s*answer|close|exit|back|finish|end)\b/i;

const ptTapped = new WeakSet();

const normText = (value) => (value == null ? '' : String(value)).replace(/\s+/g, ' ').trim();

function collectPtContainers(root) {
  const out = [];
  const seen = new Set();
  const push = (el) => {
    if (el && el.isConnected && !seen.has(el)) {
      seen.add(el);
      out.push(el);
    }
  };

  for (const el of deepHtmlSearch(root, PT_CONTAINER_SEL, false, Infinity) || []) push(el);

  // Komponen generik yang judulnya menyebut Packet Tracer (markup authoring baru
  // tidak selalu memakai tag `pt-activity`).
  for (const el of deepHtmlSearch(root, PT_COMPONENT_SEL, false, Infinity) || []) {
    if (PT_TITLE_RE.test(normText(el.textContent).slice(0, 600))) push(el);
  }

  return out;
}

/** Klik yang mengizinkan tab baru (kebalikan dari `safeClick`). */
function tapPtButton(el) {
  if (!el || !el.isConnected) return false;
  try { el.scrollIntoView?.({ behavior: 'auto', block: 'center' }); } catch (e) { }

  const opts = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  } catch (e) { }
  try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch (e) { }
  try {
    el.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  } catch (e) { }
  try { el.dispatchEvent(new MouseEvent('mouseup', opts)); } catch (e) { }

  try {
    if (typeof el.click === 'function') {
      el.click();
      return true;
    }
    return el.dispatchEvent(new MouseEvent('click', opts));
  } catch (e) {
    return false;
  }
}

async function armPopupClose(ttl, token) {
  if (!browser?.runtime?.id) return;
  try {
    await browser.runtime.sendMessage({ type: 'ARM_POPUP_CLOSE', ttl });
  } catch (e) { }
  // biarkan event loop sempat memproses pesan sebelum klik
  await abortableSleep(120, token);
}

/**
 * Aktifkan semua tombol blok Packet Tracer (buka + unduh) lalu biarkan
 * background menutup tab yang terbuka.
 * @returns {Promise<number>} jumlah tombol yang diklik
 */
async function completePacketTracers(root, token) {
  const containers = collectPtContainers(root);
  if (containers.length === 0) return 0;

  let tapped = 0;

  for (const container of containers) {
    if (shouldAbort(token)) break;

    const clickables = (deepHtmlSearch(container, 'button, a[href], [role="button"]', false, Infinity) || [])
      .filter((el) => el && el.isConnected && isElementVisible(el))
      .filter((el) => !el.disabled && el.getAttribute?.('aria-disabled') !== 'true');

    for (const btn of clickables) {
      if (shouldAbort(token)) break;
      if (ptTapped.has(btn)) continue;

      const label = normText(btn.textContent || btn.getAttribute?.('aria-label')).slice(0, 80);
      if (!label || label.length > 90) continue;
      if (PT_SKIP_RE.test(label)) continue;

      ptTapped.add(btn);
      await armPopupClose(12000, token);
      const ok = tapPtButton(btn);
      tapped++;
      console.log(`NetAcad Solver v${WALKER_VERSION}: packet tracer control tapped`, { label, ok });
      await abortableSleep(1700, token);
    }
  }

  if (tapped > 0) {
    console.log(`NetAcad Solver v${WALKER_VERSION}: packet tracer controls activated`, tapped);
  }
  return tapped;
}


const NOTIFY_CLOSE_SEL = '.notify__close-btn, .js-notify-close-btn, .hotgraphic-popup__close, .notify__btn';

/**
 * Cari tombol tutup notifikasi/popup.
 *
 * Hanya menyisir di dalam komponen itu sendiri dan di dalam host notifikasi
 * Adapt (`notify-view`, `.notify__popup`, `.hotgraphic-popup`). Dulu fungsi ini
 * memakai `deepHtmlSearch(document, ...)` sehingga pemindaian ikut menembus
 * shadow root player dan menemukan tombol Close milik course → course menutup
 * sendiri di tengah walk.
 *
 * @param {Element} comp komponen yang sedang diproses
 * @returns {Element|null}
 */
function findNotifyClose(comp) {
  const local = deepHtmlSearch(comp, NOTIFY_CLOSE_SEL);
  if (local) return local;

  const hosts = deepHtmlSearch(
    document,
    'notify-view, .notify__popup, .hotgraphic-popup',
    false,
    Infinity
  ) || [];

  for (const host of hosts) {
    if (!host || !host.isConnected) continue;
    const btn = deepHtmlSearch(host, NOTIFY_CLOSE_SEL);
    if (btn) return btn;
  }
  return null;
}

/**
 * Completes generic Adapt interactive widgets (Accordion, Flipcard, Hotgraphic, Narrative, Reveal).
 */
async function completeGenericInteractive(comp, token) {
  // Accordion
  const accBtns = deepHtmlSearch(comp, '.accordion__item-btn, .accordion-item-title', false, Infinity);
  for (const btn of accBtns) {
    if (shouldAbort(token) || isComponentComplete(comp)) return;
    if (btn.classList?.contains('is-visited')) continue;
    safeClick(btn);
    await abortableSleep(200, token);
  }

  // Flipcard
  const flipItems = deepHtmlSearch(comp, '.flipcard__item, .flipcard__item-front', false, Infinity);
  for (const item of flipItems) {
    if (shouldAbort(token) || isComponentComplete(comp)) return;
    if (item.classList?.contains('is-visited')) continue;
    safeClick(item);
    await abortableSleep(200, token);
  }

  // Hotgraphic
  const pins = deepHtmlSearch(comp, '.hotgraphic__pin, .hotgraphic__pin-btn', false, Infinity);
  for (const pin of pins) {
    if (shouldAbort(token) || isComponentComplete(comp)) return;
    if (pin.classList?.contains('is-visited')) continue;
    safeClick(pin);
    await abortableSleep(240, token);
    // Tutup popup hotgraphic — HANYA di dalam komponen itu sendiri atau di
    // dalam host notifikasi Adapt. Dulu selector ini dicari di SELURUH document
    // (ikut menembus shadow root player) sehingga bisa mengenai tombol Close
    // milik course → course menutup sendiri.
    const closeBtn = findNotifyClose(comp);
    if (closeBtn) {
      safeClick(closeBtn);
      await abortableSleep(180, token);
    }
  }

  // Narrative
  const narrativeRight = deepHtmlSearch(comp, '.narrative__controls-right, .narrative__controls--right');
  if (narrativeRight && !isComponentComplete(comp)) {
    for (let step = 0; step < 20; step++) {
      if (shouldAbort(token) || isComponentComplete(comp)) return;
      if (narrativeRight.disabled || narrativeRight.classList?.contains('is-disabled')) break;
      safeClick(narrativeRight);
      await abortableSleep(220, token);
    }
  }

  // Reveal
  const revealBtns = deepHtmlSearch(comp, '.reveal__widget-button, .reveal-widget-control', false, Infinity);
  for (const btn of revealBtns) {
    if (shouldAbort(token) || isComponentComplete(comp)) return;
    safeClick(btn);
    await abortableSleep(220, token);
  }
}

/**
 * Completes Syntax Checker (`<syntax-checker-view>`) by clicking `button#showall` (never `#reset`).
 */
async function completeSyntaxChecker(comp, token) {
  if (isComponentComplete(comp)) return;
  const showAllBtn = deepHtmlSearch(comp, 'activity-buttons button#showall, button#showall');
  if (showAllBtn && !isForbiddenWalkerElement(showAllBtn)) {
    safeClick(showAllBtn);
    await abortableSleep(350, token);
  }
}

/**
 * Completes Video (`<media-view>`) if not already `.is-complete` after scroll.
 */
async function completeVideoComponent(comp, token) {
  if (isComponentComplete(comp)) return;

  const startTime = Date.now();
  const playBtn = deepHtmlSearch(comp, 'button.vjs-big-play-button');
  if (playBtn) {
    safeClick(playBtn);
    await abortableSleep(250, token);
  }

  let video = deepHtmlSearch(comp, 'video');
  while (!video && Date.now() - startTime < 2000) {
    if (shouldAbort(token) || isComponentComplete(comp)) return;
    await sleep(150);
    video = deepHtmlSearch(comp, 'video');
  }

  if (video) {
    try {
      video.muted = true;
      if (typeof video.play === 'function') {
        await Promise.resolve(video.play()).catch(() => { });
      }
      // Wait briefly for finite duration metadata
      const metaStart = Date.now();
      while ((!Number.isFinite(video.duration) || video.duration <= 0) && Date.now() - metaStart < 1200) {
        if (shouldAbort(token) || isComponentComplete(comp)) return;
        await sleep(120);
      }
      if (Number.isFinite(video.duration) && video.duration > 0) {
        video.currentTime = Math.max(0, video.duration - 0.5);
      }
      video.dispatchEvent?.(new Event('timeupdate', { bubbles: true }));
      video.dispatchEvent?.(new Event('ended', { bubbles: true }));
    } catch (e) { }
  }

  while (!isComponentComplete(comp) && Date.now() - startTime < 4000) {
    if (shouldAbort(token)) return;
    await sleep(200);
  }
}

/**
 * Completes Check Your Understanding & Module Quiz inside a material module
 * using `runAutoSolveAdvanceLoop({ managedByWalker: true })`.
 */
async function completeModuleQuizzes(pageView, token) {
  // Check for incomplete assessment articles or quiz components
  let quizHosts = deepHtmlSearch(
    pageView,
    'article-view.abs, mcq-view, matching-view, object-matching-view, association-view, ordering-view, adaptive-start-screen-view',
    false,
    Infinity
  );

  // Dedicated Check Your Understanding pass: Start -> answer -> Submit ->
  // close the result screen -> verify `.is-complete`. It runs independently of
  // the injected Solve buttons, so a CYU can never stall the walker again.
  //
  // Batas waktu: kalau bank jawaban kosong (tidak ada kunci jawaban sama
  // sekali), sapuan kuis hanya diberi waktu pendek. Sebelum ini kuis tanpa
  // data membuat walker duduk di halaman yang sama sampai shell menyerah —
  // terlihat seperti "stuck" di Question 1.
  let bankInfo = { bank: 0, components: 0 };
  try {
    const stats = window.NACBank?.stats?.();
    if (stats) bankInfo = { bank: stats.bank || 0, components: stats.components || 0 };
  } catch (e) { }

  // Anggaran ikut diskalakan `pace()`: pada mode lambat setiap jeda 2.4× lebih
  // panjang, jadi anggaran tetap (yang dulu 180 s) akan habis sebelum kuis
  // selesai — walker kembali terlihat "stuck".
  const hasAnswerData = bankInfo.bank > 0 || bankInfo.components > 0;
  const quizBudgetMs = pace(hasAnswerData ? 90000 : 25000);
  const quizDeadline = Date.now() + quizBudgetMs;
  const quizExpired = () => Date.now() > quizDeadline;

  if (!hasAnswerData) {
    console.warn(
      `NetAcad Solver v${WALKER_VERSION}: bank jawaban kosong — kuis tidak bisa dijawab, ` +
      `halaman diserahkan setelah ${Math.round(quizBudgetMs / 1000)}s`,
      bankInfo
    );
  }

  let cyuResult = { handled: 0, completed: 0, blocked: 0 };
  try {
    const cyuSolver = await loadCyuSolver();
    if (cyuSolver) {
      cyuResult = await cyuSolver.solveCheckYourUnderstandings({
        root: pageView,
        ctx: {
          isAbort: () => shouldAbort(token) || quizExpired(),
          wait: (ms) => abortableSleep(ms, token),
          log: (msg, data) => console.log(`NetAcad Solver v${WALKER_VERSION}: ${msg}`, data ?? '')
        }
      });
    }
  } catch (err) {
    console.warn('NetAcad Solver: CYU solver failed', err);
  }

  if (shouldAbort(token)) return;

  if (cyuResult.handled > 0) {
    console.log(`NetAcad Solver v${WALKER_VERSION}: CYU sweep`, {
      handled: cyuResult.handled,
      completed: cyuResult.completed,
      blocked: cyuResult.blocked
    });
    // The DOM changed while the CYU was answered / closed, so refresh hosts.
    quizHosts = deepHtmlSearch(
      pageView,
      'article-view.abs, mcq-view, matching-view, object-matching-view, association-view, ordering-view, adaptive-start-screen-view',
      false,
      Infinity
    );
  }

  if (quizHosts.length === 0 && cyuResult.handled === 0) return;

  // A CYU that could not be completed is quarantined for this page (cyu-solver
  // keeps a per-page attempt registry). Do not pay the 6s button wait over and
  // over again for it on every tab pass -- that is what looked like an endless
  // scroll loop.
  if ((cyuResult.handled > 0 || cyuResult.blocked > 0) && cyuResult.completed === 0) {
    console.warn(
      `NetAcad Solver v${WALKER_VERSION}: CYU not completed; skipping the generic quiz sweep to avoid a loop`,
      cyuResult.blocked
    );
    return;
  }

  // Skip if all assessment results are already complete
  const resultsViews = deepHtmlSearch(pageView, 'assessmentresults-view', false, Infinity);
  const allQuizzesComplete = quizHosts.every(host => {
    if (host.tagName?.toLowerCase() === 'adaptive-start-screen-view') {
      const parentArticle = closestAcrossShadow(host, 'article-view, .article');
      return parentArticle ? isComponentComplete(parentArticle) : false;
    }
    return isComponentComplete(host);
  });
  if (allQuizzesComplete && resultsViews.every(isComponentComplete)) return;

  // Click Start button on `<adaptive-start-screen-view>` ONLY for incomplete in-module quizzes (never Exam)
  const startScreens = deepHtmlSearch(pageView, 'adaptive-start-screen-view', false, Infinity);
  let startedCount = 0;
  for (const screen of startScreens) {
    if (shouldAbort(token)) return;
    const parentArticle = closestAcrossShadow(screen, 'article-view, .article');
    if (parentArticle && isComponentComplete(parentArticle)) continue;

    const startBtn = deepHtmlSearch(screen, 'div.start-button.start[role="button"], .start-button.start');
    if (startBtn && startBtn.isConnected && !processedQuizStartButtons.has(startBtn)) {
      processedQuizStartButtons.add(startBtn);
      safeClick(startBtn);
      startedCount++;
      await abortableSleep(900, token);
    }
  }

  // Check Your Understanding often uses the same Start button outside an
  // adaptive-start-screen-view. Match any visible Start/Begin button so we do
  // not depend on a specific class name.
  const genericStartButtons = deepHtmlSearch(
    pageView,
    'button, [role="button"], .start-button',
    false,
    Infinity
  );
  for (const btn of genericStartButtons) {
    if (shouldAbort(token)) return;
    if (processedQuizStartButtons.has(btn) || !isElementVisible(btn)) continue;
    if (closestAcrossShadow(btn, 'adaptive-start-screen-view')) continue;

    const text = (btn.textContent || '').replace(/\s+/g, ' ').trim();
    if (!/^(start|begin)\b/i.test(text)) continue;

    // Only click Start buttons that actually belong to a Check Your
    // Understanding block. A page-wide "Start" sweep also hit video/accordion
    // controls and made the walker jump around on the CYU page.
    if (!looksLikeCyuContainer(btn)) {
      console.log(`NetAcad Solver v${WALKER_VERSION}: ignoring non-CYU start button`, text);
      continue;
    }

    processedQuizStartButtons.add(btn);
    console.log(`NetAcad Solver v${WALKER_VERSION}: clicking quiz start`, text);
    safeClick(btn);
    startedCount++;
    await abortableSleep(900, token);
  }

  if (shouldAbort(token)) return;

  console.log(
    `NetAcad Solver v${WALKER_VERSION}: quiz sweep`,
    {
      hosts: quizHosts.length,
      allComplete: allQuizzesComplete,
      startButtons: genericStartButtons.length,
      started: startedCount
    }
  );

  // Wait up to 6s for ui-manager / visual-extractor to inject Solve buttons
  const waitStart = Date.now();
  let nativeBtns = [];
  let visualBtns = [];
  while (Date.now() - waitStart < 6000) {
    if (shouldAbort(token)) return;
    nativeBtns = deepHtmlSearch(document, '[id^="meowcad-actions-"] button[data-meowcad-role="solve"]', false, Infinity);
    visualBtns = deepHtmlSearch(document, '.visual-extractor-actions button[data-meowcad-role="solve"]', false, Infinity);
    if (nativeBtns.length > 0 || visualBtns.length > 0) break;
    await sleep(180);
  }

  if (shouldAbort(token)) return;

  console.log(
    `NetAcad Solver v${WALKER_VERSION}: quiz solve buttons`,
    { native: nativeBtns.length, visual: visualBtns.length }
  );

  if (nativeBtns.length > 0) {
    await runAutoSolveAdvanceLoop({
      buttonSelector: '[id^="meowcad-actions-"] button[data-meowcad-role="solve"]',
      isAiModeResolver: async () => {
        try {
          const res = await browser.storage.local.get(['aiModeEnabled']);
          return !!res?.aiModeEnabled;
        } catch (e) {
          return false;
        }
      },
      skipIfNativePresent: false,
      managedByWalker: true
    });
  } else if (visualBtns.length > 0) {
    await runAutoSolveAdvanceLoop({
      buttonSelector: '.visual-extractor-actions button[data-meowcad-role="solve"]',
      isAiModeResolver: async () => true,
      skipIfNativePresent: true,
      managedByWalker: true
    });
  }
}

function countRemainingIncompleteComponents(pageView) {
  if (!pageView) return 0;
  const comps = deepHtmlSearch(pageView, '.component, [sgpulse-type="component"]', false, Infinity);
  const seen = new Set();
  let remaining = 0;

  for (const el of comps) {
    const tag = el.tagName?.toLowerCase() || '';
    if (NON_COMPLETABLE_TAGS.has(tag)) continue;

    // Deduplicate host vs inner `.component` wrapper
    const idKey = el.getAttribute?.('modelid') || el.getAttribute?.('data-socialgoodpulse-id') || el;
    if (seen.has(idKey)) continue;
    seen.add(idKey);

    if (!isComponentComplete(el)) {
      remaining++;
    }
  }
  return remaining;
}

export function stopPageWalker() {
  abortRequested = true;
  activeWalkToken++;
  isPageWalking = false;
  disarmCyuWatchdog().catch?.(() => { });
  stopSolveAllLoop('', true);
}

/**
 * Walks the current Adapt `<page-view>` inside the Course content iframe and sends PAGE_WALK_DONE.
 */
export async function walkCurrentPage({ walkId, isMaterialModule = true } = {}) {
  const frameKind = window === window.top ? 'top frame' : 'child frame';
  console.log(
    `NetAcad Solver v${WALKER_VERSION}: walk requested in ${frameKind}`,
    walkId,
    window.location.href
  );

  // Course content lives in the authoring-resources iframe on the new NetAcad
  // player. The top LMS shell also exposes page-view/tab components, so
  // walking it would click Course Outline / Resources and break the module.
  if (window === window.top) {
    console.log(`NetAcad Solver v${WALKER_VERSION}: skipping top frame; course content is in a child frame`);
    return null;
  }

  const getWalkTarget = () => ({
    appRoot: document.querySelector('app-root'),
    pageView: deepHtmlSearch(document, 'page-view'),
    tabs: collectTabButtons(document).length
  });

  let target = getWalkTarget();
  if (!target.appRoot && !target.pageView && target.tabs === 0) {
    const start = Date.now();
    while (Date.now() - start < 2500) {
      await sleep(150);
      target = getWalkTarget();
      if (target.appRoot || target.pageView || target.tabs > 0) break;
    }
  }

  console.log(
    `NetAcad Solver v${WALKER_VERSION}: walk target`,
    {
      appRoot: !!target.appRoot,
      pageView: !!target.pageView,
      tabs: target.tabs,
      labels: collectTabButtons(document)
        .map(btn => (btn.textContent || '').replace(/\s+/g, ' ').trim())
        .slice(0, 10)
        .join(' | '),
      topFrame: window === window.top
    }
  );

  if (!target.appRoot && !target.pageView && target.tabs === 0) {
    console.log(`NetAcad Solver v${WALKER_VERSION}: no course content in this frame, skipping`);
    return null;
  }

  // Deduplicate resent walkId pings only after this frame is confirmed to
  // contain course content, so a frame that was still loading can retry.
  if (walkId && processedWalkIds.has(walkId)) {
    console.log(`NetAcad Solver v${WALKER_VERSION}: duplicate walkId ignored`, walkId);
    return null;
  }
  if (walkId) {
    processedWalkIds.add(walkId);
  }

  const sendDone = (payload) => {
    if (!browser?.runtime?.id) return;
    try {
      browser.runtime.sendMessage({
        type: 'PAGE_WALK_DONE',
        action: 'PAGE_WALK_DONE',
        walkId,
        ...payload
      }).catch?.(() => { });
    } catch (e) { }
  };

  // Extra guard: never run on standalone Checkpoint / Final Exams
  const focusRegion = document.querySelector('span#foucs_content[aria-label]');
  const focusLabel = focusRegion?.getAttribute?.('aria-label') || '';
  if (!isMaterialModule || /\b(checkpoint\s*exam|final\s*exam)\b/i.test(focusLabel)) {
    console.log(
      `NetAcad Solver v${WALKER_VERSION}: skipping exam/survey page`,
      { isMaterialModule, focusLabel }
    );
    const res = { allComplete: false, remainingCount: 0, aborted: true };
    sendDone(res);
    return res;
  }

  const token = ++activeWalkToken;
  isPageWalking = true;
  abortRequested = false;
  loadModuleFiles()
    .then((mod) => mod?.resetModuleFileHistory?.())
    .catch?.(() => { });

  /* Heartbeat ke shell: shell hanya memutus walk bila TIDAK ada kabar. Worker
     yang masih bekerja (kuis panjang, video, scroll) dulu diputus setelah
     timeout tetap dan terlihat "stuck" di halaman kuis. */
  let heartbeat = null;
  if (walkId && browser?.runtime?.id) {
    const beat = () => {
      try {
        browser.runtime.sendMessage({
          type: 'PAGE_WALK_PROGRESS',
          action: 'PAGE_WALK_PROGRESS',
          walkId
        }).catch?.(() => { });
      } catch (e) { }
    };
    beat();
    heartbeat = setInterval(beat, 5000);
  }

  try {
    const pageView = await waitForPageReady(token);
    console.log(
      `NetAcad Solver v${WALKER_VERSION}: page ready`,
      { pageView: !!pageView, tabs: collectTabButtons(document).length }
    );
    if (shouldAbort(token)) {
      const res = { allComplete: false, remainingCount: 0, aborted: true };
      sendDone(res);
      return res;
    }

    if (!pageView) {
      console.log(`NetAcad Solver v${WALKER_VERSION}: no page-view; continuing with tab sweep only`);
    }

    const contentRoot = pageView || document;

    // Step A: Visit Step 1/2/3 tabs first. The natural scroll can take a long
    // time on content-heavy pages, and the shell may time out before tabs run.
    await completeAllTabs(token, { force: true });

    // Step A2: Tap the Lab / Activity launch control immediately. A lab never
    // completes until its launch control was activated, and waiting until the
    // end of the walk meant a shell timeout could skip it entirely.
    await completePacketTracers(contentRoot, token);
    const earlyFiles = await openModuleFiles(contentRoot, token);
    if (earlyFiles > 0) {
      console.log(`NetAcad Solver v${WALKER_VERSION}: lab modules tapped early`, earlyFiles);
      await abortableSleep(1200, token);
    }

    if (shouldAbort(token)) {
      const res = { allComplete: false, remainingCount: 0, aborted: true };
      sendDone(res);
      return res;
    }

    // Step B: Natural step-scroll across documentElement (triggers Adapt inview)
    if (pageView) {
      const scrollStart = Date.now();
      await performNaturalStepScroll(pageView, token);
      console.log(
        `NetAcad Solver v${WALKER_VERSION}: natural scroll done`,
        {
          elapsedMs: Date.now() - scrollStart,
          scrollHeight: document.documentElement?.scrollHeight || 0,
          tabs: collectTabButtons(document).length
        }
      );
    }
    if (shouldAbort(token)) {
      const res = { allComplete: false, remainingCount: 0, aborted: true };
      sendDone(res);
      return res;
    }

    // Step C: Second tab sweep catches steps that rendered lazily during scroll.
    await completeAllTabs(token);
    if (shouldAbort(token)) {
      const res = { allComplete: false, remainingCount: 0, aborted: true };
      sendDone(res);
      return res;
    }

    // Step D: Complete interactive widgets, syntax checkers, videos, quizzes.
    await completeContentIn(contentRoot, token);

    // Step E: Final tab sweep in case quizzes unlocked further steps.
    await completeAllTabs(token);

    // Step F: Tap the material lab / activity launch controls. NetAcad marks a
    // Lab or Activity item as viewed only after its control was activated, so
    // a lab module could never reach 100% without this. Untuk Packet Tracer,
    // kedua tombol (buka + unduh) diaktifkan lalu tab barunya ditutup otomatis.
    await completePacketTracers(contentRoot, token);
    const openedFiles = await openModuleFiles(contentRoot, token);

    if (shouldAbort(token)) {
      const res = { allComplete: false, remainingCount: 0, aborted: true };
      sendDone(res);
      return res;
    }

    // Step C: Wait for xAPI to record `.is-complete`, then report back
    await abortableSleep(openedFiles > 0 ? 2000 : 800, token);
    const remainingCount = countRemainingIncompleteComponents(contentRoot);
    const result = {
      allComplete: remainingCount === 0,
      remainingCount,
      aborted: shouldAbort(token)
    };
    console.log(
      `NetAcad Solver v${WALKER_VERSION}: page walk finished`,
      { ...result, tabs: collectTabButtons(document).length }
    );
    sendDone(result);
    return result;
  } catch (err) {
    console.error('NetAcad Solver: Page Walker error', err);
    const res = { allComplete: false, remainingCount: 1, aborted: false, error: err?.message };
    sendDone(res);
    return res;
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    const wasAborted = abortRequested || token !== activeWalkToken;
    if (token === activeWalkToken) {
      isPageWalking = false;
    }
    /* Keep answering open assessments for a few minutes after the walk: an
       assessment player can mount long after Start was clicked.
       TAPI jangan pernah mem-arm lagi kalau walk ini dihentikan user: dulu
       `finally` selalu menyalakan watchdog, jadi setelah Hentikan kuis tetap
       dijawab tiap 3 detik — tombol stop seolah tidak berfungsi. */
    if (!wasAborted) {
      armCyuWatchdog().catch?.(() => { });
    }
  }
}

export function initModuleWalkerPage() {
  if (initialized) return;
  initialized = true;

  console.log(
    `NetAcad Solver v${WALKER_VERSION}: page walker loaded in`,
    window === window.top ? 'top frame' : 'course iframe',
    window.location.href
  );

  // Emergency shortcut: Escape inside iframe stops both page worker and shell orchestrator
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isPageWalking) {
      stopPageWalker();
      if (browser?.runtime?.id) {
        browser.storage.local.set({ isWalkingModule: false, walkerStatus: '' });
        browser.runtime.sendMessage({
          type: 'STOP_MODULE_WALKER',
          action: 'STOP_MODULE_WALKER',
          reason: 'Module Walker stopped (Escape).'
        }).catch?.(() => { });
      }
    }
  }, true);

  // Activating Stealth Mode (Alt + H) immediately stops worker silently
  onStealthModeChange((enabled) => {
    if (enabled && isPageWalking) {
      stopPageWalker();
    }
  });

  // Tell the CYU watchdog when a manual walk is running so both never fight
  // over the same quiz DOM. The solver is imported lazily on purpose: a missing
  // module must never break the page walker again.
  loadCyuSolver()
    .then((mod) => mod?.setCyuWatchdogBusyCheck?.(() => isPageWalking))
    .catch(() => { });

  if (browser?.runtime?.id) {
    browser.runtime.onMessage.addListener((req) => {
      const action = req?.action || req?.type;
      if (action === 'WALK_CURRENT_PAGE') {
        walkCurrentPage(req);
      } else if (action === 'STOP_MODULE_WALKER') {
        stopPageWalker();
      }
    });

    browser.storage.onChanged.addListener((changes, areaName) => {
      if (
        areaName === 'local' &&
        Object.prototype.hasOwnProperty.call(changes, 'isWalkingModule') &&
        changes.isWalkingModule.newValue === false &&
        isPageWalking
      ) {
        stopPageWalker();
      }
    });
  }

  window.addEventListener('beforeunload', () => {
    if (isPageWalking) {
      stopPageWalker();
    }
  });
}
