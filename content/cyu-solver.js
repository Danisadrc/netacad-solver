/**
 * Check Your Understanding (CYU) auto-solver.
 *
 * The generic Solve-All engine only works when a Solve button has been injected
 * into the question block (autoSolveEnabled) and it never closes the assessment
 * result screen. In-module CYU blocks therefore stayed "incomplete", which made
 * the Module Walker re-visit the same page forever.
 *
 * This module owns the whole CYU lifecycle:
 *   1. detect the CYU block / start screen
 *   2. click Start / Resume and wait for the assessment to mount
 *   3. answer every question (native components.json -> injected Solve button -> AI -> blind fallback)
 *   4. click Submit / Check **per question** -- the button is polled until the
 *      player enables it after accepting the answer (v1.2.2: a disabled Submit
 *      was previously filtered out, so the quiz was answered but never sent)
 *   5. dismiss the feedback panel (Continue / Next) and wait for the next
 *      question to mount before answering it
 *   6. click Continue / Close / Return on the results screen
 *   7. verify the block really became `.is-complete`
 *
 * Attempts are capped per page so a broken CYU can never lock the walker in a
 * loop: after MAX_SCOPE_ATTEMPTS the scope is logged and skipped.
 */

import { deepHtmlSearch } from './domHelper.js';
import { autoClickAiAnswer } from './ai-auto-clicker.js';
import { pace } from './pacing.js';

const browser = chrome;
const CYU_VERSION = '1.2.2';

const MAX_SCOPE_ATTEMPTS = 3;
const MAX_PASSES = 30;
const MAX_SUBMITS_PER_SCOPE = 20;
const CYU_TOTAL_BUDGET_MS = 120000;
const AI_REQUEST_TIMEOUT_MS = 25000;
const SUBMIT_ENABLE_TIMEOUT_MS = 3000;
const SUBMIT_RETRY_COOLDOWN_MS = 2000;
const SUBMIT_SETTLE_MS = 900;
const QUESTION_CHANGE_TIMEOUT_MS = 4500;
const ATTEMPT_STORAGE_KEY = 'netacadSolverCyuAttempts';

/* ─── selectors ──────────────────────────────────────────────────────────── */

const CYU_TITLE_RE = /check\s+your\s+understanding|quick\s+check|knowledge\s+check/i;
const EXAM_TITLE_RE = /checkpoint\s*exam|final\s*exam|practice\s*final|module\s*exam|end\s*of\s*course/i;

const QUESTION_HOST_SEL = [
  'mcq-view',
  'object-matching-view',
  'association-view',
  'ordering-view',
  'matching-view',
  'matching-dropdown-view',
  'fill-in-the-blank-view',
  'true-false-view',
  'true-false-question-view',
  'generic-activity-view',
  'assessment-question-view',
  'lib-assessment-question-view',
  'lib-question-view',
  'question-view',
  '[class*="question-view"]'
].join(', ');

const ASSESSMENT_HOST_SEL = `article-view, lib-assessment-player, assessment-player, adaptive-start-screen-view, assessmentresults-view, [sgpulse-type="component"], .component, ${QUESTION_HOST_SEL}`;

const START_TEXT_RE = /^(start|begin|open|launch|take\s+the\s+(quiz|check)|start\s+(the\s+)?(quiz|activity|assessment|check)|start\s+again|resume|resume\s+attempt|continue(\s+attempt)?|continue\s+where\s+you\s+left\s+off)$/i;
const SUBMIT_TEXT_RE =
  /^(submit|submit\s+(answer|response|attempt|question|quiz|my\s+answer)|check|check\s+(my\s+)?answers?|check\s+answer|verify|validate|confirm|save\s+answer|save\s+and\s+continue)$/i;
const NEXT_TEXT_RE = /^(next|next\s+question|continue\s+to\s+next)$/i;
const ADVANCE_TEXT_RE =
  /^(continue|done|finish|next(\s+question)?|view\s+results|return(\s+to\s+(the\s+)?(module|course|page|content|lesson))?|back(\s+to\s+(the\s+)?(module|course|page|content|lesson))?)$/i;
const CLOSE_TEXT_RE = /^(continue|done|close|finish|return(\s+to\s+(the\s+)?(module|course|page|content|lesson))?|back(\s+to\s+(the\s+)?(module|course|page|content|lesson))?|exit|ok|okay|view\s+results)$/i;
const DISMISS_TEXT_RE = /^(close|continue|ok|okay|got\s*it|done|dismiss|next)$/i;
const CONFIRM_TEXT_RE = /^(yes|ok|okay|confirm|submit|submit\s+answer|continue|proceed)$/i;

const DENY_TEXT_RE = /\b(reset|retry|try\s+again|show\s+(correct\s+|model\s+)?answer|hide\s+answer|skip|skip\s+all|finish\s+exam|submit\s+final|submit\s+assessment|submit\s+all|end\s+exam|complete\s+exam|turn\s+in|start\s+over|logout|sign\s*out|theme|fullscreen|accessibility)\b/i;

const SUBMIT_CLASS_SEL = '.submit-button, .btn__action, .js-btn-action, .buttons__action, .assessment-submit, .abs__submit-button, .article__btn-submit';
const OPTION_LABEL_SEL = '.mcq__item-label, .js-item-label, .mcq__item-text-inner';
const PROMPT_SEL = '.mcq__prompt, .prompt, .mcq__body-inner, .matching__body-inner, .component__body-inner, .question-text, .component__title';
const BUTTON_SEL =
  'button, [role="button"], input[type="submit"], input[type="button"], a.btn, a[class*="btn"], a[class*="button"], [class*="btn"], [class*="button"], .start-button, [role="tab"]';

/** Player chrome that may host the real Submit button outside the quiz block. */
const SUBMIT_CONTAINER_SEL = [
  'assessment-toolbar-view',
  '.assessment-toolbar',
  '.abs__toolbar',
  '.abs__footer',
  '.article__footer',
  'lib-assessment-player',
  'assessment-player',
  'article-view',
  QUESTION_HOST_SEL
].join(', ');

/** Any element that can represent a selectable answer option. */
const OPTION_PROBE_SEL =
  'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], [role="option"], ' +
  '.mcq__item, .mcq__item-label, .js-item-label, .mcq__item-text-inner';

/* ─── tiny DOM helpers ───────────────────────────────────────────────────── */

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

