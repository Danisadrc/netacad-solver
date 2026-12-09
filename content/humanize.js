/**
 * humanize.js — "aku benar-benar di sini" untuk NetAcad.
 *
 * Masalah yang diselesaikan: kuis selesai dan ter-submit, tapi modul **tidak
 * tercentang** di Course Outline. NetAcad (Adapt/xAPI) menilai sebuah halaman
 * selesai dari sinyal aktivitas nyata:
 *
 *   - halaman harus terlihat AKTIF (fokus, visible) saat player mengirim xAPI
 *   - halaman dibaca: scroll bertahap dengan jeda, bukan lompat ke dasar
 *   - interaksi berupa event pointer lengkap (over → down → up → click),
 *     dengan koordinat, bukan `element.click()` tanpa jejak
 *   - ada aktivitas setelah submit (menunggu di layar hasil), bukan langsung
 *     pindah halaman
 *
 * Modul ini menyediakan tiga hal:
 *
 *   1. `click(el)`  — urutan event pointer lengkap + koordinat, tetap sinkron
 *      sehingga pemanggil lama yang langsung memeriksa `input.checked` tetap
 *      benar.
 *   2. `read({maxMs})` — scroll bertahap (manusiawi) → memicu `inview`
 *      Adapt/xAPI dan mencatat waktu baca.
 *   3. `presence` — denyut aktivitas latar: gerakan mouse kecil, micro-scroll,
 *      dan `focus`/`visibilitychange`. Saat aktif, status "aktif" juga
 *      dikirim ke MAIN world (lihat `page-hook.js`) supaya `document.hasFocus()`
 *      dan `document.hidden` yang dibaca player ikut benar.
 *
 * Semua ini hanya berjalan saat sesi aktif (`chrome.storage.local.humanPresence`,
 * default AKTIF) — tidak mengganggu pemakaian normal.
 */

import { pace } from './pacing.js';

const KEY = 'humanPresence';
const RANDOM_MAX = 0x7fffffff;

const rand = (min, max) => min + Math.random() * (max - min);
const rint = (min, max) => Math.round(rand(min, max));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const hasDom = typeof window !== 'undefined' && typeof document !== 'undefined';

let active = true;
let started = false;
let ambientTimer = null;
let focusTimer = null;
const mouse = { x: 0, y: 0, known: false };
const stats = { clicks: 0, moves: 0, scrolls: 0, reads: 0, focusNudges: 0 };

/** Kabari MAIN world (page-hook.js) bahwa sesi aktif/tidak. */
function postPresence(on) {
    try {
        window.postMessage({ source: 'NAC_HUMAN', active: !!on, at: Date.now() }, '*');
    } catch (e) { }
}

/* ══════════════════════════ EVENT POINTER ══════════════════════════ */

function centerOf(el) {
    let r = null;
    try { r = el.getBoundingClientRect?.(); } catch (e) { }
    if (!r || !r.width || !r.height) {
        return {
            x: mouse.known ? mouse.x : Math.round((window.innerWidth || 800) / 2),
            y: mouse.known ? mouse.y : Math.round((window.innerHeight || 600) / 2)
        };
    }
    return {
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2)
    };
}

