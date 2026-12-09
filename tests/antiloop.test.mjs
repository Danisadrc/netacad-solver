/**
 * Uji anti-loop + tombol Hentikan.
 *
 * Gejala yang dijaga (laporan user v1.5.0):
 *   • "masih ada looping di pengerjaan kuis" — player NetAcad me-render ulang
 *     host soal tiap klik, sehingga penanda per-elemen hilang dan opsi yang
 *     sama diklik lagi, selamanya.
 *   • "tombol stop nya juga tidak works" — watchdog CYU mem-arm dirinya dari
 *     storage dan di-arm ULANG oleh `finally` walker setelah abort, jadi kuis
 *     tetap dijawab tiap 3 detik walau sesi sudah dihentikan.
 *
 * Uji ini memeriksa wiring (bukan perilaku DOM — itu di tests/fixture.html,
 * tests/submit-confirm.html, dan tests/humanize.html).
 *
 * Jalankan: node --test tests/antiloop.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

const bank = read('content/answer-bank.js');
const cyu = read('content/cyu-solver.js');
const walkerPage = read('content/module-walker-page.js');
const popup = read('popup/popup.js');

test('bank hanya menjawab selama sesi aktif (Stop benar-benar menghentikan klik)', () => {
    assert.match(bank, /if \(enabled && sessionActive\) autoCycle\(\);/, 'interval tidak digerbangi sesi');
    assert.ok(!/setInterval\(\(\) => \{\s*pollNativeComponents\(\);\s*if \(enabled\) autoCycle\(\);/.test(bank),
        'interval lama (tanpa gerbang sesi) masih ada');
    assert.ok(bank.includes("const SESSION_KEYS = ['isWalkingModule', 'isSolvingAll']"), 'kunci sesi tidak dibaca');
    assert.ok(bank.includes('function setSessionState'), 'setSessionState tidak ada');
});

test('STOP langsung mematikan sesi, START membuang sisa latch', () => {
    assert.ok(bank.includes('stopLatchUntil = Date.now() + STOP_LATCH_MS'),
        'STOP tidak memasang latch');
    assert.ok(bank.includes('stopLatchUntil = 0;'), 'START tidak membersihkan latch');
    assert.ok(/setSessionState\(sessionWalking \|\| sessionSolving, \{ fromStorage: true \}\)/.test(bank),
        'perubahan storage tidak dibaca sebagai transisi sesi');
    assert.ok(bank.includes('const latched = fromStorage && Date.now() < stopLatchUntil;'),
        'latch tidak dipakai di setSessionState');
});

test('setiap pertanyaan punya anggaran percobaan yang tahan re-render', () => {
    assert.match(bank, /MAX_ATTEMPTS_PER_QUESTION = \d+/, 'batas percobaan per soal tidak ada');
    assert.match(bank, /ATTEMPT_WINDOW_MS = \d+/, 'jendela waktu percobaan tidak ada');
    for (const fn of ['questionAttemptKey', 'canAttemptQuestion', 'noteQuestionAttempt']) {
        assert.ok(bank.includes(`function ${fn}(`), `${fn} tidak ada`);
    }
    /* solveByText juga menulis marker yang bisa terhapus saat re-render. */
    const byText = bank.slice(bank.indexOf('function solveByText'), bank.indexOf('SIKLUS OTOMATIS'));
    assert.ok(byText.includes('canAttemptQuestion(attemptKey)'), 'solveByText tidak dibatasi');
    assert.ok(byText.includes('noteQuestionAttempt(attemptKey)'), 'solveByText tidak mencatat percobaan');
});

test('komponen tanpa bukti jawaban tidak ditebak (sumber klik acak)', () => {
    assert.ok(bank.includes('function isAnswerableComponent'), 'penjaga komponen tidak ada');
    assert.ok(bank.includes('if (!isAnswerableComponent(comp)) continue;'), 'penjaga tidak dipakai');
    const yesNo = bank.slice(bank.indexOf('function solveYesNo'), bank.indexOf('function solveYesNo') + 2600);
    assert.ok(yesNo.includes('hasFlag'), 'solveYesNo menebak tanpa flag jawaban');
    assert.ok(yesNo.includes('return 0'), 'solveYesNo tidak berhenti saat data tidak cukup');
});

test('dialog hantu (checkbox yatim) tidak boleh dianggap dialog submit', () => {
    assert.ok(bank.includes('function hasSubmitDialogAncestor'), 'pemeriksaan leluhur dialog tidak ada');
    assert.ok(bank.includes('if (!hasSubmitDialogAncestor(box)) continue;'), 'checkbox luar dialog masih diterima');
    assert.ok(bank.includes('if (!container) return null;'), 'dialog tanpa wadah masih dikembalikan');
});

test('CYU watchdog dimatikan saat Stop dan tidak bisa di-arm ulang', () => {
    assert.ok(cyu.includes('function installCyuStopGuard'), 'stop guard CYU tidak ada');
    assert.ok(cyu.includes("action === 'STOP_MODULE_WALKER' || action === 'STOP_SOLVE_ALL'"),
        'STOP tidak men-disarm watchdog');
    assert.ok(cyu.includes('export function disarmCyuAutoSolve({ suppressMs = STOP_SUPPRESSION_MS } = {})'),
        'disarm tidak memasang penekan sementara');
    assert.ok(/armCyuAutoSolve[\s\S]{0,200}watchdogSuppressedUntil/.test(cyu),
        'armCyuAutoSolve mengabaikan penekan Stop');
    assert.ok(/startCyuWatchdog[\s\S]{0,220}watchdogSuppressedUntil/.test(cyu),
        'startCyuWatchdog mengabaikan penekan Stop');

    /* `finally` walker dulu SELALU memanggil armCyuWatchdog() — termasuk saat
       user menekan Hentikan. Itu akar "stop tidak works". */
    const finallyBlock = walkerPage.slice(walkerPage.indexOf('} finally {'), walkerPage.indexOf('export function initModuleWalkerPage'));
    assert.ok(finallyBlock.includes('const wasAborted'), 'walker tidak menghitung status abort');
    assert.ok(finallyBlock.includes('if (!wasAborted)'), 'walker tetap arm watchdog setelah abort');
});

test('popup menghapus flag CYU dari storage saat Hentikan', () => {
    const stop = popup.slice(popup.indexOf('const stopSession'), popup.indexOf('const startSession'));
    assert.ok(stop.includes("chrome.storage.local.remove('cyuArmedUntil')"),
        'Hentikan tidak menghapus cyuArmedUntil');
    assert.ok(stop.includes('humanPresence: false'), 'Hentikan tidak mematikan presence');
    assert.ok(stop.includes('STOP_MODULE_WALKER') && stop.includes('STOP_SOLVE_ALL'),
        'Hentikan tidak mengirim kedua sinyal stop');
});

test('klik Hentikan saat "Menyiapkan…" membatalkan start (bukan diabaikan)', () => {
    assert.ok(popup.includes('const cancelStartIfRequested'), 'tidak ada jalur pembatalan start');
    assert.match(popup, /if \(sessionStarting\) \{\s*stopSession\(/, 'klik saat starting tidak memanggil stop');
    const start = popup.slice(popup.indexOf('const startSession'), popup.indexOf("btnSession?.addEventListener"));
    const awaits = (start.match(/await /g) || []).length;
    const guards = (start.match(/cancelStartIfRequested\(\)/g) || []).length;
    assert.ok(guards >= 3, `start hanya dijaga ${guards}× dari ${awaits} await`);
    assert.ok(popup.includes('startCanceled = true;'), 'stop tidak menandai pembatalan');
});
