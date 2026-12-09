/**
 * diag.js — perekam kondisi kuis untuk diagnosa.
 *
 * Tujuannya satu: berhenti menebak. Kalau kuis macet, file ini menyimpan
 * SEMUA yang dibutuhkan untuk memperbaikinya dalam sekali jalan:
 *
 *   - apakah frame ini benar-benar berisi kuis, dan tag/CSS-class yang dipakai
 *   - HTML mentah soal yang belum terjawab (sumber kebenaran untuk selector)
 *   - apa yang BANK kira jawabannya vs opsi yang benar-benar ada di DOM
 *     (`prediction` — ini yang langsung menunjukkan kenapa kuis tidak selesai:
 *      bank kosong, tipe soal salah dibaca, host soal tidak ketemu, atau teks
 *      opsi tidak cocok)
 *   - bentuk data `_items`/`_options` yang tertangkap (jenis kunci jawaban)
 *   - dari URL mana bank jawaban diisi, dan apakah bank kosong
 *   - status tiap input/tombol di dalam soal (checked, disabled, aria-*)
 *
 * Ditulis ke `chrome.storage.local.quizDiagnostics` (dibaca popup →
 * "Salin diagnostik kuis"). Hanya frame yang memang punya kuis yang menulis,
 * jadi hasilnya tidak tertimpa frame navigasi.
 */

const KEY = 'quizDiagnostics';
const QUIZ_HOST_SEL = [
    'mcq-view', 'matching-view', 'object-matching-view', 'matching-dropdown-view',
    'fill-in-the-blank-view', 'true-false-view', 'true-false-question-view',
    'question-view', 'assessment-view', 'lib-assessment-player', 'assessment-player'
].join(',');

const STALL_AFTER_MS = 12000;
const REWRITE_EVERY_MS = 30000;
const MAX_FRAGMENT = 7000;
const MAX_HOSTS = 4;
const WRITE_MIN_GAP_MS = 3000;

const text = (el, max = 300) =>
    String(el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, max);

