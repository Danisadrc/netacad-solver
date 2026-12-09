/**
 * click-guard.js — pengaman global untuk klik destruktif.
 *
 * Kenapa perlu? Repo asal (dan perbaikan saya sebelumnya) masih bisa menutup
 * halaman course karena beberapa modul mencari tombol "penutup" di SELURUH
 * document:
 *
 *   cyu-solver.js            → dismissNotifications(): [role=dialog] + /^(close|continue|ok|...)$/
 *   solve-all-engine.js      → dismissFeedbackModalIfPresent(): pola yang sama
 *   module-walker-page.js    → deepHtmlSearch(document, '.notify__close-btn, ...')
 *
 * Di NetAcad, tombol yang menutup player/modul juga berlabel "Close"/"Exit"/
 * "Return to course". Karena itu regex saja tidak cukup — kita butuh satu
 * penjaga di level DOM yang menolak semua klik navigasi-destruktif, dari modul
 * mana pun, tanpa perlu memperbaiki tiap pemanggil satu per satu.
 *
 * Aturan:
 *   - Hanya elemen "mirip tombol" (button/a/role=button/role=link) yang diperiksa.
 *   - label/aria-label/title/teks/href dicocokkan dengan DANGER_RE.
 *   - PENGECUALIAN: apa pun di dalam area notifikasi, feedback, toast, dan
 *     layar hasil assessment tetap boleh diklik (itu memang tombol "tutup
 *     popup" yang sah dan dibutuhkan walker/CYU).
 *   - Opsi jawaban (input/label/role=radio/checkbox/option/tab) tidak pernah
 *     dianggap berbahaya, walau teksnya kebetulan berawalan "close".
 *
 * Patch berlaku di isolated world ekstensi, jadi semua modul lain (yang
 * berbagi isolated world yang sama) otomatis ikut terlindungi.
 */
