/**
 * Uji lapisan pacing + wiring-nya ke popup.
 *
 * Dua hal yang dijaga:
 *   1. `content/pacing.js` benar-benar mengalikan jeda sesuai preset dan kembali
 *      ke default `slow` kalau nilai storage tidak dikenal.
 *   2. Popup menyediakan `#select-pace`, menulis `chrome.storage.local.paceSpeed`,
 *      dan membacanya lagi saat dibuka — tanpa jalur ini knob-nya tidak nyambung
 *      ke automation.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

const pacing = await import(new URL('../content/pacing.js', import.meta.url).href);

test('preset default adalah slow (2.4×)', () => {
    // Tanpa chrome.storage (Node), modul harus tetap memakai default yang aman.
    assert.equal(pacing.pacePreset(), 'slow');
    assert.equal(pacing.paceScale(), 2.4);
    assert.equal(pacing.pace(500), 1200);
    assert.equal(pacing.pace(240), 576);
    assert.equal(pacing.pace(0), 0);
});

test('setPacePreset mengubah skala dan mengabaikan nama tak dikenal', () => {
    pacing.setPacePreset('fast');
    assert.equal(pacing.pace(500), 400);

    pacing.setPacePreset('normal');
    assert.equal(pacing.pace(500), 700);

    assert.equal(pacing.setPacePreset('turbo'), 1.4, 'preset tak dikenal tidak mengubah skala');
    assert.equal(pacing.pacePreset(), 'normal');

    pacing.setPacePreset('slow');
    assert.equal(pacing.paceScale(), 2.4);
});

test('pause() menunggu sesuai skala', async () => {
    pacing.setPacePreset('fast');       // 0.8× → 50 ms jadi 40 ms
    const t0 = Date.now();
    await pacing.pause(50);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed >= 30 && elapsed < 400, `jeda harus ±40ms, dapat ${elapsed}ms`);
    pacing.setPacePreset('slow');
});

const popupHtml = readFileSync(join(ROOT, 'popup', 'popup.html'), 'utf8');
const popupJs = readFileSync(join(ROOT, 'popup', 'popup.js'), 'utf8');
const popupCss = readFileSync(join(ROOT, 'popup', 'popup.css'), 'utf8');

test('popup punya selector kecepatan dengan tiga preset', () => {
    assert.match(popupHtml, /id="select-pace"/);
    assert.match(popupHtml, /id="pace-status"/);
    for (const value of ['slow', 'normal', 'fast']) {
        assert.match(popupHtml, new RegExp(`<option value="${value}">`), `opsi ${value} hilang`);
    }
    assert.match(popupCss, /\.pace-select\s*\{/, 'style .pace-select hilang');
});

test('popup menyimpan dan memuat paceSpeed', () => {
    assert.match(popupJs, /chrome\.storage\.local\.set\(\{ paceSpeed: value \}\)/);
    assert.match(popupJs, /'paceSpeed'\]/, 'paceSpeed harus ikut dibaca saat popup dibuka');
    assert.match(popupJs, /renderPace\(result\.paceSpeed\)/);
    assert.match(popupJs, /const renderPace = /);
});

test('pacing.js terdaftar sebagai web accessible resource', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
    const res = manifest.web_accessible_resources.flatMap((w) => w.resources);
    assert.ok(res.includes('content/pacing.js'), 'content/pacing.js wajib ada di WAR');

    const scripts = manifest.content_scripts.flatMap((c) => [...(c.js || []), ...(c.css || [])]);
    assert.ok(scripts.some((s) => /loader\.js$/.test(s)), 'loader.js harus tetap jadi entry point');
});
