import { isStealthModeActive, onStealthModeChange } from "./stealth-manager.js";

const browser = chrome;

const NON_MATERIAL_TITLE_REGEX =
  /\b(checkpoint\s*exam|final\s*exam|practice\s*final|packet\s*tracer\s*assessment|end\s*of\s*course\s*survey|my\s*knowledge\s*check)\b/i;

// Chapters that need manual work (Packet Tracer / hands-on lab) are walked once,
// then skipped instead of being retried forever.
const MANUAL_CHAPTER_TITLE_REGEX =
  /\b(lab|packet\s*tracer|pt\s*activity|hands[-\s]*on|activity\s*file)\b/i;

const PAGE_WALK_TIMEOUT_MS = 60000;
const PAGE_WALK_RETRY_PING_MS = 3500;
const CHAPTER_COMPLETE_POLL_MS = 4000;
const MAX_CHAPTER_ATTEMPTS = 2;
const MODULE_ADVANCE_DELAY_MS = 600;

let initialized = false;
let isWalking = false;
let abortRequested = false;
let activeRunToken = 0;
let pendingWalkResolver = null;
let pendingWalkId = null;

// Survives repeated clicks on "Auto-Complete Module" while the tab stays open,
// so manual labs are not re-walked over and over.
const manualSkippedChapters = new Set();

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const shouldAbort = (runToken) => abortRequested || runToken !== activeRunToken || !isWalking;

const abortableSleep = async (ms, runToken) => {
  const step = 100;
  let elapsed = 0;
  while (elapsed < ms) {
    if (shouldAbort(runToken)) return false;
    const wait = Math.min(step, ms - elapsed);
    await sleep(wait);
    elapsed += wait;
  }
  return !shouldAbort(runToken);
};

function updateWalkerStorage(walking, status = '') {
  if (!browser?.runtime?.id) return;
  try {
    browser.storage.local.set({
      isWalkingModule: !!walking,
      walkerStatus: status
    });
  } catch (e) { }
}

function showWalkerToast(title, message) {
  if (isStealthModeActive()) return;
  try {
    if (window.meowToaster) {
      window.meowToaster.show(title, message);
    }
  } catch (e) { }
}

/**
 * Verifies a Course Outline module button represents a study material module
 * (has `span[class*="assignmentIcon"][title="Assignment"]`), never an Exam/Survey/Knowledge Check.
 */
export function isMaterialModuleButton(moduleBtn) {
  if (!moduleBtn) return false;

  const hasAssignmentIcon = !!moduleBtn.querySelector?.(
    'span[class*="assignmentIcon"][title="Assignment"], span[class*="assignmentIcon"]'
  );
  if (!hasAssignmentIcon) return false;

  const nameEl = moduleBtn.querySelector?.('[class*="nodeName"]');
  const titleText = (nameEl?.textContent || moduleBtn.textContent || '').replace(/\s+/g, ' ').trim();
  if (NON_MATERIAL_TITLE_REGEX.test(titleText)) {
    return false;
  }

  return true;
}

export function getModulePercentage(moduleBtn) {
  if (!moduleBtn) return 0;
  const bar = moduleBtn.querySelector?.('[class*="progressBar"][data-percentage]');
  const attr = bar?.getAttribute?.('data-percentage');
  if (attr !== null && attr !== undefined && attr !== '') {
    const parsed = parseInt(attr, 10);
    if (!Number.isNaN(parsed)) return parsed;
  }
  const label = moduleBtn.querySelector?.('[class*="progressbarLabel"]')?.textContent || '';
  const match = label.match(/(\d+)\s*%/);
  return match ? parseInt(match[1], 10) : 0;
}

export function isChapterCompleted(chapterBtn) {
  if (!chapterBtn) return false;
  const completedImg = chapterBtn.querySelector?.(
    '[class*="subModuleStatus"] img[alt="completed"], img[alt="completed"], img[src*="ico_completed.svg"]'
  );
  return !!completedImg;
}

function isChapterActive(chapterBtn) {
  if (!chapterBtn) return false;
  const container = chapterBtn.closest?.('[class*="subModuleContainer"]');
  if (container && /\bactive\b|active--/i.test(container.className || '')) {
    return true;
  }
  return chapterBtn.getAttribute?.('aria-expanded') === 'true';
}

function getChapterTitle(chapterBtn) {
  const nameEl = chapterBtn?.querySelector?.('[class*="subModuleName"]');
  return (nameEl?.getAttribute?.('title') || nameEl?.textContent || chapterBtn?.textContent || 'Chapter')
    .replace(/\s+/g, ' ')
    .trim();
}