function isInsideScope(el, scope) {
  if (!el || !scope) return false;

  try {
    if (scope.contains?.(el)) return true;
  } catch (e) { }

  let current = el;
  while (current) {
    if (current === scope) return true;
    const root = current.getRootNode ? current.getRootNode() : null;
    if (root && root.host) current = root.host;
    else current = current.parentElement;
  }

  // Cross-frame: climb the frameElement chain so questions rendered inside a
  // same-origin <iframe> still count as belonging to this scope.
  let doc = el.ownerDocument;
  for (let hop = 0; hop < 5 && doc; hop++) {
    if (doc === scope || (scope.contains && doc.defaultView?.frameElement && scope.contains(doc.defaultView.frameElement))) {
      return true;
    }

    let frame = null;
    try {
      frame = doc.defaultView?.frameElement || null;
    } catch (e) {
      frame = null;
    }
    if (!frame) return false;
    if (frame === scope || scope.contains?.(frame)) return true;
    doc = frame.ownerDocument;
  }

  return false;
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

function isDisabled(el) {
  if (!el) return true;
  if (el.disabled) return true;
  if (el.getAttribute?.('aria-disabled') === 'true') return true;
  if (el.classList?.contains('is-disabled')) return true;
  return false;
}

function domClick(el) {
  if (!el || !el.isConnected) return false;

  /* Jejak "manusia" (pointerover → down → up → click + koordinat) dari
     content/humanize.js. NetAcad mencatat interaksi dari event inilah, bukan
     dari `element.click()` yang tidak punya koordinat. */
  try {
    if (window.NACHuman?.click) {
      const ok = window.NACHuman.click(el);
      if (ok) return true;
    }
  } catch (e) { }

  try {
    el.scrollIntoView?.({ behavior: 'auto', block: 'center' });
  } catch (e) { }

  const mouseOpts = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', { ...mouseOpts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  } catch (e) { }
  try { el.dispatchEvent(new MouseEvent('mousedown', mouseOpts)); } catch (e) { }
  try {
    el.dispatchEvent(new PointerEvent('pointerup', { ...mouseOpts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  } catch (e) { }
  try { el.dispatchEvent(new MouseEvent('mouseup', mouseOpts)); } catch (e) { }

  try {
    if (typeof el.click === 'function') el.click();
    else el.dispatchEvent(new MouseEvent('click', mouseOpts));
    return true;
  } catch (e) {
    return false;
  }
}

const isForbiddenText = (text) => DENY_TEXT_RE.test(text || '');

/* ─── settings ───────────────────────────────────────────────────────────── */

let cachedSettings = null;
let cachedAt = 0;

async function getSettings() {
  const now = Date.now();
  if (cachedSettings && now - cachedAt < 4000) return cachedSettings;
  try {
    cachedSettings = await new Promise((resolve) => {
      try {
        browser.storage.local.get(
          ['cyuAutoSolve', 'apiKey', 'aiModeEnabled', 'responseLogic'],
          (res) => resolve(res || {})
        );
      } catch (e) {
        resolve({});
      }
    });
  } catch (e) {
    cachedSettings = {};
  }
  cachedAt = now;
  return cachedSettings;
}

/* ─── attempt registry (loop guard) ──────────────────────────────────────── */

function pageKey() {
  const href = (window.location.href || '').split('#')[0];
  const hash = window.location.hash || '';
  return `${href}${hash}`.slice(0, 160);
}

function readAttempts() {
  try {
    const raw = sessionStorage.getItem(ATTEMPT_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeAttempts(map) {
  try {
    sessionStorage.setItem(ATTEMPT_STORAGE_KEY, JSON.stringify(map));
  } catch (e) { }
}

function bumpScopeAttempt(scopeKey) {
  const map = readAttempts();
  const key = `${pageKey()}|${scopeKey}`;
  map[key] = (map[key] || 0) + 1;
  writeAttempts(map);
  return map[key];
}

function clearScopeAttempts(scopeKey) {
  const map = readAttempts();
  delete map[`${pageKey()}|${scopeKey}`];
  writeAttempts(map);
}

/* ─── scope detection ────────────────────────────────────────────────────── */

function scopeSignature(scope) {
  const id =
    scope.getAttribute?.('modelid') ||
    scope.getAttribute?.('data-socialgoodpulse-id') ||
    scope.getAttribute?.('aria-label') ||
    scope.getAttribute?.('id');
  if (id) return `id:${norm(id).slice(0, 60)}`;
  const text = norm(scope.textContent || '').slice(0, 80);
  return `txt:${text}`;
}

function hasAssessmentHost(el) {
  const hosts = deepHtmlSearch(el, ASSESSMENT_HOST_SEL, false, Infinity);
  return Array.isArray(hosts) && hosts.length > 0;
}

/** True when this element lives inside a CYU-ish block (used by the walker). */
export function isCyuContainer(el) {
  if (!el) return false;
  const block = closestAcrossShadow(el, 'block-view, [sgpulse-type="block"], .block, article-view');
  if (!block) return false;
  if (CYU_TITLE_RE.test(block.textContent || '')) return true;
  const article = closestAcrossShadow(el, 'article-view');
  return !!(article && deepHtmlSearch(article, 'adaptive-start-screen-view, assessmentresults-view', false, Infinity)?.length);
}

function blockLooksLikeCyu(block) {
  const text = (block.textContent || '').slice(0, 4000);
  if (!CYU_TITLE_RE.test(text)) return false;
  if (EXAM_TITLE_RE.test(text)) return false;
  return hasAssessmentHost(block);
}

/**
 * Collects CYU scopes (usually `<block-view>`), de-duplicated and without
 * nested parents so each assessment is only handled once.
 */
function collectScopes(root) {
  const candidates = [];
  const push = (el) => {
    if (el && el.isConnected && !candidates.includes(el)) candidates.push(el);
  };

  const blocks = deepHtmlSearch(root, 'block-view, [sgpulse-type="block"], .block', false, Infinity);
  if (Array.isArray(blocks)) {
    for (const block of blocks) {
      if (blockLooksLikeCyu(block)) push(block);
    }
  }

  // Fallback: an in-module assessment that renders a start screen or a results
  // screen but whose heading text is not inside the same block.
  const screens = deepHtmlSearch(root, 'adaptive-start-screen-view, assessmentresults-view', false, Infinity);
  if (Array.isArray(screens)) {
    for (const screen of screens) {
      const container = closestAcrossShadow(screen, 'block-view, [sgpulse-type="block"], .block') || screen;
      if (EXAM_TITLE_RE.test(container.textContent || '')) continue;
      push(container);
    }
  }

  // Fallback 2: the assessment is already open (walker clicked Start) but its
  // container has no CYU heading text -- e.g. a quiz embedded in a generic
  // component. Take the container of every visible question host so the quiz
  // still gets answered instead of only being opened.
  const openHosts = deepHtmlSearch(root, QUESTION_HOST_SEL, false, Infinity);
  if (Array.isArray(openHosts)) {
    for (const host of openHosts) {
      if (!host || !isVisible(host)) continue;
      const container = closestAcrossShadow(
        host,
        'article-view, lib-assessment-player, assessment-player, block-view, [sgpulse-type="block"], .block'
      ) || host;
      if (EXAM_TITLE_RE.test((container.textContent || '').slice(0, 4000))) continue;
      push(container);
    }
  }

  // Fallback 3: a standalone assessment player container (the quiz that opened
  // after Start) with no recognisable question custom element yet.
  const players = deepHtmlSearch(
    root,
    'lib-assessment-player, assessment-player, [class*="assessment-player"], [class*="assessment__player"]',
    false,
    Infinity
  );
  if (Array.isArray(players)) {
    for (const player of players) {
      if (!player || !isVisible(player)) continue;
      if (EXAM_TITLE_RE.test((player.textContent || '').slice(0, 4000))) continue;
      push(closestAcrossShadow(player, 'block-view, [sgpulse-type="block"], .block') || player);
    }
  }

  // Fallback 4: last resort. Something quiz-like is on screen (at least two
  // visible option rows / option controls) but no container matched any of the
  // rules above. Take the closest assessment container, else the root itself,
  // so the quiz is answered instead of only being opened.
  if (candidates.length === 0) {
    const options = deepHtmlSearch(root, OPTION_PROBE_SEL, false, Infinity);
    const visibleOptions = (Array.isArray(options) ? options : []).filter(isVisible);

    if (visibleOptions.length >= 2) {
      const container =
        closestAcrossShadow(visibleOptions[0], 'article-view, lib-assessment-player, assessment-player') ||
        closestAcrossShadow(visibleOptions[0], 'block-view, [sgpulse-type="block"], .block') ||
        root.body ||
        root;

      if (!EXAM_TITLE_RE.test((container.textContent || '').slice(0, 4000))) push(container);
    }
  }

  // Drop scopes that are nested inside another scope
  return candidates.filter((el) => !candidates.some((other) => other !== el && other.contains(el)));
}

function isScopeComplete(scope) {
  if (!scope) return true;
  if (scope.classList?.contains('is-complete')) return true;

  // Only the assessment article counts. Heading / text components inside the
  // same block are marked complete on view and must not make the CYU look done.
  const articles = deepHtmlSearch(scope, 'article-view', false, Infinity);
  if (Array.isArray(articles) && articles.some((el) => el.classList?.contains('is-complete'))) return true;

  const parentBlock = closestAcrossShadow(scope, '.block');
  if (parentBlock && parentBlock !== scope && parentBlock.classList?.contains('is-complete')) return true;

  return false;
}

/* ─── assessment state ───────────────────────────────────────────────────── */

/** Player shells that are mounted while an assessment loads or is in progress. */
const PLAYER_SHELL_SEL =
  'lib-assessment-player, assessment-player, assessment-player-view, ' +
  'assessment-question-view, lib-assessment-question-view, lib-question-view';

function hasVisiblePlayer(scope) {
  const list = deepHtmlSearch(scope, PLAYER_SHELL_SEL, false, Infinity);
  return Array.isArray(list) && list.some(isVisible);
}

function hasOpenQuestions(scope) {
  const hosts = deepHtmlSearch(scope, QUESTION_HOST_SEL, false, Infinity);
  if (Array.isArray(hosts) && hosts.some(isVisible)) return true;

  // A standalone player may render only option rows/controls (Adapt uses
  // `role="checkbox"` divs, not native inputs).
  const options = deepHtmlSearch(scope, OPTION_PROBE_SEL, false, Infinity);
  const visibleOptions = (Array.isArray(options) ? options : []).filter(isVisible);
  return visibleOptions.length >= 2;
}

function isResultScreenVisible(scope) {
  const results = deepHtmlSearch(scope, 'assessmentresults-view, .assessmentResults, .abs__results', false, Infinity);
  return Array.isArray(results) && results.some(isVisible);
}

/**
 * A scope still needs work while *real questions* are on screen.
 *
 * NetAcad marks `article-view.is-complete` as soon as the assessment was
 * *viewed*, so `is-complete` alone must never short-circuit the answering --
 * only the presence of questions keeps the scope open. A results screen that is
 * still in the DOM after the quiz was completed (NetAcad keeps it mounted until
 * the module re-renders) must not make the block look "never finished", which
 * previously left `completed` at 0 and made the walker retry a finished quiz.
 */
function isScopeFinished(scope) {
  if (!isScopeComplete(scope)) return false;
  return !hasOpenQuestions(scope);
}

/**
 * Stricter "this quiz is over" test for the *entry* and *loop* checks.
 *
 * NetAcad flags `article-view.is-complete` as soon as the assessment was
 * **viewed**, so a fresh quiz can look complete while only its Start screen is
 * rendered. A pending Start / Resume control therefore always wins over the
 * class flag — otherwise the solver would skip a quiz it never opened.
 *
 * `trustViewFlag` is used once a submit has actually been delivered: from that
 * point on the class flag is trustworthy, and a leftover "Continue / Start
 * again" affordance of the result screen must not keep the block "unfinished"
 * forever.
 */
function isScopeDone(scope, trustViewFlag = false) {
  if (!isScopeFinished(scope)) return false;
  if (trustViewFlag) return true;
  return !findButtonByText(scope, START_TEXT_RE);
}

function isOptionSelected(el) {
  let current = el;
  for (let i = 0; i < 5 && current; i++) {
    if (current.getAttribute?.('aria-checked') === 'true') return true;
    if (current.getAttribute?.('aria-selected') === 'true') return true;
    if (current.getAttribute?.('aria-pressed') === 'true') return true;
    // Ditandai oleh Answer Bank: player sering tidak memberi kelas apa pun
    // pada label/tombol yang diklik, jadi tanpa ini opsi yang sudah benar
    // terlihat "kosong" dan generic pass mengklik opsi pertama (acak).
    if (current.getAttribute?.('data-nac-selected') === '1') return true;

    const cls = current.classList;
    if (cls?.contains('is-selected') || cls?.contains('is-checked') ||
      cls?.contains('selected') || cls?.contains('checked')) {
      return true;
    }
    current = current.parentElement;
  }

  try {
    if (el.matches?.('input:checked')) return true;
  } catch (e) { }

  const input = el.matches?.('input[type="radio"], input[type="checkbox"]')
    ? el
    : deepHtmlSearch(el, 'input[type="radio"], input[type="checkbox"]');
  if (input && (input.checked || input.hasAttribute?.('checked'))) return true;

  const marked = deepHtmlSearch(el, '[aria-checked="true"], .is-selected, .is-checked, [data-nac-selected="1"]');
  return !!marked;
}

function collectButtons(scope, selector = BUTTON_SEL, { includeDisabled = false } = {}) {
  const found = deepHtmlSearch(scope, selector, false, Infinity);
  const list = Array.isArray(found) ? found : [];
  return list.filter((el) => {
    if (!el || !el.isConnected || !isVisible(el)) return false;
    return includeDisabled ? true : !isDisabled(el);
  });
}

function findButtonByText(scope, regex, { allowForbidden = false } = {}) {
  for (const btn of collectButtons(scope)) {
    const text = norm(btn.innerText || btn.textContent || btn.getAttribute?.('aria-label'));
    if (!text || text.length > 80) continue;
    if (!regex.test(text)) continue;
    if (!allowForbidden && isForbiddenText(text)) continue;
    return { btn, text };
  }
  return null;
}

/* ─── phases ─────────────────────────────────────────────────────────────── */

async function clickStart(scope, ctx) {
  const hit = findButtonByText(scope, START_TEXT_RE);
  if (!hit) return false;

  ctx.log('CYU start button', hit.text);
  domClick(hit.btn);
  await ctx.wait(900);
  return true;
}

const solvedNative = new WeakSet();
const solvedFromComponentData = new WeakSet();
const clickedInjected = new WeakSet();
const clickedOptionRows = new WeakMap();
const aiAttempted = new WeakSet();

function nativeSolvePass(scope) {
  const list = Array.isArray(window.netacadNativeQuestions) ? window.netacadNativeQuestions : [];
  let count = 0;

  for (const question of list) {
    if (!question || !question.questionElement || solvedNative.has(question.questionElement)) continue;
    if (!isInsideScope(question.questionElement, scope)) continue;

    try {
      question.questionElement.dispatchEvent(new CustomEvent('meowcad-solve', { bubbles: true, composed: true }));
      solvedNative.add(question.questionElement);
      count++;
    } catch (e) { }
  }
  return count;
}

const stripHtml = (value) => norm(String(value == null ? '' : value).replace(/<[^>]*>?/gm, '')).toLowerCase();

/**
 * Second native layer: `window.netacadComponents` already holds the curriculum
 * answer key, but content.js only binds it when its text matcher finds the
 * question. This matcher pairs a rendered `mcq-view` with a component by
 * comparing option texts, so an opened quiz is still answered correctly.
 */
function componentDataSolvePass(scope) {
  const components = Array.isArray(window.netacadComponents) ? window.netacadComponents : [];
  if (components.length === 0) return 0;

  const hosts = deepHtmlSearch(scope, 'mcq-view', false, Infinity);
  let count = 0;

  for (const host of Array.isArray(hosts) ? hosts : []) {
    if (!host || solvedFromComponentData.has(host) || !isVisible(host)) continue;

    const labels = deepHtmlSearch(host, OPTION_LABEL_SEL, false, Infinity);
    const labelList = Array.isArray(labels) ? labels : [];
    if (labelList.length < 2) continue;

    const optionTexts = labelList.map((label) => stripHtml(label.textContent));

    const match = components.find((component) => {
      const items = component?._items;
      if (!Array.isArray(items) || items.length !== labelList.length) return false;
      return items.every((item, i) => {
        const text = stripHtml(item?.text || item?._options?.[0]?.text || '');
        if (!text || !optionTexts[i]) return false;
        return text === optionTexts[i] || text.includes(optionTexts[i]) || optionTexts[i].includes(text);
      });
    });

    if (!match) continue;

    solvedFromComponentData.add(host);
    let clicked = 0;

    labelList.forEach((label, i) => {
      const item = match._items[i];
      const isCorrect = !!(item?._shouldBeSelected || item?._isCorrect || item?._options?.[0]?._isCorrect);
      const container =
        closestAcrossShadow(label, '.mcq__item, mcq-item-view, [role="checkbox"], [role="radio"]') ||
        label.parentElement;
      const input = container ? deepHtmlSearch(container, 'input[type="radio"], input[type="checkbox"]') : null;
      const selected = isOptionSelected(container) || !!input?.checked;

      if (isCorrect && !selected) {
        domClick(label);
        // Register the answer with the player even when the label is not
        // associated with the input (missing `for=` / across a shadow root).
        if (input && !input.checked) forceNativeChecked(input);
        clicked++;
      } else if (!isCorrect && selected && input?.type === 'checkbox') {
        // Only checkboxes can be toggled off; clicking a selected radio would
        // move the selection to the wrong answer.
        domClick(label);
      }
    });

    if (clicked > 0) count++;
  }

  return count;
}

async function injectedSolvePass(scope, ctx) {
  const buttons = deepHtmlSearch(
    scope,
    '[id^="meowcad-actions-"] button[data-meowcad-role="solve"], .visual-extractor-actions button[data-meowcad-role="solve"]',
    false,
    Infinity
  );
  let count = 0;

  for (const btn of Array.isArray(buttons) ? buttons : []) {
    if (!btn || clickedInjected.has(btn) || !isVisible(btn)) continue;
    clickedInjected.add(btn);
    try {
      if (typeof btn.__meowcadSolveAsync === 'function') await btn.__meowcadSolveAsync();
      else domClick(btn);
      count++;
    } catch (e) { }
    await ctx.wait(120);
  }
  return count;
}

function extractMcq(host) {
  const promptEl = deepHtmlSearch(host, PROMPT_SEL);
  const question = norm(promptEl?.innerText || promptEl?.textContent || host.innerText || host.textContent || '');
  if (question.length < 8) return null;

  let options = deepHtmlSearch(host, '.mcq__item-text-inner', false, Infinity);
  if (!Array.isArray(options) || options.length === 0) {
    options = deepHtmlSearch(host, '.mcq__item-label, .js-item-label', false, Infinity);
  }
  if (!Array.isArray(options) || options.length === 0) {
    options = deepHtmlSearch(host, '.mcq__item', false, Infinity);
  }
  if (!Array.isArray(options) || options.length < 2) return null;

  return {
    question,
    optionElements: options,
    options: options.map((el, i) => `${String.fromCharCode(65 + i)}. ${norm(el.innerText || el.textContent)}`).filter(Boolean)
  };
}

function requestAiAnswer(payload) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const timer = setTimeout(() => done({ success: false, error: 'AI timeout' }), AI_REQUEST_TIMEOUT_MS);

    try {
      browser.runtime.sendMessage({ type: 'AI_SOLVE_REQUEST', payload }, (res) => {
        clearTimeout(timer);
        done(res || { success: false, error: 'Empty AI response' });
      });
    } catch (e) {
      clearTimeout(timer);
      done({ success: false, error: e?.message || 'AI request failed' });
    }
  });
}

async function aiSolvePass(scope, ctx) {
  const settings = await getSettings();
  if (!settings?.apiKey) return 0;

  const hosts = deepHtmlSearch(scope, 'mcq-view', false, Infinity);
  let count = 0;

  for (const host of Array.isArray(hosts) ? hosts : []) {
    if (!host || aiAttempted.has(host) || !isVisible(host)) continue;

    const extracted = extractMcq(host);
    if (!extracted) continue;

    aiAttempted.add(host);
    const res = await requestAiAnswer({ question: extracted.question, options: extracted.options });
    if (!res?.success || !res.answer) {
      ctx.log('CYU AI answer unavailable', res?.error || '');
      continue;
    }

    const clicked = await autoClickAiAnswer(res.answer, extracted.optionElements);
    if (clicked) {
      count++;
      ctx.log('CYU AI answer applied', norm(res.answer).slice(0, 40));
    }
    await ctx.wait(150);
  }
  return count;
}

/**
 * Set a radio/checkbox through the *native* setter and fire the events the
 * player listens to. Adapt binds `change` on `.js-item-input`; merely clicking
 * a detached label (or a label inside another shadow root) never reaches that
 * handler, which is why the quiz looked "answered" in the DOM but Submit stayed
 * disabled forever.
 */
function forceNativeChecked(input) {
  if (!input) return false;

  const win = input.ownerDocument?.defaultView || window;

  // Keep the markup consistent with the property for radio groups: a stale
  // `checked` attribute on a sibling can make some players render two options.
  try {
    if (input.type === 'radio' && input.name) {
      const host = closestAcrossShadow(input, QUESTION_HOST_SEL) || input.getRootNode?.() || input.ownerDocument;
      const siblings = deepHtmlSearch(host, 'input[type="radio"]', false, Infinity) || [];
      for (const sibling of siblings) {
        if (sibling !== input && sibling.name === input.name) sibling.removeAttribute?.('checked');
      }
    }
  } catch (e) { }

  try {
    const proto = win?.HTMLInputElement?.prototype;
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'checked') : null;
    if (desc?.set) desc.set.call(input, true);
    else input.checked = true;
  } catch (e) {
    try { input.checked = true; } catch (e2) { }
  }

  try { input.setAttribute?.('checked', 'checked'); } catch (e) { }

  for (const type of ['input', 'change']) {
    try {
      const Ctor = win?.Event || Event;
      input.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, composed: true }));
    } catch (e) { }
  }

  return input.checked !== false;
}

