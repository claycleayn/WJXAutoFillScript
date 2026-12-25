// ==UserScript==
// @name         问卷星自动答题（v.wjx.cn 新版页面）
// @namespace    https://github.com/claycleayn/-
// @version      1.0.0
// @description  适配 v.wjx.cn/vm/ 新版问卷页面：随机作答 → 提交 → 成功后自动返回重填；遇到安全校验时协助弹出验证码并在验证通过后自动继续
// @match        https://v.wjx.cn/*
// @match        https://*.wjx.cn/*complete*
// @run-at       document-idle
// @grant        none
// @homepageURL  https://github.com/claycleayn/-
// @supportURL   https://github.com/claycleayn/-/issues
// @downloadURL  https://raw.githubusercontent.com/claycleayn/-/main/wenjuanxin-vm.user.js
// @updateURL    https://raw.githubusercontent.com/claycleayn/-/main/wenjuanxin-vm.user.js
// @license      Apache-2.0
// ==/UserScript==
//
// 基于 ZainCheung/wenjuanxin（https://github.com/ZainCheung/wenjuanxin，Apache-2.0）的思路重写，
// 针对问卷星新版作答页面（v.wjx.cn/vm/*.aspx）适配了 DOM 结构、提交按钮、完成页返回和安全校验弹窗流程。