function getShortChapterLabel(title) {
  const m = title.match(/^(\d+\.\d+)/);
  return m ? m[1] : title.slice(0, 24);
}

function getModuleTitle(moduleBtn) {
  const nameEl = moduleBtn?.querySelector?.('[class*="nodeName"]');
  return (nameEl?.textContent || moduleBtn?.textContent || 'Module')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Opens the Course Outline sidebar if collapsed on narrow viewports.
 */
async function ensureOutlineOpen(runToken) {
  const outlineRoot = () => document.querySelector('#course-outline [role="tree"]');
  const hasNodes = () => document.querySelectorAll('#course-outline button[id^="node-button-"][role="treeitem"]').length > 0;

  if (outlineRoot() && hasNodes()) return true;

  const buttons = Array.from(document.querySelectorAll('button'));
  const toggleBtn = buttons.find(btn => {
    const aria = (btn.getAttribute('aria-label') || '').trim();
    const title = (btn.getAttribute('title') || '').trim();
    const text = (btn.textContent || '').trim();
    return /toggle\s*outline/i.test(`${aria} ${title} ${text}`);
  });

  if (toggleBtn) {
    toggleBtn.click();
  }

  const start = Date.now();
  while (Date.now() - start < 3000) {
    if (shouldAbort(runToken)) return false;
    if (outlineRoot() && hasNodes()) return true;
    await sleep(150);
  }

  return !!(outlineRoot() && hasNodes());
}

/**
 * Selects the active material module (or first incomplete material module).
 * Exam / Survey / Knowledge Check nodes are ignored instead of blocking the run.
 */
export function findTargetMaterialModule(excludeIds = []) {
  const moduleBtns = Array.from(
    document.querySelectorAll('#course-outline button[id^="node-button-"][role="treeitem"]')
  );

  if (moduleBtns.length === 0) {
    return { error: 'Course Outline tidak ditemukan. Buka halaman modul NetAcad.' };
  }

  const excluded = new Set(excludeIds);
  const materialModules = moduleBtns
    .filter(isMaterialModuleButton)
    .filter(btn => !excluded.has(btn.id));

  if (materialModules.length === 0) {
    return { error: 'Tidak ada modul materi yang tersisa.' };
  }

  // Prefer the module currently expanded by the user, as long as it still needs work.
  const expandedMaterial = materialModules.find(btn => btn.getAttribute('aria-expanded') === 'true');
  if (expandedMaterial && getModulePercentage(expandedMaterial) < 100) {
    return { moduleBtn: expandedMaterial };
  }

  const incomplete = materialModules.find(btn => getModulePercentage(btn) < 100);
  if (incomplete) {
    return { moduleBtn: incomplete };
  }

  return { alreadyComplete: true, moduleBtn: materialModules[0] };
}

/**
 * Finds the next incomplete material module after the current one (wraps around once).
 */
function findNextIncompleteMaterialModule(currentModuleId, excludeIds) {
  const materialModules = Array.from(
    document.querySelectorAll('#course-outline button[id^="node-button-"][role="treeitem"]')
  ).filter(isMaterialModuleButton);

  if (materialModules.length === 0) return null;

  const excluded = new Set(excludeIds);
  const currentIndex = materialModules.findIndex(btn => btn.id === currentModuleId);
  const ordered = currentIndex >= 0
    ? [...materialModules.slice(currentIndex + 1), ...materialModules.slice(0, currentIndex)]
    : materialModules;

  return ordered.find(btn => !excluded.has(btn.id) && getModulePercentage(btn) < 100) || null;
}

function getChapterContainerForModule(moduleBtn) {
  if (!moduleBtn) return null;
  const controlsId = moduleBtn.getAttribute('aria-controls');
  if (controlsId) {
    const byId = document.getElementById(controlsId);
    if (byId) return byId;
  }

  const wrapper = moduleBtn.closest?.('[class*="nodeInfoContainerWrapper"]') || moduleBtn.parentElement;
  if (wrapper?.nextElementSibling?.getAttribute?.('role') === 'group') {
    return wrapper.nextElementSibling;
  }
  return wrapper?.parentElement?.querySelector?.('div[role="group"][class*="subSection"]') || null;
}

async function ensureModuleExpandedAndGetChapters(moduleId, runToken) {
  let moduleBtn = document.getElementById(moduleId);
  if (!moduleBtn) return [];

  if (moduleBtn.getAttribute('aria-expanded') !== 'true') {
    moduleBtn.click();
    const start = Date.now();
    while (Date.now() - start < 2800) {
      if (shouldAbort(runToken)) return [];
      moduleBtn = document.getElementById(moduleId);
      const container = getChapterContainerForModule(moduleBtn);
      const chapters = container
        ? Array.from(container.querySelectorAll('button[id^="submodule-button-"][role="treeitem"]'))
        : [];
      if (chapters.length > 0) return chapters;
      await sleep(150);
    }
  }

  moduleBtn = document.getElementById(moduleId);
  const container = getChapterContainerForModule(moduleBtn);
  return container
    ? Array.from(container.querySelectorAll('button[id^="submodule-button-"][role="treeitem"]'))
    : [];
}

/**
 * Dispatches WALK_CURRENT_PAGE through background.js relay to the Course content iframe
 * and awaits PAGE_WALK_DONE (with 1 retry ping if iframe was still loading).
 */
function requestIframeWalk(walkId, chapterTitle, runToken) {
  return new Promise((resolve) => {
    let settled = false;
    let resendTimer = null;
    let timeoutTimer = null;
    let abortPoll = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (resendTimer) clearTimeout(resendTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (abortPoll) clearInterval(abortPoll);
      if (pendingWalkId === walkId) {
        pendingWalkId = null;
        pendingWalkResolver = null;
      }
      resolve(result);
    };

    pendingWalkId = walkId;
    pendingWalkResolver = finish;

    const sendWalk = () => {
      if (settled || shouldAbort(runToken)) return;
      try {
        browser.runtime.sendMessage({
          type: 'WALK_CURRENT_PAGE',
          action: 'WALK_CURRENT_PAGE',
          walkId,
          chapterTitle,
          isMaterialModule: true
        }).catch?.(() => { });
      } catch (e) { }
    };

    sendWalk();

    // Resend once after 3.5s in case iframe was still finishing initial module load
    resendTimer = setTimeout(() => {
      if (!settled && !shouldAbort(runToken)) {
        sendWalk();
      }
    }, PAGE_WALK_RETRY_PING_MS);

    timeoutTimer = setTimeout(() => {
      finish({ walkId, timedOut: true, allComplete: false, remainingCount: -1 });
    }, MANUAL_CHAPTER_TITLE_REGEX.test(chapterTitle || '') ? 30000 : PAGE_WALK_TIMEOUT_MS);

    abortPoll = setInterval(() => {
      if (shouldAbort(runToken)) {
        finish({ walkId, aborted: true, allComplete: false, remainingCount: 0 });
      }
    }, 150);
  });
}

/**
 * Walks every not-yet-completed chapter of one module.
 * Manual labs are walked once, then skipped (never retried on later clicks).
 */
async function walkModuleChapters({
  moduleId,
  runToken,
  attemptsByChapter,
  skippedChapters
}) {
  let completedNow = 0;
  let skippedNow = 0;

  while (!shouldAbort(runToken)) {
    const liveModuleBtn = document.getElementById(moduleId);
    if (!liveModuleBtn || !isMaterialModuleButton(liveModuleBtn)) break;

    if (getModulePercentage(liveModuleBtn) >= 100) {
      break;
    }

    const chapters = await ensureModuleExpandedAndGetChapters(moduleId, runToken);
    if (shouldAbort(runToken) || chapters.length === 0) break;

    const totalCount = chapters.length;
    const completedCount = chapters.filter(isChapterCompleted).length;
    const nextChapter = chapters.find(ch =>
      !isChapterCompleted(ch) &&
      !skippedChapters.has(ch.id) &&
      !manualSkippedChapters.has(ch.id)
    );

    if (!nextChapter) break;

    const chapterId = nextChapter.id;
    const chapterTitle = getChapterTitle(nextChapter);
    const shortLabel = getShortChapterLabel(chapterTitle);
    const attempts = (attemptsByChapter.get(chapterId) || 0) + 1;
    attemptsByChapter.set(chapterId, attempts);

    const isManualTitle = MANUAL_CHAPTER_TITLE_REGEX.test(chapterTitle);
    const maxAttempts = isManualTitle ? 1 : MAX_CHAPTER_ATTEMPTS;

    const statusMsg = `Walking ${shortLabel} (${completedCount + 1}/${totalCount})...`;
    updateWalkerStorage(true, statusMsg);
    showWalkerToast('Auto-Complete Module', statusMsg);

    // Navigate to the chapter if not already active (or on retry to ensure focus)
    if (!isChapterActive(nextChapter) || attempts > 1) {
      nextChapter.click();
      if (!(await abortableSleep(900, runToken))) break;
    } else {
      if (!(await abortableSleep(250, runToken))) break;
    }

    const walkId = `walk-${runToken}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const walkRes = await requestIframeWalk(walkId, chapterTitle, runToken);
    if (shouldAbort(runToken) || walkRes?.aborted) break;

    // Poll up to 4s for sidebar icon to sync to `img[alt="completed"]` via xAPI + GraphQL
    const pollStart = Date.now();
    let nowCompleted = false;
    while (Date.now() - pollStart < CHAPTER_COMPLETE_POLL_MS) {
      if (shouldAbort(runToken)) break;
      const liveChapterBtn = document.getElementById(chapterId);
      if (liveChapterBtn && isChapterCompleted(liveChapterBtn)) {
        nowCompleted = true;
        break;
      }
      await sleep(250);
    }

    if (shouldAbort(runToken)) break;

    if (nowCompleted) {
      completedNow++;
    } else {
      const isManualActivity = !!walkRes?.manualActivity;
      if (isManualActivity) {
        manualSkippedChapters.add(chapterId);
        skippedChapters.add(chapterId);
        skippedNow++;
        const skipMsg = `Lab manual dilewati: ${shortLabel}`;
        updateWalkerStorage(true, skipMsg);
        showWalkerToast('Auto-Complete Module', skipMsg);
      } else if (attempts >= maxAttempts) {
        skippedChapters.add(chapterId);
        skippedNow++;
      }
    }

    if (!(await abortableSleep(350, runToken))) break;
  }

  return { completedNow, skippedNow };
}

export function stopModuleWalker(reason = '', silent = false, broadcastStop = true) {
  const wasWalking = isWalking;
  abortRequested = true;
  activeRunToken++;
  isWalking = false;

  if (pendingWalkResolver) {
    const resolveFn = pendingWalkResolver;
    pendingWalkResolver = null;
    pendingWalkId = null;
    resolveFn({ aborted: true, allComplete: false, remainingCount: 0 });
  }

  if (wasWalking) {
    updateWalkerStorage(false, '');
    if (broadcastStop && browser?.runtime?.id) {
      try {
        browser.runtime.sendMessage({
          type: 'STOP_MODULE_WALKER',
          action: 'STOP_MODULE_WALKER',
          reason
        }).catch?.(() => { });
      } catch (e) { }
    }
    if (!silent && reason) {
      showWalkerToast('Auto-Complete Module', reason);
    }
  }
}

export async function startModuleWalker() {
  if (window !== window.top) return;
  if (isWalking) return;

  const runToken = ++activeRunToken;
  isWalking = true;
  abortRequested = false;

  const attemptsByChapter = new Map();
  const skippedChapters = new Set();
  const processedModules = new Set();
  let totalCompleted = 0;
  let totalSkipped = 0;

  try {
    updateWalkerStorage(true, 'Memeriksa Course Outline...');

    const outlineReady = await ensureOutlineOpen(runToken);
    if (shouldAbort(runToken)) return;

    if (!outlineReady) {
      const msg = 'Buka halaman modul NetAcad terlebih dahulu.';
      updateWalkerStorage(false, msg);
      showWalkerToast('Auto-Complete Module', msg);
      return;
    }

    let target = findTargetMaterialModule();
    if (target.error) {
      updateWalkerStorage(false, target.error);
      showWalkerToast('Auto-Complete Module', target.error);
      return;
    }

    if (target.alreadyComplete) {
      const msg = 'Semua modul materi sudah 100% selesai!';
      updateWalkerStorage(false, msg);
      showWalkerToast('Auto-Complete Module', msg);
      return;
    }

    // Walk every incomplete material module in order, instead of stopping on
    // the first module and repeating it on the next click.
    while (!shouldAbort(runToken)) {
      const moduleBtn = target.moduleBtn;
      if (!moduleBtn) break;

      const moduleId = moduleBtn.id;
      if (processedModules.has(moduleId)) break;
      processedModules.add(moduleId);

      const moduleTitle = getModuleTitle(moduleBtn);
      const moduleLabel = moduleTitle.length > 44 ? `${moduleTitle.slice(0, 44)}…` : moduleTitle;

      const initialChapters = await ensureModuleExpandedAndGetChapters(moduleId, runToken);
      if (shouldAbort(runToken)) break;

      if (initialChapters.length > 0) {
        updateWalkerStorage(true, `Module: ${moduleLabel}`);
        showWalkerToast('Auto-Complete Module', `Module: ${moduleLabel}`);

        const result = await walkModuleChapters({
          moduleId,
          runToken,
          attemptsByChapter,
          skippedChapters
        });
        totalCompleted += result.completedNow;
        totalSkipped += result.skippedNow;
      } else {
        // Give a slow-loading outline one more chance before moving on.
        if (!(await abortableSleep(900, runToken))) break;
        const retryChapters = await ensureModuleExpandedAndGetChapters(moduleId, runToken);
        if (shouldAbort(runToken)) break;
        if (retryChapters.length > 0) {
          updateWalkerStorage(true, `Module: ${moduleLabel}`);
          showWalkerToast('Auto-Complete Module', `Module: ${moduleLabel}`);

          const result = await walkModuleChapters({
            moduleId,
            runToken,
            attemptsByChapter,
            skippedChapters
          });
          totalCompleted += result.completedNow;
          totalSkipped += result.skippedNow;
        }
      }

      if (shouldAbort(runToken)) break;

      const nextModule = findNextIncompleteMaterialModule(moduleId, processedModules);
      if (!nextModule) break;

      target = { moduleBtn: nextModule };
      const nextTitle = getModuleTitle(nextModule);
      const nextLabel = nextTitle.length > 44 ? `${nextTitle.slice(0, 44)}…` : nextTitle;
      updateWalkerStorage(true, `Lanjut ke module: ${nextLabel}`);
      showWalkerToast('Auto-Complete Module', `Lanjut ke module: ${nextLabel}`);

      if (!(await abortableSleep(MODULE_ADVANCE_DELAY_MS, runToken))) break;
    }

    if (!shouldAbort(runToken)) {
      let finalMsg;
      if (totalCompleted === 0 && totalSkipped === 0) {
        finalMsg = 'Tidak ada bab baru yang bisa diproses.';
      } else if (totalSkipped === 0) {
        finalMsg = `Selesai! ${totalCompleted} bab berhasil diproses.`;
      } else {
        finalMsg = `Selesai! ${totalCompleted} bab berhasil, ${totalSkipped} lab manual dilewati.`;
      }
      updateWalkerStorage(false, finalMsg);
      showWalkerToast('Auto-Complete Module', finalMsg);
    }
  } catch (err) {
    console.error('NetAcad Solver: Module Walker error', err);
    updateWalkerStorage(false, err?.message || 'Module Walker error');
    showWalkerToast('Module Walker Error', err?.message || 'Unexpected error.');
  } finally {
    if (runToken === activeRunToken) {
      isWalking = false;
      // Ensure isWalkingModule is always false on exit (preserve final status message if non-aborted)
      if (abortRequested) {
        updateWalkerStorage(false, '');
      }
    }
  }
}

export function initModuleWalkerShell() {
  if (window !== window.top) return;
  if (initialized) return;
  initialized = true;

  // Emergency shortcut: Escape immediately cancels walker
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isWalking) {
      stopModuleWalker('Module Walker stopped (Escape).');
    }
  }, true);

  // Activating Stealth Mode (Alt + H) immediately cancels walker silently
  onStealthModeChange((enabled) => {
    if (enabled && isWalking) {
      stopModuleWalker('', true);
    }
  });

  if (browser?.runtime?.id) {
    browser.runtime.onMessage.addListener((req) => {
      const action = req?.action || req?.type;
      if (action === 'START_MODULE_WALKER') {
        startModuleWalker();
      } else if (action === 'STOP_MODULE_WALKER') {
        stopModuleWalker('Module Walker stopped.', false, false);
      } else if (action === 'PAGE_WALK_DONE') {
        if (pendingWalkResolver && (!pendingWalkId || req.walkId === pendingWalkId)) {
          const resolveFn = pendingWalkResolver;
          pendingWalkResolver = null;
          pendingWalkId = null;
          resolveFn(req);
        }
      }
    });

    browser.storage.onChanged.addListener((changes, areaName) => {
      if (
        areaName === 'local' &&
        Object.prototype.hasOwnProperty.call(changes, 'isWalkingModule') &&
        changes.isWalkingModule.newValue === false &&
        isWalking
      ) {
        stopModuleWalker('Module Walker stopped.', false, true);
      }
    });
  }

  window.addEventListener('beforeunload', () => {
    if (isWalking) {
      stopModuleWalker('', true, true);
    }
  });
}