/** One group = one question's option set. */
function buildOptionGroups(scope) {
  const questionKey = (el) =>
    (el.name ? `name:${el.name}` : null) ||
    closestAcrossShadow(el, QUESTION_HOST_SEL) ||
    closestAcrossShadow(el, 'mcq-view, .mcq, .question, .component, fieldset, form, [class*="question"]') ||
    el.parentElement?.parentElement ||
    el.parentElement ||
    el;

  /** The row that owns an option (used to dedupe label + input + row). */
  const optionRow = (el) =>
    closestAcrossShadow(el, '.mcq__item, [role="radio"], [role="checkbox"], [role="option"], li') ||
    closestAcrossShadow(el, 'label, .mcq__item-label, .js-item-label') ||
    el;

  // row -> { el, prefer } where higher prefer is a better click target.
  const targets = new Map();

  const add = (el, prefer) => {
    if (!el || !el.isConnected) return;
    if (isDisabled(el)) return;
    if (!isVisible(el) && !isVisible(el.parentElement)) return;

    const row = optionRow(el);
    const current = targets.get(row);
    if (!current || prefer > current.prefer) targets.set(row, { el, prefer });
  };

  for (const input of deepHtmlSearch(scope, 'input[type="radio"], input[type="checkbox"]', false, Infinity) || []) {
    add(input, 1);
  }
  for (const el of deepHtmlSearch(scope, '[role="radio"], [role="checkbox"], [role="option"]', false, Infinity) || []) {
    add(el, 2);
  }
  for (const el of deepHtmlSearch(scope, '.mcq__item', false, Infinity) || []) {
    add(el, 2);
  }
  // The label carries the text a user clicks, and the click bubbles up to the
  // option row handler, so it is the most reliable target of all.
  for (const el of deepHtmlSearch(scope, '.mcq__item-label, .js-item-label, .mcq__item-text-inner', false, Infinity) || []) {
    add(el, 3);
  }

  const groups = new Map();

  for (const [row, entry] of targets) {
    const key = questionKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ row, ...entry });
  }

  if (groups.size === 0) {
    // Last resort for players that render plain clickable rows (`<li>` or
    // `<button>`) with no radio, no role and no `.mcq__item`. Grouped by
    // parent so one single option per question is clicked.
    const candidates = deepHtmlSearch(scope, 'button, [role="button"], [role="option"], li', false, Infinity);
    const byParent = new Map();

    for (const el of Array.isArray(candidates) ? candidates : []) {
      if (!el || !isVisible(el) || isDisabled(el)) continue;

      const text = norm(el.innerText || el.textContent || el.getAttribute?.('aria-label'));
      if (!text || text.length > 160) continue;
      if (START_TEXT_RE.test(text) || SUBMIT_TEXT_RE.test(text) || CLOSE_TEXT_RE.test(text)) continue;
      if (isForbiddenText(text)) continue;

      const parent = el.parentElement;
      if (!parent) continue;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(el);
    }

    for (const list of byParent.values()) {
      if (list.length < 2) continue;
      groups.set(list[0].parentElement, list.map((el) => ({ row: el, el, prefer: 2 })));
    }
  }

  return [...groups.values()].filter((options) => options.length > 0);
}

