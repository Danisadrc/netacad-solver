import { isStealthModeActive, onStealthModeChange } from "./stealth-manager.js";
import { pace } from "./pacing.js";
import { rotateFrom, firstPending, rotateToActive } from "./walk-order.js";

const browser = chrome;
const SHELL_VERSION = '1.6.0';

const NON_MATERIAL_TITLE_REGEX =
  /\b(checkpoint\s*exam|final\s*exam|practice\s*final|packet\s*tracer\s*assessment|end\s*of\s*course\s*survey|my\s*knowledge\s*check)\b/i;

const PAGE_WALK_TIMEOUT_MS = 90000;   // dihitung sebagai KEHENINGAN (heartbeat me-reset)
const PAGE_WALK_RETRY_PING_MS = 3500;
const CHAPTER_COMPLETE_POLL_MS = 12000;
const MAX_CHAPTER_ATTEMPTS = 2;
/** Batas jumlah modul yang diproses dalam satu kali Start (anti-loop). */
const MAX_MODULES_PER_RUN = 25;

let initialized = false;
let isWalking = false;
let abortRequested = false;
let activeRunToken = 0;
let pendingWalkResolver = null;
let pendingWalkId = null;
/** Reset timer keheningan; dipasang selama satu walk iframe berjalan. */
let pendingWalkTouch = null;

/** Kapan walker terakhir memberi tanda hidup (untuk mendeteksi run yang macet). */
let lastProgressAt = Date.now();
/** Status terakhir yang dilaporkan ke popup. */
let lastStatus = '';

/** Run yang tidak memberi progres selama ini dianggap mati dan boleh dimulai ulang.
 *  Harus lebih besar dari PAGE_WALK_TIMEOUT_MS (240s) supaya walk yang sah
 *  tidak pernah dianggap basi. */
const STALE_WALK_MS = 300000;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const shouldAbort = (runToken) => abortRequested || runToken !== activeRunToken || !isWalking;

/* Navigasi modul/bab juga dilambatkan: perpindahan yang terlalu cepat membuat
 * progres modul tidak tercatat. */
const abortableSleep = async (ms, runToken) => {
  const total = pace(ms);
  const step = 100;
  let elapsed = 0;
  while (elapsed < total) {
    if (shouldAbort(runToken)) return false;
    lastProgressAt = Date.now();          // heartbeat: run ini masih hidup
    const wait = Math.min(step, total - elapsed);
    await sleep(wait);
    elapsed += wait;
  }
  return !shouldAbort(runToken);
};

function updateWalkerStorage(walking, status = '') {
  if (walking) lastProgressAt = Date.now();
  lastStatus = status || '';
  if (!browser?.runtime?.id) return;
  try {
    browser.storage.local.set({
      isWalkingModule: !!walking,
      walkerStatus: status
    });
  } catch (e) { }
}

/**
 * Toast di halaman. `meowToaster` berasal dari `ai-toaster.js`; kalau modul itu
 * gagal dimuat, dulu walker berjalan tanpa satu pun tanda di layar sehingga
 * terlihat "tidak merespons". Fallback di bawah selalu menampilkan sesuatu.
 */
