/**
 * page-hook.js — berjalan di MAIN world (world: "MAIN").
 *
 * Tugasnya: menangkap data komponen kuis milik player NetAcad **apa pun nama
 * endpoint-nya**, lalu melemparkannya ke isolated world lewat window.postMessage.
 *
 * Kenapa MAIN world? Content script biasa hidup di isolated world dengan `window`
 * terpisah, jadi mem-patch `XMLHttpRequest`/`fetch` di sana TIDAK menyentuh XHR
 * milik halaman. Di MAIN world, patch benar-benar kena objek milik player.
 *
 * Versi lama hanya menangkap URL yang memuat `components.json`. Player NetAcad
 * yang lebih baru bisa menyajikan data yang sama dari endpoint lain (mis.
 * `.../page.json`, `.../assessment.json`, atau query bertanda versi), sehingga
 * bank jawaban tetap kosong walau semua mekanisme lain sehat. Sekarang setiap
 * respons JSON yang **bentuknya** seperti bank komponen ikut ditangkap:
 *
 *   [{ _id, _items: [{ _shouldBeSelected | _isCorrect | _options[]._isCorrect }] }]
 *
 * Ini juga menggantikan jalur lama: background `webRequest` menangkap URL →
 * content script `fetch(url)` ulang. Jalur lama gagal saat URL tidak lolos ijin
 * host, respons butuh credential khusus, atau request terjadi sebelum content
 * script siap.
 */
