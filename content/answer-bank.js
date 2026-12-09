/**
 * answer-bank.js — HASIL GABUNGAN
 *
 * Bagian "jawaban benar" diambil dari hasil reverse engineering NetAcad Genius v1.5.0:
 * player NetAcad mengirim kunci jawaban ke browser di `components.json`
 * (`_shouldBeSelected`, `_isCorrect`, `_options[]._isCorrect`, `_graphic.alt`, `position`).
 * Setiap komponen punya `_id` yang juga dipakai sebagai class container soal.
 *
 * Modul ini menambal tiga titik lemah jalur lama (background webRequest → fetch ulang):
 *   1. CAPTURE  : hook MAIN-world mengirim body asli → tidak perlu request kedua,
 *                 tidak kena CORS, tetap tertangkap walau content script telat siap.
 *   2. MAPPING  : opsi dicocokkan lewat TEKS, bukan index DOM. Urutan opsi yang
 *                 diacak per-siswa tidak lagi menukar jawaban.
 *   3. PERSIST  : bank jawaban disimpan (teks soal → teks jawaban) sehingga kuis
 *                 yang sama bisa dijawab instan di halaman lain / setelah reload.
 *
 * Ditambah solver mandiri 7 tipe soal + siklus jawab → submit → lanjut.
 */

import { pace } from './pacing.js';

const HAS_DOM = typeof window !== 'undefined' && typeof document !== 'undefined';

const SOURCE = 'NAC_ANSWER_BANK';
const DB_KEY = 'answerBankDB';
const STATS_KEY = 'answerBankStats';
const TOGGLE_KEY = 'bankAutoSolve';
const DB_MAX = 3000;

const SHADOW_HOSTS = [
    'app-root', 'page-view', 'article-view', 'block-view', 'mcq-view',
    'matching-dropdown-view', 'object-matching-view', 'association-view',
    'ordering-view', 'matching-view', 'fill-in-the-blank-view', 'heading-view',
    'base-view', 'mcq-item-view', 'true-false-view', 'true-false-question-view',
    'generic-activity-view', 'activity-view', 'text-view', 'html-view',
    'container-view', 'question-view', 'lib-assessment-player',
    'assessment-player', 'assessment-view'
].join(',');

/** Penanda "frame ini memang berisi kuis" — HANYA nama komponen khas NetAcad. */
const QUIZ_SELECTOR = [
    'mcq-view', 'matching-view', 'object-matching-view', 'matching-dropdown-view',
    'fill-in-the-blank-view', 'true-false-view', 'question-view', 'assessment-view',
    'lib-assessment-player', 'assessment-player'
].join(',');

/** Pencarian container soal untuk fallback teks (boleh lebih longgar). */
const QUESTION_HOSTS = QUIZ_SELECTOR + ', .mcq, [role="radiogroup"]';

/**
 * Tombol yang TIDAK PERNAH boleh diklik. `close/exit/leave/back/return` ada di sini
 * karena di NetAcad tombol itu menutup player/modul — inilah yang dulu membuat
 * course "force close" sendiri.
 */
const DANGER_TEXT = /\b(close|exit|leave|quit|back|return|logout|log\s*out|sign\s*out|finish|end|submit\s*final|submit\s*assessment|complete\s*exam|reset|retry|try\s*again|show\s*(correct\s+|model\s+)?answer|hide\s*answer|skip|skip\s+all|turn\s*in|start\s+over|fullscreen|theme|accessibility)\b/i;
const FORBIDDEN_BTN = DANGER_TEXT;

const SUBMIT_BTN = /^(submit|check|check\s*answer|submit\s*answer|kirim|periksa)\b/i;

/* ── Dialog konfirmasi submit ────────────────────────────────────────────────
 * NetAcad menampilkan kartu "Submit My Assessment" berisi kalimat
 * "Are you sure you want to submit the quiz?" + checkbox
 * "Yes, confirm my submission." + tombol Submit.
 *
 * Tombol Submit BARU berfungsi setelah checkbox itu dicentang. Kode lama
 * langsung menekan Submit, jadi dialog tidak pernah tertutup dan halaman
 * menggantung di situ — inilah "kuis berhenti di akhir".
 */
const SUBMIT_DIALOG_TEXT = /(are you sure|sure you want to submit|submit my assessment|confirm (my|your|the)\s*submission|yakin (ingin|mau|akan)|kirim (kuis|jawaban|asesmen))/i;
const CONFIRM_BOX_TEXT = /(yes[^a-z0-9]{0,4}(please\s+)?confirm|confirm\s+(my|your|the)?\s*submission|i\s+confirm|setuju|konfirmasi|lanjutkan\s+submit)/i;
const MODAL_SEL = '[role="dialog"], [role="alertdialog"], dialog, notify-view, .notify__popup, .abs__dialog, ' +
    '[class*="modal"], [class*="dialog"], [class*="popup"], [class*="overlay"], [class*="submission"]';
const CONTINUE_BTN = /^(continue|next|lanjut|berikutnya)\b/i; // 'close' sengaja DIHAPUS

/** Panel feedback/hasil — satu-satunya tempat tombol "lanjut" boleh diklik. */
const FEEDBACK_SEL = 'notify-view, .notify__popup, [class*="feedback"], [class*="result"], [class*="correct"], [class*="incorrect"], lib-assessment-feedback';

/* ══════════════════════════ UTIL ══════════════════════════ */

export const normalizeText = (s) =>
    String(s ?? '')
        .replace(/<[^>]*>?/gm, ' ')
        .replace(/\u00a0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

const lower = (s) => normalizeText(s).toLowerCase();
const esc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : String(s).replace(/[^\w-]/g, '\\$&'));

/* Semua jeda lewat `pace()`: NetAcad tidak mencatat interaksi yang terlalu
 * cepat, jadi kecepatan default sengaja lambat (lihat content/pacing.js). */
/** Klik dengan jejak event "manusia" (content/humanize.js).
 *  Jatuh ke `el.click()` kalau humanize tidak tersedia (mis. di harness uji). */
const nacClick = (el) => {
    if (!el) return false;
    try {
        if (window.NACHuman?.click) return window.NACHuman.click(el);
    } catch (e) { }
    try {
        el.click?.();
        return true;
    } catch (e) {
        return false;
    }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, pace(ms)));
const log = (...a) => console.log('%c[AnswerBank]', 'color:#22c55e;font-weight:700', ...a);
const warn = (...a) => console.warn('%c[AnswerBank]', 'color:#f59e0b;font-weight:700', ...a);

/* ══════════════════════════ LOGIKA MURNI (bisa diuji di Node) ══════════════════════════ */

/** Tebak tipe soal dari bentuk `_items[0]` — urutan sama dengan solver asli. */
export function classify(comp) {
    const p = (comp && comp._items && comp._items[0]) || {};
    if (p.text && p._options) return 'matchingDropdown';
    if (p.question && p.answer) return 'match';
    if (p._graphic && p._graphic.alt && p._graphic.src) return 'yesNo';
    if (p.id && p._options && p._options.text) return 'openText';
    if (p.preText && p.postText && p._options && p._options[0] && p._options[0].text) return 'fillBlanks';
    if (p._options && p._options[0] && p._options[0].text && typeof p._options[0]._isCorrect === 'boolean') return 'tableDropdown';
    return 'basic';
}

/**
 * Ambil kunci jawaban dari satu komponen.
 * @returns {{type:string, correctTexts:string[], correctIndexes:number[], pairs:Array<{from:string,to:string}>}}
 */
