/**
 * Uji lapisan "kehadiran manusia" (content/humanize.js).
 *
 * Gejala yang dijaga: kuis selesai dan ter-submit, tetapi modul TIDAK
 * tercentang di Course Outline. Penyebabnya bukan jawaban salah, melainkan
 * aktivitas yang tidak tercatat: klik tanpa event pointer, halaman tidak
 * pernah "dibaca", dan status fokus/visibility dianggap tidak aktif.
 *
 * Jalankan: node --test tests/humanize.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

const humanize = read('content/humanize.js');

test('humanize mengekspor click, read, setActive, initHumanize', () => {
    for (const fn of ['export function click', 'export async function read', 'export function setActive', 'export function initHumanize']) {
        assert.ok(humanize.includes(fn), `humanize: ${fn} tidak ada`);
    }
    assert.ok(humanize.includes('window.NACHuman'), 'NACHuman tidak dipasang');
});

test('klik mengirim pointerover → down → up → click', () => {
    for (const ev of ['pointerover', 'pointerdown', 'pointerup', 'mouseover', 'mousedown', 'mouseup']) {
        assert.ok(humanize.includes(`PointerEvent('${ev}'`) || humanize.includes(`MouseEvent('${ev}'`),
            `event ${ev} tidak dikirim`);
    }
    assert.ok(humanize.includes('clientX') && humanize.includes('clientY'),
        'event tidak membawa koordinat');
    assert.ok(humanize.includes('stats.clicks++'), 'klik tidak dihitung');
});

test('read melakukan scroll bertahap, bukan lompat ke dasar', () => {
    const start = humanize.indexOf('export async function read');
    assert.ok(start > 0, 'read() tidak ada');
    const body = humanize.slice(start, start + 2200);
    assert.ok(body.includes('const step = rint'), 'langkah scroll tidak acak');
    assert.ok(body.includes('await wait('), 'tidak ada jeda antar langkah');
    assert.ok(body.includes('moveStep('), 'tidak ada gerak mouse saat membaca');
    /* Batas waktu TIDAK boleh di-pace: kalau di-pace, satu halaman bisa
       menghabiskan seluruh deadline walker. */
    assert.ok(body.includes('Math.max(3000, maxMs)'), 'deadline read tidak dijamin minimal');
});

test('presence dikirim ke MAIN world lewat postMessage NAC_HUMAN', () => {
    assert.ok(humanize.includes("source: 'NAC_HUMAN'"), 'postMessage NAC_HUMAN tidak ada');
    assert.ok(humanize.includes('postPresence('), 'postPresence tidak dipanggil');
    assert.ok(read('content/page-hook.js').includes("d.source !== 'NAC_HUMAN'"),
        'page-hook tidak membaca pesan NAC_HUMAN');
});

test('page-hook menambal hasFocus / hidden / visibilityState saat sesi aktif', () => {
    const hook = read('content/page-hook.js');
    assert.ok(hook.includes('humanSession'), 'penanda sesi tidak ada di page-hook');
    assert.ok(hook.includes("Document.prototype, 'hasFocus'"), 'hasFocus tidak ditambal');
    assert.ok(hook.includes("patchDocGetter('hidden', false)"), 'hidden tidak ditambal');
    assert.ok(hook.includes("patchDocGetter('visibilityState', 'visible')"), 'visibilityState tidak ditambal');
    assert.ok(hook.includes("d.source !== 'NAC_HUMAN'"), 'page-hook tidak mendengar NAC_HUMAN');
});

test('loader memuat humanize sebelum modul yang mengklik', () => {
    const loader = read('content/loader.js');
    const humanAt = loader.indexOf('content/humanize.js');
    const bankAt = loader.indexOf('content/answer-bank.js');
    const cyuAt = loader.indexOf('content/cyu-solver.js');
    assert.ok(humanAt > 0, 'loader tidak memuat humanize.js');
    assert.ok(humanAt < bankAt, 'humanize harus dimuat sebelum answer-bank');
    assert.ok(humanAt < cyuAt, 'humanize harus dimuat sebelum cyu-solver');
    assert.ok(loader.includes('initHumanize'), 'initHumanize tidak dipanggil');
    assert.ok(loader.includes('humanReady'), 'PING tidak melaporkan humanReady');
});

test('answer-bank dan solver memakai klik berjejak (nacClick / NACHuman)', () => {
    const bank = read('content/answer-bank.js');
    assert.ok(bank.includes('const nacClick'), 'nacClick tidak ada di answer-bank');
    assert.ok(!bank.includes('label?.click()'), 'masih ada label.click() tanpa jejak');
    assert.ok(bank.includes('nacClick(dialog.submit)'), 'Submit dialog tidak memakai nacClick');

    for (const file of ['content/cyu-solver.js', 'content/module-walker-page.js']) {
        const src = read(file);
        assert.ok(src.includes('window.NACHuman?.click'), `${file}: klik tidak didelegasikan ke NACHuman`);
    }

    const page = read('content/module-walker-page.js');
    assert.ok(page.includes('window.NACHuman?.read'), 'walker tidak membaca halaman secara manusiawi');
});

test('shell membangunkan pencatatan progres sebelum meninggalkan modul', () => {
    const shell = read('content/module-walker-shell.js');
    assert.ok(shell.includes('function nudgeProgress()'), 'nudgeProgress tidak ada');
    assert.ok(shell.includes('async function refreshModuleProgress('), 'refreshModuleProgress tidak ada');
    assert.ok(shell.includes('await refreshModuleProgress(moduleId, runToken)'),
        'refreshModuleProgress tidak dipanggil setelah bab selesai');
    assert.ok(shell.includes('NUDGE_PROGRESS'), 'pesan NUDGE_PROGRESS tidak dikirim');
    assert.ok(shell.includes('humanPresence: true'), 'walker tidak menyalakan presence saat mulai');
    assert.ok(shell.includes('humanPresence: false'), 'walker tidak mematikan presence saat berhenti');

    /* runtime.sendMessage hanya sampai ke background; tanpa relay ini sinyal
       bangun tidak pernah menyentuh frame kuis. */
    const bg = read('background/background.js');
    assert.ok(/relayAction === 'NUDGE_PROGRESS'/.test(bg),
        'background tidak meneruskan NUDGE_PROGRESS ke frame tab');
    assert.ok(bg.includes('chrome.tabs.sendMessage(sender.tab.id'), 'relay tidak memakai tabs.sendMessage');

    const poll = Number((shell.match(/CHAPTER_COMPLETE_POLL_MS = (\d+)/) || [])[1]);
    assert.ok(poll >= 12000, `poll bab terlalu pendek (${poll} ms) untuk pencatatan xAPI`);
});