(() => {
    'use strict';

    const FLAG = '__NAC_ANSWER_BANK_HOOK__';
    if (window[FLAG]) return;
    window[FLAG] = true;

    const SOURCE = 'NAC_ANSWER_BANK';
    const IS_TARGET = /components\.json(\?|#|$)/i;

    /** Batas ukuran body yang mau diperiksa (JSON kuis biasanya jauh di bawah ini). */
    const MAX_BODY_JSON = 6 * 1024 * 1024;

    /* ── window.close() ──────────────────────────────────────
     * Beberapa skrip halaman menutup tab sendiri saat mendeteksi automasi
     * (atau saat menerima event dari tombol Close). Netralkan di MAIN world
     * supaya halaman course tidak bisa menutup dirinya. */
    try {
        const safeClose = function close() {
            try {
                console.warn('%c[ClickGuard/MAIN] window.close() diblokir', 'color:#ef4444;font-weight:700');
            } catch (e) { }
            return undefined;
        };
        try {
            Object.defineProperty(window, 'close', {
                value: safeClose,
                writable: true,
                configurable: true
            });
        } catch (e) {
            window.close = safeClose;
        }
    } catch (e) { }

    /* ── Kehadiran "manusia" di MAIN world ────────────────────
     * NetAcad (Adapt/xAPI) berhenti mencatat progres kalau mengira halaman
     * tidak aktif: `document.hasFocus()` false atau `document.hidden` true.
     * Content script (isolated world) mengirim status sesi lewat postMessage;
     * selama sesi aktif, tiga pembacaan itu dijawab "aktif".
     *
     * Patch ini HANYA berlaku saat sesi berjalan (`humanPresence`), jadi
     * pemakaian browser normal tidak berubah.
     */
    let humanSession = false;
    try {
        window.addEventListener('message', (ev) => {
            const d = ev.data;
            if (!d || d.source !== 'NAC_HUMAN') return;
            humanSession = !!d.active;
        }, false);
    } catch (e) { }

    try {
        const nativeHasFocus = Document.prototype.hasFocus;
        if (typeof nativeHasFocus === 'function') {
            Object.defineProperty(Document.prototype, 'hasFocus', {
                configurable: true,
                writable: true,
                value: function hasFocus() {
                    if (humanSession) return true;
                    return nativeHasFocus.call(this);
                }
            });
        }
    } catch (e) { }

    /** Properti getter di Document.prototype (hidden / visibilityState). */
    const patchDocGetter = (prop, activeValue) => {
        try {
            const desc = Object.getOwnPropertyDescriptor(Document.prototype, prop);
            if (!desc || typeof desc.get !== 'function') return;
            Object.defineProperty(Document.prototype, prop, {
                configurable: true,
                enumerable: desc.enumerable,
                get() {
                    return humanSession ? activeValue : desc.get.call(this);
                }
            });
        } catch (e) { }
    };
    patchDocGetter('hidden', false);
    patchDocGetter('visibilityState', 'visible');

    /* ── Deteksi bentuk data ──────────────────────────────── */

    /** Ambil array komponen dari berbagai bentuk pembungkus. */
    const unwrapComponents = (json) => {
        if (Array.isArray(json)) return json;
        const a = json?.components;
        if (Array.isArray(a)) return a;
        const b = json?.data?.components;
        if (Array.isArray(b)) return b;
        const c = json?.content?.components;
        if (Array.isArray(c)) return c;
        return null;
    };

    const itemHasAnswerKey = (item) => {
        if (!item || typeof item !== 'object') return false;
        if ('_shouldBeSelected' in item || '_isCorrect' in item) return true;
        const opts = item._options;
        if (Array.isArray(opts)) {
            return opts.some((o) => o && typeof o === 'object' && '_isCorrect' in o);
        }
        return false;
    };

    const looksLikeComponentBank = (json) => {
        const arr = unwrapComponents(json);
        if (!arr || arr.length === 0) return false;
        for (const comp of arr) {
            if (!comp || typeof comp !== 'object') continue;
            const items = comp._items;
            if (!Array.isArray(items)) continue;
            if (items.some(itemHasAnswerKey)) return true;
        }
        return false;
    };

    const isJsonish = (url, contentType) => {
        if (/json/i.test(contentType || '')) return true;
        return IS_TARGET.test(url || '');
    };

    const post = (url, json) => {
        try {
            const payload = unwrapComponents(json) || json;
            if (!payload) return;
            window.postMessage({ source: SOURCE, type: 'components', url: String(url || ''), json: payload }, '*');
        } catch (e) { /* structured clone gagal → abaikan */ }
    };

    const handleJson = (url, json) => {
        try {
            if (IS_TARGET.test(url || '') || looksLikeComponentBank(json)) post(url, json);
        } catch (e) { }
    };

    /* ── fetch ───────────────────────────────────────────── */
    const nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function') {
        const patched = function (input, init) {
            let url = '';
            try { url = typeof input === 'string' ? input : (input && input.url) || ''; } catch (e) { }

            const promise = nativeFetch.apply(this, arguments);

            try {
                promise
                    .then((res) => {
                        try {
                            if (!res || res.ok === false) return;
                            const ct = res.headers?.get?.('content-type') || '';
                            if (!isJsonish(url, ct)) return;

                            const len = Number(res.headers?.get?.('content-length') || 0);
                            if (len > MAX_BODY_JSON) return;

                            res.clone().json().then((j) => handleJson(url, j)).catch(() => { });
                        } catch (e) { }
                    })
                    .catch(() => { });
            } catch (e) { }

            return promise;
        };
        try {
            Object.defineProperty(patched, 'name', { value: 'fetch' });
            patched.toString = () => nativeFetch.toString();
        } catch (e) { }
        window.fetch = patched;
    }

    /* ── XMLHttpRequest (dipakai Angular HttpClient) ──────── */
    const XO = XMLHttpRequest.prototype.open;
    const XS = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        try { this.__nacUrl = String(url); } catch (e) { }
        return XO.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.send = function (...args) {
        try {
            this.addEventListener('load', function () {
                try {
                    const url = this.__nacUrl || '';
                    let ct = '';
                    try { ct = this.getResponseHeader?.('content-type') || ''; } catch (e) { }
                    if (!isJsonish(url, ct)) return;

                    if (this.responseType === 'json' && this.response) {
                        handleJson(url, this.response);
                        return;
                    }
                    if (this.responseType === '' || this.responseType === 'text') {
                        const text = this.responseText;
                        if (!text || text.length > MAX_BODY_JSON) return;
                        // Hanya parse kalau isinya benar-benar JSON.
                        const head = text.slice(0, 200).trimStart();
                        if (head[0] !== '[' && head[0] !== '{') return;
                        handleJson(url, JSON.parse(text));
                    }
                } catch (e) { }
            });
        } catch (e) { }
        return XS.apply(this, args);
    };

    /* ── Pemindaian awal ────────────────────────────────────
     * Kalau respons kuis sudah masuk sebelum hook ini terpasang (document_start
     * biasanya menang, tapi cache/service worker bisa mendahului), minimal bank
     * tidak kosong total: coba ambil dari entri performance/resource yang
     * bentuknya JSON lalu biarkan content script lama mengulang fetch-nya. */
    try {
        const entries = performance?.getEntriesByType?.('resource') || [];
        const urls = entries
            .map((e) => e?.name || '')
            .filter((u) => IS_TARGET.test(u))
            .slice(-5);
        for (const u of urls) {
            nativeFetch.call(window, u)
                .then((res) => (res?.ok ? res.json() : null))
                .then((j) => { if (j) handleJson(u, j); })
                .catch(() => { });
        }
    } catch (e) { }
})();