export function correctOf(comp) {
    const type = classify(comp);
    const items = (comp && comp._items) || [];
    const out = { type, correctTexts: [], correctIndexes: [], pairs: [] };

    if (type === 'basic') {
        items.forEach((it, i) => {
            const ok = it && (it._shouldBeSelected || it._isCorrect || (it._options && it._options[0] && it._options[0]._isCorrect));
            if (!ok) return;
            out.correctIndexes.push(i);
            const text = normalizeText(it.text ?? (it._options && it._options[0] && it._options[0].text));
            if (text) out.correctTexts.push(text);
        });
        return out;
    }

    if (type === 'match') {
        items.forEach((it, i) => {
            const from = normalizeText(it.question);
            const to = normalizeText(it.answer);
            out.correctIndexes.push(i);
            if (from) out.correctTexts.push(from);
            if (to) out.correctTexts.push(to);
            if (from && to) out.pairs.push({ from, to });
        });
        return out;
    }

    if (type === 'matchingDropdown') {
        items.forEach((it, i) => {
            const opts = it._options || [];
            const idx = opts.findIndex((o) => o && o._isCorrect);
            if (idx < 0) return;
            out.correctIndexes.push(idx);
            const t = normalizeText(opts[idx].text);
            if (t) out.correctTexts.push(t);
        });
        return out;
    }

    if (type === 'yesNo') {
        items.forEach((it, i) => {
            if (!it || !it._graphic) return;
            const want = !!it._shouldBeSelected;
            out.correctIndexes.push(want ? 1 : 0);
            /* Kata yang harus diklik di DOM. Tanpa ini, soal yes/no yang tidak
             * menemukan gambarnya tetap kosong dan Submit tertahan. */
            out.correctTexts.push(want ? 'Yes' : 'No');
            const alt = normalizeText(it._graphic.alt);
            if (alt) out.correctTexts.push(alt);
        });
        return out;
    }

    if (type === 'fillBlanks') {
        items.forEach((it) => {
            const opts = it._options || [];
            const ok = opts.find((o) => o && o._isCorrect);
            if (!ok) return;
            const t = normalizeText(ok.text);
            if (t) out.correctTexts.push(t);
        });
        return out;
    }

    if (type === 'tableDropdown') {
        items.forEach((it, i) => {
            const opts = it._options || [];
            const ok = opts.find((o) => o && o._isCorrect);
            if (!ok) return;
            out.correctIndexes.push(i);
            const t = normalizeText(ok.text);
            if (t) out.correctTexts.push(t);
        });
        return out;
    }

    if (type === 'openText') {
        items.forEach((it) => {
            const pos = it && it.position && it.position[0];
            if (pos == null) return;
            out.correctIndexes.push(Number(pos));
            const t = normalizeText(it._options && it._options.text);
            if (t) out.correctTexts.push(t);
        });
        return out;
    }

    return out;
}

/** Kunci bank: teks soal yang dinormalisasi (tahan urutan acak & spasi ganda). */
export function questionKeyOf(comp) {
    const body = normalizeText(comp && comp.body);
    if (!body) return '';
    return body.length > 400 ? body.slice(0, 400) : body;
}

/* ══════════════════════════ STATE ══════════════════════════ */

const COMPONENTS = new Map();   // _id -> komponen mentah
/** Elemen tanpa <input> yang sudah pernah diklik (hindari klik ganda = toggle). */
const SELF_CLICKED = new WeakSet();
/** Host yes/no yang sudah kita jawab — penanda aman kalau player tidak memberi
 *  kelas `is-selected`, supaya Submit tidak tertahan selamanya. */
const ANSWERED_HOSTS = new WeakSet();
/** Penanda per PERTANYAAN (bukan per elemen). Player NetAcad me-render ulang
 *  host setiap kali opsi diklik, jadi WeakSet di atas hilang dan solver lama
 *  mengklik pertanyaan yang sama terus-menerus — itulah "looping kuis". */
const ATTEMPT_WINDOW_MS = 15000;
const MAX_ATTEMPTS_PER_QUESTION = 3;
const attemptsByQuestion = new Map();   // key -> { n, last }
/** Sesi otomatis aktif? Hanya selama Module Walker / Solve All berjalan.
 *  Tanpa ini, interval 1 detik terus menjawab kuis walau user sudah menekan
 *  Hentikan — tombol stop terlihat tidak berfungsi. */
let sessionActive = false;
const SESSION_KEYS = ['isWalkingModule', 'isSolvingAll'];
const SEEN_URLS = new Set();    // dedupe capture
let DB = {};                    // questionKey -> { t, a, i, ts }
let enabled = true;
let started = false;
let ROOTS = HAS_DOM ? [document] : [];
let saveTimer = null;
let stats = { components: 0, learned: 0, solved: 0, submitted: 0 };
let lastActionAt = 0;
let lastSubmitKey = '';
let lastSubmitAt = 0;

/* ══════════════════════════ CAPTURE ══════════════════════════ */

export function ingest(json, url = '') {
    // Player baru bisa membungkus daftar komponen (page.json, dsb), bukan
    // selalu array telanjang seperti components.json.
    const list = Array.isArray(json)
        ? json
        : (Array.isArray(json?.components) ? json.components
            : (Array.isArray(json?.data?.components) ? json.data.components
                : (Array.isArray(json?.content?.components) ? json.content.components : null)));

    if (!list) return 0;
    if (url) {
        if (SEEN_URLS.has(url)) return 0;
        SEEN_URLS.add(url);
    }
    let n = 0;
    for (const comp of list) {
        if (!comp || !comp._id || !Array.isArray(comp._items) || comp._items.length === 0) continue;
        if (COMPONENTS.has(comp._id)) continue;
        if (typeof comp.body === 'string') comp.body = normalizeText(comp.body);
        COMPONENTS.set(comp._id, comp);
        learn(comp);
        n++;
    }
    if (n) {
        stats.components = COMPONENTS.size;
        log(`+${n} komponen (total ${COMPONENTS.size}) · bank ${Object.keys(DB).length}`, url ? `dari ${url}` : '');
        scheduleSaveStats();
    }
    return n;
}

function learn(comp) {
    const key = questionKeyOf(comp);
    if (!key) return;
    const ans = correctOf(comp);
    if (ans.correctTexts.length === 0 && ans.correctIndexes.length === 0) return;

    const prev = DB[key];
    if (prev && prev.a && prev.a.join('|') === ans.correctTexts.join('|')) return;

    DB[key] = { t: ans.type, a: ans.correctTexts, i: ans.correctIndexes, ts: Date.now() };
    stats.learned = Object.keys(DB).length;
    scheduleSave();
}

function scheduleSave() {
    if (!HAS_DOM || saveTimer) return;
    saveTimer = setTimeout(async () => {
        saveTimer = null;
        try {
            const keys = Object.keys(DB);
            if (keys.length > DB_MAX) {
                keys.sort((a, b) => (DB[a].ts || 0) - (DB[b].ts || 0));
                for (const k of keys.slice(0, keys.length - DB_MAX)) delete DB[k];
            }
            await chrome.storage.local.set({ [DB_KEY]: DB });
        } catch (e) { }
    }, 1500);
}

function scheduleSaveStats() {
    if (!HAS_DOM) return;
    try {
        chrome.storage.local.set({ [STATS_KEY]: { ...stats, updated: Date.now() } });
    } catch (e) { }
}

/** Jaring pengaman: kalau page-hook diblokir, pakai array milik content.js. */
function pollNativeComponents() {
    const arr = HAS_DOM ? window.netacadComponents : null;
    if (Array.isArray(arr) && arr.length) ingest(arr);
}

/* ══════════════════════════ TRAVERSAL ══════════════════════════ */

let rootsAt = 0;

/**
 * Kumpulkan semua root (document, shadow root, iframe).
 * Di-cache 900 ms + dibatasi `budget` elemen per root: pemindaian `*` pada DOM
 * player NetAcad yang besar tiap detik bisa membuat tab hang / "Aw, Snap".
 */
function rebuildRoots(force = false) {
    if (!HAS_DOM) return ROOTS;
    const now = Date.now();
    if (!force && ROOTS.length && now - rootsAt < 900) return ROOTS;
    rootsAt = now;

    const out = [];
    const stack = [document];
    const guard = new Set();

    while (stack.length) {
        const r = stack.pop();
        if (!r || guard.has(r)) continue;
        guard.add(r);
        out.push(r);

        try { for (const h of r.querySelectorAll(SHADOW_HOSTS)) if (h.shadowRoot) stack.push(h.shadowRoot); } catch (e) { }
        try {
            let budget = 2500;
            for (const el of r.querySelectorAll('*')) {
                if (--budget <= 0) break;
                if (el.shadowRoot && !guard.has(el.shadowRoot)) stack.push(el.shadowRoot);
            }
        } catch (e) { }
        try {
            for (const f of r.querySelectorAll('iframe')) {
                try { if (f.contentDocument) stack.push(f.contentDocument); } catch (e) { }
            }
        } catch (e) { }
    }

    ROOTS = out;
    return ROOTS;
}