/** True as soon as any option of the group reports itself as selected. */
const groupSelected = (options) => options.some((option) => isOptionSelected(option.row) || isOptionSelected(option.el));

/**
 * Select exactly one option of a group. Tries, in order:
 *   1. the label the user would click (Adapt binds the handler there)
 *   2. the option row container
 *   3. the real input, forced via the native setter + `input`/`change` events
 * Step 3 is what actually makes NetAcad register the answer when the label is
 * not associated with the input (`for=` missing / shadow boundary).
 */
async function selectOptionGroup(options, ctx) {
  const target = options
    .map((option, index) => ({ ...option, index }))
    .sort((a, b) => b.prefer - a.prefer || a.index - b.index)[0];

  if (!target) return 'none';

  if (domClick(target.el)) {
    await ctx.wait(180);
    if (groupSelected(options)) return 'click';
  }

  if (target.row !== target.el && domClick(target.row)) {
    await ctx.wait(180);
    if (groupSelected(options)) return 'click-row';
  }

  const input =
    (target.el.matches?.('input') ? target.el : null) ||
    deepHtmlSearch(target.row, 'input[type="radio"], input[type="checkbox"]', false, 1) ||
    (target.row !== target.el
      ? deepHtmlSearch(target.el, 'input[type="radio"], input[type="checkbox"]', false, 1)
      : null);

  if (input) {
    // A real click on the input already fires `input`/`change` in a browser.
    // Only force the state when that click did not check it (hidden input,
    // pointer-events:none, disabled wrapper, ...).
    try { domClick(input); } catch (e) { }
    if (!input.checked) forceNativeChecked(input);
    await ctx.wait(120);
    if (groupSelected(options)) return 'forced';
  }

  return 'none';
}

/**
 * Name-agnostic pass: the player does not always use `<mcq-view>` (a
 * standalone player renders plain radios, `role=checkbox` rows, or Adapt
 * `.mcq__item` rows). This selects ONE option per unanswered question so the
 * Submit button becomes enabled and the quiz can actually progress.
 */
async function genericOptionPass(scope, ctx) {
  const groups = buildOptionGroups(scope);
  let count = 0;
  let forced = 0;

  for (const options of groups) {
    if (groupSelected(options)) continue;

    // Each group is attempted at most twice per element set. Without this cap
    // a player that silently ignores the click made the walker loop until the
    // 30-pass limit instead of reporting a stuck question.
    const attempts = options.reduce((max, option) => Math.max(max, clickedOptionRows.get(option.row) || 0), 0);
    if (attempts >= 2) continue;

    const outcome = await selectOptionGroup(options, ctx);
    if (outcome === 'none') {
      options.forEach((option) => clickedOptionRows.set(option.row, attempts + 1));
      continue;
    }

    options.forEach((option) => clickedOptionRows.set(option.row, attempts + 1));
    count++;
    if (outcome === 'forced') forced++;
  }

  if (count > 0) {
    ctx.log('CYU options selected', { questions: count, forced });
  }
  return count;
}

