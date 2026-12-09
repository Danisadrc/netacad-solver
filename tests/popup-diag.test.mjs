/**
 * Uji wiring diagnosa: tombol popup → pesan → content/diag.js.
 *
 * Ini menjaga rantai yang paling gampang lepas saat menambah fitur:
 * id di popup.html, handler di popup.js, entri manifest, dan pemuatan di
 * loader.js. Kalau salah satu hilang, tombol diagnostik diam saja — dan
 * diagnosa adalah satu-satunya jalan memperbaiki kuis tanpa menebak.
 *
 * Jalankan: node --test tests/popup-diag.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

test('popup.html punya tombol + kotak hasil diagnosa', () => {
    const html = read('popup/popup.html');
    for (const id of ['btn-diag', 'diag-progress', 'diag-out', 'btn-diag-save']) {
        assert.ok(html.includes(`id="${id}"`), `popup.html: #${id} tidak ada`);
    }
    assert.match(html, /btn-diag-label/, 'label tombol tidak ada');
    assert.match(html, /class="diag-out"[^>]*readonly/, 'kotak hasil harus readonly');
});

test('popup.js mengambil elemen dan mengirim COLLECT_QUIZ_DIAGNOSTICS', () => {
    const js = read('popup/popup.js');
    for (const id of ['btn-diag', 'diag-progress', 'diag-out', 'btn-diag-save']) {
        assert.ok(js.includes(`getElementById('${id}')`), `popup.js: getElementById('${id}') tidak ada`);
    }
    assert.ok(js.includes('COLLECT_QUIZ_DIAGNOSTICS'), 'pesan COLLECT_QUIZ_DIAGNOSTICS tidak dikirim');
    assert.ok(js.includes('navigator.clipboard.writeText'), 'hasil tidak disalin ke clipboard');
});

test('popup menggabungkan snapshot SEMUA frame, bukan hanya frame terakhir', () => {
    const js = read('popup/popup.js');
    /* Kuis NetAcad sering di iframe; `quizDiagnostics` tunggal hanya memuat
       frame yang menang menulis terakhir (biasanya frame atas yang kosong). */
    assert.ok(js.includes('chrome.storage.local.get(null'), 'popup tidak membaca seluruh storage');
    assert.ok(js.includes('quizDiagFrame::'), 'popup tidak mengenali kunci snapshot per frame');
    assert.ok(js.includes('framesWithQuiz'), 'popup tidak melaporkan berapa frame berisi kuis');
    assert.ok(js.includes('frames:'), 'hasil gabungan tidak memuat daftar frame');

    const diag = read('content/diag.js');
    assert.ok(diag.includes("const FRAME_KEY_PREFIX = 'quizDiagFrame::'"), 'diag.js tidak menulis snapshot per frame');
    assert.ok(diag.includes('function writeFrameSnapshot'), 'writeFrameSnapshot tidak ada');
    assert.ok(diag.includes('writeFrameSnapshot(snap)'), 'snapshot per frame tidak pernah ditulis');
});

test('manifest mendaftarkan content/diag.js sebagai web accessible resource', () => {
    const manifest = JSON.parse(read('manifest.json'));
    const res = manifest.web_accessible_resources.flatMap((entry) => entry.resources);
    assert.ok(res.includes('content/diag.js'), 'content/diag.js tidak ada di web_accessible_resources');
    assert.ok(res.includes('content/answer-bank.js'), 'content/answer-bank.js hilang');
});

test('loader memuat diag.js dan memasang helper console', () => {
    const loader = read('content/loader.js');
    assert.ok(loader.includes("content/diag.js"), 'loader tidak memuat diag.js');
    assert.ok(loader.includes('initQuizDiagnostics'), 'initQuizDiagnostics tidak dipanggil');
    assert.ok(loader.includes('installConsoleHelper'), 'installConsoleHelper tidak dipanggil');

    // Harus dimuat sebelum solver, supaya snapshot tetap ada walau solver gagal.
    const diagAt = loader.indexOf('content/diag.js');
    const contentAt = loader.indexOf("content/content.js");
    assert.ok(diagAt > 0 && contentAt > 0 && diagAt < contentAt, 'diag.js harus dimuat sebelum solver');
});

test('answer-bank mengekspos predict() untuk prediksi jawaban', () => {
    const src = read('content/answer-bank.js');
    assert.match(src, /export function predict\(\)/, 'predict() tidak diekspor');
    assert.ok(src.includes('textsMatch'), 'prediction tidak melaporkan kecocokan teks');
    assert.ok(src.includes('hostFound'), 'prediction tidak melaporkan hostFound');
});

test('diag.js punya pesan, storage key, dan stall watcher', () => {
    const src = read('content/diag.js');
    assert.ok(src.includes('COLLECT_QUIZ_DIAGNOSTICS'), 'pesan COLLECT_QUIZ_DIAGNOSTICS tidak ditangani');
    assert.ok(src.includes('quizDiagnostics'), 'kunci storage quizDiagnostics tidak ada');
    assert.ok(src.includes('installConsoleHelper'), 'helper NACDiag tidak ada');
    assert.ok(src.includes('captureQuizSnapshot'), 'captureQuizSnapshot tidak ada');
});