function Q(sel) {
    for (const r of ROOTS) {
        try { const m = r.querySelector(sel); if (m) return m; } catch (e) { }
    }
    return null;
}

function QAll(sel) {
    const out = [];
    for (const r of ROOTS) {
        try { out.push(...r.querySelectorAll(sel)); } catch (e) { }
    }
    return out;
}

/** Cari container soal untuk komponen tertentu (by class `_id`, lalu by teks). */
export function findHost(comp) {
    let host = Q('.' + esc(comp._id));
    if (host) return host;

    /* Soal yes/no sering tidak punya `body` yang panjang (pertanyaannya ada di
     * gambar), jadi pencocokan teks tidak pernah kena dan soal itu tidak pernah
     * dijawab → Submit tertahan. Cocokkan lewat `alt` gambar. */
    const alt = normalizeText(comp?._items?.[0]?._graphic?.alt);
    if (alt) {
        for (const el of QAll(QUESTION_HOSTS)) {
            const hit = inScope(el, 'img, [class*="img_question"]')
                .some((img) => normalizeText(img.alt || img.getAttribute?.('alt') || '') === alt);
            if (hit) return el;
        }
    }

    const key = lower(comp.body);
    if (key.length < 25) return null;
    const probe = key.slice(0, 60);

    for (const el of QAll(QUESTION_HOSTS)) {
        const t = lower(el.innerText || el.textContent);
        if (t && t.includes(probe)) return el;
    }
    return null;
}

/* ══════════════════════════ SOLVER PER TIPE ══════════════════════════ */

function inScope(scope, sel) {
    if (!scope) return [];
    const out = [];
    try {
        if (scope.matches && scope.matches(sel)) out.push(scope);
        out.push(...scope.querySelectorAll(sel));
    } catch (e) { }
    if (scope.shadowRoot) {
        try { out.push(...scope.shadowRoot.querySelectorAll(sel)); } catch (e) { }
    }
    return out;
}

/** 'yes' | 'no' dari teks kontrol yes/no (en & id). */
function yesNoWordOf(input) {
    const t = lower(typeof input === 'string'
        ? normalizeText(input)
        : normalizeText(input?.innerText || input?.textContent || input?.getAttribute?.('aria-label') || ''));
    if (!t) return '';
    if (/^(yes|true|ya|benar)\b/.test(t)) return 'yes';
    if (/^(no|false|tidak|salah)\b/.test(t)) return 'no';
    return '';
}

/** Apakah kontrol ini sudah aktif/tercentang (radio, tombol yes/no, dsb). */
function isSelectedControl(el) {
    if (!el) return false;
    try {
        if (el.checked) return true;
        if (el.getAttribute?.('aria-pressed') === 'true') return true;
        if (el.getAttribute?.('aria-checked') === 'true') return true;
        const cls = el.classList;
        return !!cls && (cls.contains('is-selected') || cls.contains('selected')
            || cls.contains('active') || cls.contains('checked'));
    } catch (e) {
        return false;
    }
}

/** Teks opsi untuk satu input, apa pun bentuk markup player-nya. */
function optionTextOf(input, host) {
    const textOf = (el) => normalizeText(el?.innerText || el?.textContent || '');
    const hasOtherInputs = (el) => {
        try {
            return !!el && el.querySelectorAll?.('input[type="radio"], input[type="checkbox"]').length > 1;
        } catch (e) {
            return false;
        }
    };

    let label = null;
    if (input?.id) label = inScope(host || document, `label[for="${esc(input.id)}"]`)[0] || null;
    if (!label) label = input?.closest?.('label') || null;
    if (!label) label = input?.closest?.('.mcq__item, .js-mcq-item, mcq-item-view, [role="radio"], [role="checkbox"]') || null;
    if (!label) label = input?.parentElement || null;

    if (label && !hasOtherInputs(label)) {
        const t = textOf(label);
        if (t) return t;
    }

    // label-nya kemasan besar / tanpa teks → ambil elemen teks terdekat
    const near = inScope(label || host, '.mcq__item-text-inner, .js-item-label, .mcq__item-label, span')
        .find((el) => textOf(el) && !hasOtherInputs(el));
    const fromNear = textOf(near);
    if (fromNear) return fromNear;

    const aria = normalizeText(input?.getAttribute?.('aria-label') || '');
    if (aria) return aria;

    return textOf(input?.nextElementSibling);
}

function clickableOptions(host) {
    const list = [];
    const inputs = inScope(host, 'input[type="radio"], input[type="checkbox"]');
    for (const input of inputs) {
        if (input.disabled) continue;
        let label = null;
        if (input.id) label = inScope(host, `label[for="${esc(input.id)}"]`)[0] || null;
        if (!label) label = input.closest?.('label') || null;
        if (!label) label = input.parentElement;
        list.push({ input, label, text: optionTextOf(input, host) });
    }
    if (list.length) return list;

    for (const el of inScope(host, '[role="radio"], [role="checkbox"], .mcq__item, .mcq__item-label, .js-item-label')) {
        list.push({ input: null, label: el, text: normalizeText(el.innerText) });
    }

    /* Yes/No yang **bukan** input: tombol `.user_selects_yes` / `.user_selects_no`
       atau label biasa. Tanpa ini, "tombol centang Yes" tidak pernah dikenali
       sebagai opsi, soal tetap dianggap kosong, dan Submit tertahan. */
    for (const el of inScope(host, '.user_selects_yes, .user_selects_no, button, [role="button"], label, .yes-no__item')) {
        const t = normalizeText(el.innerText || el.getAttribute?.('aria-label') || '');
        if (t.length > 24 || !yesNoWordOf(t)) continue;
        list.push({ input: null, label: el, text: t });
    }
    return list;
}

/** Tandai pilihan yang kita klik supaya lapisan lain (cyu-solver) tahu ini
 *  sudah dijawab — banyak player tidak menambahkan kelas apa pun ke label. */
function markAnsweredDom(el) {
    try {
        if (!el || !el.setAttribute) return;
        el.setAttribute('data-nac-selected', '1');
        // yes/no & radio: hanya satu yang boleh bertanda
        const peerSelector = el.classList?.contains('user_selects_yes') && el.parentElement
            ? '.user_selects_no'
            : el.classList?.contains('user_selects_no') && el.parentElement
                ? '.user_selects_yes'
                : '';
        if (peerSelector) {
            for (const peer of el.parentElement.querySelectorAll(peerSelector)) {
                peer.removeAttribute?.('data-nac-selected');
            }
        }
    } catch (e) { }
}

function markSelected(input, label) {
    if (!input) {
        nacClick(label);
        markAnsweredDom(label);
        return true;
    }
    if (input.checked) { markAnsweredDom(label || input); return true; }
    nacClick(label);
    if (input.checked) { markAnsweredDom(label || input); return true; }
    try {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
        setter?.call(input, true);
        input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    } catch (e) { }
    if (input.checked) markAnsweredDom(label || input);
    return !!input.checked;
}