/**
 * Lapisan bank jawaban (hasil RE `components.json`): opsi dicocokkan lewat
 * TEKS (tahan urutan acak) dan soal "Yes/No" — baik tombol player maupun
 * checkbox biasa — ikut dijawab di sana.
 *
 * Dijalankan PALING AWAL supaya jawaban benar yang dipakai; kalau tidak, opsi
 * pertama dari `genericOptionPass` yang dipakai dan "Yes" tidak pernah
 * tercentang → Submit tertahan di soal terakhir.
 */
async function bankSolvePass(scope, ctx) {
  const bank = window.NACBank;
  if (!bank?.solveVisible) return 0;

  try {
    const before = bank.stats?.()?.solved ?? 0;
    await bank.solveVisible();
    const hits = Math.max(0, (bank.stats?.()?.solved ?? 0) - before);
    if (hits > 0) ctx.log('Answer Bank menjawab', hits);
    return hits;
  } catch (e) {
    return 0;
  }
}

async function answerPass(scope, ctx) {
  // Bank jawaban dulu: teks-first + yes/no, jadi jawaban benar tidak tertimpa
  // opsi acak dari lapisan di bawahnya.
  let count = await bankSolvePass(scope, ctx);

  count += nativeSolvePass(scope);

  // The native handler answers asynchronously (content.js clicks the option
  // itself). Give it time to land before the generic pass looks at the group,
  // otherwise a correct answer could be overwritten by a random one.
  if (count > 0) await ctx.wait(500);

  if (count === 0) {
    count += componentDataSolvePass(scope);
    if (count > 0) await ctx.wait(300);
  }
  if (count === 0) count += await injectedSolvePass(scope, ctx);
  if (count === 0) count += await aiSolvePass(scope, ctx);

  // Always run the generic pass: the layers above may answer only some of the
  // questions of a multi-question quiz. Groups already answered are skipped.
  count += await genericOptionPass(scope, ctx);

  if (count > 0) await ctx.wait(200);
  return count;
}

/* ─── submit engine ──────────────────────────────────────────────────────── */

/** question key -> last submit timestamp (cooldown per question, not per node) */
const lastSubmitAtByKey = new Map();

const buttonLabel = (el) =>
  norm(
    el?.innerText ||
    el?.textContent ||
    el?.value ||
    el?.getAttribute?.('aria-label') ||
    el?.getAttribute?.('title')
  );

/**
 * A Submit / Check button. Kept deliberately strict about the verb, because a
 * loose match would also hit "Checkpoint", "Check availability" and friends.
 */
function isSubmitLike(el) {
  if (!el || !el.isConnected) return false;

  const text = buttonLabel(el);
  if (text && text.length > 60) return false;
  if (text && isForbiddenText(text)) return false;
  if (text && SUBMIT_TEXT_RE.test(text)) return true;

  if (el.matches?.(SUBMIT_CLASS_SEL)) {
    return !text || /\b(submit|check|answer|confirm)\b/i.test(text);
  }

  return false;
}

/**
 * Collects submit candidates even while they are still `disabled`: the whole
 * point is to *wait* for the player to enable them after the option click was
 * registered. Filtering disabled buttons out (the old behaviour) made the
 * solver give up one tick before the button was clickable -- the quiz then
 * looked "answered but never submitted".
 */
let containerCache = { at: 0, roots: [] };

function submitContainerRoots() {
  const now = Date.now();
  if (now - containerCache.at < 1200 && containerCache.roots.length > 0) return containerCache.roots;
  const roots = deepHtmlSearch(document, SUBMIT_CONTAINER_SEL, false, Infinity) || [];
  containerCache = { at: now, roots };
  return roots;
}

function findSubmitButtons(scope) {
  const found = [];
  const seen = new Set();

  const add = (el) => {
    if (!el || seen.has(el) || !el.isConnected) return;
    if (!isSubmitLike(el) || !isVisible(el)) return;
    if (el.closest?.('.meowcad-actions, .visual-extractor-actions')) return;
    seen.add(el);
    found.push(el);
  };

  for (const el of deepHtmlSearch(scope, BUTTON_SEL, false, Infinity) || []) add(el);

  // The player often renders its footer / toolbar outside the quiz block.
  // Only pay for that extra scan while no enabled button was found in scope.
  if (!found.some((el) => !isDisabled(el))) {
    for (const host of submitContainerRoots()) {
      if (!host || !host.isConnected) continue;
      for (const el of deepHtmlSearch(host, BUTTON_SEL, false, Infinity) || []) add(el);
    }
  }

  return found.sort((a, b) => {
    const aInScope = isInsideScope(a, scope) ? 0 : 1;
    const bInScope = isInsideScope(b, scope) ? 0 : 1;
    if (aInScope !== bInScope) return aInScope - bInScope;
    return (isDisabled(a) ? 1 : 0) - (isDisabled(b) ? 1 : 0);
  });
}

/** True when a per-question feedback panel is currently rendered. */
function feedbackVisible(scope) {
  const roots =
    deepHtmlSearch(scope, '.component__feedback, .mcq__feedback, [class*="feedback"], notify-view', false, Infinity) || [];
  return roots.some((el) => isVisible(el) && norm(el.textContent).length > 3);
}

/**
 * Re-fires `input`/`change` on the already selected inputs. Some players keep
 * Submit disabled until they receive the change event themselves (a forced
 * `checked` setter only updates the DOM, not their internal state).
 */
function nudgeCheckedInputs(scope) {
  const inputs = deepHtmlSearch(scope, 'input[type="radio"], input[type="checkbox"]', false, Infinity) || [];
  let count = 0;

  for (const input of inputs) {
    if (!input || !input.checked) continue;
    const win = input.ownerDocument?.defaultView || window;
    for (const type of ['input', 'change']) {
      try {
        const Ctor = win?.Event || Event;
        input.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, composed: true }));
      } catch (e) { }
    }
    count++;
  }

  return count;
}

/**
 * Waits until a Submit button exists *and* is enabled (the player flips it on
 * after it accepted the answer). Returns null when it stays disabled, which is
 * logged together with the question key for diagnosis.
 */
async function waitForSubmitButton(scope, ctx) {
  const start = Date.now();
  let candidate = null;
  let nudged = false;

  while (Date.now() - start <= SUBMIT_ENABLE_TIMEOUT_MS) {
    if (ctx.isAbort()) return null;

    const list = findSubmitButtons(scope);
    const enabled = list.find((btn) => !isDisabled(btn));
    if (enabled) return enabled;
    if (list.length > 0) candidate = list[0];

    // Nothing to submit here (start screen / result screen): do not stall.
    if (list.length === 0 && !hasOpenQuestions(scope)) return null;

    if (!nudged && Date.now() - start > 500) {
      nudged = true;
      const count = nudgeCheckedInputs(scope);
      if (count > 0) ctx.log('CYU nudged selected inputs', count);
    }

    await ctx.wait(150);
  }

  return candidate && !isDisabled(candidate) ? candidate : null;
}

/** Handles an "Are you sure?" dialog that some players show on submit. */
async function confirmSubmitPrompt(ctx) {
  /* Dialog "Submit My Assessment" BUKAN dialog tombol-OK: di dalamnya ada
     checkbox "Yes, confirm my submission." yang wajib dicentang dulu.
     Answer Bank yang mengurus urutannya (centang → Submit) lewat autoCycle;
     kalau di sini kita menekan Submit lebih dulu, dialog tidak pernah tertutup.
     Jadi cukup laporkan "sudah ditangani" dan biarkan bank yang klik. */
  try {
    const bankConfirm = window.NACBank?.submitConfirm?.();
    if (bankConfirm) {
      ctx.log('CYU: dialog submit diserahkan ke Answer Bank', {
        checked: bankConfirm.checked,
        hasConfirmBox: bankConfirm.hasConfirmBox,
        hasSubmitButton: bankConfirm.hasSubmitButton
      });
      return true;
    }
  } catch (e) { }

  const dialogs = deepHtmlSearch(
    document,
    '[role="dialog"], [role="alertdialog"], notify-view, .notify__popup, .abs__dialog, .modal',
    false,
    Infinity
  );

  for (const dialog of Array.isArray(dialogs) ? dialogs : []) {
    if (!dialog || !isVisible(dialog)) continue;
    const text = norm(dialog.textContent);
    if (text.length < 4 || !/\?/.test(text)) continue;

    const button = collectButtons(dialog, 'button, [role="button"]').find((btn) => {
      const label = buttonLabel(btn);
      if (!label || isForbiddenText(label)) return false;
      return CONFIRM_TEXT_RE.test(label);
    });

    if (button) {
      ctx.log('CYU submit confirm dialog', buttonLabel(button).slice(0, 30));
      domClick(button);
      await ctx.wait(400);
      return true;
    }
  }

  return false;
}

/**
 * Clicks Submit / Check for the question that is currently on screen.
 * Returns 1 when a click was actually delivered.
 *
 * The cooldown is tracked per *question key*: the player reuses one button for
 * every question, so a per-node timestamp made question 2+ impossible to
 * submit (and the loop then gave up on a question it had already answered).
 */
