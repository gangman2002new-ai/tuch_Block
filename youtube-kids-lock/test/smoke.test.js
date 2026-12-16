/*
 * Smoke-тест для youtube-kids-lock.user.js
 * Запуск:  cd test && node smoke.test.js
 * Требуется jsdom (npm install jsdom --no-save)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const SCRIPT_PATH = path.join(__dirname, '..', 'youtube-kids-lock.user.js');
const source = fs.readFileSync(SCRIPT_PATH, 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function check(name, cond) {
    if (cond) {
        console.log('  OK   ' + name);
    } else {
        failures++;
        console.log('  FAIL ' + name);
    }
}

(async function main() {
    const dom = new JSDOM(
        '<!doctype html><html><body>' +
        '<div id="movie_player" class="html5-video-player"><video class="video-stream"></video></div>' +
        '<button id="yt-next">next</button>' +
        '</body></html>',
        { url: 'https://m.youtube.com/watch?v=abc', runScripts: 'outside-only', pretendToBeVisual: true }
    );
    const win = dom.window;
    const doc = win.document;

    // ── заглушки браузерных API, которых нет в jsdom ──
    win.PointerEvent = win.MouseEvent; // чтобы HAS_POINTER было true

    let fsEl = null;
    Object.defineProperty(doc, 'fullscreenElement', { get: () => fsEl, configurable: true });
    win.Element.prototype.requestFullscreen = function () {
        if (fsEl) return Promise.resolve();
        fsEl = this;
        doc.dispatchEvent(new win.Event('fullscreenchange'));
        return Promise.resolve();
    };
    const exitFullscreen = () => {
        if (!fsEl) return;
        fsEl = null;
        doc.dispatchEvent(new win.Event('fullscreenchange'));
    };
    doc.exitFullscreen = exitFullscreen;

    // «обработчик YouTube»: пауза по тапу на видео
    let ytPaused = 0;
    const player = doc.getElementById('movie_player');
    player.addEventListener('click', () => { ytPaused++; }, false);
    player.addEventListener('pointerdown', () => { ytPaused++; }, false);
    let nextClicks = 0;
    doc.getElementById('yt-next').addEventListener('click', () => { nextClicks++; }, false);

    const tap = (target, x, y) => {
        const opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1 };
        target.dispatchEvent(new win.MouseEvent('pointerdown', opts));
        target.dispatchEvent(new win.MouseEvent('pointerup', opts));
        target.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
    };

    // ── запуск юзерскрипта ──
    win.eval(source);
    if (!doc.getElementById('yt-kids-lock-btn') && doc.readyState === 'loading') {
        doc.dispatchEvent(new win.Event('DOMContentLoaded', { bubbles: true }));
    }

    console.log('\n[1] Кнопка 🔒 появилась на странице');
    const btn = doc.getElementById('yt-kids-lock-btn');
    check('кнопка #yt-kids-lock-btn есть в DOM', !!btn);
    check('стили вставлены (#yt-kids-lock-css)', !!doc.getElementById('yt-kids-lock-css'));

    console.log('\n[2] Тапы до блокировки работают (как обычно)');
    tap(player, 200, 300);
    check('YouTube получил тапы (ytPaused === 2)', ytPaused === 2);
    tap(doc.getElementById('yt-next'), 100, 100);
    check('кнопка «следующее видео» нажимается (nextClicks === 1)', nextClicks === 1);

    console.log('\n[3] Блокировка кнопкой 🔒 + вход в полноэкранный режим');
    btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
    check('оверлей #yt-kids-lock-overlay создан', !!doc.getElementById('yt-kids-lock-overlay'));
    check('полноэкранный режим включён на #movie_player', fsEl === player);
    check('оверлей лежит внутри полноэкранного элемента',
        doc.getElementById('yt-kids-lock-overlay').parentNode === player);

    console.log('\n[4] Ребёнок тыкает в экран — ничего не происходит');
    const before = ytPaused;
    const beforeNext = nextClicks;
    for (let i = 0; i < 15; i++) {
        tap(player, 100 + i * 20, 250);
        tap(doc.getElementById('yt-next'), 300, 400);
    }
    check('YouTube не получил ни одного тапа', ytPaused === before);
    check('«следующее видео» не нажалось', nextClicks === beforeNext);
    check('обычный tap не разблокировал экран', !!doc.getElementById('yt-kids-lock-overlay'));

    console.log('\n[5] Ребёнок жмёт «Назад» (popstate)');
    win.dispatchEvent(new win.PopStateEvent('popstate', { state: null }));
    check('история снова "заперта" (__ytKidsLock)', !!(win.history.state && win.history.state.__ytKidsLock === true));
    check('экран всё ещё заблокирован', !!doc.getElementById('yt-kids-lock-overlay'));

    console.log('\n[6] Короткое касание угла НЕ разблокирует');
    const cornerOpts = { bubbles: true, cancelable: true, clientX: 20, clientY: 20, pointerId: 1 };
    player.dispatchEvent(new win.MouseEvent('pointerdown', cornerOpts));
    await sleep(900);
    player.dispatchEvent(new win.MouseEvent('pointerup', cornerOpts));
    await sleep(150);
    check('после 0.9 с удержания экран ещё заблокирован', !!doc.getElementById('yt-kids-lock-overlay'));

    console.log('\n[7] Удержание угла 4 секунды разблокирует');
    player.dispatchEvent(new win.MouseEvent('pointerdown', cornerOpts));
    await sleep(4400);
    check('оверлей убран из DOM', !doc.getElementById('yt-kids-lock-overlay'));
    player.dispatchEvent(new win.MouseEvent('pointerup', cornerOpts));

    console.log('\n[8] После разблокировки тапы снова доходят до YouTube');
    await sleep(500);
    const pausedAfterUnlock = ytPaused;
    tap(doc.getElementById('yt-next'), 100, 100);
    tap(player, 200, 300);
    check('кнопка «следующее видео» снова нажимается', nextClicks === beforeNext + 1);
    check('оверлей не вернулся', !doc.getElementById('yt-kids-lock-overlay'));
    check('тапы по видео снова работают', ytPaused > pausedAfterUnlock);

    console.log('\n[9] Автоблокировка при обычном входе в полноэкранный режим');
    exitFullscreen();            // выходим из полноэкранного, как это делает сам пользователь
    await sleep(300);
    player.requestFullscreen();  // как будто нажали кнопку «во весь экран» в плеере
    await sleep(100);
    check('экран заблокировался сам', !!doc.getElementById('yt-kids-lock-overlay'));
    check('оверлей внутри полноэкранного элемента',
        doc.getElementById('yt-kids-lock-overlay').parentNode === player);

    console.log('\n[10] Ребёнок вышел из полноэкранного (системный «назад») — тап возвращает полноэкранный');
    exitFullscreen();
    await sleep(100);
    check('после выхода из полноэкранного экран всё ещё заблокирован', !!doc.getElementById('yt-kids-lock-overlay'));
    check('оверлей переехал в body', doc.getElementById('yt-kids-lock-overlay').parentNode === doc.body);
    tap(doc.body, 300, 300);
    await sleep(100);
    check('полноэкранный режим вернулся', fsEl === player);

    console.log('\n' + (failures === 0 ? 'ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ' : ('ПРОВАЛЕНО ПРОВЕРОК: ' + failures)));
    dom.window.close();
    process.exit(failures === 0 ? 0 : 1);

})().catch((e) => {
    console.error('Тест упал с исключением:', e);
    process.exit(2);
});