/* basic / MCQ */
async function solveBasic(comp, host) {
    const items = comp._items || [];
    const ans = correctOf(comp);
    let hits = 0;

    /* ── Jalur 1: cocokkan per TEKS (WAJIB dijalankan lebih dulu) ──────────
     * NetAcad mengacak urutan opsi per siswa, sedangkan id `${_id}-${i}-input`
     * mengikuti urutan SETELAH diacak. Memakai index/id dulu berarti jawaban
     * tertukar → skor jeblok (25). Teks opsi tidak ikut diacak, jadi teks
     * adalah satu-satunya kunci yang aman.
     */
    const wanted = ans.correctTexts.map(lower).filter(Boolean);
    const options = clickableOptions(host);

    if (wanted.length > 0 && options.length > 0) {
        const matched = new Set();

        for (const opt of options) {
            const t = lower(opt.text);
            if (!t) continue;

            // (a) sama persis
            let idx = wanted.findIndex((w, i) => !matched.has(i) && t === w);
            // (b) salah satu memuat yang lain — hanya untuk teks yang cukup panjang
            if (idx < 0) {
                idx = wanted.findIndex((w, i) => !matched.has(i) && w.length > 12 && (t.includes(w) || w.includes(t)));
            }
            if (idx < 0) continue;

            matched.add(idx);
            if (!opt.input?.checked && markSelected(opt.input, opt.label)) hits++;
            await sleep(240);   // beri waktu player mencatat pilihan
        }

        // Buang centang yang tidak ada di daftar jawaban (sisa percobaan lain).
        for (const opt of options) {
            const t = lower(opt.text);
            if (!t || !opt.input?.checked) continue;
            const should = wanted.some((w) => t === w || (w.length > 12 && t.includes(w)));
            if (!should) {
                try { nacClick(opt.label); } catch (e) { }
                if (opt.input.checked) {
                    try {
                        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
                        setter?.call(opt.input, false);
                        opt.input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
                    } catch (e) { }
                }
            }
        }

        if (matched.size >= wanted.length) return hits;
    }

    /* ── Jalur 2 (cadangan): id stabil dari player ──
     * Hanya dipakai kalau tidak ada satu pun opsi yang bisa dicocokkan lewat
     * teks (mis. soal bergambar tanpa teks opsi).
     */
    const byId = [];
    for (let i = 0; i < items.length; i++) {
        const input = Q('#' + esc(`${comp._id}-${i}-input`));
        const labelId = Q('#' + esc(`${comp._id}-${i}-label`));
        if (input || labelId) byId.push({ i, input, label: labelId });
    }
    if (byId.length) {
        for (const entry of byId) {
            if (!entry.label && entry.input) entry.label = entry.input.closest('label') || entry.input.parentElement;
        }
        for (const { i, input, label } of byId) {
            if (input?.checked && label && !isCorrectItem(items[i])) { nacClick(label); }
        }
        await sleep(60);
        for (const { i, input, label } of byId) {
            if (isCorrectItem(items[i]) && label && !input?.checked) {
                if (markSelected(input, label)) hits++;
            }
        }
        return hits;
    }

    /* ── Jalur 3: opsi yang BUKAN <input> ────────────────────────────────
     * Sebagian player merender opsi (termasuk "Yes") sebagai label/div/tombol,
     * bukan checkbox. Tanpa jalur ini soal seperti itu tidak pernah terjawab
     * sehingga Submit tidak pernah boleh diklik. */
    if (wanted.length > 0) {
        const clicked = new Set();
        for (const el of inScope(host, 'button, [role="button"], [role="radio"], [role="checkbox"], label, .mcq__item, .yes-no__item')) {
            const t = lower(normalizeText(el.innerText));
            if (!t || t.length > 80) continue;
            const idx = wanted.findIndex((w) => t === w || (w.length > 12 && t.includes(w)));
            if (idx < 0 || clicked.has(idx)) continue;
            clicked.add(idx);
            if (isSelectedControl(el)) { hits++; continue; }
            if (SELF_CLICKED.has(el)) continue;   // jangan klik dua kali (bisa toggle)
            try { nacClick(el); } catch (e) { continue; }
            markAnsweredDom(el);
            SELF_CLICKED.add(el);
            stats.selfClicked = (stats.selfClicked || 0) + 1;
            hits++;
            await sleep(240);
        }
        if (clicked.size >= wanted.length) return hits;
    }

    return hits;
}

function isCorrectItem(it) {
    return !!(it && (it._shouldBeSelected || it._isCorrect || (it._options && it._options[0] && it._options[0]._isCorrect)));
}

/* matching drag-drop: klik dua elemen [data-id=i] */
function solveMatch(comp) {
    const n = (comp._items || []).length;
    let hits = 0;
    for (let i = 0; i < n; i++) {
        const pair = QAll(`[data-id="${i}"]`);
        if (pair.length >= 2) {
            nacClick(pair[0]);
            nacClick(pair[1]);
            hits++;
        }
    }
    return hits;
}

/* matching dengan dropdown */
function solveMatchingDropdown(comp) {
    let hits = 0;
    (comp._items || []).forEach((item, i) => {
        const host = Q(`matching-dropdown-view[index="${i}"]`) || Q(`[index="${i}"]`);
        if (!host) return;
        const opts = item._options || [];
        const idx = opts.findIndex((o) => o && o._isCorrect);
        if (idx < 0) return;

        let target = inScope(host, `#dropdown__item-index-${idx}`)[0];
        if (!target) {
            const want = lower(opts[idx].text);
            target = inScope(host, '.dropdown__item, [role="option"]')
                .find((el) => lower(el.innerText) === want);
        }
        if (target) { nacClick(target); hits++; }
    });
    return hits;
}

/* yes / no — gambar (`.img_question` + `user_selects_yes/no`) maupun radio/
 * checkbox/label biasa. Sebelumnya pencariannya GLOBAL (`Q`), jadi di halaman
 * dengan dua soal yes/no hanya soal pertama yang diklik; soal yang gambarnya
 * tidak cocok persis juga tidak pernah dijawab → Submit tertahan. */
function solveYesNo(comp, host) {
    const items = comp._items || [];
    if (!items.length) return 0;

    /* Tentukan kata yang harus diklik. Satu host bisa memuat satu item; kalau
       ada beberapa, pilih yang `alt` gambarnya cocok dengan gambar di host. */
    /* Tanpa satu pun flag jawaban, jangan menebak: pada grid gambar ini hanya
       menghasilkan klik "No" berulang yang tidak pernah menyelesaikan apa pun. */
    const hasFlag = items.some((it) => it && it._shouldBeSelected === true);
    const anyFalseFlag = items.some((it) => it && it._shouldBeSelected === false);
    if (items.length > 1 && !hasFlag && !anyFalseFlag) return 0;

    let word = '';
    if (items.length === 1) {
        word = items[0]._shouldBeSelected ? 'yes' : 'no';
    } else {
        const alts = inScope(host, 'img').map((img) => normalizeText(img.alt || ''));
        const item = items.find((it) => {
            const alt = normalizeText(it?._graphic?.alt || '');
            return alt && alts.includes(alt);
        }) || items.find((it) => it?._shouldBeSelected) || items[0];
        word = item._shouldBeSelected ? 'yes' : 'no';
    }
    if (!word) return 0;

    /* 1) Tombol khusus player. */
    const btnSel = word === 'yes' ? '.user_selects_yes' : '.user_selects_no';
    const playerBtn = inScope(host, btnSel)[0];
    if (playerBtn) {
        if (isSelectedControl(playerBtn)) { ANSWERED_HOSTS.add(host); return 0; }   // sudah dijawab
        try { nacClick(playerBtn); } catch (e) { return 0; }
        markAnsweredDom(playerBtn);
        ANSWERED_HOSTS.add(host);
        return 1;
    }

    /* 2) Kontrol berbasis teks (radio/checkbox/label/tombol "Yes"/"No"). */
    for (const opt of clickableOptions(host)) {
        if (yesNoWordOf(opt.text) !== word) continue;
        if (opt.input?.checked || isSelectedControl(opt.label)) { ANSWERED_HOSTS.add(host); return 0; }
        if (markSelected(opt.input, opt.label)) { ANSWERED_HOSTS.add(host); return 1; }
        return 0;
    }

    /* 3) Jaring terakhir: elemen pendek di host yang tulisannya yes/no. */
    for (const el of inScope(host, 'button, [role="button"], label, span, div')) {
        if (yesNoWordOf(el) !== word) continue;
        if (normalizeText(el.innerText).length > 24) continue;
        if (isSelectedControl(el)) { ANSWERED_HOSTS.add(host); return 0; }
        if (SELF_CLICKED.has(el)) return 0;
        try { nacClick(el); } catch (e) { continue; }
        markAnsweredDom(el);
        SELF_CLICKED.add(el);
        ANSWERED_HOSTS.add(host);
        return 1;
    }

    return 0;
}

/* fill in the blanks */
function solveFillBlanks(comp) {
    let hits = 0;
    const blanks = QAll('.fillblanks__item');
    for (const blank of blanks) {
        const t = normalizeText(blank.textContent);
        const item = (comp._items || []).find((it) =>
            t.startsWith(normalizeText(it.preText)) && t.endsWith(normalizeText(it.postText)));
        if (!item) continue;
        const ok = (item._options || []).find((o) => o && o._isCorrect);
        if (!ok) continue;
        const want = lower(ok.text);
        const opt = inScope(blank, '.dropdown__item, [role="option"]').find((el) => lower(el.innerText) === want);
        if (opt) { nacClick(opt); hits++; }
    }
    return hits;
}