(function () {
    'use strict';

    // ======== 配置 ========
    var LOOP = true;                // 提交成功后是否自动返回继续刷
    var MIN_DELAY = 8000;           // 填完后等多久再点提交（毫秒，下限）
    var MAX_DELAY = 15000;          // 上限
    var RETURN_DELAY = 2200;        // 完成后多久返回问卷（毫秒）
    var CLEAR_SITE_DATA = true;     // 每份提交后清掉 wjx 的 cookie / localStorage 再刷下一份
    var TEXT_ANSWERS = {
        // 填空题答案：题号 -> 候选答案数组，每份随机选一个；没列出的填空题填 DEFAULT_TEXT
        // 例：3: ['18-24 岁', '25-30 岁'],
    };
    var DEFAULT_TEXT = '无';

    var NAME_PREFIX = 'WJX_AUTO_V1:';
    var COOKIE_NAME = 'wjx_auto_state';
    var BANNER_ID = 'wjx-auto-banner';

    // 记录 processjq 提交接口的返回体（用来在横幅里显示服务端返回码：10=成功 7/22=要验证）
    if (window.XMLHttpRequest && !window.XMLHttpRequest.prototype.__wjxAutoPatched) {
        var _xhrOpen = XMLHttpRequest.prototype.open;
        var _xhrSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function (method, url) {
            try { this.__wjxAutoUrl = String(url || ''); } catch (e) {}
            return _xhrOpen.apply(this, arguments);
        };
        XMLHttpRequest.prototype.send = function () {
            try {
                if (this.__wjxAutoUrl && this.__wjxAutoUrl.indexOf('processjq') >= 0) {
                    this.addEventListener('load', function () {
                        try {
                            var t = this.responseText || '';
                            window.__wjxAutoResp = { code: (t.split('〒')[0] || '').slice(0, 12), text: t.slice(0, 120), at: Date.now() };
                        } catch (e) {}
                    });
                }
            } catch (e) {}
            return _xhrSend.apply(this, arguments);
        };
        XMLHttpRequest.prototype.__wjxAutoPatched = true;
    }
    function respInfo() {
        var r = window.__wjxAutoResp;
        if (!r || Date.now() - r.at > 30000) return '';
        return '（服务端返回码 ' + r.code + '）';
    }
    function clearSiteData() {
        // 只清 wjx 自己的 cookie（跳过本脚本的状态 cookie）和当前源的 localStorage
        try {
            document.cookie.split(';').forEach(function (c) {
                var name = c.split('=')[0].trim();
                if (!name || name === COOKIE_NAME) return;
                var exp = 'expires=Thu, 01 Jan 1970 00:00:00 GMT';
                document.cookie = name + '=; path=/; ' + exp;
                document.cookie = name + '=; path=/; domain=.wjx.cn; ' + exp;
            });
        } catch (e) {}
        try {
            var s = state();
            localStorage.clear();
            saveState(s);
        } catch (e) {}
    }

    function randint(a, b) { return Math.floor(Math.random() * (b - a + 1) + a); }
    function pick(arr) { return arr[randint(0, arr.length - 1)]; }
    function all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
    function visible(el) { return !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length)); }
    function shuffle(a) {
        a = a.slice();
        for (var i = a.length - 1; i > 0; i--) {
            var j = randint(0, i), t = a[i]; a[i] = a[j]; a[j] = t;
        }
        return a;
    }
    function waitFor(cond, timeout, onOk, onTimeout) {
        var start = Date.now();
        (function check() {
            if (cond()) return onOk();
            if (Date.now() - start > timeout) return onTimeout && onTimeout();
            setTimeout(check, 250);
        })();
    }

    // 状态存三处：cookie（.wjx.cn 跨子域，完成页也能读到）+ window.name + localStorage
    function state() {
        var out = null;
        try {
            var m = document.cookie.match(new RegExp('(?:^|;\\s*)' + COOKIE_NAME + '=([^;]*)'));
            if (m) out = JSON.parse(decodeURIComponent(m[1]));
        } catch (e) {}
        if (!out || typeof out !== 'object') {
            try {
                if (window.name && window.name.indexOf(NAME_PREFIX) === 0) {
                    out = JSON.parse(window.name.slice(NAME_PREFIX.length));
                }
            } catch (e) {}
        }
        if (!out || typeof out !== 'object') {
            try { out = JSON.parse(localStorage.getItem(COOKIE_NAME) || 'null'); } catch (e) {}
        }
        return out && typeof out === 'object' ? out : {};
    }
    function saveState(s) {
        try { window.name = NAME_PREFIX + JSON.stringify(s); } catch (e) {}
        try { localStorage.setItem(COOKIE_NAME, JSON.stringify(s)); } catch (e) {}
        try {
            var v = encodeURIComponent(JSON.stringify(s));
            document.cookie = COOKIE_NAME + '=' + v + '; path=/; domain=.wjx.cn; max-age=7200' +
                (location.protocol === 'https:' ? '; secure' : '');
        } catch (e) {}
    }
    function patchState(patch) {
        var s = state();
        for (var k in patch) s[k] = patch[k];
        saveState(s);
        return s;
    }

    function setBanner(msg, canResume) {
        var old = document.getElementById(BANNER_ID);
        var tag = msg + '|' + (canResume ? '1' : '0');
        if (old) {
            if (old.getAttribute('data-tag') === tag) return;
            old.remove();
        }
        if (!msg) return;
        var d = document.createElement('div');
        d.id = BANNER_ID;
        d.setAttribute('data-tag', tag);
        d.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
            'background:#1f1f1f;color:#fff;padding:8px 14px;border-radius:8px;font:13px/1.6 system-ui,sans-serif;' +
            'box-shadow:0 4px 16px rgba(0,0,0,.35);display:flex;align-items:center;gap:12px;max-width:90vw';
        var span = document.createElement('span');
        span.textContent = msg;
        d.appendChild(span);
        if (canResume) {
            var b = document.createElement('button');
            b.textContent = '继续自动答题';
            b.style.cssText = 'background:#2f7cf6;color:#fff;border:0;border-radius:5px;padding:4px 10px;cursor:pointer;white-space:nowrap';
            b.addEventListener('click', function () {
                patchState({ paused: '' });
                location.reload();
            });
            d.appendChild(b);
        }
        (document.body || document.documentElement).appendChild(d);
    }
    function pause(msg) {
        patchState({ paused: msg });
        setBanner('⏸ 自动答题已暂停：' + msg, true);
    }

    // ======== 作答 ========
    function fillText(input, topic) {
        var opts = TEXT_ANSWERS[topic];
        var v = opts && opts.length ? pick(opts) : DEFAULT_TEXT;
        if (input.type === 'number') v = String(parseFloat(v) || randint(1, 100));
        input.focus();
        input.value = v;
        ['input', 'change', 'keyup', 'blur'].forEach(function (ev) {
            input.dispatchEvent(new Event(ev, { bubbles: true }));
        });
        input.blur();
    }

    function fillAll() {
        var skipped = [];
        all('#form1 .field').forEach(function (field) {
            var type = field.getAttribute('type');
            var m = /^div(\d+)$/.exec(field.id || '');
            var topic = parseInt(field.getAttribute('topic'), 10) || (m ? parseInt(m[1], 10) : 0);

            if (type === '3') {
                // 单选（含本题库里的「矩阵量表」，实际是普通单选组）
                var labels = all('.ui-radio .label', field).filter(visible);
                if (labels.length) pick(labels).click();
                else skipped.push(topic);
            } else if (type === '4') {
                // 多选：随机勾 2~4 项；「只选此项」的互斥项不参与随机
                var cbs = all('.ui-checkbox .label', field).filter(visible);
                var pool = cbs.filter(function (l) { return (l.textContent || '').indexOf('只选此项') < 0; });
                if (pool.length < 2) pool = cbs;
                if (pool.length) {
                    var n = pool.length;
                    var count = n <= 2 ? 1 : randint(2, Math.min(4, n - 1));
                    shuffle(pool).slice(0, count).forEach(function (l) { l.click(); });
                } else skipped.push(topic);
            } else {
                var input = field.querySelector('textarea, input[type=text], input[type=number], input[type=email], input[type=tel]');
                if (input) {
                    fillText(input, topic);
                } else {
                    var sel = field.querySelector('select');
                    if (sel && sel.options.length > 1) {
                        sel.selectedIndex = randint(1, sel.options.length - 1);
                        sel.dispatchEvent(new Event('change', { bubbles: true }));
                    } else skipped.push(topic);
                }
            }
        });
        if (skipped.length) console.warn('[wjx-auto] 没处理的题:', skipped);
    }

    function poke() {
        // 触发页面的 mouseover 计数（问卷星会上报 ktimes）
        var labels = all('#form1 .field .label').filter(visible);
        shuffle(labels).slice(0, 6).forEach(function (el) {
            el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        });
        var btn = document.getElementById('ctlNext');
        if (btn) btn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    }

    // ======== 提交与结果判断 ========
    var clickedLayers = typeof WeakSet !== 'undefined' ? new WeakSet() : null;

    function checkOutcome() {
        var txt = ((document.getElementById('ValError') || {}).textContent || '') + ' ' +
                  ((document.getElementById('captchaTit') || {}).textContent || '');
        if (txt.indexOf('提交成功') >= 0) return { type: 'success' };

        var layer = all('.layui-layer').filter(visible)[0];
        if (layer) {
            var t = (layer.innerText || '').replace(/\s+/g, ' ').trim();
            if (t.indexOf('提交成功') >= 0) return { type: 'success' };
            var needVerify = /安全校验|验证|重新提交/.test(t);
            var fresh = !clickedLayers || !clickedLayers.has(layer);
            if (fresh) { if (clickedLayers) clickedLayers.add(layer); }
            if (needVerify) {
                var okBtn = layer.querySelector('.layui-layer-btn0, .layui-layer-btn a');
                if (fresh && okBtn) okBtn.click();
                return { type: 'verify', msg: t.slice(0, 50) };
            }
            if (t.length > 2) return { type: 'pause', msg: '问卷星提示：' + t.slice(0, 50) };
        }

        if (window.useAliVerify == 1 && window.isCaptchaValid !== true) {
            return { type: 'verify', msg: '需要安全校验' };
        }
        return { type: '' };
    }

    function submit() {
        var btn = document.getElementById('ctlNext');
        if (!btn || !visible(btn)) { pause('找不到提交按钮'); return; }
        poke();
        setBanner('已点提交，等待结果…', false);
        btn.click();

        var start = Date.now();
        var verifying = false;
        var clickedAfterCaptcha = false;
        var captchaOkAt = 0;

        var timer = setInterval(function () {
            var r = checkOutcome();

            if (r.type === 'success') {
                clearInterval(timer);
                var s = patchState({ count: (state().count || 0) + 1, paused: '' });
                setBanner('✅ 提交成功（本次会话第 ' + s.count + ' 份）' + respInfo() + (LOOP ? '，准备下一份…' : ''), false);
                if (LOOP && !/complete/i.test(location.pathname)) {
                    if (CLEAR_SITE_DATA) clearSiteData();
                    setTimeout(function () { location.href = state().url || location.href; }, 2600);
                }
                return;
            }

            if (r.type === 'verify') {
                verifying = true;
                setBanner('⚠ 问卷星要求安全校验' + respInfo() + '：请在弹出的窗口完成验证，通过后会自动提交并继续下一份…', false);
            } else if (window.useAliVerify == 1 && window.isCaptchaValid === true && !clickedAfterCaptcha) {
                // 验证码已通过但页面没有自动再点一次提交时，补一次
                if (!captchaOkAt) captchaOkAt = Date.now();
                if (Date.now() - captchaOkAt > 2500) {
                    clickedAfterCaptcha = true;
                    var b = document.getElementById('ctlNext');
                    if (b && visible(b)) { setBanner('验证已通过，重新提交…', false); b.click(); start = Date.now(); }
                }
            } else if (r.type === 'pause') {
                clearInterval(timer);
                pause(r.msg + respInfo());
                return;
            }

            var limit = verifying ? 300000 : 20000;
            if (Date.now() - start > limit) {
                clearInterval(timer);
                pause((verifying ? '等了 5 分钟还没完成验证' : '20 秒内没有拿到提交结果') + respInfo());
            }
        }, 400);
    }

    // ======== 入口 ========
    (function main() {
        var st = state();

        // 完成/结果页：返回原问卷继续（即使之前因验证暂停过，走到完成页就说明已经提交成功）
        if (/complete/i.test(location.pathname + location.search)) {
            if (st.url && LOOP) {
                st = patchState({ paused: '' });
                if (CLEAR_SITE_DATA) clearSiteData();
                setBanner('提交成功（本次会话第 ' + (st.count || 0) + ' 份），稍后自动返回继续…', false);
                setTimeout(function () { location.replace(st.url.split('#')[0]); }, RETURN_DELAY);
            }
            return;
        }

        // 只处理问卷作答页
        if (!document.getElementById('ctlNext')) return;
        var surveyUrl = location.href.split('#')[0];

        if (st.paused) {
            setBanner('⏸ 自动答题已暂停：' + st.paused, true);
            return;
        }
        patchState({ url: surveyUrl, count: st.count || 0 });

        waitFor(function () {
            var d = document.getElementById('divSubmit');
            var btn = document.getElementById('ctlNext');
            return d && visible(d) && btn && visible(btn) && all('#form1 .field').length > 0;
        }, 15000, function () {
            var startBtn = document.getElementById('cgstartbutton');
            if (startBtn && visible(startBtn)) startBtn.click();
            fillAll();
            var delay = randint(MIN_DELAY, MAX_DELAY);
            setBanner('已自动填完，' + (delay / 1000).toFixed(1) + ' 秒后自动提交…', false);
            setTimeout(submit, delay);
        }, function () {
            pause('等待页面加载超时');
        });
    })();
})();