function isVisible(el) {
    try {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        if (!r || r.width <= 1 || r.height <= 1) return false;
        const st = el.ownerDocument?.defaultView?.getComputedStyle(el);
        return !(st && (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0'));
    } catch (e) {
        return false;
    }
}

/** Cari host soal termasuk di dalam shadow root terbuka (2 tingkat). */
function findHosts() {
    const out = [];
    const scan = (root, depth) => {
        if (!root || depth > 2) return;
        try {
            for (const el of root.querySelectorAll(QUIZ_HOST_SEL)) out.push(el);
            for (const el of root.querySelectorAll('*')) {
                if (el.shadowRoot) scan(el.shadowRoot, depth + 1);
            }
        } catch (e) { }
    };
    scan(document, 0);
    return out.filter(isVisible);
}

/* Kalau NetAcad mengganti markup kuis (custom element-nya hilang), selector di
 * atas tidak menemukan apa pun dan diagnosa malah kosong. Cadangan ini mencari
 * container kuis generik supaya HTML-nya tetap tertangkap. */
const GENERIC_HOST_SEL = [
    '[role="radiogroup"]', '.mcq', '.js-mcq', 'form',
    '[class*="question"]', '[class*="quiz"]', '[class*="assessment"]', '[class*="component"]'
].join(',');

const HAS_CONTROL_SEL = 'input[type="radio"], input[type="checkbox"], input[type="text"], textarea, select';

function findGenericHosts() {
    let candidates = [];
    try {
        candidates = Array.from(document.querySelectorAll(GENERIC_HOST_SEL)).filter(isVisible);
    } catch (e) {
        return [];
    }

    candidates = candidates.filter((el) => {
        try {
            return el.querySelectorAll(HAS_CONTROL_SEL).length > 0 &&
                /* Radio/checkbox wajib: form pencarian / login tidak boleh
                   ikut tertangkap dan mengotori snapshot. */
                el.querySelectorAll('input[type="radio"], input[type="checkbox"]').length > 0;
        } catch (e) {
            return false;
        }
    });

    /* Simpan yang paling dalam (per-soal), bukan pembungkus seluruh kuis. */
    const innermost = candidates.filter(
        (el) => !candidates.some((other) => other !== el && el.contains(other))
    );
    return innermost.slice(0, MAX_HOSTS);
}

/** Host + sumbernya: 'quiz-selector' (markup dikenali) atau 'generic'. */
function findHostsWithSource() {
    const strict = findHosts();
    if (strict.length > 0) return { hosts: strict, source: 'quiz-selector' };
    const generic = findGenericHosts();
    return { hosts: generic, source: generic.length ? 'generic-fallback' : 'none' };
}

function isAnswered(host) {
    const inputs = Array.from(host.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
    return inputs.some((i) => i.checked) ||
        host.querySelector('[aria-checked="true"], [aria-pressed="true"], .is-selected, .is-checked, [data-nac-selected="1"]') !== null;
}

function describeHost(host) {
    const inputs = Array.from(host.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
    const buttons = Array.from(host.querySelectorAll('button, [role="button"], label[class]'));

    return {
        tag: host.tagName.toLowerCase(),
        id: host.id || '',
        class: String(host.className || '').slice(0, 160),
        answered: isAnswered(host),
        text: text(host, 260),
        inputs: inputs.slice(0, 8).map((input) => ({
            type: input.type,
            id: input.id || '',
            name: input.name || '',
            checked: !!input.checked,
            disabled: !!input.disabled,
            value: String(input.value || '').slice(0, 40),
            label: text(input.closest('label') || host.querySelector(`label[for="${input.id}"]`), 90)
        })),
        buttons: buttons.slice(0, 10).map((btn) => ({
            tag: btn.tagName.toLowerCase(),
            class: String(btn.className || '').slice(0, 80),
            text: text(btn, 60),
            disabled: !!btn.disabled,
            ariaPressed: btn.getAttribute?.('aria-pressed') || '',
            nacSelected: btn.getAttribute?.('data-nac-selected') || ''
        })),
        /** HTML mentah: inilah yang dipakai untuk menulis selector yang benar. */
        html: String(host.outerHTML || '').slice(0, MAX_FRAGMENT)
    };
}

function bankApi() {
    try {
        return window.NACBank || null;
    } catch (e) {
        return null;
    }
}

export function collectQuizSnapshot(reason = 'manual') {
    const api = bankApi();
    const bank = (() => {
        try { return api?.stats?.() || null; } catch (e) { return null; }
    })();

    /* prediction = "bank bilang jawabannya X, DOM punya opsi Y". Selisih di
       antara keduanya adalah penyebab kuis tidak pernah selesai. */
    let prediction = [];
    try { prediction = api?.predict?.() || []; } catch (e) { prediction = []; }

    /* Dialog "Submit My Assessment": kalau ini muncul dan kotaknya belum
       dicentang, itu penyebab kuis berhenti di halaman terakhir. */
    let submitDialog = null;
    try { submitDialog = api?.submitConfirm?.() || null; } catch (e) { submitDialog = null; }

    let componentsSample = [];
    let capturedUrls = [];
    try {
        componentsSample = api?.componentsSample?.(2) || [];
        capturedUrls = api?.capturedUrls?.() || [];
    } catch (e) { }

    const found = findHostsWithSource();
    const described = found.hosts.map(describeHost);

    return {
        at: new Date().toISOString(),
        reason,
        version: (() => {
            try { return chrome.runtime.getManifest().version; } catch (e) { return '?'; }
        })(),
        url: location.href,
        isTopFrame: window === window.top,
        frameCount: window.frames.length,
        documentHidden: !!document.hidden,
        bank,
        capturedUrls,
        nativeComponents: Array.isArray(window.netacadComponents) ? window.netacadComponents.length : 0,
        quizHostsFound: found.hosts.length,
        /* 'generic-fallback' = markup kuis tidak dikenali solver → selector
           di answer-bank.js perlu disesuaikan. */
        hostSource: found.source,
        unansweredHosts: described.filter((host) => !host.answered).length,
        submitDialog,
        hosts: described.slice(0, MAX_HOSTS),
        prediction: prediction.slice(0, 6),
        componentsSample
    };
}

let started = false;
let snapshotAt = 0;
let firstStallSeenAt = 0;
let lastWriteAt = 0;

/* ── Rekaman per frame ──────────────────────────────────────────────────────
 * Semua content script berbagi `chrome.storage` tab ini. Kuis NetAcad sering
 * hidup di iframe, sedangkan snapshot lama hanya menyimpan frame yang menang
 * menulis terakhir — frame atas dengan `quizHostsFound: 0`. Setiap frame kini
 * menyimpan salinannya sendiri dengan kunci unik, dan popup menggabungkannya.
 */
const FRAME_KEY_PREFIX = 'quizDiagFrame::';

function frameStorageKey() {
    const scope = window === window.top ? 'top' : 'child';
    try {
        return FRAME_KEY_PREFIX + scope + '::' + location.href.slice(0, 200);
    } catch (e) {
        return FRAME_KEY_PREFIX + scope + '::unknown';
    }
}

function writeFrameSnapshot(snap) {
    try {
        chrome.storage.local.set({ [frameStorageKey()]: snap });
    } catch (e) { }
}

/** Tulis snapshot ke storage; di-throttle supaya tidak membanjiri storage. */
function write(snap, { force = false } = {}) {
    const now = Date.now();
    if (!force && lastWriteAt && now - lastWriteAt < WRITE_MIN_GAP_MS) return false;
    lastWriteAt = now;
    snapshotAt = now;
    try {
        chrome.storage.local.set({ [KEY]: snap });
    } catch (e) {
        return false;
    }
    return true;
}

/** Ambil snapshot sekarang. `force` = dari klik popup / console. */
export function captureQuizSnapshot(reason = 'manual', { force = false } = {}) {
    const hasQuizDom = findHostsWithSource().hosts.length > 0;
    let hasDialog = false;
    try { hasDialog = !!bankApi()?.submitConfirm?.(); } catch (e) { }

    const isManual = reason === 'manual' || reason === 'console';

    /* Frame tanpa kuis TIDAK lagi langsung menyerah untuk permintaan manual:
       popup butuh peta semua frame (termasuk yang kosong) supaya bisa
       menunjukkan bahwa kuisnya ada di iframe lain. */
    if (!hasQuizDom && !hasDialog && !isManual) return null;

    const snap = collectQuizSnapshot(reason);
    writeFrameSnapshot(snap);

    if (!hasQuizDom && !hasDialog) return null;

    write(snap, { force: force || isManual });
    return snap;
}

export function initQuizDiagnostics() {
    if (started) return;
    started = true;

    try {
        chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
            const type = req?.type || req?.action;
            if (type !== 'COLLECT_QUIZ_DIAGNOSTICS') return false;

            let snap = null;
            try { snap = captureQuizSnapshot('manual', { force: true }); } catch (e) { }

            /* Frame tanpa kuis menjawab "kosong" — popup lalu membaca storage
               dari frame LAIN yang punya kuis. */
            try {
                sendResponse?.({
                    ok: true,
                    frame: window === window.top ? 'top' : 'child',
                    url: location.href,
                    quizHostsFound: snap?.quizHostsFound ?? 0
                });
            } catch (e) { }
            return false;
        });
    } catch (e) { }

    setInterval(() => {
        if (document.hidden) return;

        let hosts = [];
        try { hosts = findHostsWithSource().hosts; } catch (e) { return; }

        let dialog = null;
        try { dialog = bankApi()?.submitConfirm?.() || null; } catch (e) { dialog = null; }

        if (hosts.length === 0 && !dialog) {
            firstStallSeenAt = 0;
            return;
        }

        const unanswered = hosts.filter((host) => !isAnswered(host)).length;
        if (unanswered === 0 && !(dialog && dialog.hasConfirmBox && !dialog.checked)) {
            firstStallSeenAt = 0;
            return;
        }

        if (!firstStallSeenAt) {
            firstStallSeenAt = Date.now();
            /* Snapshot pertama langsung disimpan supaya popup tidak kosong
               walau user baru sadar setelah beberapa detik. */
            captureQuizSnapshot('first-seen');
            return;
        }

        if (Date.now() - firstStallSeenAt < STALL_AFTER_MS) return;
        if (snapshotAt && Date.now() - snapshotAt < REWRITE_EVERY_MS) return;
        captureQuizSnapshot('stuck');
    }, 4000);
}

/** Untuk console: `NACDiag()` menyalin snapshot terbaru ke clipboard. */
export function installConsoleHelper() {
    if (typeof window === 'undefined') return;
    window.NACDiag = () => {
        const snap = collectQuizSnapshot('console');
        const json = JSON.stringify(snap, null, 2);
        try {
            navigator.clipboard?.writeText(json);
            console.log('%c[NACDiag] snapshot disalin ke clipboard (lalu tempel ke chat)', 'color:#38bdf8;font-weight:700');
        } catch (e) {
            console.log('[NACDiag]', snap);
        }
        return snap;
    };
}
