// ==UserScript==
// @name         YouTube Kids Lock — блокировка экрана для мультиков
// @namespace    https://github.com/cheskRepo/youtube-kids-lock
// @version      1.0.0
// @description  Блокирует все касания экрана во время просмотра YouTube на телефоне: ребёнок не может поставить паузу, перемотать, закрыть видео или уйти на другое. Разблокировка — удержание пальца 4 секунды в левом верхнем углу. Работает в Firefox for Android вместе с uBlock Origin.
// @author       cheskRepo
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @match        https://youtube.com/*
// @match        https://music.youtube.com/*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    /* ══════════════════════ НАСТРОЙКИ ══════════════════════ */
    const AUTO_LOCK_ON_FULLSCREEN = true;  // блокировать экран автоматически при входе в полноэкранный режим
    const HOLD_MS = 4000;                  // сколько держать палец в углу для разблокировки (мс)
    const KEY_ZONE = 96;                   // размер «секретного» уголка в левом верхнем углу (px)
    const MAX_HOLD_DRIFT = 28;             // на сколько px палец может сдвинуться, не отменяя удержание
    const LOCK_BUTTON = true;              // показывать плавающую кнопку 🔒 у правого края
    const BUTTON_GOES_FULLSCREEN = true;   // кнопка 🔒 сразу включает полноэкранный режим
    const RE_FULLSCREEN_ON_TAP = true;     // если ребёнок всё же вышел из полноэкранного — касание возвращает его
    const TRAP_BACK_BUTTON = true;         // не давать уйти со страницы кнопкой/жестом «Назад», пока экран заблокирован
    /* ════════════════════════════════════════════════════════ */

    const Z_OVERLAY = '2147483647';
    const Z_BUTTON = '2147483646';
    const STYLE_ID = 'yt-kids-lock-css';
    const SWALLOW_EVENTS = [
        'pointerdown', 'pointerup', 'pointermove', 'pointercancel',
        'pointerover', 'pointerout', 'pointerenter', 'pointerleave',
        'touchstart', 'touchmove', 'touchend', 'touchcancel',
        'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout',
        'click', 'dblclick', 'auxclick', 'contextmenu',
        'wheel', 'mousewheel', 'DOMMouseScroll',
        'keydown', 'keyup', 'keypress',
        'dragstart', 'selectstart', 'gesturestart', 'gesturechange', 'gestureend'
    ];
    const HAS_POINTER = typeof window.PointerEvent === 'function';

    const state = {
        booted: false,
        locked: false,
        wantFullscreen: false,
        graceUntil: 0,        // короткое окно после разблокировки, когда «хвост» событий ещё глотаем
        historyArmed: false,
        holdPointer: null,    // id указателя, который держит угол
        holdX: 0,
        holdY: 0,
        holdStart: 0,
        holdActive: false,
        holdRaf: 0,
        toastTimer: 0,
        lastFsAttempt: 0
    };

    const els = { overlay: null, dot: null, ring: null, toast: null, button: null };

    function nowMs() {
        return (window.performance && performance.now) ? performance.now() : Date.now();
    }

    function setImp(el, prop, value) {
        if (el) el.style.setProperty(prop, value, 'important');
    }

    // В полноэкранный элемент можно добавлять детей, только если это не медиа-тег
    function canHost(el) {
        if (!el || el.nodeType !== 1) return false;
        const tag = el.tagName;
        return tag !== 'VIDEO' && tag !== 'IMG' && tag !== 'CANVAS' &&
               tag !== 'IFRAME' && tag !== 'AUDIO' && tag !== 'PICTURE';
    }

    function fullscreenEl() {
        return document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || null;
    }

    // Куда вешать оверлей: в полноэкранный элемент (если он годится) либо в body
    function hostElement() {
        const fs = fullscreenEl();
        if (fs && canHost(fs)) return fs;
        return document.body || document.documentElement;
    }

    // Контейнер плеера, который можно отправить в полноэкранный режим
    function playerTarget() {
        const direct = document.querySelector('#movie_player, .html5-video-player');
        if (direct && canHost(direct)) return direct;
        const v = document.querySelector('video');
        if (v) {
            const p = v.parentElement && v.parentElement.parentElement;
            if (p && canHost(p)) return p;
        }
        return document.documentElement;
    }
    function ensureStyle() {
        if (document.getElementById(STYLE_ID)) return;
        const css = `
#yt-kids-lock-overlay{position:fixed !important;top:0 !important;left:0 !important;right:0 !important;bottom:0 !important;width:100vw !important;height:100vh !important;margin:0 !important;padding:0 !important;background:rgba(0,0,0,.002) !important;z-index:${Z_OVERLAY} !important;pointer-events:auto !important;touch-action:none !important;user-select:none !important;-webkit-user-select:none !important;-webkit-touch-callout:none !important;-webkit-tap-highlight-color:transparent !important;opacity:1 !important;visibility:visible !important;display:block !important;transform:none !important;filter:none !important;box-sizing:border-box !important}
#yt-kids-lock-dot{position:fixed !important;left:28px !important;top:28px !important;width:12px !important;height:12px !important;margin:0 !important;padding:0 !important;border-radius:50% !important;background:#fff !important;box-shadow:0 0 6px rgba(0,0,0,.9) !important;opacity:.28 !important;z-index:${Z_OVERLAY} !important;pointer-events:none !important;box-sizing:border-box !important}
#yt-kids-lock-ring{position:fixed !important;left:6px !important;top:6px !important;width:56px !important;height:56px !important;margin:0 !important;padding:0 !important;border-radius:50% !important;z-index:${Z_OVERLAY} !important;pointer-events:none !important;opacity:0 !important;background:none !important;-webkit-mask:radial-gradient(circle,transparent 0 21px,#000 22px) !important;mask:radial-gradient(circle,transparent 0 21px,#000 22px) !important;box-sizing:border-box !important}
#yt-kids-lock-toast{position:fixed !important;left:50% !important;top:8% !important;transform:translateX(-50%) !important;max-width:86vw !important;margin:0 !important;padding:12px 16px !important;border-radius:14px !important;background:rgba(0,0,0,.82) !important;color:#fff !important;font:500 15px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif !important;text-align:center !important;white-space:pre-line !important;z-index:${Z_OVERLAY} !important;pointer-events:none !important;box-shadow:0 6px 24px rgba(0,0,0,.5) !important;opacity:0 !important;transition:opacity .35s linear !important;box-sizing:border-box !important}
#yt-kids-lock-btn{position:fixed !important;right:0 !important;top:44% !important;width:46px !important;height:46px !important;margin:0 !important;padding:0 !important;border:0 !important;border-radius:23px 0 0 23px !important;background:rgba(0,0,0,.5) !important;color:#fff !important;font-size:20px !important;line-height:46px !important;text-align:center !important;z-index:${Z_BUTTON} !important;opacity:.62 !important;cursor:pointer !important;touch-action:manipulation !important;-webkit-tap-highlight-color:transparent !important;box-shadow:0 2px 10px rgba(0,0,0,.45) !important;box-sizing:border-box !important}
#yt-kids-lock-btn:active{opacity:1 !important}
        `;
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = css;
        (document.head || document.documentElement).appendChild(st);
    }

    function makeEl(tag, id, text) {
        const el = document.createElement(tag);
        el.id = id;
        if (text) el.textContent = text;
        return el;
    }

    function ensureEls() {
        ensureStyle();
        if (!els.overlay) {
            els.overlay = makeEl('div', 'yt-kids-lock-overlay');
            els.overlay.setAttribute('aria-hidden', 'true');
        }
        if (!els.dot) els.dot = makeEl('div', 'yt-kids-lock-dot');
        if (!els.ring) els.ring = makeEl('div', 'yt-kids-lock-ring');
        if (!els.toast) els.toast = makeEl('div', 'yt-kids-lock-toast');
    }
    function mountButton() {
        if (!LOCK_BUTTON) return;
        if (!els.button) {
            els.button = makeEl('button', 'yt-kids-lock-btn', '🔒');
            els.button.type = 'button';
            els.button.setAttribute('aria-label', 'Заблокировать экран');
            els.button.addEventListener('click', onButtonClick, true);
        }
        const host = hostElement();
        if (els.button.parentNode !== host) host.appendChild(els.button);
    }

    // Переносит оверлей/подсказки в актуальный контейнер (body или полноэкранный элемент)
    function mount() {
        ensureEls();
        const host = hostElement();
        [els.overlay, els.dot, els.ring, els.toast].forEach((el) => {
            if (el.parentNode !== host) host.appendChild(el);
        });
        mountButton();
    }

    function flashText(text, ms) {
        ensureEls();
        const host = hostElement();
        els.toast.textContent = text;
        if (els.toast.parentNode !== host) host.appendChild(els.toast);
        setImp(els.toast, 'opacity', '1');
        clearTimeout(state.toastTimer);
        state.toastTimer = setTimeout(() => {
            setImp(els.toast, 'opacity', '0');
            setTimeout(() => {
                if (els.toast.parentNode && !state.locked) els.toast.parentNode.removeChild(els.toast);
            }, 420);
        }, ms || 2500);
    }

    /* ───────────── история: не даём «Назад» уйти со страницы ───────────── */

    function armHistoryTrap() {
        try {
            const base = (history.state && typeof history.state === 'object') ? history.state : {};
            history.pushState(Object.assign({}, base, { __ytKidsLock: true }), '', location.href);
            state.historyArmed = true;
        } catch (e) {
            state.historyArmed = false;
        }
    }

    function disarmHistoryTrap() {
        if (!state.historyArmed) return;
        state.historyArmed = false;
        try {
            if (history.state && history.state.__ytKidsLock === true) history.back();
        } catch (e) { /* ничего страшного */ }
    }

    function onPopState() {
        if (!state.locked || !TRAP_BACK_BUTTON) return;
        try {
            const base = (history.state && typeof history.state === 'object') ? history.state : {};
            history.pushState(Object.assign({}, base, { __ytKidsLock: true }), '', location.href);
        } catch (e) { /* ничего страшного */ }
    }

    /* ─────────────────────── полноэкранный режим ─────────────────────── */

    function requestFullscreenPlayer() {
        if (fullscreenEl()) return;
        const t = nowMs();
        if (state.lastFsAttempt && (t - state.lastFsAttempt) < 800) return;
        state.lastFsAttempt = t;
        const target = playerTarget();
        const fn = target.requestFullscreen || target.webkitRequestFullscreen;
        if (!fn) return;
        try {
            const res = fn.call(target, { navigationUI: 'hide' });
            if (res && typeof res.catch === 'function') res.catch(() => {});
        } catch (e) { /* браузер не дал — работаем без полноэкранного */ }
    }

    function onFullscreenChange() {
        const fs = fullscreenEl();
        if (state.locked) {
            // переезжаем в новый полноэкранный контейнер (или обратно в body)
            mount();
            return;
        }
        if (fs && AUTO_LOCK_ON_FULLSCREEN && canHost(fs)) {
            lock({ fullscreen: false });
        } else {
            mountButton();
        }
    }

    /* ─────────────────────── блокировка / разблокировка ─────────────────────── */

    function lock(opts) {
        if (state.locked) return;
        state.locked = true;
        state.graceUntil = 0;
        state.wantFullscreen = !!(opts && opts.fullscreen) || !!fullscreenEl();
        mount();
        flashText('Экран заблокирован 🔒\nРазблокировать: удерживайте палец ' + (HOLD_MS / 1000) + ' с. в левом верхнем углу', 3500);
        if (TRAP_BACK_BUTTON) armHistoryTrap();
        if (opts && opts.fullscreen) requestFullscreenPlayer();
    }

    function unlock() {
        if (!state.locked) return;
        state.locked = false;
        state.graceUntil = nowMs() + 400;
        cancelHold();
        [els.overlay, els.dot, els.ring].forEach((el) => {
            if (el && el.parentNode) el.parentNode.removeChild(el);
        });
        disarmHistoryTrap();
        flashText('Экран разблокирован ✅', 1400);
    }

    function onButtonClick(ev) {
        ev.preventDefault();
        ev.stopPropagation();
        if (state.locked) return;
        lock({ fullscreen: BUTTON_GOES_FULLSCREEN });
    }
    /* ─────────────────────── жест разблокировки ─────────────────────── */

    function inKeyZone(x, y) {
        return x >= 0 && y >= 0 && x <= KEY_ZONE && y <= KEY_ZONE;
    }

    function onDown(x, y, id) {
        if (state.holdPointer !== null) return;
        if (!inKeyZone(x, y)) return;
        state.holdPointer = (id === undefined || id === null) ? 0 : id;
        state.holdX = x;
        state.holdY = y;
        state.holdStart = nowMs();
        state.holdActive = true;
        setRing(0);
        if (state.holdRaf) cancelAnimationFrame(state.holdRaf);
        state.holdRaf = requestAnimationFrame(tickHold);
    }

    function onMove(x, y, id) {
        if (state.holdPointer === null) return;
        if (id !== undefined && id !== null && id !== state.holdPointer) return;
        const dx = x - state.holdX;
        const dy = y - state.holdY;
        if (Math.sqrt(dx * dx + dy * dy) > MAX_HOLD_DRIFT) cancelHold();
    }

    function onUp(id) {
        if (state.holdPointer === null) return;
        if (id !== undefined && id !== null && id !== state.holdPointer) return;
        cancelHold();
    }

    function cancelHold() {
        if (state.holdRaf) { cancelAnimationFrame(state.holdRaf); state.holdRaf = 0; }
        state.holdPointer = null;
        state.holdActive = false;
        setRing(-1);
    }

    function tickHold() {
        if (state.holdPointer === null) return;
        const p = (nowMs() - state.holdStart) / HOLD_MS;
        if (p >= 1) {
            state.holdPointer = null;
            state.holdActive = false;
            state.holdRaf = 0;
            unlock();
            return;
        }
        setRing(p);
        state.holdRaf = requestAnimationFrame(tickHold);
    }

    // p < 0 — спрятать кольцо, иначе рисуем прогресс 0..1
    function setRing(p) {
        if (!els.ring) return;
        if (p < 0) {
            setImp(els.ring, 'opacity', '0');
            return;
        }
        const deg = Math.round(p * 360);
        setImp(els.ring, 'background',
            'conic-gradient(#4cd964 0deg ' + deg + 'deg, rgba(255,255,255,.18) ' + deg + 'deg 360deg)');
        setImp(els.ring, 'opacity', '0.95');
    }

    /* ─────────────────────── глотаем все события ─────────────────────── */

    function swallow(ev) {
        ev.stopImmediatePropagation();
        // pointer-события только «отрезаем» от страницы, но не отменяем:
        // так браузер гарантированно продолжит присылать pointermove/pointerup для жеста удержания
        if (ev.type.indexOf('pointer') === 0) return;
        if (ev.cancelable) ev.preventDefault();
    }

    function onWindowEvent(ev) {
        const type = ev.type;

        if (!state.locked) {
            // после разблокировки ещё чуть-чуть не пускаем «хвост» того же касания
            if (state.graceUntil && nowMs() < state.graceUntil) swallow(ev);
            return;
        }

        if (HAS_POINTER) {
            if (type === 'pointerdown') onDown(ev.clientX, ev.clientY, ev.pointerId);
            else if (type === 'pointermove') onMove(ev.clientX, ev.clientY, ev.pointerId);
            else if (type === 'pointerup' || type === 'pointercancel') onUp(ev.pointerId);
        } else {
            if (type === 'touchstart' && ev.touches && ev.touches[0]) onDown(ev.touches[0].clientX, ev.touches[0].clientY, 0);
            else if (type === 'touchmove' && ev.touches && ev.touches[0]) onMove(ev.touches[0].clientX, ev.touches[0].clientY, 0);
            else if (type === 'touchend' || type === 'touchcancel') onUp(0);
        }

        swallow(ev);

        // ребёнок вышел из полноэкранного режима — возвращаем его назад
        if (RE_FULLSCREEN_ON_TAP && state.wantFullscreen && !state.holdActive && !fullscreenEl() &&
            (type === 'pointerdown' || type === 'pointerup' || type === 'touchend')) {
            requestFullscreenPlayer();
        }
    }

    /* ─────────────────────── запуск ─────────────────────── */

    function init() {
        if (state.booted) return;
        state.booted = true;

        ensureStyle();
        window.addEventListener('popstate', onPopState, true);
        document.addEventListener('fullscreenchange', onFullscreenChange, true);
        document.addEventListener('webkitfullscreenchange', onFullscreenChange, true);

        SWALLOW_EVENTS.forEach((type) => {
            try {
                window.addEventListener(type, onWindowEvent, { capture: true, passive: false });
            } catch (e) {
                window.addEventListener(type, onWindowEvent, true);
            }
        });

        if (fullscreenEl() && AUTO_LOCK_ON_FULLSCREEN && canHost(fullscreenEl())) lock({ fullscreen: false });

        mountButton();

        // YouTube — SPA: если он перерисовал DOM, возвращаем кнопку/оверлей на место
        setInterval(() => {
            if (state.locked) {
                mount();
            } else {
                mountButton();
            }
        }, 700);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