/** Satu langkah gerak mouse ke titik tertentu (event asli, bukan sintetis React). */
function moveStep(x, y) {
    if (!hasDom) return;
    const target = (() => {
        try {
            return document.elementFromPoint(x, y) || document.body || document.documentElement;
        } catch (e) {
            return document.body;
        }
    })();
    if (!target) return;

    const base = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: x,
        clientY: y,
        screenX: x,
        screenY: y,
        buttons: 0
    };

    try { target.dispatchEvent(new PointerEvent('pointerover', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch (e) { }
    try { target.dispatchEvent(new MouseEvent('mouseover', base)); } catch (e) { }
    try { target.dispatchEvent(new PointerEvent('pointermove', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch (e) { }
    try { target.dispatchEvent(new MouseEvent('mousemove', base)); } catch (e) { }

    mouse.x = x;
    mouse.y = y;
    mouse.known = true;
    stats.moves++;
}

/** Gerakkan mouse bertahap ke tengah elemen (dipakai ambient & sebelum klik). */
async function glideTo(el, steps = 5) {
    if (!hasDom || !active) return;
    const { x: tx, y: ty } = centerOf(el);
    const sx = mouse.known ? mouse.x : Math.round(tx - 40);
    const sy = mouse.known ? mouse.y : Math.round(ty - 30);

    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const ease = t * t * (3 - 2 * t);
        moveStep(
            Math.round(sx + (tx - sx) * ease + rand(-2, 2)),
            Math.round(sy + (ty - sy) * ease + rand(-2, 2))
        );
        await wait(rint(8, 22));
    }
}

/**
 * Klik "manusia": pointerover → mousedown → pointerup → mouseup → click.
 *
 * SINKRON: seluruh urutan dikirim dalam satu task, jadi pemanggil yang langsung
 * memeriksa `input.checked` setelah fungsi ini tetap melihat hasilnya. Yang
 * ditambahkan dibanding `el.click()` adalah jejak event + koordinat yang
 * dipakai player untuk mencatat interaksi.
 */
export function click(el) {
    if (!el || !el.isConnected) return false;
    if (!hasDom) {
        try { el.click?.(); return true; } catch (e) { return false; }
    }

    try { el.scrollIntoView?.({ behavior: 'auto', block: 'center' }); } catch (e) { }

    const { x, y } = centerOf(el);
    const base = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: x,
        clientY: y,
        screenX: x,
        screenY: y,
        button: 0
    };

    /* Pindah ke titik klik dulu (tanpa pointerover ganda), lalu masuk ke
       elemen: pointermove → pointerover → down → up → click. */
    try { el.dispatchEvent(new PointerEvent('pointermove', { ...base, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch (e) { }
    try { el.dispatchEvent(new MouseEvent('mousemove', { ...base, buttons: 0 })); } catch (e) { }
    try { el.dispatchEvent(new PointerEvent('pointerover', { ...base, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch (e) { }
    try { el.dispatchEvent(new MouseEvent('mouseover', { ...base, buttons: 0 })); } catch (e) { }
    try { el.dispatchEvent(new PointerEvent('pointerdown', { ...base, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch (e) { }
    try { el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 })); } catch (e) { }
    try { el.focus?.({ preventScroll: true }); } catch (e) { }
    try { el.dispatchEvent(new PointerEvent('pointerup', { ...base, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch (e) { }
    try { el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 })); } catch (e) { }
    try {
        if (typeof el.click === 'function') el.click();
        else el.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
    } catch (e) {
        return false;
    }

    stats.clicks++;
    return true;
}

/* ══════════════════════════ MEMBACA HALAMAN ══════════════════════════ */

/** Scroll bertahap seperti orang membaca; memicu `inview` + mencatat waktu. */
export async function read({ maxMs = 12000, minStepMs = 140, maxStepMs = 420 } = {}) {
    if (!hasDom) return false;
    const docEl = document.documentElement;
    const viewH = window.innerHeight || 700;
    const total = Math.max(docEl?.scrollHeight || 0, document.body?.scrollHeight || 0);
    /* Batas waktu TIDAK di-pace: kalau di-pace, satu halaman bisa makan >30
       detik dan walker kehabisan waktu. Jeda antar-langkah tetap di-pace. */
    const deadline = Date.now() + Math.max(3000, maxMs);

    stats.reads++;
    let y = Math.max(0, window.scrollY || 0);

    while (Date.now() < deadline && y < total) {
        const step = rint(Math.floor(viewH * 0.18), Math.floor(viewH * 0.34));
        y = Math.min(total, y + step);
        try { window.scrollTo(0, y); } catch (e) { }
        stats.scrolls++;
        if (active) {
            /* Gerak mouse kecil di tengah layar supaya tidak terlihat seperti
               scroll otomatis murni. */
            moveStep(rint(60, Math.max(120, (window.innerWidth || 800) - 60)), rint(90, Math.max(140, viewH - 90)));
        }
        await wait(pace(rint(minStepMs, maxStepMs)));
    }

    /* Tahan sebentar di dasar halaman: Adapt/xAPI mencatat "viewed" dari sini. */
    await wait(pace(rint(600, 1100)));

    try { window.scrollTo(0, 0); } catch (e) { }
    return y >= total;
}

/* ══════════════════════════ KEHADIRAN ══════════════════════════ */

/** Paksa player melihat "ada yang aktif" tanpa mengubah tab. */
export function nudgeFocus() {
    if (!hasDom) return;
    stats.focusNudges++;
    try { window.dispatchEvent(new Event('focus')); } catch (e) { }
    try { document.dispatchEvent(new Event('visibilitychange')); } catch (e) { }
    try { document.body?.dispatchEvent(new FocusEvent('focus', { bubbles: true })); } catch (e) { }
    postPresence(active);
}

async function ambientTick() {
    if (!hasDom || !active) return;
    if (document.hidden) return;

    try {
        moveStep(
            rint(40, Math.max(120, (window.innerWidth || 800) - 40)),
            rint(80, Math.max(160, (window.innerHeight || 600) - 80))
        );

        /* Micro-scroll: 2–8 px lalu kembali. Cukup untuk mencatat aktivitas,
           tidak cukup untuk menggeser posisi baca. */
        const before = window.scrollY || 0;
        window.scrollBy(0, rint(2, 8));
        await wait(rint(90, 240));
        const drift = (window.scrollY || 0) - before;
        if (drift) window.scrollBy(0, -drift);
    } catch (e) { }
}

function startAmbient() {
    if (ambientTimer || !hasDom) return;
    const loop = async () => {
        if (!active) return schedule();
        await ambientTick();
        schedule();
    };
    const schedule = () => {
        if (!active) { ambientTimer = null; return; }
        ambientTimer = setTimeout(loop, rint(1400, 3800));
    };
    ambientTimer = setTimeout(loop, rint(700, 1600));
}

function stopAmbient() {
    if (ambientTimer) clearTimeout(ambientTimer);
    ambientTimer = null;
}

function startFocusBeacon() {
    if (focusTimer) return;
    focusTimer = setInterval(() => {
        if (active) nudgeFocus();
    }, rint(9000, 14000));
}

function stopFocusBeacon() {
    if (focusTimer) clearInterval(focusTimer);
    focusTimer = null;
}

/** Nyalakan/matikan mode "hadir". */
export function setActive(on) {
    active = !!on;
    postPresence(active);
    if (active) {
        startAmbient();
        startFocusBeacon();
        nudgeFocus();
    } else {
        stopAmbient();
        stopFocusBeacon();
    }
    return active;
}

export const isActive = () => active;

export function initHumanize() {
    if (started || !hasDom) return;
    started = true;

    try {
        chrome.storage.local.get([KEY], (res) => {
            const stored = res?.[KEY];
            setActive(stored === undefined ? true : stored !== false);
        });
        chrome.storage.onChanged?.addListener((changes, area) => {
            if (area !== 'local' || !changes[KEY]) return;
            setActive(changes[KEY].newValue !== false);
        });
    } catch (e) {
        setActive(true);
    }

    /* API untuk modul lain (answer-bank, cyu-solver, module-walker-page). */
    window.NACHuman = {
        click,
        read,
        focus: nudgeFocus,
        setActive,
        isActive,
        stats: () => ({ ...stats, active }),
        /** true kalau `el.click()` tidak perlu dipanggil lagi. */
        press: click
    };

    /* Permintaan dari shell: "bangunkan" pencatatan progres. Dikirim saat ikon
       bab belum tercentang setelah walk selesai, dan setelah modul selesai. */
    try {
        chrome.runtime.onMessage.addListener((req) => {
            const type = req?.type || req?.action;
            if (type !== 'NUDGE_PROGRESS') return false;

            nudgeFocus();
            try {
                const before = window.scrollY || 0;
                window.scrollBy(0, rint(3, 10));
                setTimeout(() => {
                    try { window.scrollBy(0, before - (window.scrollY || 0)); } catch (e) { }
                }, rint(120, 260));
            } catch (e) { }
            return false;
        });
    } catch (e) { }

    postPresence(active);
}