(() => {
    'use strict';

    const FLAG = '__NAC_CLICK_GUARD__';
    if (window[FLAG]) return;
    window[FLAG] = true;

    /* Label yang berarti "keluar dari halaman ini". */
    const DANGER_RE = new RegExp(
        '^(' +
        'close|closed|exit|leave|quit|back|return|' +
        'logout|log\\s*out|sign\\s*out|signout|' +
        'finish|end|reset|restart|start\\s*over|done|' +
        '(?:back|return)\\s*to\\s*(?:the\\s*)?(?:course|module|home|dashboard|outline|content|lesson|page|results|training)' +
        ')\\b',
        'i'
    );

    /* href yang jelas-jelas meninggalkan player. */
    const DANGER_HREF_RE = /(?:^|\/)(?:logout|signout|sign-out|close|exit|leave)(?:[/?#]|$)/i;

    /* Area yang boleh ditutup: notifikasi, feedback, toast, layar hasil. */
    const SAFE_SEL = [
        'notify-view',
        '[class*="notify"]',
        '.notify__popup',
        '.notify__content',
        '[class*="feedback"]',
        '[class*="toast"]',
        '[class*="alert"]',
        '[class*="snackbar"]',
        'assessmentresults-view',
        '.assessmentResults',
        '.abs__results',
        '[class*="result"]',
        '[class*="popup"]',
        '[class*="lightbox"]',
        /* opsi jawaban: teksnya boleh berawalan "Close ..." — jangan diblokir */
        '.mcq__item',
        '.mcq__item-text-inner',
        '.js-item-label',
        '[class*="choice"]'
    ].join(',');

    /* Elemen yang isinya adalah opsi jawaban — jangan pernah diblokir. */
    const OPTION_ROLES = new Set(['radio', 'checkbox', 'option', 'tab', 'menuitemradio', 'switch']);

    const GUARDED_EVENTS = new Set(['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']);
    const MAX_LOG = 30;

    const blocked = (window.__NAC_BLOCKED = window.__NAC_BLOCKED || []);

    const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

    const attr = (el, name) => {
        try { return clean(el.getAttribute && el.getAttribute(name)); } catch (e) { return ''; }
    };

    /** Teks yang mewakili elemen: aria-label → title → innerText → value. */
    const labelOf = (el) => {
        const a = attr(el, 'aria-label') || attr(el, 'title') || attr(el, 'data-label');
        if (a) return a.slice(0, 80);
        let t = '';
        try { t = clean(el.innerText || el.textContent); } catch (e) { }
        if (!t) t = attr(el, 'value');
        return t.slice(0, 80);
    };

    const roleOf = (el) => attr(el, 'role').toLowerCase();

    /** Elemen yang memang dimaksudkan untuk diklik (bukan container lebar). */
    const isButtonLike = (el) => {
        const tag = String(el.tagName || '').toUpperCase();
        if (tag === 'BUTTON') return true;
        if (tag === 'A') return true;
        if (tag === 'INPUT') {
            const type = attr(el, 'type').toLowerCase();
            return type === 'submit' || type === 'button' || type === 'reset' || type === 'image';
        }
        const role = roleOf(el);
        if (role === 'button' || role === 'link' || role === 'menuitem') return true;
        try {
            return /(?:^|[-_])(?:btn|button|close|exit|quit|dismiss)(?:$|[-_])/i.test(String(el.className || ''));
        } catch (e) {
            return false;
        }
    };

    /**
     * Apakah klik pada `el` berpotensi menutup/meninggalkan halaman course?
     * @returns {boolean}
     */
    const isDangerous = (el) => {
        if (!el || el.nodeType !== 1) return false;
        if (el.isConnected === false) return false;

        const tag = String(el.tagName || '').toUpperCase();

        // 1. input teks / label / select tidak pernah "close"
        if (tag === 'LABEL' || tag === 'SELECT' || tag === 'TEXTAREA') return false;
        if (tag === 'INPUT' && !isButtonLike(el)) return false;

        // 2. opsi jawaban: jangan sentuh apa pun, walau teksnya "Close ..."
        if (OPTION_ROLES.has(roleOf(el))) return false;

        // 3. area notifikasi / feedback / hasil → tombol tutupnya sah
        try {
            if (el.closest(SAFE_SEL)) return false;
        } catch (e) { }

        if (!isButtonLike(el)) return false;

        // 4. teks tombol itu sendiri
        const label = labelOf(el);
        if (label && DANGER_RE.test(label)) return true;

        // 5. kalau tombolnya di dalam <a href> (mis. ikon X di dalam link)
        let anchor = null;
        try { anchor = el.closest('a[href]'); } catch (e) { }
        if (!anchor) return false;

        const anchorLabel = labelOf(anchor);
        if (anchorLabel && DANGER_RE.test(anchorLabel)) return true;

        const href = attr(anchor, 'href');
        return !!href && DANGER_HREF_RE.test(href);
    };

    const record = (el, kind) => {
        const entry = {
            at: Date.now(),
            kind,
            label: labelOf(el).slice(0, 60),
            tag: String(el.tagName || ''),
            cls: String(el.className || '').slice(0, 80)
        };
        try {
            blocked.push(entry);
            while (blocked.length > MAX_LOG) blocked.shift();
        } catch (e) { }
        try {
            console.warn(
                `%c[ClickGuard] diblokir: ${kind} pada <${entry.tag.toLowerCase()}> "${entry.label}"`,
                'color:#ef4444;font-weight:700'
            );
        } catch (e) { }
    };

    /* ── HTMLElement.click ─────────────────────────────────── */
    const nativeClick = HTMLElement.prototype.click;
    HTMLElement.prototype.click = function click(...args) {
        try {
            if (isDangerous(this)) {
                record(this, 'click');
                return undefined;
            }
        } catch (e) { }
        return nativeClick.apply(this, args);
    };

    /* ── dispatchEvent(click / mouse / pointer) ───────────── */
    const nativeDispatch = EventTarget.prototype.dispatchEvent;
    EventTarget.prototype.dispatchEvent = function dispatchEvent(event) {
        try {
            const type = event && event.type ? String(event.type).toLowerCase() : '';
            if (type && GUARDED_EVENTS.has(type) && this && this.nodeType === 1 && isDangerous(this)) {
                record(this, type);
                return true; // pura-pura sukses: handler tidak pernah dipanggil
            }
        } catch (e) { }
        return nativeDispatch.call(this, event);
    };

    /* ── window.close() ───────────────────────────────────── */
    try {
        const noClose = function close() {
            console.warn('%c[ClickGuard] window.close() diblokir — halaman course tidak ditutup',
                'color:#ef4444;font-weight:700');
            return undefined;
        };
        try {
            Object.defineProperty(window, 'close', { value: noClose, writable: true, configurable: true });
        } catch (e) {
            window.close = noClose;
        }
    } catch (e) { }

    window.NACClickGuard = {
        isDangerous,
        blocked: () => blocked.slice(),
        clear: () => { blocked.length = 0; },
        DANGER_RE,
        SAFE_SEL
    };

    console.log('%c[ClickGuard] aktif — klik Close/Exit/Back di luar notifikasi akan ditolak',
        'color:#22c55e;font-weight:700');
})();