/* tabel ber-dropdown */
function solveTableDropdown(comp) {
    let hits = 0;
    const rows = QAll('tbody tr');
    (comp._items || []).forEach((item, i) => {
        const row = rows[i];
        if (!row) return;
        const ok = (item._options || []).find((o) => o && o._isCorrect);
        if (!ok) return;
        const want = lower(ok.text);
        const opt = inScope(row, '[role="option"], .dropdown__item').find((el) => lower(el.innerText) === want);
        if (opt) { nacClick(opt); hits++; }
    });
    return hits;
}

/* open text (tarik jawaban ke kotak) */
async function solveOpenText(comp) {
    let hits = 0;
    for (let i = 0; i < (comp._items || []).length; i++) {
        const item = comp._items[i];
        const src = Q('#' + esc(`${comp._id}-option-${i}`));
        if (!src) continue;
        nacClick(src);
        await sleep(100);
        const pos = item.position && item.position[0];
        if (pos == null) continue;
        const target = Q(`[data-target="${pos}"]`);
        if (target) { nacClick(target); hits++; }
    }
    return hits;
}

export async function solveComponent(comp, host) {
    const type = classify(comp);
    switch (type) {
        case 'matchingDropdown': return solveMatchingDropdown(comp);
        case 'match': return solveMatch(comp);
        case 'yesNo': return solveYesNo(comp, host);
        case 'fillBlanks': return solveFillBlanks(comp);
        case 'tableDropdown': return solveTableDropdown(comp);
        case 'openText': return solveOpenText(comp);
        default: return solveBasic(comp, host);
    }
}

/* ══════════════════════════ FALLBACK TEKS (DB) ══════════════════════════ */

/** Untuk kuis yang JSON-nya tidak membawa `_id` yang cocok di DOM. */
function solveByText() {
    const keys = Object.keys(DB);
    if (!keys.length) return 0;

    const hosts = QAll(QUESTION_HOSTS);
    let hits = 0;

    for (const host of hosts) {
        const hostText = lower(host.innerText || host.textContent);
        if (!hostText || hostText.length < 15) continue;

        /* Jaring pengaman anti-loop. Teks host dipakai sebagai kunci stabil:
           kalau `markSelected` tidak "menempel" (player me-render ulang opsi),
           tanpa batas ini opsi yang sama diklik ulang tiap detik selamanya. */
        const attemptKey = 't:' + hostText.slice(0, 200);
        if (!canAttemptQuestion(attemptKey)) continue;

        const key = keys.find((k) => hostText.includes(lower(k).slice(0, 70)));
        if (!key) continue;

        const entry = DB[key];
        const wanted = (entry.a || []).map(lower).filter(Boolean);
        if (!wanted.length) continue;

        let hostHits = 0;
        for (const opt of clickableOptions(host)) {
            const t = lower(opt.text);
            if (!t) continue;
            if (wanted.some((w) => t === w || (w.length > 12 && t.includes(w)))) {
                if (!opt.input?.checked && markSelected(opt.input, opt.label)) hostHits++;
            }
        }
        if (hostHits > 0) {
            noteQuestionAttempt(attemptKey);
            hits += hostHits;
        }
    }
    return hits;
}

/* ══════════════════════════ SIKLUS OTOMATIS ══════════════════════════ */

/* ══════════════════════════ ANTI-LOOP ══════════════════════════
 * Player NetAcad me-render ulang host soal setiap kali sebuah opsi diklik.
 * WeakSet (`ANSWERED_HOSTS`) ikut hilang, jadi tanpa batas per-pertanyaan
 * solver mengklik soal yang sama selamanya. Tiga percobaan per 15 detik sudah
 * lebih dari cukup; sesudah itu soal dilewati sampai sesi berikutnya. */

/** Kunci stabil sebuah pertanyaan (tahan terhadap re-render). */
function questionAttemptKey(comp, host) {
    const body = questionKeyOf(comp);
    if (body) return 'q:' + body;
    const sig = (comp?._items || [])
        .map((it) => normalizeText(it?._graphic?.alt || it?.text || it?.body || ''))
        .join('|');
    if (sig) return 'alt:' + sig.slice(0, 300);
    return 'host:' + normalizeText(host?.innerText || '').slice(0, 200);
}

function canAttemptQuestion(key) {
    if (!key) return false;
    const rec = attemptsByQuestion.get(key);
    if (!rec) return true;
    if (rec.n >= MAX_ATTEMPTS_PER_QUESTION) return false;
    return Date.now() - rec.last >= ATTEMPT_WINDOW_MS;
}

function noteQuestionAttempt(key) {
    if (!key) return;
    const rec = attemptsByQuestion.get(key) || { n: 0, last: 0 };
    rec.n += 1;
    rec.last = Date.now();
    attemptsByQuestion.set(key, rec);
}

const resetQuestionAttempts = () => attemptsByQuestion.clear();

/** Komponen tanpa teks soal dan tanpa teks opsi = konten halaman (grid
 *  gambar), BUKAN pertanyaan. Dulu komponen seperti ini tetap "dijawab"
 *  (menebak "No") setiap detik — klik acak yang tidak pernah selesai. */
function isAnswerableComponent(comp) {
    const body = normalizeText(comp?.body || '');
    const items = comp?._items || [];
    const hasItemText = items.some(
        (it) => normalizeText(it?.text || it?.body || it?.question || '').length > 0
    );
    if (body.length > 0 || hasItemText) return true;
    /* Tanpa teks sama sekali: hanya boleh kalau data benar-benar menyatakan
       kunci jawaban (yes/no berbasis gambar alt yang punya flag). */
    return items.some((it) =>
        it && (it._shouldBeSelected === true || it._isCorrect === true ||
            (Array.isArray(it._options) && it._options.some((o) => o && o._isCorrect === true)))
    );
}

export async function solveVisible() {
    if (!HAS_DOM) return 0;
    rebuildRoots();

    let hits = 0;
    for (const comp of COMPONENTS.values()) {
        if (!isAnswerableComponent(comp)) continue;

        const host = findHost(comp);
        if (!host) continue;

        const key = questionAttemptKey(comp, host);
        if (!canAttemptQuestion(key)) continue;

        try {
            const n = await solveComponent(comp, host);
            if (n > 0) {
                noteQuestionAttempt(key);
                hits += n;
            }
        } catch (e) { }
    }
    if (hits === 0) hits += solveByText();
    if (hits) {
        stats.solved += hits;
        scheduleSaveStats();
    }
    return hits;
}