async function submitPass(scope, ctx, questionId = '') {
  // The result screen keeps a leftover toolbar "Submit": never click it.
  if (isResultScreenVisible(scope) && !hasOpenQuestions(scope)) return 0;

  const button = await waitForSubmitButton(scope, ctx);

  if (!button) {
    const stuck = findSubmitButtons(scope);
    if (stuck.length > 0) {
      ctx.log('CYU submit button stayed disabled', {
        question: questionKey(scope).slice(0, 80),
        label: buttonLabel(stuck[0]).slice(0, 30),
        disabled: isDisabled(stuck[0]),
        feedback: feedbackVisible(scope)
      });
    }
    return 0;
  }

  const key = questionId || questionKey(scope);
  const now = Date.now();
  if (now - (lastSubmitAtByKey.get(key) || 0) < SUBMIT_RETRY_COOLDOWN_MS) return 0;

  lastSubmitAtByKey.set(key, now);
  ctx.log('CYU submit clicked', buttonLabel(button).slice(0, 40));
  domClick(button);
  await ctx.wait(SUBMIT_SETTLE_MS);

  await confirmSubmitPrompt(ctx);
  await dismissNotifications(ctx);

  return 1;
}

/**
 * Apakah elemen ini SEBENARNYA berisi player/isi course, bukan sekadar notifikasi?
 * Kalau ya, klik "Close" di dalamnya akan menutup course — persis gejala
 * "force close" yang dilaporkan. Dialog seperti itu harus dilewati.
 */
const PLAYER_WRAP_SEL = 'lib-assessment-player, assessment-player, page-view, article-view, app-root, .course-player, sgp-player, iframe';

function wrapsPlayerContent(el) {
  if (!el || !el.querySelector) return false;
  try {
    if (el.matches && el.matches(PLAYER_WRAP_SEL)) return true;
    if (el.querySelector(PLAYER_WRAP_SEL)) return true;
    // dialog yang teksnya sepanjang satu halaman = halaman course di dalam dialog
    if (norm(el.textContent).length > 1200) return true;
  } catch (e) { }
  return false;
}

async function dismissNotifications(ctx) {
  const modals = deepHtmlSearch(
    document,
    'notify-view, .notify__popup, [role="dialog"], [role="alertdialog"]',
    false,
    Infinity
  );

  for (const modal of Array.isArray(modals) ? modals : []) {
    if (!modal || !modal.isConnected || !isVisible(modal)) continue;
    if (norm(modal.textContent).length === 0) continue;
    if (wrapsPlayerContent(modal)) continue; // JANGAN tutup player course

    const buttons = collectButtons(modal, 'button, [role="button"], .notify__close-btn, .js-notify-close-btn');
    const dismiss = buttons.find((btn) => {
      if (btn.classList?.contains('notify__close-btn') || btn.classList?.contains('js-notify-close-btn')) return true;
      if (btn.classList?.contains('notify__btn')) return true;
      const text = norm(btn.innerText || btn.textContent || btn.getAttribute?.('aria-label'));
      return DISMISS_TEXT_RE.test(text);
    });

    if (dismiss) {
      domClick(dismiss);
      await ctx.wait(300);
      return true;
    }
  }
  return false;
}

async function clickAdvance(scope, ctx) {
  const hit = findButtonByText(scope, NEXT_TEXT_RE);
  if (hit) {
    domClick(hit.btn);
    await ctx.wait(400);
    return true;
  }

  // Result screen / next-question "Continue" rendered in the player footer,
  // outside the quiz block. Only advance-ish labels are accepted here.
  for (const host of submitContainerRoots()) {
    if (!host || !host.isConnected || !isVisible(host)) continue;
    const btn = findButtonByText(host, ADVANCE_TEXT_RE);
    if (!btn) continue;
    ctx.log('CYU advance (footer)', btn.text);
    domClick(btn.btn);
    await ctx.wait(400);
    return true;
  }

  return false;
}

/**
 * Adapt shows the per-question feedback inline (inside the question host) with
 * its own Continue/Next button. Without clicking it the next question never
 * mounts, so Submit looked like it "did nothing".
 */
async function clickInlineContinue(scope, ctx) {
  const hosts = deepHtmlSearch(scope, QUESTION_HOST_SEL, false, Infinity);

  for (const host of Array.isArray(hosts) ? hosts : []) {
    if (!host || !isVisible(host)) continue;

    const hit = findButtonByText(host, CLOSE_TEXT_RE);
    if (!hit) continue;

    ctx.log('CYU feedback continue', hit.text);
    domClick(hit.btn);
    await ctx.wait(500);
    return true;
  }
  return false;
}

/**
 * Some players render the feedback panel *next to* the question (not inside
 * it). Click its Continue so the next question/result is mounted.
 */
async function clickFeedbackContinue(scope, ctx) {
  const roots = deepHtmlSearch(
    scope,
    '.component__feedback, .component__feedback-inner, [class*="feedback"], notify-view',
    false,
    Infinity
  );

  for (const root of Array.isArray(roots) ? roots : []) {
    if (!root || !root.isConnected || !isVisible(root)) continue;
    if (norm(root.textContent).length === 0) continue;

    const hit = findButtonByText(root, CLOSE_TEXT_RE);
    if (!hit) continue;

    ctx.log('CYU feedback continue (panel)', hit.text);
    domClick(hit.btn);
    await ctx.wait(500);
    return true;
  }

  return false;
}

async function closeResultScreen(scope, ctx) {
  let clicked = false;

  for (let attempt = 0; attempt < 5; attempt++) {
    if (ctx.isAbort()) break;
    if (!isResultScreenVisible(scope) && !hasOpenQuestions(scope)) break;

    const resultRoots = deepHtmlSearch(scope, 'assessmentresults-view, .assessmentResults, .abs__results', false, Infinity);
    const visibleResult = Array.isArray(resultRoots) && resultRoots.some(isVisible);
    const roots = visibleResult
      ? [scope, ...resultRoots]
      : [
          scope,
          ...(Array.isArray(resultRoots) ? resultRoots : []),
          ...(deepHtmlSearch(document, 'assessmentresults-view, .assessmentResults, .abs__results', false, Infinity) || [])
        ];

    let target = null;
    for (const root of roots) {
      target = findButtonByText(root, CLOSE_TEXT_RE);
      if (target) break;
    }

    if (!target) break;

    ctx.log('CYU closing assessment', target.text);
    domClick(target.btn);
    clicked = true;
    await ctx.wait(800);

    if (isScopeComplete(scope)) break;
    if (!isResultScreenVisible(scope) && !hasOpenQuestions(scope)) break;
  }

  return clicked;
}

async function waitForScopeComplete(scope, timeoutMs, ctx, trustViewFlag = false) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (ctx.isAbort()) return isScopeDone(scope, trustViewFlag);
    if (isScopeDone(scope, trustViewFlag)) return true;
    await ctx.wait(250);
  }
  return isScopeDone(scope, trustViewFlag);
}

let questionKeyCache = { scope: null, at: 0, value: '' };
const QUESTION_KEY_TTL_MS = 220;

/**
 * Stable identity of the question currently on screen.
 *
 * Built from the *prompt text and option labels only*: the feedback panel that
 * appears after Submit lives in a sibling node, so re-reading the whole host
 * text would make the same question look like a brand new one and it would be
 * submitted over and over.
 */
function questionKey(scope) {
  const now = Date.now();
  if (questionKeyCache.scope === scope && now - questionKeyCache.at < QUESTION_KEY_TTL_MS) {
    return questionKeyCache.value;
  }

  const hosts = (deepHtmlSearch(scope, QUESTION_HOST_SEL, false, Infinity) || []).filter(isVisible);

  let value = '';

  if (hosts.length > 0) {
    value = hosts
      .slice(0, 3)
      .map((host) => {
        const promptEl = deepHtmlSearch(host, PROMPT_SEL);
        const prompt = norm(promptEl?.textContent || '').slice(0, 90);
        const labels = (deepHtmlSearch(host, OPTION_LABEL_SEL, false, Infinity) || [])
          .map((label) => norm(label.textContent).slice(0, 30))
          .join('~');
        return `${prompt}#${labels}`;
      })
      .join('|');
  } else {
    const options = (deepHtmlSearch(scope, OPTION_PROBE_SEL, false, Infinity) || []).filter(isVisible);
    if (options.length > 0) {
      value = `opts:${options.length}:${norm(options.map((el) => el.textContent).join('|')).slice(0, 120)}`;
    }
  }

  questionKeyCache = { scope, at: now, value };
  return value;
}

