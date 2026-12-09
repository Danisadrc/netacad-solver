/**
 * pacing.js — satu tempat untuk mengatur KECEPATAN automasi.
 *
 * NetAcad mencatat "viewed"/xAPI dari interaksi yang terjadi; klik dan navigasi
 * yang beruntun terlalu cepat membuat aktivitas tidak terbaca sistem, modul
 * tetap 0% walau semuanya sudah diklik, dan Submit kuis bisa ditolak.
 *
 * Semua jeda di modul lain dihitung lewat `pace(ms)` supaya cukup satu knob:
 *
 *   slow   → 2.4× lebih lambat (default)
 *   normal → 1.4×
 *   fast   → 0.8×
 *
 * Nilai disimpan di chrome.storage.local.paceSpeed dan bisa diubah dari popup.
 */

export const PACE_PRESETS = {
    slow: { label: 'Lambat', scale: 2.4 },
    normal: { label: 'Normal', scale: 1.4 },
    fast: { label: 'Cepat', scale: 0.8 }
};

const KEY = 'paceSpeed';
const DEFAULT_PRESET = 'slow';

let preset = DEFAULT_PRESET;
let scale = PACE_PRESETS[DEFAULT_PRESET].scale;

/** Skala jeda, mis. `pace(500)` → 1200 ms pada mode lambat. */
export const pace = (ms) => Math.max(0, Math.round(Number(ms || 0) * scale));

/** Jeda siap pakai (tidak perlu menyentuh `setTimeout` langsung). */
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, pace(ms)));

export const paceScale = () => scale;
export const pacePreset = () => preset;

export const setPacePreset = (name) => {
    if (!PACE_PRESETS[name]) return scale;
    preset = name;
    scale = PACE_PRESETS[name].scale;
    return scale;
};

/* Sinkron dengan pengaturan popup. */
try {
    if (globalThis.chrome?.storage?.local) {
        chrome.storage.local.get([KEY], (res) => {
            try {
                if (chrome.runtime?.lastError) return;
                setPacePreset(res?.[KEY] || DEFAULT_PRESET);
            } catch (e) { }
        });

        chrome.storage.onChanged?.addListener((changes, area) => {
            if (area !== 'local' || !changes?.[KEY]) return;
            setPacePreset(changes[KEY].newValue || DEFAULT_PRESET);
        });
    }
} catch (e) { }
