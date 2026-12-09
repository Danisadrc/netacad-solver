/**
 * Uji `content/page-hook.js` tanpa browser: jalankan IIFE-nya di sandbox `vm`
 * dengan `window`, `fetch`, dan `XMLHttpRequest` palsu.
 *
 * Fokus: penangkapan data komponen TIDAK boleh bergantung pada nama endpoint
 * `components.json` saja — player NetAcad baru bisa menyajikan data yang sama
 * lewat `page.json` / `assessment.json`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, '..', 'content', 'page-hook.js'), 'utf8');

const BANK = {
  components: [
    {
      _id: 'q1',
      body: 'Which field prevents loops?',
      _items: [
        { text: 'TTL', _shouldBeSelected: true },
        { text: 'Source MAC' }
      ]
    }
  ]
};

const WRAPPED = { data: BANK };

/** Biarkan rantai `.then(...)` di patched fetch selesai. */
const flush = () => new Promise((r) => setTimeout(r, 0));

/** Bangun sandbox dengan window/fetch/XHR palsu, lalu jalankan page-hook. */
function boot() {
    const posted = [];
    const requests = [];

    const makeResponse = (body, contentType = 'application/json', ok = true) => ({
        ok,
        headers: {
            get(name) {
                if (name === 'content-type') return contentType;
                if (name === 'content-length') return String(JSON.stringify(body).length);
                return null;
            }
        },
        json: async () => body,
        clone() { return this; }
    });

    class FakeXHR {
        constructor() {
            this.listeners = {};
            this.responseType = '';
            this.response = null;
            this.responseText = '';
            this.__ct = 'application/json';
        }
        open(method, url) { this.__url = url; }
        send() { }
        addEventListener(type, fn) { this.listeners[type] = fn; }
        getResponseHeader(name) { return name === 'content-type' ? this.__ct : null; }
        fireLoad() { this.listeners.load?.call(this); }
    }

    const window = {
        postMessage(message) { posted.push(message); },
        close() { },
        fetch: async (input) => {
            const url = typeof input === 'string' ? input : input?.url;
            requests.push(url);
            const next = boot._next;
            if (!next) return makeResponse({ nope: true }, 'text/html');
            return makeResponse(next.body, next.contentType, next.ok !== false);
        }
    };

    const sandbox = {
        window,
        XMLHttpRequest: FakeXHR,
        performance: { getEntriesByType: () => [] },
        console: { log() { }, warn() { }, error() { } },
        setTimeout,
        JSON,
        Object
    };
    vm.createContext(sandbox);
    vm.runInContext(SRC, sandbox);

    return { window, posted, requests, FakeXHR, xhr: () => new sandbox.XMLHttpRequest() };
}

/** Respons berikutnya yang dikembalikan `window.fetch`. */
function nextFetch(body, contentType = 'application/json', ok = true) {
    boot._next = { body, contentType, ok };
}

test('menangkap data komponen dari endpoint bernama lain (page.json)', async () => {
    boot._next = null;
    const env = boot();
    nextFetch(WRAPPED);

    await env.window.fetch('/api/course/123/page.json');
    await flush();

    assert.equal(env.posted.length, 1, 'harus memposting satu payload');
    const msg = env.posted[0];
    assert.equal(msg.source, 'NAC_ANSWER_BANK');
    assert.ok(Array.isArray(msg.json), 'payload harus array komponen, bukan pembungkusnya');
    assert.equal(msg.json[0]._id, 'q1');
});

test('menangkap array telanjang dari components.json (perilaku lama tetap jalan)', async () => {
    boot._next = null;
    const env = boot();
    nextFetch(BANK.components);

    await env.window.fetch('/content/course/components.json?version=3');
    await flush();

    assert.equal(env.posted.length, 1);
    assert.equal(env.posted[0].json[0]._items[0]._shouldBeSelected, true);
});

test('mengabaikan respons non-JSON', async () => {
    boot._next = null;
    const env = boot();
    nextFetch('<html></html>', 'text/html');

    await env.window.fetch('/course/page');
    await flush();

    assert.equal(env.posted.length, 0);
});

test('mengabaikan JSON yang bukan bank komponen', async () => {
    boot._next = null;
    const env = boot();
    nextFetch({ items: [{ id: 1, name: 'bukan kuis' }] });

    await env.window.fetch('/api/nav.json');
    await flush();

    assert.equal(env.posted.length, 0);
});

test('mengabaikan komponen tanpa kunci jawaban', async () => {
    boot._next = null;
    const env = boot();
    nextFetch([{ _id: 'x', _items: [{ text: 'opsi' }] }]);

    await env.window.fetch('/api/quiz/page.json');
    await flush();

    assert.equal(env.posted.length, 0);
});

test('XHR (Angular HttpClient) juga tertangkap', () => {
    boot._next = null;
    const env = boot();

    const xhr = env.xhr();
    xhr.open('GET', '/api/assessment/quiz.json');
    xhr.__ct = 'application/json';
    xhr.responseType = 'json';
    xhr.response = {
        components: [
            {
                _id: 'q2',
                _items: [{ text: 'a', _options: [{ text: 'a', _isCorrect: true }, { text: 'b' }] }]
            }
        ]
    };
    xhr.send();
    xhr.fireLoad();

    assert.equal(env.posted.length, 1);
    assert.equal(env.posted[0].json[0]._id, 'q2');
});

test('membungkus window.close() agar halaman tidak menutup tab', () => {
    const env = boot();
    assert.notEqual(env.window.close.toString().includes('window.close() diblokir'), false);
    assert.doesNotThrow(() => env.window.close());
});