/** One-shot dump so a stuck quiz can be diagnosed from the console. */
function logScopeDiagnostics(scope, ctx, extra = {}) {
  try {
    const buttons = collectButtons(scope, BUTTON_SEL, { includeDisabled: true })
      .map((btn) => {
        const label = buttonLabel(btn).slice(0, 24);
        if (!label) return '';
        return isDisabled(btn) ? `${label} (disabled)` : label;
      })
      .filter(Boolean);

    const options = deepHtmlSearch(scope, OPTION_PROBE_SEL, false, Infinity);
    const visibleOptions = (Array.isArray(options) ? options : []).filter(isVisible);

    ctx.log('CYU diagnostics', {
      ...extra,
      scope: scopeSignature(scope),
      tag: scope.tagName?.toLowerCase() || '',
      className: String(scope.className || '').slice(0, 60),
      complete: isScopeComplete(scope),
      openQuestions: hasOpenQuestions(scope),
      resultsVisible: isResultScreenVisible(scope),
      feedback: feedbackVisible(scope),
      question: questionKey(scope).slice(0, 80),
      submitButtons: findSubmitButtons(scope).map((btn) => buttonLabel(btn).slice(0, 24)),
      optionCount: visibleOptions.length,
      optionClasses: [...new Set(visibleOptions.map((el) => String(el.className || el.tagName || '').slice(0, 28)))].slice(0, 6),
      buttons: buttons.slice(0, 12)
    });
  } catch (e) { }
}

/**
 * After a Submit click: close the feedback panel, mount the next question and
 * wait until the question really changed. Players differ here — some put the
 * Continue inside the question host, some beside it, some only expose a Next
 * button in the footer — so every variant is nudged until the DOM advances.
 */
async function advanceAfterSubmit(scope, beforeKey, ctx) {
  const changedNow = () => {
    if (isResultScreenVisible(scope)) return true;
    const key = questionKey(scope);
    return !!key && key !== beforeKey;
  };

  // The player may have moved on by itself right after the submit click.
  if (changedNow()) return true;

  let advanced = await clickInlineContinue(scope, ctx);
  if (!advanced) advanced = await clickFeedbackContinue(scope, ctx);

  const start = Date.now();
  let lastNudge = Date.now();
  let triedFooterAdvance = false;

  while (Date.now() - start < QUESTION_CHANGE_TIMEOUT_MS) {
    if (ctx.isAbort()) break;
    if (changedNow()) return true;
    if (!hasOpenQuestions(scope)) return true;

    if (Date.now() - lastNudge > 1400) {
      lastNudge = Date.now();

      let nudged =
        (await clickInlineContinue(scope, ctx)) ||
        (await clickFeedbackContinue(scope, ctx));

      // A footer Next is only tried once: on carousel quizzes clicking it
      // repeatedly could skip the next question before it is answered.
      if (!nudged && !triedFooterAdvance) {
        triedFooterAdvance = true;
        nudged = await clickAdvance(scope, ctx);
      }

      if (nudged) advanced = true;
    }

    await ctx.wait(250);
  }

  return advanced;
}

async function runScope(scope, ctx) {
  const stats = { started: false, solved: 0, submitted: 0, questions: 0, closed: false, completed: false };

  if (isScopeDone(scope)) {
    stats.completed = true;
    return stats;
  }

  if (!hasOpenQuestions(scope)) {
    stats.started = await clickStart(scope, ctx);
  }

  // Start mounts the player asynchronously (and NetAcad marks the article
  // `is-complete` as soon as it was *viewed*). Waiting only a few seconds made
  // the solver give up right before the questions appeared, so the quiz stayed
  // open forever. Wait for real questions while a player shell is on screen.
  const waitStart = Date.now();
  let sawPlayerShell = hasVisiblePlayer(scope);

  while (!hasOpenQuestions(scope) && !isResultScreenVisible(scope) && Date.now() - waitStart < 20000) {
    if (ctx.isAbort()) break;
    if (hasVisiblePlayer(scope)) sawPlayerShell = true;

    // Nothing to wait for: Start was not found and no player is mounted.
    if (!stats.started && !sawPlayerShell && !findButtonByText(scope, START_TEXT_RE)) break;

    // The Start click did nothing: no player mounted and no questions appeared.
    if (!sawPlayerShell && Date.now() - waitStart > 3000) break;

    await ctx.wait(300);
  }

  if (stats.started && !hasOpenQuestions(scope) && !isResultScreenVisible(scope)) {
    ctx.log('CYU never rendered questions after Start', scopeSignature(scope));
  }

  // Per-question submit bookkeeping. `submitCounts` allows exactly one retry
  // when the player silently ignored the first click (no feedback appeared),
  // while `lastSubmittedKey` stops the same question from being submitted again
  // while its feedback panel is still open.
  const submitCounts = new Map();
  let lastSubmittedKey = '\u0000';
  let stagnant = 0;

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    if (ctx.isAbort()) break;
    if (isScopeDone(scope)) {
      stats.completed = true;
      break;
    }

    // A freshly mounted question must be detected before answering, otherwise
    // the pass answers the previous (already submitted) question.
    const beforeKey = questionKey(scope);

    // Result screen reached: nothing left to answer here. Close it after the
    // loop instead of burning passes on a leftover Submit button.
    if (isResultScreenVisible(scope) && !hasOpenQuestions(scope)) break;

    const answeredCount = await answerPass(scope, ctx);
    stats.solved += answeredCount;

    const attempts = submitCounts.get(beforeKey) || 0;
    const shouldSubmit =
      !isResultScreenVisible(scope) &&
      (beforeKey !== lastSubmittedKey ||
        (attempts > 0 && attempts < 2 && !feedbackVisible(scope)));

    let submitted = 0;

    if (shouldSubmit) {
      // Waits for the player to enable the button, then clicks it once.
      submitted = await submitPass(scope, ctx, beforeKey);
      if (submitted > 0) {
        submitCounts.set(beforeKey, attempts + 1);
        lastSubmittedKey = beforeKey;
        stats.submitted += submitted;
        stats.questions = submitCounts.size;
      }
    }

    // Submit -> feedback -> Continue -> next question.
    if (submitted > 0) {
      await advanceAfterSubmit(scope, beforeKey, ctx);
    } else if (feedbackVisible(scope)) {
      // Feedback is still open from an earlier submit: close it and move on.
      await advanceAfterSubmit(scope, beforeKey, ctx);
    } else if (findSubmitButtons(scope).length === 0) {
      // No submit control at all (multi-question page / carousel): a plain
      // Next is the only way forward.
      await clickAdvance(scope, ctx);
    }

    const afterKey = questionKey(scope);
    const questionsChanged = !!afterKey && afterKey !== beforeKey;

    if (answeredCount > 0 || submitted > 0 || questionsChanged) stagnant = 0;
    else stagnant++;

    // Three consecutive no-progress passes mean the player ignores every
    // interaction. Log once and let the attempt registry quarantine the scope.
    if (stagnant >= 3) {
      logScopeDiagnostics(scope, ctx, { pass, stagnant });
      break;
    }

    // Hard stop for players that keep an enabled Submit button but never
    // advance (this was the visible "endless quiz" loop).
    if (stats.submitted >= MAX_SUBMITS_PER_SCOPE) {
      ctx.log('CYU stopped after too many submits without progress', scopeSignature(scope));
      break;
    }

    await ctx.wait(questionsChanged ? 250 : 350);
  }

  if (!ctx.isAbort()) {
    if (isResultScreenVisible(scope) || !hasOpenQuestions(scope)) {
      stats.closed = await closeResultScreen(scope, ctx);
    }
    stats.completed = await waitForScopeComplete(scope, 6000, ctx, stats.submitted > 0);
  }

  return stats;
}

/* ─── public API ─────────────────────────────────────────────────────────── */

/** Scopes already completed in this frame: never touch them again. */
const finishedScopes = new WeakSet();

/**
 * @param {Element|Document} root  page-view / tab panel to scan
 * @param {object} ctx             { isAbort, wait, log }
 */