function isVisible(el) {
    try {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        if (!r || r.width <= 1 || r.height <= 1) return false;
        const view = el.ownerDocument && el.ownerDocument.defaultView;
        const st = view && view.getComputedStyle(el);
        if (st && (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0')) return false;
        return true;
    } catch (e) {
        return false;
    }
}

/**
 * Cari tombol yang aman diklik.
 * - `scopes` membatasi pencarian (mis. hanya di dalam panel feedback).
 * - Tombol bernavigasi (`di dalam <a href>`) selalu ditolak.
 * - Label yang cocok DANGER_TEXT selalu ditolak (close/exit/leave/...).
 * - `allowSubmitAssessment` dipakai HANYA di dalam dialog konfirmasi submit
 *   yang sudah dicentang: di sana "Submit My Assessment" memang tombol sah,
 *   sedangkan di luar dialog label itu tetap ditolak (ujian akhir).
 */
function findButton(re, { scopes = null, allowSubmitAssessment = false } = {}) {
    const pool = [];
    if (scopes && scopes.length) {
        for (const s of scopes) pool.push(...inScope(s, 'button, [role="button"], input[type="submit"]'));
    } else {
        pool.push(...QAll('button, [role="button"], input[type="submit"]'));
    }

    for (const el of pool) {
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
        const label = normalizeText(el.innerText || el.value || el.getAttribute('aria-label') || '');
        if (!label || label.length > 40) continue;
        const dangerHit = DANGER_TEXT.test(label);
        if (dangerHit && !(allowSubmitAssessment && /^submit\b/i.test(label))) continue;
        if (!re.test(label)) continue;
        if (el.closest && el.closest('a[href]')) continue; // cegah navigasi/unduhan
        if (!isVisible(el)) continue;
        return el;
    }
    return null;
}

/** Panel feedback/hasil yang benar-benar tampil. */
function feedbackScopes() {
    return QAll(FEEDBACK_SEL).filter(isVisible);
}

function hasSelection() {
    return QAll('input[type="radio"]:checked, input[type="checkbox"]:checked, [aria-checked="true"], [aria-pressed="true"], .user_selects_yes.is-selected, .user_selects_no.is-selected').length > 0;
}

/* ══════════════════ DIALOG KONFIRMASI SUBMIT ══════════════════ */

/** Teks label yang menempel pada satu kontrol (checkbox/radio). */
function controlTextOf(el) {
    if (!el) return '';
    let label = null;
    try {
        if (el.id) label = inScope(document, `label[for="${esc(el.id)}"]`)[0] || null;
        if (!label) label = el.closest?.('label') || null;
    } catch (e) { }

    const direct = normalizeText(label?.innerText || label?.textContent || '');
    if (direct) return direct;

    const aria = normalizeText(el.getAttribute?.('aria-label') || el.getAttribute?.('title') || '');
    if (aria) return aria;

    /* Player sering menaruh teks di span sebelah, bukan di <label>. */
    return normalizeText(el.parentElement?.innerText || '');
}

/** Sudah aktif? (input, role=checkbox, atau div bergaya checkbox). */
function isCheckedControl(el) {
    if (!el) return false;
    try {
        if (el.checked) return true;
        if (el.getAttribute?.('aria-checked') === 'true') return true;
        const cls = el.classList;
        return !!cls && (cls.contains('is-checked') || cls.contains('checked')
            || cls.contains('is-selected') || cls.contains('selected')
            || cls.contains('active'));
    } catch (e) {
        return false;
    }
}

/** Aktifkan kontrol tanpa membalik yang sudah aktif. */
function activateControl(el) {
    if (!el) return false;
    if (isCheckedControl(el)) return true;

    try {
        const label = el.closest?.('label')
            || (el.id ? inScope(document, `label[for="${esc(el.id)}"]`)[0] : null);
        nacClick(label);
        if (isCheckedControl(el)) return true;
    } catch (e) { }

    try {
        el.click?.();
        if (isCheckedControl(el)) return true;
    } catch (e) { }

    /* React kadang tidak mengubah state dari `.click()` yang ditambal
       ClickGuard → set nilai + kirim event seperti interaksi manusia. */
    try {
        if (el.tagName === 'INPUT') {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
            setter?.call(el, true);
            el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        } else {
            el.setAttribute?.('aria-checked', 'true');
        }
    } catch (e) { }

    return isCheckedControl(el);
}

/**
 * Cari wadah dialog submit di atas sebuah kontrol.
 *
 * SATU aturan untuk dua pemakai (`findConfirmControl` dan `findSubmitConfirm`)
 * supaya tidak ada jalur yang lebih longgar: checkbox hanya sah kalau ada
 * pembungkus yang benar-benar dialog, dan Submit hanya dicari DI DALAM
 * pembungkus itu — bukan di seluruh halaman.
 *
 * Kenapa ketat: `body` memuat teks dialog mana pun yang kebetulan ada di
 * halaman, dan kuis punya tombol Submit sendiri. Tanpa batas ini, label
 * "Yes, confirm my submission." yang tertinggal di DOM dianggap dialog aktif:
 * `autoCycle` berhenti setiap detik dan kuis tidak pernah selesai.
 */
function dialogAncestorOf(el, { requireText = false } = {}) {
    /* Mulai dari INDUK: kontrol itu sendiri tidak pernah boleh jadi wadah. */
    let node = el?.parentElement || null;
    for (let i = 0; node && i < 12; i++, node = node.parentElement) {
        if (node === document.body || node === document.documentElement) break;
        if (!isVisible(node)) continue;

        let isModal = false;
        try { isModal = !!node.matches?.(MODAL_SEL); } catch (e) { }

        /* Komponen kecil (dialog) vs wadah halaman: jumlah elemen membedakan
           keduanya walau kelasnya tidak dikenal. */
        const descendants = node.querySelectorAll ? node.querySelectorAll('*').length : 0;
        const tight = descendants > 0 && descendants <= 160;

        const t = normalizeText(node.innerText || '');
        const hasDialogText = !!t && t.length <= 1600 && SUBMIT_DIALOG_TEXT.test(t);
        if (requireText && !hasDialogText) continue;

        const submit = findButton(SUBMIT_BTN, { scopes: [node], allowSubmitAssessment: true });
        if (!submit) continue;

        /* Wadah tak dikenal wajib punya teks dialog + kecil; modal yang
           dikenali kelasnya boleh hanya dari tombol Submit-nya. */
        if (isModal && (hasDialogText || tight)) return { container: node, submit };
        if (tight && hasDialogText) return { container: node, submit };
    }
    return null;
}

function hasSubmitDialogAncestor(el) {
    return !!dialogAncestorOf(el);
}

/** Elemen checkbox konfirmasi, termasuk varian non-<input>. */
function findConfirmControl() {
    /* 1) <input type=checkbox> / role=checkbox dengan label "Yes, confirm ..." */
    for (const box of QAll('input[type="checkbox"], [role="checkbox"]')) {
        if (!isVisible(box)) continue;
        const label = controlTextOf(box);
        if (!label || label.length > 120) continue;
        if (!CONFIRM_BOX_TEXT.test(label)) continue;
        if (!hasSubmitDialogAncestor(box)) continue;
        return { el: box, label };
    }

    /* 2) checkbox kustom: label/div tanpa <input> di dalamnya */
    for (const el of QAll('label, [class*="checkbox"], [class*="check-box"], [class*="confirmation"], [class*="confirm"]')) {
        if (!isVisible(el)) continue;
        const t = normalizeText(el.innerText || '');
        if (!t || t.length > 120) continue;
        if (!CONFIRM_BOX_TEXT.test(t)) continue;
        if (inScope(el, 'input[type="radio"], input[type="checkbox"]').length > 0) continue;
        if (!hasSubmitDialogAncestor(el)) continue;
        return { el, label: t };
    }

    return null;
}

/**
 * Dialog konfirmasi submit yang SEDANG TAMPIL.
 *
 * @returns {{container:Element|null, target:Element|null, checked:boolean,
 *            submit:Element|null, text:string}|null}
 */
export function findSubmitConfirm() {
    const confirm = findConfirmControl();

    let container = null;
    let submit = null;

    /* Checkbox yang ditemukan `findConfirmControl` sudah melewati aturan yang
       sama; ambil wadah + tombolnya dari sana. */
    if (confirm) {
        const found = dialogAncestorOf(confirm.el);
        if (found) {
            container = found.container;
            submit = found.submit;
        }
    }

    /* Tanpa checkbox: dialog tetap dikenali dari kalimat "Are you sure ...". */
    if (!container) {
        for (const el of QAll(MODAL_SEL)) {
            if (!isVisible(el)) continue;
            const t = normalizeText(el.innerText || '');
            if (t.length < 10 || t.length > 1600) continue;
            if (!SUBMIT_DIALOG_TEXT.test(t)) continue;
            const btn = findButton(SUBMIT_BTN, { scopes: [el], allowSubmitAssessment: true });
            if (!btn) continue;
            container = el;
            submit = btn;
            break;
        }
    }

    /* Checkbox tanpa wadah dialog = sisa DOM, bukan dialog yang tampil.
       Tanpa ini `autoCycle` berhenti selamanya di halaman yang sudah submit. */
    if (!container) return null;

    return {
        container,
        target: confirm?.el || null,
        checked: confirm ? isCheckedControl(confirm.el) : false,
        submit,
        text: normalizeText((container || confirm?.el)?.innerText || '').slice(0, 240),
        boxLabel: confirm?.label || ''
    };
}

/* Satu host = satu pertanyaan. Tag player (`lib-assessment-player`) sengaja
 * TIDAK dipakai: isinya seluruh kuis, jadi "sudah terjawab" jadi benar padahal
 * baru satu dari empat soal. */
const QUESTION_HOST_SEL = [
    'mcq-view',
    'matching-view',
    'object-matching-view',
    'matching-dropdown-view',
    'fill-in-the-blank-view',
    'true-false-view',
    'question-view'
].join(',');

function liveQuestionHosts() {
    const out = [];
    for (const host of QAll(QUESTION_HOST_SEL)) {
        if (!isVisible(host)) continue;
        // jangan menghitung host yang bersarang di host lain
        if (out.some((outer) => outer.contains(host))) continue;
        out.push(host);
    }
    return out;
}

function hostAnswered(host) {
    if (ANSWERED_HOSTS.has(host)) return true;

    const inputs = inScope(host, 'input[type="radio"], input[type="checkbox"]');
    if (inputs.length) return inputs.some((input) => input.checked);

    if (inScope(host, '[aria-checked="true"], [aria-selected="true"]').length) return true;
    if (inScope(host, '.is-matched, .dropdown__item.is-selected, .match__item[data-matched="true"]').length) return true;

    /* Yes/No tanpa <input>: dianggap terjawab hanya kalau tombolnya benar-benar
       aktif. Tanpa ini, soal "centang Yes" selalu dihitung kosong → Submit
       ditahan selamanya. */
    if (inScope(host, '.user_selects_yes, .user_selects_no, [aria-pressed], [role="radio"], [role="checkbox"]')
        .some(isSelectedControl)) return true;

    const filled = inScope(host, 'input[type="text"], textarea')
        .find((el) => String(el.value || '').trim().length > 0);
    return !!filled;
}

function unansweredHosts() {
    return liveQuestionHosts().filter((host) => !hostAnswered(host));
}

/**
 * DIAGNOSA (dipakai `content/diag.js` → popup "Salin diagnostik kuis").
 *
 * Untuk setiap komponen yang tertangkap, laporkan apa yang bank ANGGAP benar
 * dan opsi apa yang benar-benar ada di DOM. Selisih di antaranya adalah
 * penyebab kuis tidak pernah selesai:
 *
 *   hostFound:false          → selector DOM tidak cocok (class soal berubah)
 *   correctTexts:[]          → kunci jawaban tidak terbaca dari JSON
 *   options:[]               → opsi tidak dikenali (bukan input/label)
 *   teks tidak ada di options → teks jawaban beda (typo/HTML entity/latex)
 */
export function predict() {
    const out = [];

    for (const comp of COMPONENTS.values()) {
        let host = null;
        try { host = findHost(comp); } catch (e) { }

        let ans = { correctTexts: [] };
        try { ans = correctOf(comp) || ans; } catch (e) { }

        let options = [];
        if (host) {
            try {
                options = clickableOptions(host)
                    .map((opt) => normalizeText(opt.text))
                    .filter(Boolean)
                    .slice(0, 8);
            } catch (e) { }
        }

        const wanted = (ans.correctTexts || []).map((t) => normalizeText(t)).filter(Boolean);

        out.push({
            _id: comp._id,
            type: (() => { try { return classify(comp); } catch (e) { return '?'; } })(),
            learned: !!DB[questionKeyOf(comp) || ''],
            hostFound: !!host,
            hostClass: host ? String(host.className || '').slice(0, 120) : '',
            hostText: host ? String(host.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120) : '',
            answered: host ? hostAnswered(host) : false,
            body: String(comp.body || '').replace(/\s+/g, ' ').trim().slice(0, 120),
            correctTexts: wanted.slice(0, 6),
            options,
            /* `false` di sini = teks jawaban tidak ada di daftar opsi →
               pencocokan per teks gagal dan soal tidak akan pernah diklik. */
            textsMatch: options.length === 0 ? null : wanted.some((w) => options.some((o) => o === w)),
            optionsUnmatched: wanted.filter((w) => !options.some((o) => o === w)).slice(0, 4)
        });
    }

    /* Yang paling penting didahulukan: komponen yang host-nya ketemu di halaman
       dan belum terjawab. */
    out.sort((a, b) => Number(b.hostFound && !b.answered) - Number(a.hostFound && !a.answered));
    return out;
}

let blockedSubmitSince = 0;

/** Penghitung dialog konfirmasi submit: cegah klik berulang tanpa akhir. */
let dialogKey = '';
let dialogSubmitCount = 0;
let dialogCapWarned = false;
let confirmBoxAttempts = 0;

let cycling = false;

export async function autoCycle() {
    if (!enabled || !HAS_DOM) return;
    if (cycling) return;                         // jangan menumpuk siklus (async + sleep)
    if (document.hidden) return;                 // tab tidak aktif → jangan sentuh apa pun
    if (Date.now() - lastActionAt < pace(700)) return;

    cycling = true;
    try {
        /* Frame ini benar-benar berisi kuis? (hanya tag komponen khas NetAcad)
           PENGECUALIAN: dialog konfirmasi submit tetap harus dilayani walau
           daftar soal sudah tidak dirender — di NetAcad, begitu Submit ditekan,
           soal bisa di-unmount dan yang tersisa hanya kartu "Submit My
           Assessment". Tanpa pengecualian ini, frame berhenti di situ. */
        if (QAll(QUIZ_SELECTOR).length === 0 && !findSubmitConfirm()) return;

        let solved = await solveVisible();

        // Sebagian soal mount belakangan / opsi baru dirender setelah yang lain
        // dijawab. Satu putaran tambahan sebelum menyerah.
        if (solved > 0) {
            await sleep(300);
            solved += await solveVisible();
        }

        if (solved > 0) {
            lastActionAt = Date.now();
            await sleep(250);
        }

        /* ── Submit ───────────────────────────────────────────────────────────
         * Submit dicoba setiap siklus selama SEMUA soal sudah terjawab, bukan
         * hanya pada siklus yang benar-benar mengklik sesuatu. Dulu begitu:
         * soal terakhir (mis. "centang Yes") dijawab di siklus N, tombol Submit
         * baru aktif sesudahnya, dan siklus N+1 tidak mengklik apa pun → Submit
         * tidak pernah ditekan dan walker menggantung di halaman terakhir.
         */
        const hosts = liveQuestionHosts();
        const pending = hosts.filter((host) => !hostAnswered(host));

        /* ── Dialog konfirmasi submit menang atas segalanya ──────────────────
         * NetAcad: "Submit My Assessment" → checkbox "Yes, confirm my
         * submission." → Submit. Tombol Submit tidak berfungsi sebelum kotak
         * itu dicentang, dan saat dialog terbuka daftar soal sudah tidak ada
         * (answeredCount = 0). Karena itu dialog diperiksa LEBIH DULU, di luar
         * syarat `answeredCount > 0`.
         */
        const dialog = findSubmitConfirm();
        if (dialog) {
            if (dialog.target && !dialog.checked) {
                if (confirmBoxAttempts < 3 || confirmBoxAttempts % 10 === 3) {
                    const ok = activateControl(dialog.target);
                    confirmBoxAttempts++;
                    console.log(
                        `%c[AnswerBank]${ok ? '' : ' ⚠'} dialog submit: mencentang "${dialog.boxLabel || 'Yes, confirm my submission.'}"` +
                        `${ok ? '' : ' GAGAL — kotak tidak merespons klik (lihat diagnostik kuis)'}`,
                        ok ? 'color:#22c55e;font-weight:700' : 'color:#f59e0b;font-weight:700'
                    );
                }
                lastActionAt = Date.now();
                return;                       // Submit diklik pada siklus berikutnya
            }

            if (dialog.submit) {
                const key = `dialog:${dialog.text.slice(0, 80)}`;
                if (key !== dialogKey) { dialogKey = key; dialogSubmitCount = 0; }

                /* Submit yang tidak menutup dialog = validasi gagal. Setelah 3
                   kali, jarak percobaan diperbesar; setelah 8 kali berhenti
                   supaya tidak menekan tombol terus-menerus. */
                const cooldown = dialogSubmitCount >= 3 ? pace(15000) : pace(2000);
                const capped = dialogSubmitCount >= 8;
                const recent = Date.now() - lastSubmitAt < cooldown;

                if (!capped && !recent) {
                    nacClick(dialog.submit);
                    dialogSubmitCount++;
                    lastSubmitKey = key;
                    lastSubmitAt = Date.now();
                    stats.submitted++;
                    scheduleSaveStats();
                    lastActionAt = Date.now();
                    log(`dialog submit: Submit ditekan (percobaan ${dialogSubmitCount}, kotak konfirmasi tercentang)`);
                } else if (capped && !dialogCapWarned) {
                    dialogCapWarned = true;
                    warn('dialog submit: Submit 8× tidak menutup dialog — berhenti. Jalankan "Salin diagnostik kuis".');
                }
                return;
            }

            /* Kotak sudah dicentang tapi tombol belum dirender → siklus ini
               berhenti saja, jangan menekan apa pun. */
            return;
        }

        if (pending.length > 0) {
            if (blockedSubmitSince === 0) blockedSubmitSince = Date.now();
            const waited = Date.now() - blockedSubmitSince;
            const stuck = waited > 30000;   // jangan menggantung selamanya

            if (!stuck) {
                warn(`tahan Submit: ${pending.length} pertanyaan belum terjawab`);
                return;
            }
            warn(`Submit dipaksa setelah ${Math.round(waited / 1000)}s: ${pending.length} pertanyaan belum terjawab`);
        }
        blockedSubmitSince = 0;

        const answeredCount = hosts.length - pending.length;
        const submit = answeredCount > 0 ? findButton(SUBMIT_BTN) : null;

        if (submit && (answeredCount > 0 || hasSelection())) {
            const key = currentQuestionKey();
            const recent = Date.now() - lastSubmitAt < pace(1500);
            if (!recent && (key !== lastSubmitKey || Date.now() - lastSubmitAt > 8000)) {
                nacClick(submit);
                lastSubmitKey = key;
                lastSubmitAt = Date.now();
                stats.submitted++;
                scheduleSaveStats();
                lastActionAt = Date.now();
            }
            return;
        }

        if (solved > 0) return;   // baru mengklik sesuatu, biarkan player menyusul

        // Tidak ada yang bisa dijawab → tutup panel feedback.
        // Syarat ketat: (1) baru saja submit, (2) panel feedback memang tampil,
        // (3) tombol hanya dicari DI DALAM panel itu, tidak pernah di seluruh halaman.
        if (Date.now() - lastSubmitAt > 15000) return;

        const panels = feedbackScopes();
        if (panels.length === 0) return;

        const cont = findButton(CONTINUE_BTN, { scopes: panels });
        if (cont) {
            nacClick(cont);
            lastActionAt = Date.now() + pace(400);
        }
    } finally {
        cycling = false;
    }
}

function currentQuestionKey() {
    for (const host of QAll(QUESTION_HOSTS)) {
        const t = normalizeText(host.innerText);
        if (t.length > 20) return t.slice(0, 120);
    }
    return '';
}

/* ══════════════════════════ BOOTSTRAP ══════════════════════════ */

let sessionWalking = false;
let sessionSolving = false;

/** Setelah STOP, perubahan storage yang mencoba menyalakan sesi lagi diabaikan
 *  sebentar. Walker menulis `isWalkingModule: true` di setiap tick progres;
 *  tanpa jeda ini race stop/ tick membuat kuis langsung dijawab kembali. */
const STOP_LATCH_MS = 3000;
let stopLatchUntil = 0;

/** Transisi sesi: mulai = percobaan per-pertanyaan di-reset supaya kuis
 *  dicoba lagi dari awal; berhenti = tidak ada klik lagi. */
function setSessionState(next, { fromStorage = false } = {}) {
    const latched = fromStorage && Date.now() < stopLatchUntil;
    const on = !!next && !latched;
    if (on && !sessionActive) resetQuestionAttempts();
    sessionActive = on;
}

function onPageMessage(ev) {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.source !== SOURCE || d.type !== 'components') return;
    ingest(d.json, d.url);
}

export async function initAnswerBank() {
    if (started || !HAS_DOM) return;
    started = true;

    window.addEventListener('message', onPageMessage, false);

    try {
        const stored = await chrome.storage.local.get([DB_KEY, TOGGLE_KEY, ...SESSION_KEYS]);
        if (stored[DB_KEY] && typeof stored[DB_KEY] === 'object') DB = stored[DB_KEY];
        enabled = stored[TOGGLE_KEY] !== false;
        sessionWalking = stored.isWalkingModule === true;
        sessionSolving = stored.isSolvingAll === true;
        setSessionState(sessionWalking || sessionSolving);

        if (chrome.storage.onChanged) {
            chrome.storage.onChanged.addListener((changes, area) => {
                if (area !== 'local') return;
                if (changes[TOGGLE_KEY]) enabled = changes[TOGGLE_KEY].newValue !== false;

                if (Object.prototype.hasOwnProperty.call(changes, 'isWalkingModule')) {
                    sessionWalking = changes.isWalkingModule.newValue === true;
                }
                if (Object.prototype.hasOwnProperty.call(changes, 'isSolvingAll')) {
                    sessionSolving = changes.isSolvingAll.newValue === true;
                }
                setSessionState(sessionWalking || sessionSolving, { fromStorage: true });
            });
        }

        /* Stop dari popup harus langsung terasa: jangan menunggu storage. */
        chrome.runtime.onMessage?.addListener((req) => {
            const type = req?.type || req?.action;
            if (type === 'STOP_SOLVE_ALL' || type === 'STOP_MODULE_WALKER') {
                sessionWalking = false;
                sessionSolving = false;
                stopLatchUntil = Date.now() + STOP_LATCH_MS;
                setSessionState(false);
            } else if (type === 'SOLVE_ALL_QUESTIONS' || type === 'START_MODULE_WALKER') {
                stopLatchUntil = 0;          // niat baru, bukan sisa Stop
                setSessionState(true);
            }
            return false;
        });
    } catch (e) { }

    // fallback capture dari array content.js + siklus jawab
    setInterval(() => {
        /* Penangkapan data tetap jalan kapan pun (supaya bank makin pintar),
           tapi MENJAWAB hanya saat sesi aktif. Ini yang membuat tombol
           Hentikan benar-benar menghentikan kuis. */
        pollNativeComponents();
        if (enabled && sessionActive) autoCycle();
    }, 1000);

    setTimeout(() => {
        if (!COMPONENTS.size) {
            warn('belum ada components.json — jalur background webRequest tetap aktif sebagai cadangan');
        }
    }, 15000);

    log(`siap · ${Object.keys(DB).length} entri bank · auto=${enabled}`);
}

export const __testing = { classify, correctOf, questionKeyOf, normalizeText };

/** API publik untuk frame lain / console. */
if (HAS_DOM) {
    window.NACBank = {
        ingest,
        solveVisible,
        autoCycle,
        stats: () => ({
            ...stats,
            bank: Object.keys(DB).length,
            components: COMPONENTS.size,
            sessionActive,
            attempts: attemptsByQuestion.size
        }),
        /** Jumlah pertanyaan yang masih belum terjawab di frame ini. */
        pending: () => unansweredHosts().length,
        dump: () => JSON.stringify(DB, null, 2),
        setEnabled: (v) => { enabled = !!v; },
        /** Dialog konfirmasi submit yang tampil (dipakai cyu-solver & diagnosa). */
        submitConfirm: () => {
            const d = findSubmitConfirm();
            if (!d) return null;
            return {
                text: d.text,
                boxLabel: d.boxLabel,
                hasConfirmBox: !!d.target,
                checked: d.checked,
                hasSubmitButton: !!d.submit,
                containerTag: d.container?.tagName?.toLowerCase() || '',
                containerClass: String(d.container?.className || '').slice(0, 120)
            };
        },
        /** Centang "Yes, confirm my submission."; true = aman menekan Submit. */
        confirmSubmitBox: () => {
            const d = findSubmitConfirm();
            if (!d) return null;
            if (!d.target) return true;    // dialog tanpa kotak konfirmasi
            return d.checked || activateControl(d.target);
        },
        /** URL yang datanya sudah tertangkap (untuk diagnosa: dari mana bank diisi). */
        capturedUrls: () => [...SEEN_URLS].slice(-20),
        /** Bentuk komponen mentah yang tertangkap — untuk mencocokkan selector DOM. */
        componentsSample: (n = 2) => [...COMPONENTS.values()].slice(0, n).map((comp) => ({
            _id: comp._id,
            body: String(comp.body || '').slice(0, 160),
            type: classify(comp),
            itemKeys: Object.keys((comp._items && comp._items[0]) || {}),
            items: (comp._items || []).slice(0, 4).map((it) => ({
                keys: Object.keys(it || {}),
                text: String(it?.text ?? it?._options?.[0]?.text ?? it?.question ?? '').slice(0, 80),
                alt: it?._graphic?.alt ? String(it._graphic.alt).slice(0, 80) : undefined,
                correct: !!(it?._shouldBeSelected || it?._isCorrect || it?._options?.[0]?._isCorrect)
            }))
        }))
    };
}