function showWalkerToast(title, message) {
  if (isStealthModeActive()) return;

  try {
    if (window.meowToaster?.show) {
      window.meowToaster.show(title, message);
      return;
    }
  } catch (e) { }

  try {
    const ID = 'nac-walker-toast';
    let box = document.getElementById(ID);
    if (!box) {
      box = document.createElement('div');
      box.id = ID;
      box.style.cssText = [
        'position:fixed', 'right:16px', 'bottom:16px', 'z-index:2147483647',
        'max-width:340px', 'padding:10px 14px', 'border-radius:10px',
        'background:#0f172a', 'color:#e2e8f0', 'font:13px/1.4 system-ui,sans-serif',
        'box-shadow:0 8px 24px rgba(0,0,0,.35)', 'border:1px solid #1e293b',
        'pointer-events:none', 'transition:opacity .25s'
      ].join(';');
      (document.body || document.documentElement).appendChild(box);
    }
    box.textContent = `${title}: ${message || ''}`;
    box.style.opacity = '1';
    clearTimeout(box._hideTimer);
    box._hideTimer = setTimeout(() => { box.style.opacity = '0'; }, 6000);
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
  if (container && ACTIVE_CLASS_RE.test(container.className || '')) {
    return true;
  }
  return chapterBtn.getAttribute?.('aria-expanded') === 'true';
}

/** Penanda "sedang dibuka" yang dipakai NetAcad di beberapa versi UI. */
const ACTIVE_CLASS_RE = /(^|\s)(active|is-active|current|is-current|selected|is-selected)(\s|$)|active--/i;

/**
 * Modul materi yang SEDANG DIBUKA di tab. Dipakai supaya Auto-Complete Module
 * mulai dari posisi user, bukan dari modul pertama di Course Outline.
 */
export function findActiveModuleButton() {
  const moduleBtns = Array.from(
    document.querySelectorAll('#course-outline button[id^="node-button-"][role="treeitem"]')
  ).filter(isMaterialModuleButton);
  if (moduleBtns.length === 0) return null;

  /* 1) Penanda eksplisit pada node modul. */
  const marked = moduleBtns.find((btn) => {
    try {
      const current = btn.getAttribute('aria-current');
      if (current === 'page' || current === 'true') return true;
      if (btn.getAttribute('aria-selected') === 'true') return true;
      const wrapper = btn.closest('[class*="nodeInfoContainerWrapper"]') || btn.parentElement;
      if (ACTIVE_CLASS_RE.test(wrapper?.className || '')) return true;
      if (ACTIVE_CLASS_RE.test(btn.className || '')) return true;
    } catch (e) { }
    return false;
  });
  if (marked) return marked;

  /* 2) Bab yang sedang aktif: paling akurat karena ditandai player saat bab
        dibuka, walau modulnya sendiri tidak diberi kelas "active". */
  for (const btn of moduleBtns) {
    const container = getChapterContainerForModule(btn);
    if (!container) continue;
    const chapters = Array.from(container.querySelectorAll('button[id^="submodule-button-"][role="treeitem"]'));
    const strict = chapters.find((chapter) => {
      const wrap = chapter.closest?.('[class*="subModuleContainer"]');
      return !!wrap && ACTIVE_CLASS_RE.test(wrap.className || '');
    });
    if (strict || chapters.some(isChapterActive)) return btn;
  }

  /* 3) Satu-satunya modul yang terbuka (aria-expanded). */
  const expanded = moduleBtns.filter((btn) => btn.getAttribute('aria-expanded') === 'true');
  return expanded.length === 1 ? expanded[0] : null;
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

/**
 * Opens the Course Outline sidebar if collapsed on narrow viewports.
 */
/** Bangunkan pencatatan progres: fokus/visibility + micro-scroll di semua
 *  frame (player Adapt/xAPI hanya mengirim statement saat halaman aktif). */
function nudgeProgress() {
  try {
    browser.runtime.sendMessage({ type: 'NUDGE_PROGRESS', action: 'NUDGE_PROGRESS' }).catch?.(() => { });
  } catch (e) { }
  try { window.dispatchEvent(new Event('focus')); } catch (e) { }
  try { document.dispatchEvent(new Event('visibilitychange')); } catch (e) { }
}

/**
 * Setelah sebuah modul selesai dikerjakan, ikon "completed" dan persen modul
 * sering belum ikut terbarui: xAPI butuh waktu, lalu sidebar baru refetch
 * progres saat node-nya dirender ulang. Tanpa ini, kuis sudah selesai tapi
 * checklist modul tetap kosong — gejala yang dilaporkan.
 */
async function refreshModuleProgress(moduleId, runToken) {
  nudgeProgress();

  const btn = document.getElementById(moduleId);
  if (btn && btn.getAttribute('aria-expanded') === 'true') {
    try { btn.click(); } catch (e) { }              // tutup → paksa render ulang
    if (!(await abortableSleep(400, runToken))) return;
    const again = document.getElementById(moduleId);
    try { again?.click(); } catch (e) { }           // buka → refetch GraphQL
    if (!(await abortableSleep(600, runToken))) return;
  }

  /* Beri waktu statement terakhir sampai & progres dihitung. */
  await abortableSleep(2200, runToken);
}

async function ensureOutlineOpen(runToken) {
  // Beberapa versi LMS membungkus tree di dalam #course-outline, versi lain
  // menaruh role="tree" langsung pada #course-outline. Dulu hanya bentuk
  // pertama yang dikenali → walker berhenti dengan "Buka halaman modul".
  const outlineRoot = () => document.querySelector(
    '#course-outline [role="tree"], #course-outline[role="tree"], #course-outline'
  );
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
 * Rejects Exam / Survey / Knowledge Check pages cleanly.
 */
export function findTargetMaterialModule() {
  const moduleBtns = Array.from(
    document.querySelectorAll('#course-outline button[id^="node-button-"][role="treeitem"]')
  );

  if (moduleBtns.length === 0) {
    return { error: 'Course Outline tidak ditemukan. Buka halaman modul NetAcad.' };
  }

  /* Modul yang sedang dibuka user selalu menang, walau modul lain sedang
     ter-expand di sidebar. Ini titik awal walker. */
  const activeModule = findActiveModuleButton();
  if (activeModule) {
    return { moduleBtn: activeModule };
  }

  // Check currently expanded module first
  const expandedBtns = moduleBtns.filter(btn => btn.getAttribute('aria-expanded') === 'true');
  if (expandedBtns.length > 0) {
    const expandedMaterial = expandedBtns.find(isMaterialModuleButton);
    if (expandedMaterial) {
      return { moduleBtn: expandedMaterial };
    }
    return { error: 'Buka modul materi terlebih dahulu (Exam/Survey dilewati).' };
  }

  // If user is currently viewing a non-material page (e.g. Checkpoint Exam) with nothing expanded
  if (NON_MATERIAL_TITLE_REGEX.test(document.title || '')) {
    return { error: 'Buka modul materi terlebih dahulu (Exam/Survey dilewati).' };
  }

  // Otherwise pick the first incomplete material module
  const materialModules = moduleBtns.filter(isMaterialModuleButton);
  if (materialModules.length === 0) {
    return { error: 'Buka modul materi terlebih dahulu.' };
  }

  const incomplete = materialModules.find(btn => getModulePercentage(btn) < 100);
  if (!incomplete) {
    return { alreadyComplete: true, moduleBtn: materialModules[0] };
  }

  return { moduleBtn: incomplete };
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
      pendingWalkTouch = null;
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
      console.log(
        `NetAcad Solver v${SHELL_VERSION}: sending WALK_CURRENT_PAGE`,
        { walkId, chapterTitle, url: window.location.href }
      );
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
        console.log(
          `NetAcad Solver v${SHELL_VERSION}: resending WALK_CURRENT_PAGE (no reply yet)`,
          walkId
        );
        sendWalk();
      }
    }, PAGE_WALK_RETRY_PING_MS);

    /* Timeout berbasis KEHENINGAN: setiap `PAGE_WALK_PROGRESS` dari page
       worker me-reset timer. Halaman kuis yang legit butuh menit tidak lagi
       diputus, sementara worker yang benar-benar mati tetap dilepas. */
    const armTimeout = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      timeoutTimer = setTimeout(() => {
        console.log(
          `NetAcad Solver v${SHELL_VERSION}: PAGE_WALK_DONE timed out (hening ${PAGE_WALK_TIMEOUT_MS}ms)`,
          walkId
        );
        finish({ walkId, timedOut: true, allComplete: false, remainingCount: -1 });
      }, PAGE_WALK_TIMEOUT_MS);
    };
    armTimeout();
    pendingWalkTouch = armTimeout;

    abortPoll = setInterval(() => {
      if (shouldAbort(runToken)) {
        finish({ walkId, aborted: true, allComplete: false, remainingCount: 0 });
      }
    }, 150);
  });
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

    /* Sesi selesai/berhenti = tidak perlu lagi berpura-pura aktif. Kalau
       dibiarkan menyala, denyut mouse/scroll latar terus berjalan di halaman
       yang sedang dibaca user. */
    try { browser.storage.local.set({ humanPresence: false }); } catch (e) { }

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

  console.log(
    `NetAcad Solver v${SHELL_VERSION}: startModuleWalker called`,
    { isWalking, url: window.location.href }
  );

  if (isWalking) {
    const idleMs = Date.now() - lastProgressAt;
    console.log(`NetAcad Solver v${SHELL_VERSION}: walker masih berjalan`, { idleMs });

    /* Run lama yang tidak lagi memberi progres (iframe walk timeout, halaman
       di-navigate, atau exception) dulu membuat klik berikutnya berhenti di
       sini tanpa respons apa pun. Run basi diakhiri lalu dimulai ulang. */
    if (idleMs < STALE_WALK_MS) return;

    console.log(
      `NetAcad Solver v${SHELL_VERSION}: run lama basi (${Math.round(idleMs / 1000)} detik) — memulai ulang`
    );
    stopModuleWalker('', true, false);
    await sleep(150);
    abortRequested = false;
  }

  const runToken = ++activeRunToken;
  isWalking = true;
  abortRequested = false;

  /* Sesi otomatis = sesi "hadir". Player hanya mencatat progres kalau halaman
     dianggap aktif; humanize.js yang mengurusnya (content/humanize.js). */
  try { browser.storage.local.set({ humanPresence: true }); } catch (e) { }

  const attemptsByChapter = new Map();
  const skippedChapters = new Set();

  try {
    updateWalkerStorage(true, 'Memeriksa Course Outline...');

    const outlineReady = await ensureOutlineOpen(runToken);
    console.log(
      `NetAcad Solver v${SHELL_VERSION}: outline ready`,
      outlineReady,
      {
        tree: !!document.querySelector('#course-outline [role="tree"], #course-outline[role="tree"], #course-outline'),
        nodes: document.querySelectorAll('#course-outline button[id^="node-button-"][role="treeitem"]').length
      }
    );
    if (shouldAbort(runToken)) return;

    if (!outlineReady) {
      const msg = 'Buka halaman modul NetAcad terlebih dahulu.';
      updateWalkerStorage(false, msg);
      showWalkerToast('Auto-Complete Module', msg);
      return;
    }

    const target = findTargetMaterialModule();
    console.log(
      `NetAcad Solver v${SHELL_VERSION}: target module`,
      {
        error: target.error,
        alreadyComplete: target.alreadyComplete,
        id: target.moduleBtn?.id,
        title: (target.moduleBtn?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
        percentage: target.moduleBtn ? getModulePercentage(target.moduleBtn) : null
      }
    );
    if (target.error) {
      updateWalkerStorage(false, target.error);
      showWalkerToast('Auto-Complete Module', target.error);
      return;
    }

    // Berhenti hanya kalau SEMUA modul materi sudah 100%. Dulu cukup modul yang
    // sedang terbuka 100% → walker langsung berhenti dan tidak pernah lanjut.
    const materialModuleButtons = Array.from(
      document.querySelectorAll('#course-outline button[id^="node-button-"][role="treeitem"]')
    ).filter(isMaterialModuleButton);
    const hasIncompleteModule = materialModuleButtons.some((btn) => getModulePercentage(btn) < 100);

    if (target.alreadyComplete || !hasIncompleteModule) {
      const msg = 'Semua modul sudah 100% selesai!';
      updateWalkerStorage(false, msg);
      showWalkerToast('Auto-Complete Module', msg);
      return;
    }

    /* ── Pemilihan modul untuk putaran berikutnya ──
       Urutan dimulai dari modul yang SEDANG DIBUKA user, lalu berputar ke
       modul berikutnya. Sebelumnya urutan selalu dari modul pertama di outline,
       jadi menekan Auto-Complete saat berada di modul 5 tetap mulai dari
       modul 1. */
    const startModuleBtn = target.moduleBtn || findActiveModuleButton();
    const startModuleId = startModuleBtn?.id || null;
    const orderedModules = rotateFrom(materialModuleButtons, startModuleId);

    console.log(
      `NetAcad Solver v${SHELL_VERSION}: start module`,
      {
        id: startModuleId,
        title: (startModuleBtn?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 90),
        order: orderedModules.map((btn) => btn.id)
      }
    );

    const pickNextModule = (visited, stalled) => {
      const pending = firstPending(
        orderedModules,
        (btn) => !visited.has(btn.id) && !stalled.has(btn.id) && getModulePercentage(btn) < 100
      );
      return pending || null;
    };

    /* Bab juga dimulai dari bab yang sedang aktif, bukan dari bab pertama. */
    const orderChapters = (chapters) => rotateToActive(chapters, isChapterActive);

    const getModuleTitle = (btn) => {
      const nameEl = btn?.querySelector?.('[class*="nodeName"]');
      return (nameEl?.getAttribute?.('title') || nameEl?.textContent || btn?.textContent || 'Modul')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 90);
    };

    /* ── Worker satu modul ── */
    const walkModuleChapters = async (moduleId) => {
      while (!shouldAbort(runToken)) {
      const liveModuleBtn = document.getElementById(moduleId);
      if (!liveModuleBtn || !isMaterialModuleButton(liveModuleBtn)) {
        console.log(`NetAcad Solver v${SHELL_VERSION}: module button gone or no longer material; stopping`);
        break;
      }

      if (getModulePercentage(liveModuleBtn) >= 100) {
        console.log(`NetAcad Solver v${SHELL_VERSION}: module reached 100%; stopping`);
        break;
      }

      const chapters = orderChapters(await ensureModuleExpandedAndGetChapters(moduleId, runToken));
      if (shouldAbort(runToken) || chapters.length === 0) {
        console.log(
          `NetAcad Solver v${SHELL_VERSION}: chapter list empty; stopping`,
          { aborted: shouldAbort(runToken), chapters: chapters.length }
        );
        break;
      }

      const totalCount = chapters.length;
      const completedCount = chapters.filter(isChapterCompleted).length;
      const nextChapter = chapters.find(ch => !isChapterCompleted(ch) && !skippedChapters.has(ch.id));

      if (!nextChapter) {
        console.log(
          `NetAcad Solver v${SHELL_VERSION}: no incomplete chapter left`,
          { totalCount, completedCount, skipped: [...skippedChapters] }
        );
        break;
      }

      const chapterId = nextChapter.id;
      const chapterTitle = getChapterTitle(nextChapter);
      const shortLabel = getShortChapterLabel(chapterTitle);
      const attempts = (attemptsByChapter.get(chapterId) || 0) + 1;
      attemptsByChapter.set(chapterId, attempts);

      const statusMsg = `Walking ${shortLabel} (${completedCount + 1}/${totalCount})...`;
      updateWalkerStorage(true, statusMsg);
      showWalkerToast('Auto-Complete Module', statusMsg);
      console.log(
        `NetAcad Solver v${SHELL_VERSION}: walking chapter`,
        {
          chapterId,
          chapterTitle,
          shortLabel,
          attempts,
          completedCount,
          totalCount,
          active: isChapterActive(nextChapter)
        }
      );

      // Navigate to the chapter if not already active (or on retry to ensure focus)
      if (!isChapterActive(nextChapter) || attempts > 1) {
        nextChapter.click();
        console.log(`NetAcad Solver v${SHELL_VERSION}: clicked chapter`, chapterId);
        if (!(await abortableSleep(900, runToken))) break;
      } else {
        if (!(await abortableSleep(250, runToken))) break;
      }

      const walkId = `walk-${runToken}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const walkRes = await requestIframeWalk(walkId, chapterTitle, runToken);
      console.log(
        `NetAcad Solver v${SHELL_VERSION}: iframe walk result`,
        walkId,
        walkRes
      );
      if (shouldAbort(runToken) || walkRes?.aborted) break;

      // Poll up to 4s for sidebar icon to sync to `img[alt="completed"]` via xAPI + GraphQL
      const pollStart = Date.now();
      let nowCompleted = false;
      let nudged = false;
      while (Date.now() - pollStart < CHAPTER_COMPLETE_POLL_MS) {
        if (shouldAbort(runToken)) break;
        const liveChapterBtn = document.getElementById(chapterId);
        if (liveChapterBtn && isChapterCompleted(liveChapterBtn)) {
          nowCompleted = true;
          break;
        }
        /* Setelah 3 detik belum tercentang: bangunkan player, jangan menunggu
           pasif. Ini yang membedakan "selesai" dari "selesai & tercatat". */
        if (!nudged && Date.now() - pollStart > 3000) {
          nudged = true;
          nudgeProgress();
          console.log(`NetAcad Solver v${SHELL_VERSION}: progres belum tercatat, membangunkan player`, chapterId);
        }
        await sleep(250);
      }

      if (shouldAbort(runToken)) break;

      if (!nowCompleted && attempts >= MAX_CHAPTER_ATTEMPTS) {
        skippedChapters.add(chapterId);
      }

      if (!(await abortableSleep(350, runToken))) break;
      }
    };

    /* ── Loop modul: satu modul selesai → LANJUT ke modul berikutnya ──
       Sebelumnya walker berhenti setelah modul yang sedang terbuka. Karena
       modul itu masih < 100%, menekan Start lagi mengulang modul yang sama dan
       terlihat seperti "loop di satu modul". Sekarang tiap modul hanya dicoba
       sekali, lalu lanjut ke modul materi berikutnya. */
    const visitedModules = new Set();
    const stalledModules = new Set();
    let moduleRounds = 0;

    while (!shouldAbort(runToken) && moduleRounds < MAX_MODULES_PER_RUN) {
      moduleRounds++;

      const moduleBtn = pickNextModule(visitedModules, stalledModules);
      if (!moduleBtn) {
        console.log(`NetAcad Solver v${SHELL_VERSION}: no incomplete material module left`);
        break;
      }

      const moduleId = moduleBtn.id;
      const moduleTitle = getModuleTitle(moduleBtn);
      const moduleBefore = getModulePercentage(moduleBtn);

      /* Tampakkan saat daftar berputar kembali ke modul sebelum posisi user
         (semua modul sesudahnya sudah diproses/dilewati). */
      if (moduleRounds > 1 && orderedModules[0] && moduleId === orderedModules[0].id) {
        console.log(
          `NetAcad Solver v${SHELL_VERSION}: daftar berputar ke awal (${moduleTitle}) — modul setelah titik start sudah diproses`
        );
      }

      const statusMsg = `Modul: ${moduleTitle} (${moduleBefore}%)`;
      updateWalkerStorage(true, statusMsg);
      showWalkerToast('Auto-Complete Module', statusMsg);

      const chapters = await ensureModuleExpandedAndGetChapters(moduleId, runToken);
      console.log(`NetAcad Solver v${SHELL_VERSION}: chapters loaded`, {
        moduleId,
        moduleTitle,
        chapters: chapters.length
      });
      if (shouldAbort(runToken)) return;

      if (chapters.length === 0) {
        console.log(`NetAcad Solver v${SHELL_VERSION}: module has no chapters; skipping`, moduleId);
        stalledModules.add(moduleId);
        continue;
      }

      await walkModuleChapters(moduleId);
      if (shouldAbort(runToken)) return;

      /* Pastikan progres modul benar-benar tercatat sebelum ditinggalkan. */
      await refreshModuleProgress(moduleId, runToken);
      if (shouldAbort(runToken)) return;

      const liveModuleBtn = document.getElementById(moduleId);
      const moduleAfter = liveModuleBtn ? getModulePercentage(liveModuleBtn) : moduleBefore;
      console.log(`NetAcad Solver v${SHELL_VERSION}: module finished`, {
        moduleId,
        moduleTitle,
        before: moduleBefore,
        after: moduleAfter
      });

      visitedModules.add(moduleId);
      // Tidak ada progres → jangan diulang, pindah modul (anti-loop).
      if (moduleAfter <= moduleBefore) stalledModules.add(moduleId);

      if (!(await abortableSleep(600, runToken))) break;
    }

    if (!shouldAbort(runToken)) {
      const finalMsg = stalledModules.size === 0
        ? `Selesai — ${visitedModules.size} modul diproses`
        : `Selesai — ${visitedModules.size} modul, ${stalledModules.size} dilewati`;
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
    browser.runtime.onMessage.addListener((req, sender, sendResponse) => {
      const action = req?.action || req?.type;

      if (action === 'GET_WALKER_STATE') {
        sendResponse({
          ok: true,
          version: SHELL_VERSION,
          walking: isWalking,
          stale: isWalking && Date.now() - lastProgressAt > STALE_WALK_MS,
          status: lastStatus
        });
        return false;
      }

      if (action === 'START_MODULE_WALKER') {
        startModuleWalker();
      } else if (action === 'STOP_MODULE_WALKER') {
        stopModuleWalker('Module Walker stopped.', false, false);
      } else if (action === 'PAGE_WALK_PROGRESS') {
        // Page worker masih hidup → jangan biarkan timeout keheningan memutus.
        if (!pendingWalkId || !req.walkId || req.walkId === pendingWalkId) {
          pendingWalkTouch?.();
        }
      } else if (action === 'PAGE_WALK_DONE') {
        console.log(
          `NetAcad Solver v${SHELL_VERSION}: PAGE_WALK_DONE received`,
          { pendingWalkId, walkId: req.walkId, payload: req }
        );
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