export async function solveCheckYourUnderstandings({ root, ctx } = {}) {
  const logger = ctx?.log || ((msg, data) => console.log(`NetAcad Solver v${CYU_VERSION}: ${msg}`, data ?? ''));
  const baseIsAbort = ctx?.isAbort || (() => false);
  const wait = ctx?.wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  // Hard budget: a single CYU sweep must never make the walker look hung.
  // Skalakan dengan pacing: mode lambat butuh waktu lebih panjang untuk
  // jumlah klik yang sama.
  const deadline = Date.now() + pace(CYU_TOTAL_BUDGET_MS);
  const isAbort = () => {
    if (baseIsAbort()) return true;
    if (Date.now() > deadline) {
      logger('CYU time budget exhausted');
      return true;
    }
    return false;
  };

  const context = { isAbort, wait, log: logger };

  const settings = await getSettings();
  if (settings?.cyuAutoSolve === false) {
    logger('CYU auto-answer disabled in settings');
    return { handled: 0, completed: 0, blocked: 0, skipped: 'disabled' };
  }

  const pageLabel =
    document.querySelector('span#foucs_content[aria-label]')?.getAttribute?.('aria-label') ||
    document.title ||
    '';
  if (EXAM_TITLE_RE.test(pageLabel)) {
    logger('CYU solver skipped on exam page', pageLabel);
    return { handled: 0, completed: 0, blocked: 0, skipped: 'exam' };
  }

  const scopes = collectScopes(root || document);
  if (scopes.length === 0) return { handled: 0, completed: 0, blocked: 0 };

  logger('CYU scopes detected', scopes.map(scopeSignature));

  const summary = { handled: 0, completed: 0, blocked: 0, details: [] };

  for (const scope of scopes) {
    if (isAbort()) break;
    if (finishedScopes.has(scope)) continue;
    // `article-view.is-complete` is set as soon as an assessment was *viewed*,
    // so only a scope without a pending Start control counts as done. Using the
    // raw class flag here skipped quizzes that had never been opened at all.
    if (isScopeDone(scope)) continue;

    // Hidden tab panels must not burn the attempt budget: wait until the
    // walker activates this panel and the block is actually rendered.
    if (!isVisible(scope)) {
      logger('CYU scope is not visible yet, deferring', scopeSignature(scope));
      continue;
    }

    const signature = scopeSignature(scope);

    // Only spend an attempt when there is something to interact with. A player
    // that is still loading (or a block that was merely viewed) must never be
    // quarantined before its questions exist -- that was the "quiz opens but
    // is never answered" bug.
    const actionable =
      hasOpenQuestions(scope) ||
      isResultScreenVisible(scope) ||
      hasVisiblePlayer(scope) ||
      !!findButtonByText(scope, START_TEXT_RE);

    if (!actionable) {
      logger('CYU scope idle, deferring', signature);
      continue;
    }

    const attempts = bumpScopeAttempt(signature);

    if (attempts > MAX_SCOPE_ATTEMPTS) {
      logger('CYU attempt limit reached, skipping to avoid a loop', { signature, attempts });
      summary.blocked++;
      summary.details.push({ signature, skipped: 'attempt-limit', attempts });
      continue;
    }

    logger('CYU session start', { signature, attempt: attempts });
    let result;
    try {
      result = await runScope(scope, context);
    } catch (err) {
      logger('CYU session error', err?.message || String(err));
      result = { started: false, solved: 0, submitted: 0, closed: false, completed: false };
    }

    summary.handled++;
    if (result.completed) {
      summary.completed++;
      finishedScopes.add(scope);
      clearScopeAttempts(signature);
    } else {
      summary.blocked++;
      // Dump what the player actually renders so a stuck quiz is diagnosable.
      logScopeDiagnostics(scope, context, { signature, attempt: attempts });
    }
    summary.details.push({ signature, attempt: attempts, ...result });

    logger('CYU session result', { signature, ...result });
    await wait(200);
  }

  return summary;
}

/* ─── self-driving watchdog ──────────────────────────────────────────────────
 * Clicking "Start" often mounts the assessment a few seconds later — after the
 * walker already moved on. The watchdog keeps answering for a while, in every
 * frame (flagged through chrome.storage so cross-origin frames see it too).
 */

const CYU_ARMED_STORAGE_KEY = 'cyuArmedUntil';
const WATCHDOG_INTERVAL_MS = 3000;
const WATCHDOG_MAX_MS = 5 * 60 * 1000;

const WATCH_PROBE_SEL =
  'lib-assessment-player, assessment-player, mcq-view, matching-view, matching-dropdown-view, ' +
  'object-matching-view, association-view, ordering-view, true-false-view, fill-in-the-blank-view, ' +
  'adaptive-start-screen-view, assessmentresults-view, lib-assessment-question-view, ' +
  '.mcq__item, input[type="radio"], [role="radio"]';

let watchdogTimer = null;
let watchdogUntil = 0;
let watchdogBusy = false;
let watchdogExternalBusy = () => false;
/** Setelah Stop, jangan langsung di-arm lagi oleh `finally` walker.
 *  Tanpa jeda ini, urutannya: STOP → disarm → walker abort → `finally`
 *  memanggil `armCyuWatchdog()` → kuis dijawab lagi tiap 3 detik selama 5
 *  menit. Itu yang membuat tombol Hentikan terlihat tidak berfungsi. */
const STOP_SUPPRESSION_MS = 10000;
let watchdogSuppressedUntil = 0;

/** Lets the walker tell the watchdog to stay quiet while a manual walk runs. */
export function setCyuWatchdogBusyCheck(fn) {
  watchdogExternalBusy = typeof fn === 'function' ? fn : () => false;
}

function quickQuizProbe() {
  try {
    // Cheap single match: a full recursive visibility scan every few seconds
    // is too expensive on content-heavy module pages.
    return !!deepHtmlSearch(document, WATCH_PROBE_SEL, false, 1);
  } catch (e) {
    return false;
  }
}

/** Marks the tab as "auto-answer is running" until `maxMs` from now. */
export function armCyuAutoSolve(maxMs = WATCHDOG_MAX_MS) {
  if (Date.now() < watchdogSuppressedUntil) return;
  watchdogUntil = Date.now() + maxMs;
  try {
    browser.storage.local.set({ [CYU_ARMED_STORAGE_KEY]: watchdogUntil });
  } catch (e) { }
  startCyuWatchdog({ until: watchdogUntil });
}

/** Stop total: timer mati, flag storage dihapus, dan arm berikutnya ditolak
 *  selama `suppressMs` sehingga sisa rantai async walker tidak menyalakannya
 *  kembali. */
export function disarmCyuAutoSolve({ suppressMs = STOP_SUPPRESSION_MS } = {}) {
  watchdogSuppressedUntil = Math.max(watchdogSuppressedUntil, Date.now() + suppressMs);
  watchdogUntil = 0;
  stopCyuWatchdog();
  try {
    browser.storage.local.remove(CYU_ARMED_STORAGE_KEY);
  } catch (e) { }
}

/** Setiap frame punya watchdog sendiri; STOP dari popup harus mematikan
 *  semuanya, bukan hanya frame yang kebetulan menerima lebih dulu. */
function installCyuStopGuard() {
  try {
    browser.runtime.onMessage.addListener((req) => {
      const action = req?.action || req?.type;
      if (action === 'STOP_MODULE_WALKER' || action === 'STOP_SOLVE_ALL') {
        disarmCyuAutoSolve();
      } else if (action === 'START_MODULE_WALKER' || action === 'SOLVE_ALL_QUESTIONS') {
        /* Start baru = niat baru; buang larangan sementara dari Stop tadi. */
        watchdogSuppressedUntil = 0;
      }
    });
  } catch (e) { }
}

installCyuStopGuard();

export function stopCyuWatchdog() {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
  watchdogBusy = false;
}

export function startCyuWatchdog({ until = 0, intervalMs = WATCHDOG_INTERVAL_MS } = {}) {
  if (watchdogTimer) return;
  if (Date.now() < watchdogSuppressedUntil) return;
  if (until > 0) watchdogUntil = until;
  if (!watchdogUntil || watchdogUntil <= Date.now()) return;

  watchdogTimer = setInterval(async () => {
    if (!watchdogUntil || Date.now() > watchdogUntil) {
      stopCyuWatchdog();
      return;
    }
    if (watchdogBusy) return;
    if (watchdogExternalBusy()) return;
    if (!quickQuizProbe()) return;

    watchdogBusy = true;
    try {
      const result = await solveCheckYourUnderstandings({
        root: document,
        ctx: {
          isAbort: () => !watchdogUntil || Date.now() > watchdogUntil,
          wait: (ms) => new Promise((resolve) => setTimeout(resolve, pace(ms))),
          log: (msg, data) => console.log(`NetAcad Solver v${CYU_VERSION}: [auto] ${msg}`, data ?? '')
        }
      });

      if (result?.handled > 0) {
        console.log(`NetAcad Solver v${CYU_VERSION}: [auto] CYU pass`, {
          handled: result.handled,
          completed: result.completed,
          blocked: result.blocked
        });
      }
    } catch (err) {
      console.warn(`NetAcad Solver v${CYU_VERSION}: [auto] CYU error`, err?.message || err);
    } finally {
      watchdogBusy = false;
    }
  }, intervalMs);
}

/** Reads the armed flag from storage and starts the watchdog if it is valid. */
export async function resumeCyuWatchdogFromStorage() {
  try {
    const res = await browser.storage.local.get([CYU_ARMED_STORAGE_KEY]);
    const until = Number(res?.[CYU_ARMED_STORAGE_KEY] || 0);
    if (until > Date.now()) startCyuWatchdog({ until });
  } catch (e) { }
}
