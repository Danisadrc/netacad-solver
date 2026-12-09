document.addEventListener('DOMContentLoaded', () => {
    // UI Elements
    const aiToggle = document.getElementById('toggle-ai');
    const autoSolveToggle = document.getElementById('toggle-auto-solve');
    const cyuToggle = document.getElementById('toggle-cyu');
    const bankToggle = document.getElementById('toggle-bank');
    const bankStatusEl = document.getElementById('bank-status');
    const paceSelect = document.getElementById('select-pace');
    const paceStatusEl = document.getElementById('pace-status');
    const btnSolveAll = document.getElementById('btn-solve-all');
    const btnSolveAllIcon = document.getElementById('btn-solve-all-icon');
    const btnSolveAllLabel = btnSolveAll?.querySelector('.btn-solve-all-label');
    const solveAllProgressEl = document.getElementById('solve-all-progress');
    const btnWalkModule = document.getElementById('btn-walk-module');
    const btnWalkModuleIcon = document.getElementById('btn-walk-module-icon');
    const btnWalkModuleLabel = btnWalkModule?.querySelector('.btn-walk-module-label');
    const walkerProgressEl = document.getElementById('walker-progress');
    const stealthBar = document.getElementById('stealth-shortcut-bar');
    const stealthStateEl = document.getElementById('stealth-state');
    const settingsModal = document.getElementById('settings-modal');

    /* Satu tombol: Mulai / Hentikan (aura). */
    const btnSession = document.getElementById('btn-session');
    const btnSessionIcon = document.getElementById('btn-session-icon');
    const btnSessionLabel = document.getElementById('btn-session-label');
    const btnSessionSub = document.getElementById('btn-session-sub');
    const sessionStatusEl = document.getElementById('session-status');
    const sessionMetaEl = document.getElementById('session-meta');

    // Quiz diagnostics
    const btnDiag = document.getElementById('btn-diag');
    const btnDiagLabel = btnDiag?.querySelector('.btn-diag-label');
    const diagProgressEl = document.getElementById('diag-progress');
    const diagOutEl = document.getElementById('diag-out');
    const btnDiagSave = document.getElementById('btn-diag-save');

    const ICON_SOLVE_ALL = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>';
    const ICON_WALK_PLAY = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
    const ICON_STOP_SOLVE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>';
    let isSolvingAllActive = false;
    let isWalkingModuleActive = false;
    let solveAllStartFallbackTimer = null;
    let walkerStartFallbackTimer = null;
    
    const btnOpenSettings = document.getElementById('btn-open-settings');
    const btnCloseSettings = document.getElementById('btn-close-settings');
    const btnCancelSettings = document.getElementById('btn-cancel-settings');
    const btnSaveSettings = document.getElementById('btn-save-settings');
    
    const revealBtn = document.getElementById('btn-reveal');
    const apiKeyInput = document.getElementById('input-api-key');
    const providerSelect = document.getElementById('select-provider');
    const modelSelect = document.getElementById('select-model');
    const responseLogicSelect = document.getElementById('select-response-logic');

    const modelsByProvider = {
        openai: [
            { id: 'gpt-4o', name: 'GPT-4o (Newest)' },
            { id: 'gpt-4o-mini', name: 'GPT-4o Mini' },
            { id: 'gpt-4-turbo', name: 'GPT-4 Turbo' }
        ],
        gemini: [
            { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash (Recommended)' },
            { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
            { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash' }
        ],
        deepseek: [
            { id: 'deepseek-chat', name: 'DeepSeek Chat (V3)' }
        ]
    };

    // ── Load saved states ──
    const updateStealthIndicator = (enabled) => {
        if (!stealthBar || !stealthStateEl) return;
        stealthBar.classList.toggle('active', !!enabled);
        stealthStateEl.textContent = enabled ? '• HIDDEN' : '';
    };

    /* Tombol sengaja TIDAK pernah di-`disabled`. Status `isSolvingAll` /
       `isWalkingModule` bisa tertinggal `true` di storage (mis. halaman
       di-refresh saat walker jalan), dan tombol yang disabled membuat klik
       berikutnya tidak menghasilkan apa pun — persis "gaada respon".
       Sekarang setiap klik selalu memberi respons. */
    const syncActionButtonsDisabled = () => {
        if (btnSolveAll) btnSolveAll.classList.toggle('blocked', isWalkingModuleActive);
        if (btnWalkModule) btnWalkModule.classList.toggle('blocked', isSolvingAllActive);
    };

    const showWalkerMessage = (text, isError = false) => {
        setSessionStatus(text, isError ? 'error' : '');
        if (!walkerProgressEl) return;
        walkerProgressEl.textContent = text;
        walkerProgressEl.classList.add('visible');
        walkerProgressEl.classList.toggle('error', !!isError);
    };

    /**
     * Kirim pesan ke tab aktif dengan callback + `runtime.lastError`.
     * Promise-nya SELALU resolve: { ok, response, error }. Kalau content script
     * belum ter-inject (halaman belum di-refresh setelah Reload ekstensi),
     * Chrome memberi "Receiving end does not exist" — itu yang dulu ditelan
     * `.catch(() => {})` sehingga tombol diam total.
     */
    const sendToActiveTab = (message, timeoutMs = 1500, options = {}) => new Promise((resolve) => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tabId = tabs?.[0]?.id;
            if (!tabId) {
                resolve({ ok: false, error: 'Tidak ada tab aktif.' });
                return;
            }

            let settled = false;
            const done = (value) => {
                if (settled) return;
                settled = true;
                resolve(value);
            };

            const timer = setTimeout(() => done({ ok: false, error: 'timeout' }), timeoutMs);

            try {
                const onResponse = (response) => {
                    clearTimeout(timer);
                    const err = chrome.runtime.lastError;
                    if (err) {
                        done({ ok: false, error: err.message || 'sendMessage gagal' });
                        return;
                    }
                    done({ ok: true, response });
                };
                if (options.frameId === undefined) {
                    chrome.tabs.sendMessage(tabId, message, onResponse);
                } else {
                    chrome.tabs.sendMessage(tabId, message, { frameId: options.frameId }, onResponse);
                }
            } catch (e) {
                clearTimeout(timer);
                done({ ok: false, error: e?.message || 'sendMessage gagal' });
            }
        });
    });

    const ICON_SESSION_PLAY = '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>';
    const ICON_SESSION_STOP = '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>';

    let sessionStarting = false;
    /* Klik kedua saat tombol masih "Menyiapkan…" dulu diabaikan total, jadi
       user yang menekan Hentikan tepat setelah Mulai tidak melihat efek apa
       pun. Sekarang klik itu membatalkan proses start. */
    let startCanceled = false;

    const cancelStartIfRequested = () => {
        if (!startCanceled) return false;
        sessionStarting = false;
        renderSession();
        return true;
    };
    let sessionStatusText = '';
    let sessionStatusTone = '';

    const setSessionStatus = (text, tone = '') => {
        sessionStatusText = text || '';
        sessionStatusTone = tone;
        if (!sessionStatusEl) return;
        sessionStatusEl.textContent = sessionStatusText ||
            'Siap. Buka halaman modul NetAcad lalu tekan tombol.';
        sessionStatusEl.classList.toggle('error', tone === 'error');
        sessionStatusEl.classList.toggle('running', tone === 'running');
    };

    /** Satu-satunya tempat yang memutuskan tampilan tombol. */
    const renderSession = () => {
        const running = isWalkingModuleActive || isSolvingAllActive;

        if (btnSession) {
            btnSession.classList.toggle('active', running);
            btnSession.setAttribute('aria-pressed', running ? 'true' : 'false');
            btnSession.classList.toggle('starting', sessionStarting && !running);
        }
        if (btnSessionIcon) btnSessionIcon.innerHTML = running ? ICON_SESSION_STOP : ICON_SESSION_PLAY;
        if (btnSessionLabel) btnSessionLabel.textContent = running ? 'Hentikan' : 'Mulai';
        if (btnSessionSub) {
            btnSessionSub.textContent = running
                ? 'Berjalan — tekan untuk stop'
                : 'Auto-complete modul & kuis';
        }
        if (sessionMetaEl) {
            const mode = isWalkingModuleActive ? 'Module Walker' : (isSolvingAllActive ? 'Solve All' : '');
            sessionMetaEl.textContent = mode ? `mode: ${mode}` : '';
        }

        if (sessionStatusText) {
            if (!sessionStatusEl) return;
            sessionStatusEl.textContent = sessionStatusText;
            sessionStatusEl.classList.toggle('error', sessionStatusTone === 'error');
            sessionStatusEl.classList.toggle('running', sessionStatusTone === 'running');
        } else {
            setSessionStatus(running ? 'Bekerja…' : '', running ? 'running' : '');
        }
    };

    const updateSolveAllUi = (isSolving, statusText = '') => {
        isSolvingAllActive = !!isSolving;
        if (solveAllStartFallbackTimer) {
            clearTimeout(solveAllStartFallbackTimer);
            solveAllStartFallbackTimer = null;
        }
        if (statusText) setSessionStatus(statusText, isSolvingAllActive ? 'running' : '');
        renderSession();

        if (!btnSolveAll) return;

        btnSolveAll.classList.remove('solving');

        if (isSolvingAllActive) {
            btnSolveAll.classList.add('is-stopping');
            if (btnSolveAllIcon) btnSolveAllIcon.innerHTML = ICON_STOP_SOLVE;
            if (btnSolveAllLabel) btnSolveAllLabel.textContent = 'Stop Solving';
            if (solveAllProgressEl) {
                solveAllProgressEl.textContent = statusText || 'Auto-solving... (Press Esc to stop)';
                solveAllProgressEl.classList.add('visible');
            }
        } else {
            btnSolveAll.classList.remove('is-stopping');
            if (btnSolveAllIcon) btnSolveAllIcon.innerHTML = ICON_SOLVE_ALL;
            if (btnSolveAllLabel) btnSolveAllLabel.textContent = 'Solve All';
            if (solveAllProgressEl) {
                solveAllProgressEl.textContent = '';
                solveAllProgressEl.classList.remove('visible');
            }
        }
        syncActionButtonsDisabled();
    };

    const updateWalkerUi = (isWalking, statusText = '') => {
        isWalkingModuleActive = !!isWalking;
        if (walkerStartFallbackTimer) {
            clearTimeout(walkerStartFallbackTimer);
            walkerStartFallbackTimer = null;
        }
        if (statusText) setSessionStatus(statusText, isWalkingModuleActive ? 'running' : '');
        renderSession();

        if (!btnWalkModule) return;

        btnWalkModule.classList.remove('walking-start');

        if (isWalkingModuleActive) {
            btnWalkModule.classList.add('is-stopping');
            if (btnWalkModuleIcon) btnWalkModuleIcon.innerHTML = ICON_STOP_SOLVE;
            if (btnWalkModuleLabel) btnWalkModuleLabel.textContent = 'Stop Module Walker';
            if (walkerProgressEl) {
                walkerProgressEl.textContent = statusText || 'Auto-completing module... (Esc to stop)';
                walkerProgressEl.classList.add('visible', 'running');
            }
        } else {
            btnWalkModule.classList.remove('is-stopping');
            if (btnWalkModuleIcon) btnWalkModuleIcon.innerHTML = ICON_WALK_PLAY;
            if (btnWalkModuleLabel) btnWalkModuleLabel.textContent = 'Auto-Complete Module';
            if (walkerProgressEl) {
                walkerProgressEl.classList.remove('running');
                if (statusText) {
                    walkerProgressEl.textContent = statusText;
                    walkerProgressEl.classList.add('visible');
                } else {
                    walkerProgressEl.textContent = '';
                    walkerProgressEl.classList.remove('visible');
                }
            }
        }
        syncActionButtonsDisabled();
    };

    /* Kecepatan automasi. Satu knob untuk SEMUA jeda (lihat content/pacing.js):
       makin lambat, makin besar peluang interaksi tercatat NetAcad. */
    const PACE_LABELS = {
        slow: 'Lambat — jeda 2.4× · aman untuk pencatatan sistem',
        normal: 'Normal — jeda 1.4×',
        fast: 'Cepat — jeda 0.8× · risiko aktivitas tidak tercatat'
    };
    const renderPace = (value) => {
        const key = PACE_LABELS[value] ? value : 'slow';
        if (paceSelect) paceSelect.value = key;
        if (paceStatusEl) paceStatusEl.textContent = PACE_LABELS[key];
        return key;
    };

    const renderBankStatus = (stats) => {
        if (!bankStatusEl) return;
        const s = stats || {};
        const bank = s.learned ?? 0;
        const comps = s.components ?? 0;
        if (!bank) {
            // Membedakan "belum ada data" dari "data ada tapi kunci jawaban
            // tidak terbaca" — ini yang menentukan langkah berikutnya.
            bankStatusEl.textContent = comps > 0
                ? `bank: 0 · ${comps} komponen tertangkap, kunci jawaban tidak terbaca`
                : 'bank: kosong — buka satu halaman kuis modul agar data tertangkap';
            return;
        }
        bankStatusEl.textContent =
            `bank: ${bank} jawaban · ${s.components ?? 0} komponen · ${s.solved ?? 0} klik`;
    };

    chrome.storage.local.get(
        ['autoSolveEnabled', 'aiModeEnabled', 'cyuAutoSolve', 'bankAutoSolve', 'answerBankStats', 'stealthMode', 'isSolvingAll', 'solveAllStatus', 'isWalkingModule', 'walkerStatus', 'apiKey', 'aiProvider', 'aiModel', 'responseLogic', 'paceSpeed'],
        (result) => {
            if (autoSolveToggle) autoSolveToggle.checked = result.autoSolveEnabled ?? false;
            if (aiToggle) aiToggle.checked = result.aiModeEnabled ?? false;
            if (cyuToggle) cyuToggle.checked = result.cyuAutoSolve ?? true;
            if (bankToggle) bankToggle.checked = result.bankAutoSolve ?? true;
            renderPace(result.paceSpeed);
            renderBankStatus(result.answerBankStats);
            updateStealthIndicator(!!result.stealthMode);
            updateSolveAllUi(!!result.isSolvingAll, result.solveAllStatus || '');
            updateWalkerUi(!!result.isWalkingModule, result.walkerStatus || '');
            
            // Settings Modal fields
            if (apiKeyInput) apiKeyInput.value = result.apiKey || '';
            if (providerSelect) {
                providerSelect.value = result.aiProvider || 'openai';
                updateModelList(providerSelect.value, result.aiModel);
            }
            if (responseLogicSelect) {
                responseLogicSelect.value = result.responseLogic || 'letter-only';
            }
        }
    );

    /* ── Deteksi content script + bersihkan status yang nyangkut ────────────
     * Setelah "Reload" di chrome://extensions, content script pada tab yang
     * sudah terbuka menjadi yatim: setiap pesan gagal tanpa suara. Sekarang
     * popup memberi tahu dan membersihkan status walker yang menempel. */
    const probeContentScript = async () => {
        const res = await sendToActiveTab({ type: 'PING_NETACAD' }, 1200);
        if (!res.ok) {
            showWalkerMessage('Extension belum aktif di halaman ini — refresh halaman NetAcad (F5).', true);
            if (isWalkingModuleActive) {
                chrome.storage.local.set({ isWalkingModule: false, walkerStatus: '' });
                updateWalkerUi(false, '');
            }
            return null;
        }

        // Status walker yang tertinggal (halaman sudah di-refresh saat walker
        // jalan) membuat tombol terus berbunyi "Stop Module Walker". Sinkronkan.
        const state = await sendToActiveTab({ type: 'GET_WALKER_STATE' }, 1200);
        if (state.ok && state.response && state.response.walking === false && isWalkingModuleActive) {
            chrome.storage.local.set({ isWalkingModule: false, walkerStatus: state.response.status || '' });
            updateWalkerUi(false, state.response.status || '');
        }
        return res.response || null;
    };
    probeContentScript();

    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') return;
        if (Object.prototype.hasOwnProperty.call(changes, 'answerBankStats')) {
            renderBankStatus(changes.answerBankStats.newValue);
        }
        if (Object.prototype.hasOwnProperty.call(changes, 'stealthMode')) {
            updateStealthIndicator(!!changes.stealthMode.newValue);
        }
        if (
            Object.prototype.hasOwnProperty.call(changes, 'isSolvingAll') ||
            Object.prototype.hasOwnProperty.call(changes, 'solveAllStatus')
        ) {
            chrome.storage.local.get(['isSolvingAll', 'solveAllStatus'], (res) => {
                updateSolveAllUi(!!res?.isSolvingAll, res?.solveAllStatus || '');
            });
        }
        if (
            Object.prototype.hasOwnProperty.call(changes, 'isWalkingModule') ||
            Object.prototype.hasOwnProperty.call(changes, 'walkerStatus')
        ) {
            chrome.storage.local.get(['isWalkingModule', 'walkerStatus'], (res) => {
                updateWalkerUi(!!res?.isWalkingModule, res?.walkerStatus || '');
            });
        }
    });

    // ── Modal Logic ──
    const openModal = () => {
        settingsModal.classList.add('open');
        // Reload settings to ensure sync
        chrome.storage.local.get(['apiKey', 'aiProvider', 'aiModel', 'responseLogic'], (result) => {
            apiKeyInput.value = result.apiKey || '';
            providerSelect.value = result.aiProvider || 'openai';
            updateModelList(providerSelect.value, result.aiModel);
            if (responseLogicSelect) {
                responseLogicSelect.value = result.responseLogic || 'letter-only';
            }
        });
    };

    const closeModal = () => {
        settingsModal.classList.remove('open');
    };

    btnOpenSettings?.addEventListener('click', openModal);
    btnCloseSettings?.addEventListener('click', closeModal);
    btnCancelSettings?.addEventListener('click', closeModal);

    // Close on overlay click (outside the card)
    settingsModal?.addEventListener('click', (e) => {
        if (e.target === settingsModal) closeModal();
    });

    // ── Provider/Model Logic ──
    function updateModelList(provider, selectedModel) {
        if (!modelSelect || !modelsByProvider[provider]) return;
        
        modelSelect.innerHTML = '';
        modelsByProvider[provider].forEach(model => {
            const option = document.createElement('option');
            option.value = model.id;
            option.textContent = model.name;
            if (model.id === selectedModel) option.selected = true;
            modelSelect.appendChild(option);
        });
    }

    providerSelect?.addEventListener('change', () => {
        updateModelList(providerSelect.value);
    });

    // ── Save Logic ──
    btnSaveSettings?.addEventListener('click', () => {
        const settings = {
            apiKey: apiKeyInput.value,
            aiProvider: providerSelect.value,
            aiModel: modelSelect.value,
            responseLogic: responseLogicSelect ? responseLogicSelect.value : 'letter-only'
        };

        chrome.storage.local.set(settings, () => {
            // Optional: Provide feedback (e.g., change btn text briefly)
            btnSaveSettings.textContent = 'Saved! ✓';
            btnSaveSettings.style.background = '#10b981';
            
            setTimeout(() => {
                btnSaveSettings.textContent = 'Save Settings';
                btnSaveSettings.style.background = '';
                closeModal();
            }, 800);
        });
    });

    // ── Main Dashboard Toggles ──
    aiToggle?.addEventListener('change', () => {
        const enabled = aiToggle.checked;
        chrome.storage.local.set({ aiModeEnabled: enabled });
        broadcast('TOGGLE_AI_MODE', enabled);
    });

    autoSolveToggle?.addEventListener('change', () => {
        const enabled = autoSolveToggle.checked;
        chrome.storage.local.set({ autoSolveEnabled: enabled });
        broadcast('TOGGLE_IN_PAGE_BUTTONS', enabled);
    });

    cyuToggle?.addEventListener('change', () => {
        chrome.storage.local.set({ cyuAutoSolve: cyuToggle.checked });
    });

    bankToggle?.addEventListener('change', () => {
        chrome.storage.local.set({ bankAutoSolve: bankToggle.checked });
    });

    /* Pacing berlaku langsung: `content/pacing.js` mendengarkan
       chrome.storage.onChanged, jadi tidak perlu broadcast ke tab. Tab yang
       sudah terbuka langsung memakai skala baru pada jeda berikutnya. */
    paceSelect?.addEventListener('change', () => {
        const value = renderPace(paceSelect.value);
        chrome.storage.local.set({ paceSpeed: value });
    });

    /* ── SATU tombol: Mulai / Hentikan ────────────────────────────────────
       Dulu ada dua tombol (Solve All & Module Walker) yang saling mengunci dan
       membingungkan. Sekarang satu tombol memilih mode secara otomatis:

         - halaman punya Course Outline  → Module Walker (modul + kuis)
         - halaman kuis tunggal          → Solve All

       Mulai juga menyalakan `humanPresence` supaya player Adapt/xAPI menganggap
       halaman benar-benar aktif (itu yang membuat progres tercentang). */

    const stopSession = async (statusText = 'Dihentikan.') => {
        startCanceled = true;
        chrome.storage.local.set({
            isWalkingModule: false,
            walkerStatus: '',
            isSolvingAll: false,
            solveAllStatus: '',
            humanPresence: false
        });
        /* Watchdog CYU menyalakan dirinya sendiri dari storage ini. Kalau kunci
           dibiarkan, frame yang tidak sempat menerima pesan STOP akan
           melanjutkan kuis setiap 3 detik — persis gejala "stop tidak works". */
        try { chrome.storage.local.remove('cyuArmedUntil')?.catch?.(() => { }); } catch (e) { }
        isWalkingModuleActive = false;
        isSolvingAllActive = false;
        sessionStarting = false;
        renderSession();
        setSessionStatus(statusText, '');

        await Promise.all([
            sendToActiveTab({ type: 'STOP_MODULE_WALKER', action: 'STOP_MODULE_WALKER' }, 1500),
            sendToActiveTab({ type: 'STOP_SOLVE_ALL', action: 'STOP_SOLVE_ALL' }, 1500)
        ]);
    };

    const startSession = async () => {
        if (sessionStarting) return;
        sessionStarting = true;
        startCanceled = false;
        renderSession();
        setSessionStatus('Menghubungi halaman NetAcad…', 'running');

        /* Presence dinyalakan SEBELUM klik pertama terjadi. */
        chrome.storage.local.set({ humanPresence: true, walkerStatus: '', solveAllStatus: '' });

        const pingOnce = () => sendToActiveTab({ type: 'PING_NETACAD' }, 1600, { frameId: 0 });

        let ping = await pingOnce();
        if (cancelStartIfRequested()) return;
        if (!ping.ok && /receiving end|establish connection|message port|Could not establish/i.test(ping.error || '')) {
            setSessionStatus('Menunggu content script siap… mencoba sekali lagi.', 'running');
            await new Promise((r) => setTimeout(r, 700));
            if (cancelStartIfRequested()) return;
            ping = await pingOnce();
            if (cancelStartIfRequested()) return;
        }

        if (!ping.ok) {
            sessionStarting = false;
            renderSession();
            chrome.storage.local.set({ humanPresence: false });
            setSessionStatus(
                'Halaman NetAcad belum siap menerima perintah. Refresh halaman (F5) lalu tekan Mulai lagi. ' +
                'Kalau tetap gagal: Reload ekstensi di chrome://extensions.',
                'error'
            );
            return;
        }

        const info = ping.response || {};
        /* Default ke walker kalau content script versi lama tidak melaporkan
           `hasOutline` — walker-lah fitur utamanya. */
        const useWalker = info.hasOutline !== false;

        const message = useWalker
            ? { type: 'START_MODULE_WALKER', action: 'START_MODULE_WALKER' }
            : { type: 'SOLVE_ALL_QUESTIONS', action: 'SOLVE_ALL_QUESTIONS' };

        setSessionStatus(
            useWalker
                ? 'Menyalakan Module Walker — mulai dari modul yang terbuka…'
                : 'Menjalankan Solve All untuk halaman kuis ini…',
            'running'
        );

        /* Walker hanya hidup di frame atas; Solve All disiarkan ke semua frame
           karena halaman kuis bisa berada di dalam iframe. */
        let res = await sendToActiveTab(message, 2000, useWalker ? { frameId: 0 } : {});
        if (cancelStartIfRequested()) return;
        if (!res.ok && /receiving end|establish connection|message port|Could not establish/i.test(res.error || '')) {
            await new Promise((r) => setTimeout(r, 800));
            if (cancelStartIfRequested()) return;
            res = await sendToActiveTab(message, 2000, useWalker ? { frameId: 0 } : {});
            if (cancelStartIfRequested()) return;
        }

        sessionStarting = false;

        if (!res.ok) {
            renderSession();
            chrome.storage.local.set({ humanPresence: false });
            setSessionStatus(
                'Perintah gagal dikirim ke halaman. Refresh halaman (F5) lalu coba lagi.',
                'error'
            );
            return;
        }

        renderSession();

        /* Kalau 3 detik tidak ada status dari halaman, jangan biarkan tombol
           menggantung tanpa penjelasan. */
        setTimeout(() => {
            if (startCanceled) return;
            if (isWalkingModuleActive || isSolvingAllActive) return;
            chrome.storage.local.get(['walkerStatus', 'solveAllStatus'], (r) => {
                const status = r?.walkerStatus || r?.solveAllStatus || '';
                if (status) {
                    setSessionStatus(status, 'running');
                    return;
                }
                sessionStarting = false;
                renderSession();
                setSessionStatus(
                    useWalker
                        ? 'Perintah terkirim tapi walker belum mulai. Pastikan halaman Course terbuka dan Course Outline terlihat.'
                        : 'Perintah terkirim tapi tidak ada kuis yang bisa diproses di halaman ini.',
                    'error'
                );
            });
        }, 3000);
    };

    btnSession?.addEventListener('click', () => {
        if (isWalkingModuleActive || isSolvingAllActive) {
            stopSession('Berhenti. Siap dimulai lagi.');
            return;
        }
        /* Klik saat "Menyiapkan…" = batalkan start, bukan diabaikan. */
        if (sessionStarting) {
            stopSession('Dibatalkan sebelum mulai.');
            return;
        }
        startSession();
    });

    /* ── Diagnostik kuis ──────────────────────────────────────────────────
       Satu klik menghasilkan SATU artefak yang cukup untuk memperbaiki kuis
       yang macet: HTML soal yang belum terjawab + apa yang bank anggap benar
       + opsi yang ada di DOM + URL penangkapan data. */
    const setDiag = (message, tone = '') => {
        if (!diagProgressEl) return;
        diagProgressEl.textContent = message;
        diagProgressEl.classList.add('visible');
        btnDiag?.classList.remove('ok', 'warn');
        if (tone) btnDiag?.classList.add(tone);
    };

    btnDiag?.addEventListener('click', async () => {
        btnDiag.disabled = true;
        if (btnDiagLabel) btnDiagLabel.textContent = 'Mengumpulkan…';
        setDiag('Mengambil snapshot dari halaman kuis…');

        await sendToActiveTab(
            { type: 'COLLECT_QUIZ_DIAGNOSTICS', action: 'COLLECT_QUIZ_DIAGNOSTICS' },
            2500
        );
        // Storage ditulis oleh frame kuis; beri waktu satu tick penuh.
        await new Promise((r) => setTimeout(r, 700));

        chrome.storage.local.get(null, async (all) => {
            btnDiag.disabled = false;
            if (btnDiagLabel) btnDiagLabel.textContent = 'Salin diagnostik kuis';

            /* Kuis NetAcad sering hidup di iframe. Setiap frame menyimpan
               snapshot-nya sendiri (kunci `quizDiagFrame::…`), jadi gabungkan
               semuanya — bukan hanya frame yang kebetulan menulis terakhir. */
            const frames = Object.entries(all || {})
                .filter(([key]) => key.startsWith('quizDiagFrame::'))
                .map(([, value]) => value)
                .filter((value) => value && typeof value === 'object')
                /* Buang sisa frame dari navigasi lama: yang dilaporkan harus
                   kondisi SEKARANG, bukan snapshot sejam lalu. */
                .filter((value) => {
                    const at = Date.parse(value.at || '');
                    return !Number.isFinite(at) || Date.now() - at < 3 * 60 * 1000;
                })
                .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
                .slice(0, 8);

            const legacy = all?.quizDiagnostics || null;
            const withQuiz = frames.filter(
                (frame) => (frame.quizHostsFound || 0) > 0 || frame.submitDialog
            );
            const snap = withQuiz[0] || legacy || frames[0] || null;

            const hasHosts = Array.isArray(snap?.hosts) && snap.hosts.length > 0;
            /* Dialog konfirmasi submit juga artefak sah: di NetAcad daftar soal
               bisa sudah hilang tepat saat kuis macet di "Submit My Assessment". */
            if (!snap || (!hasHosts && !snap.submitDialog)) {
                setDiag(
                    'Belum ada soal kuis yang terlihat. Buka halaman kuisnya (soal tampil di layar), lalu klik lagi.',
                    'warn'
                );
                return;
            }

            const merged = {
                at: new Date().toISOString(),
                version: snap.version,
                reason: 'manual',
                frameCount: frames.length || snap.frameCount || 1,
                framesWithQuiz: Math.max(withQuiz.length, 1),
                frames: frames.length ? frames : [snap]
            };
            const json = JSON.stringify(merged, null, 2);
            if (diagOutEl) {
                diagOutEl.value = json;
                diagOutEl.classList.add('visible');
                diagOutEl.focus();
                diagOutEl.select();
            }
            if (btnDiagSave) {
                try {
                    btnDiagSave.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
                    btnDiagSave.hidden = false;
                } catch (e) { }
            }

            const bank = snap.bank?.learned ?? 0;
            const dlg = snap.submitDialog
                ? ` · dialog submit ${snap.submitDialog.checked ? 'sudah dicentang' : 'BELUM dicentang'}`
                : '';
            const summary =
                `${snap.quizHostsFound} soal terlihat · ${snap.unansweredHosts} belum terjawab · bank ${bank}` +
                ` · ${snap.isTopFrame ? 'frame atas' : 'iframe kuis'}${dlg}` +
                (snap.hostSource === 'generic-fallback' ? ' · markup kuis TIDAK dikenali solver' : '') +
                (frames.length > 1 ? ` · ${frames.length} frame terbaca` : '');

            let copied = false;
            try {
                await navigator.clipboard.writeText(json);
                copied = true;
            } catch (e) { }

            setDiag(
                copied ? `${summary} — JSON disalin ke clipboard.` : `${summary} — salin manual dari kotak di bawah.`,
                copied ? 'ok' : 'warn'
            );
        });
    });

    function broadcast(action, enabled) {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs[0]?.id) {
                chrome.tabs.sendMessage(tabs[0].id, { action, enabled }).catch(() => { });
            }
        });
    }

    // ── Reveal / hide API key ──
    revealBtn?.addEventListener('click', () => {
        const isHidden = apiKeyInput.type === 'password';
        apiKeyInput.type = isHidden ? 'text' : 'password';
    });
});
