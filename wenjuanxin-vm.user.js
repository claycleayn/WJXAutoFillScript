// ==UserScript==
// @name         问卷星自动答题（v.wjx.cn 新版页面）
// @namespace    https://github.com/claycleayn/WJXAutoFillScript
// @version      1.2.1
// @description  适配 v.wjx.cn/vm/ 新版问卷页面：检测题目并让你配置每题选项的随机概率与主观题答案 → 自动作答（含矩阵表格题、滑块题、分页问卷）→ 提交 → 成功后自动返回重填；遇到安全校验时协助弹出验证码并在验证通过后自动继续
// @match        https://v.wjx.cn/*
// @match        https://www.wjx.cn/vm/*
// @match        https://*.wjx.cn/*complete*
// @run-at       document-idle
// @grant        none
// @homepageURL  https://github.com/claycleayn/WJXAutoFillScript
// @supportURL   https://github.com/claycleayn/WJXAutoFillScript/issues
// @downloadURL  https://raw.githubusercontent.com/claycleayn/WJXAutoFillScript/main/wenjuanxin-vm.user.js
// @updateURL    https://raw.githubusercontent.com/claycleayn/WJXAutoFillScript/main/wenjuanxin-vm.user.js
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
        // 填空题默认候选答案（题号 -> 答案数组）；在题目设置面板里填写的会覆盖这里
        // 例：3: ['18-24 岁', '25-30 岁'],
    };
    var DEFAULT_TEXT = '无';         // 没有配置答案的填空题默认填的内容

    var NAME_PREFIX = 'WJX_AUTO_V1:';
    var COOKIE_NAME = 'wjx_auto_state';
    var CFG_PREFIX = 'wjx_auto_cfg_v1:';
    var BANNER_ID = 'wjx-auto-banner';
    var CFG_OVERLAY_ID = 'wjx-cfg-overlay';
    var GEAR_ID = 'wjx-auto-gear';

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
        // 只清 wjx 自己的 cookie（跳过本脚本的状态 cookie）和 localStorage（保留本脚本的设置/状态）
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
            var keep = {};
            for (var i = 0; i < localStorage.length; i++) {
                var k = localStorage.key(i);
                if (k && k.indexOf('wjx_auto') === 0) keep[k] = localStorage.getItem(k);
            }
            localStorage.clear();
            for (var k2 in keep) localStorage.setItem(k2, keep[k2]);
        } catch (e) {}
    }

    function randint(a, b) { return Math.floor(Math.random() * (b - a + 1) + a); }
    function pick(arr) { return arr[randint(0, arr.length - 1)]; }
    function all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
    function visible(el) { return !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length)); }
    function textOf(el) { return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : ''; }
    function shuffle(a) {
        a = a.slice();
        for (var i = a.length - 1; i > 0; i--) {
            var j = randint(0, i), t = a[i]; a[i] = a[j]; a[j] = t;
        }
        return a;
    }
    function waitFor(cond, timeout, onOk, onTimeout, interval) {
        var start = Date.now();
        (function check() {
            if (cond()) return onOk();
            if (Date.now() - start > timeout) return onTimeout && onTimeout();
            setTimeout(check, interval || 250);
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

    // ======== 题目检测 ========
    // 矩阵表格题：返回 { header: [列标题...], rows: [{ title, optionEls, options }] } 或 null
    // 支持：量表式矩阵（table.matrix-rating，每行 <a class="rate-off" dval=...>），
    //       以及表格里放 .ui-radio / .ui-checkbox / a.jqradio / a.jqcheck 的普通矩阵题
    function detectMatrixRows(field) {
        var table = field.querySelector('table');
        if (!table) return null;
        var header = [];
        var hdr = table.querySelector('tr.trlabel, tr.trlabel1, thead tr');
        if (hdr) {
            header = all('th, td', hdr).map(textOf);
            if (header.length && !header[0]) header = header.slice(1);
        }
        var trs = all('tr', table).filter(function (tr) {
            return tr.getAttribute('fid') || tr.getAttribute('tp') === 'd';
        });
        if (!trs.length) {
            trs = all('tbody tr', table).filter(function (tr) {
                return !/trlabel|rowtitle/.test(tr.className || '') && tr.querySelector('td');
            });
        }
        var rows = [];
        trs.forEach(function (tr) {
            var titleEl = tr.querySelector('.scalerowtitletd .itemTitleSpan, .scalerowtitletd, .rowtitlediv, td');
            var title = textOf(titleEl);
            var optionEls = [];
            var options = [];

            var rateAs = all('a.rate-off[dval], a.rate-on[dval]', tr);
            if (rateAs.length) {
                rateAs.forEach(function (a, ci) {
                    optionEls.push(a);
                    options.push(header[ci] || a.getAttribute('title') || ('选项 ' + (ci + 1)));
                });
            } else {
                var choices = all('.ui-radio, .ui-checkbox', tr);
                if (choices.length) {
                    choices.forEach(function (c, ci) {
                        var lbl = c.querySelector('.label');
                        optionEls.push(lbl || c);
                        options.push(lbl ? textOf(lbl) : (header[ci + 1] || header[ci] || ('选项 ' + (ci + 1))));
                    });
                } else {
                    var anchors = all('a.jqradio, a.jqcheck', tr);
                    anchors.forEach(function (a, ci) {
                        var box = a.closest('.ui-radio, .ui-checkbox, td, li');
                        var lbl = box ? box.querySelector('.label') : null;
                        optionEls.push(a);
                        options.push(lbl ? textOf(lbl) : (header[ci + 1] || header[ci] || ('选项 ' + (ci + 1))));
                    });
                }
            }
            if (optionEls.length) {
                rows.push({ title: title || ('第 ' + (rows.length + 1) + ' 行'), optionEls: optionEls, options: options });
            }
        });
        return rows.length ? { header: header, rows: rows } : null;
    }

    // 返回数组：[{ topic, title, kind, typeName, field, ... }]
    // kind: single(单选) / multi(多选) / select(下拉) / matrix(矩阵表格) / slider(滑块) / text(填空) / unknown
    // 注意：包含分页问卷中其他页的题目（不按可见性过滤），方便设置面板一次性列出所有题
    function detectSurvey() {
        var out = [];
        all('#form1 .field').forEach(function (field) {
            var m = /^div(\d+)$/.exec(field.id || '');
            var topic = parseInt(field.getAttribute('topic'), 10) || (m ? parseInt(m[1], 10) : 0);
            if (!topic) return;

            var titleEl = field.querySelector('.topichtml');
            var title = titleEl ? textOf(titleEl) : ('第 ' + topic + ' 题');
            var q = { topic: topic, title: title, field: field };

            var table = field.querySelector('table');
            var sliderInput = field.querySelector('input.ui-slider-input');
            var radios = all('.ui-radio', field);
            var checks = all('.ui-checkbox', field);
            var sel = field.querySelector('select');
            var input = field.querySelector('textarea, input[type=text], input[type=number], input[type=email], input[type=tel]');

            if (table) {
                var mx = detectMatrixRows(field);
                if (mx) {
                    q.kind = 'matrix';
                    q.typeName = '矩阵表格';
                    q.rows = mx.rows;
                    q.header = mx.header;
                } else {
                    q.kind = 'unknown';
                    q.typeName = '表格(未适配)';
                }
            } else if (sliderInput) {
                q.kind = 'slider';
                q.typeName = '滑块';
                q.input = sliderInput;
                q.min = isFinite(parseFloat(sliderInput.getAttribute('min'))) ? parseFloat(sliderInput.getAttribute('min')) : 0;
                q.max = isFinite(parseFloat(sliderInput.getAttribute('max'))) ? parseFloat(sliderInput.getAttribute('max')) : 100;
                q.step = isFinite(parseFloat(sliderInput.getAttribute('step'))) && parseFloat(sliderInput.getAttribute('step')) > 0
                    ? parseFloat(sliderInput.getAttribute('step')) : 0;
                q.isDecimal = sliderInput.getAttribute('isdigit') === '2';
            } else if (radios.length) {
                q.kind = 'single';
                q.typeName = '单选';
                q.optionEls = radios.map(function (r) { return r.querySelector('.label') || r; });
                q.options = q.optionEls.map(textOf);
            } else if (checks.length) {
                q.kind = 'multi';
                q.typeName = '多选';
                q.optionEls = checks.map(function (r) { return r.querySelector('.label') || r; });
                q.options = q.optionEls.map(textOf);
            } else if (sel && sel.options.length > 1) {
                q.kind = 'select';
                q.typeName = '下拉';
                q.selectEl = sel;
                var opts = Array.prototype.slice.call(sel.options);
                if (opts.length > 2 && /请选择|^--|^$/.test((opts[0].textContent || '').trim())) opts = opts.slice(1);
                q.optOffset = sel.options.length - opts.length;
                q.options = opts.map(textOf);
            } else if (input) {
                q.kind = 'text';
                q.typeName = input.tagName === 'TEXTAREA' ? '多行填空' : (input.type === 'number' ? '数字填空' : '填空');
                q.input = input;
            } else {
                q.kind = 'unknown';
                q.typeName = '未适配题型';
            }
            out.push(q);
        });
        return out;
    }

    function defaultWeights(options) {
        // 默认均匀随机；带「只选此项」的互斥选项默认权重 0
        var w = options.map(function (t) { return t.indexOf('只选此项') >= 0 ? 0 : 1; });
        if (!w.some(function (x) { return x > 0; })) w = options.map(function () { return 1; });
        return w;
    }
    function cleanWeights(arr, n) {
        var out = [];
        for (var i = 0; i < n; i++) {
            var v = arr && arr[i] != null ? Number(arr[i]) : NaN;
            out.push(isFinite(v) && v > 0 ? v : 0);
        }
        return out;
    }
    function pickWeightedIndex(weights) {
        var sum = 0, i;
        for (i = 0; i < weights.length; i++) {
            var v = Number(weights[i]);
            if (!isFinite(v) || v < 0) v = 0;
            sum += v;
        }
        if (sum <= 0) return -1;
        var r = Math.random() * sum;
        for (i = 0; i < weights.length; i++) {
            var w = Number(weights[i]);
            if (!isFinite(w) || w < 0) w = 0;
            r -= w;
            if (r < 0) return i;
        }
        return weights.length - 1;
    }

    // 每份问卷的作答设置，按问卷路径保存在本机 localStorage
    function cfgKey() { return CFG_PREFIX + location.pathname; }
    function loadConfig() {
        try {
            var s = localStorage.getItem(cfgKey());
            var c = s ? JSON.parse(s) : null;
            return c && typeof c === 'object' ? c : null;
        } catch (e) { return null; }
    }
    function saveConfig(c) {
        try { localStorage.setItem(cfgKey(), JSON.stringify(c)); } catch (e) {}
    }

    // ======== 作答 ========
    function fillText(input, value) {
        var v = value == null ? '' : String(value);
        if (input.type === 'number') v = String(parseFloat(v) || randint(1, 100));
        input.focus();
        input.value = v;
        ['input', 'change', 'keyup', 'blur'].forEach(function (ev) {
            input.dispatchEvent(new Event(ev, { bubbles: true }));
        });
        input.blur();
    }

    function fillSlider(q, sc) {
        var lo = sc && isFinite(Number(sc.min)) ? Number(sc.min) : q.min;
        var hi = sc && isFinite(Number(sc.max)) ? Number(sc.max) : q.max;
        lo = Math.max(q.min, Math.min(q.max, lo));
        hi = Math.max(q.min, Math.min(q.max, hi));
        if (lo > hi) { var t = lo; lo = hi; hi = t; }
        var val = lo + Math.random() * (hi - lo);
        if (q.step > 0) val = q.min + Math.round((val - q.min) / q.step) * q.step;
        else if (q.isDecimal) val = Math.round(val * 100) / 100;
        else val = Math.round(val);
        val = Math.max(q.min, Math.min(q.max, val));
        q.input.focus();
        q.input.value = String(val);
        ['input', 'change'].forEach(function (ev) {
            q.input.dispatchEvent(new Event(ev, { bubbles: true }));
        });
        q.input.blur();
    }

    // 只填当前可见的题目（分页问卷每次调用填当前页）
    function fillAll(cfg) {
        cfg = cfg || {};
        var skipped = [];
        detectSurvey().forEach(function (q) {
            if (!visible(q.field)) return;

            if (q.kind === 'single') {
                var cand = [];
                var savedW = cfg.single && cfg.single[q.topic];
                var w = savedW && savedW.length === q.options.length ? cleanWeights(savedW, q.options.length) : defaultWeights(q.options);
                q.optionEls.forEach(function (el, i) { if (visible(el)) cand.push({ el: el, w: w[i] }); });
                if (!cand.length) { skipped.push(q.topic); return; }
                var pos = pickWeightedIndex(cand.map(function (c) { return c.w; }));
                if (pos < 0) pos = randint(0, cand.length - 1);
                cand[pos].el.click();
            } else if (q.kind === 'multi') {
                var n = q.options.length;
                var mc = cfg.multi && cfg.multi[q.topic];
                var weights = mc && mc.w && mc.w.length === n ? cleanWeights(mc.w, n) : defaultWeights(q.options);
                var defMin = n <= 2 ? 1 : 2;
                var defMax = n <= 2 ? 1 : Math.min(4, n - 1);
                var minSel = mc && mc.min ? parseInt(mc.min, 10) : defMin;
                var maxSel = mc && mc.max ? parseInt(mc.max, 10) : defMax;
                if (!isFinite(minSel) || minSel < 1) minSel = defMin;
                if (!isFinite(maxSel) || maxSel < 1) maxSel = defMax;
                var remaining = [];
                q.optionEls.forEach(function (el, i) { if (visible(el)) remaining.push(i); });
                if (!remaining.length) { skipped.push(q.topic); return; }
                minSel = Math.max(1, Math.min(minSel, remaining.length));
                maxSel = Math.max(minSel, Math.min(maxSel, remaining.length));
                var cnt = randint(minSel, maxSel);
                while (cnt > 0 && remaining.length) {
                    var rw = remaining.map(function (i) { return weights[i]; });
                    var pos2 = pickWeightedIndex(rw);
                    if (pos2 < 0) pos2 = randint(0, remaining.length - 1);
                    var oi = remaining.splice(pos2, 1)[0];
                    q.optionEls[oi].click();
                    cnt--;
                }
            } else if (q.kind === 'matrix') {
                var savedRows = cfg.matrix && cfg.matrix[q.topic] && cfg.matrix[q.topic].rows;
                q.rows.forEach(function (row, ri) {
                    var vis = [];
                    row.optionEls.forEach(function (el, oi) { if (visible(el)) vis.push(oi); });
                    if (!vis.length) return;
                    var rw2;
                    var sv = savedRows && savedRows[ri];
                    if (sv && sv.length === row.options.length) rw2 = cleanWeights(sv, row.options.length);
                    else rw2 = defaultWeights(row.options);
                    var cw = vis.map(function (oi) { return rw2[oi]; });
                    var p = pickWeightedIndex(cw);
                    if (p < 0) p = randint(0, vis.length - 1);
                    row.optionEls[vis[p]].click();
                });
            } else if (q.kind === 'slider') {
                fillSlider(q, cfg.slider && cfg.slider[q.topic]);
            } else if (q.kind === 'select') {
                var sw = cfg.select && cfg.select[q.topic];
                var selW = sw && sw.length === q.options.length ? cleanWeights(sw, q.options.length) : q.options.map(function () { return 1; });
                var si = pickWeightedIndex(selW);
                if (si < 0) si = randint(0, q.options.length - 1);
                q.selectEl.selectedIndex = (q.optOffset || 0) + si;
                q.selectEl.dispatchEvent(new Event('change', { bubbles: true }));
            } else if (q.kind === 'text') {
                var savedT = cfg.text && cfg.text[q.topic];
                var cands = savedT && savedT.length ? savedT
                          : (TEXT_ANSWERS[q.topic] && TEXT_ANSWERS[q.topic].length ? TEXT_ANSWERS[q.topic] : [DEFAULT_TEXT]);
                fillText(q.input, pick(cands));
            } else {
                skipped.push(q.topic);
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

    // ======== 题目设置面板 ========
    function closeConfigPanel() {
        var old = document.getElementById(CFG_OVERLAY_ID);
        if (old) old.remove();
    }
    function makeButton(text, primary) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.style.cssText = primary
            ? 'background:#2f7cf6;color:#fff;border:0;border-radius:6px;padding:7px 16px;font:14px system-ui,sans-serif;cursor:pointer'
            : 'background:#fff;color:#1f2328;border:1px solid #d0d7de;border-radius:6px;padding:7px 14px;font:14px system-ui,sans-serif;cursor:pointer';
        return b;
    }
    function numberInput(value, min, max, step) {
        var inp = document.createElement('input');
        inp.type = 'number';
        inp.min = String(min);
        inp.max = String(max);
        inp.step = String(step || 1);
        inp.value = String(value);
        inp.style.cssText = 'width:60px;padding:2px 6px;border:1px solid #d0d7de;border-radius:4px;text-align:right;margin:0 2px';
        return inp;
    }
    function parseWeight(v) {
        var n = parseFloat(v);
        return isFinite(n) && n > 0 ? n : 0;
    }

    // questions: detectSurvey() 的结果；saved: 之前保存的设置（可为空对象）
    function openConfigPanel(questions, saved) {
        closeConfigPanel();
        saved = saved || {};
        var overlay = document.createElement('div');
        overlay.id = CFG_OVERLAY_ID;
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483646;display:flex;align-items:center;justify-content:center;font:14px/1.5 system-ui,sans-serif;color:#1f2328';
        var panel = document.createElement('div');
        panel.style.cssText = 'background:#fff;border-radius:10px;width:min(820px,94vw);max-height:88vh;display:flex;flex-direction:column;box-shadow:0 8px 40px rgba(0,0,0,.35);overflow:hidden';

        var head = document.createElement('div');
        head.style.cssText = 'padding:14px 18px;border-bottom:1px solid #e5e7eb';
        var h = document.createElement('div');
        h.style.cssText = 'font-size:16px;font-weight:600';
        h.textContent = '问卷星自动答题 · 题目检测（共 ' + questions.length + ' 题）';
        var tip = document.createElement('div');
        tip.style.cssText = 'color:#57606a;font-size:12px;margin-top:4px';
        tip.textContent = '选择题/矩阵题：给每个选项填权重（相对数值，0=从不选），显示的是被选中的概率；滑块题：设置随机取值的最小/最大值；主观题：每行一个候选答案，每份随机取一行（留空默认填「' + DEFAULT_TEXT + '」）。设置按问卷地址保存在本机浏览器。';
        head.appendChild(h);
        head.appendChild(tip);
        panel.appendChild(head);

        var body = document.createElement('div');
        body.style.cssText = 'padding:8px 18px;overflow:auto;flex:1';

        var refs = [];
        questions.forEach(function (q) {
            var card = document.createElement('div');
            card.style.cssText = 'border:1px solid #e5e7eb;border-radius:8px;padding:10px 12px;margin:10px 0;background:#fafbfc';
            var t = document.createElement('div');
            t.style.cssText = 'font-weight:600;margin-bottom:6px;color:#1f2328';
            t.textContent = q.topic + '. [' + q.typeName + '] ' + q.title.replace(/^\s*\d+\s*[.、．]\s*/, '');
            card.appendChild(t);

            if (q.kind === 'single' || q.kind === 'multi' || q.kind === 'select') {
                var isSelect = q.kind === 'select';
                var savedW = (saved[q.kind] && saved[q.kind][q.topic]) || null;
                var weights = savedW && savedW.length === q.options.length
                    ? cleanWeights(savedW, q.options.length)
                    : (isSelect ? q.options.map(function () { return 1; }) : defaultWeights(q.options));
                var rows = [];
                var pctSpans = [];
                var update = function () {
                    var vals = rows.map(function (r) { return parseWeight(r.value); });
                    var sum = vals.reduce(function (a, b) { return a + b; }, 0);
                    pctSpans.forEach(function (sp, k) {
                        sp.textContent = sum > 0 ? (vals[k] / sum * 100).toFixed(1) + '%' : '随机';
                    });
                };
                q.options.forEach(function (txt, i) {
                    var row = document.createElement('div');
                    row.style.cssText = 'display:flex;align-items:center;gap:8px;margin:4px 0';
                    var name = document.createElement('span');
                    name.style.cssText = 'flex:1;min-width:0;word-break:break-word';
                    name.textContent = txt || ('选项 ' + (i + 1));
                    var inp = numberInput(weights[i], 0, 999);
                    inp.style.width = '64px';
                    var pct = document.createElement('span');
                    pct.style.cssText = 'width:58px;text-align:right;color:#57606a;font-variant-numeric:tabular-nums';
                    inp.addEventListener('input', update);
                    rows.push(inp);
                    pctSpans.push(pct);
                    row.appendChild(name);
                    row.appendChild(inp);
                    row.appendChild(pct);
                    card.appendChild(row);
                });
                var ref = { q: q, weights: rows, update: update };
                if (q.kind === 'multi') {
                    var n = q.options.length;
                    var savedM = saved.multi && saved.multi[q.topic];
                    var defMin = n <= 2 ? 1 : 2;
                    var defMax = n <= 2 ? 1 : Math.min(4, n - 1);
                    var mrow = document.createElement('div');
                    mrow.style.cssText = 'margin-top:6px;color:#57606a;font-size:13px';
                    mrow.appendChild(document.createTextNode('至少选'));
                    var minInp = numberInput(savedM && savedM.min ? savedM.min : defMin, 1, n);
                    mrow.appendChild(minInp);
                    mrow.appendChild(document.createTextNode('项，至多选'));
                    var maxInp = numberInput(savedM && savedM.max ? savedM.max : defMax, 1, n);
                    mrow.appendChild(maxInp);
                    mrow.appendChild(document.createTextNode('项'));
                    card.appendChild(mrow);
                    ref.min = minInp;
                    ref.max = maxInp;
                }
                update();
                refs.push(ref);
            } else if (q.kind === 'matrix') {
                var savedRows = (saved.matrix && saved.matrix[q.topic] && saved.matrix[q.topic].rows) || [];
                var cols = 0;
                q.rows.forEach(function (r) { cols = Math.max(cols, r.options.length); });
                var colNames = (q.header && q.header.length === cols) ? q.header : q.rows[0].options;
                var wrap = document.createElement('div');
                wrap.style.cssText = 'overflow-x:auto';
                var grid = document.createElement('div');
                grid.style.cssText = 'display:inline-block;min-width:100%';
                var mkRow = function (cls) {
                    var r = document.createElement('div');
                    r.style.cssText = 'display:flex;align-items:flex-start;gap:6px;margin:4px 0;' + cls;
                    return r;
                };
                var mkCell = function (width) {
                    var c = document.createElement('div');
                    c.style.cssText = 'flex:0 0 ' + width + 'px;min-width:0';
                    return c;
                };
                var hrow = mkRow('font-size:12px;color:#57606a;font-weight:600');
                var htitle = mkCell(120); htitle.textContent = '行 \\ 列'; hrow.appendChild(htitle);
                for (var ci = 0; ci < cols; ci++) {
                    var hc = mkCell(86);
                    hc.textContent = colNames[ci] || ('选项 ' + (ci + 1));
                    hc.style.cssText = 'flex:0 0 86px;min-width:0;word-break:break-word';
                    hrow.appendChild(hc);
                }
                grid.appendChild(hrow);
                var mInputs = [];
                var mPcts = [];
                q.rows.forEach(function (row, ri) {
                    var r = mkRow('');
                    var tc = mkCell(120);
                    tc.textContent = row.title;
                    tc.style.cssText = 'flex:0 0 120px;min-width:0;word-break:break-word;font-size:13px';
                    r.appendChild(tc);
                    var rw = [];
                    var rp = [];
                    var savedRowW = savedRows[ri] && savedRows[ri].length === row.options.length ? savedRows[ri] : null;
                    var defW = savedRowW ? cleanWeights(savedRowW, row.options.length) : defaultWeights(row.options);
                    var updateRow = function () {
                        var vals = rw.map(function (x) { return parseWeight(x.value); });
                        var sum = vals.reduce(function (a, b) { return a + b; }, 0);
                        rp.forEach(function (sp, k) {
                            sp.textContent = sum > 0 ? (vals[k] / sum * 100).toFixed(0) + '%' : '随机';
                        });
                    };
                    for (var oi = 0; oi < cols; oi++) {
                        var cell = mkCell(86);
                        cell.style.cssText = 'flex:0 0 86px;min-width:0;display:flex;flex-direction:column;align-items:center';
                        if (oi < row.options.length) {
                            var inp = numberInput(defW[oi], 0, 999);
                            inp.style.width = '56px';
                            var sp = document.createElement('span');
                            sp.style.cssText = 'font-size:11px;color:#8c959f;margin-top:1px';
                            inp.title = row.options[oi];
                            inp.addEventListener('input', updateRow);
                            rw.push(inp);
                            rp.push(sp);
                            cell.appendChild(inp);
                            cell.appendChild(sp);
                        } else {
                            cell.appendChild(document.createTextNode('—'));
                        }
                        r.appendChild(cell);
                    }
                    updateRow();
                    mInputs.push(rw);
                    mPcts.push(rp);
                    grid.appendChild(r);
                });
                wrap.appendChild(grid);
                card.appendChild(wrap);
                refs.push({ q: q, matrixInputs: mInputs });
            } else if (q.kind === 'slider') {
                var savedS = (saved.slider && saved.slider[q.topic]) || null;
                var srow = document.createElement('div');
                srow.style.cssText = 'display:flex;align-items:center;gap:8px;margin:4px 0;color:#57606a;font-size:13px;flex-wrap:wrap';
                srow.appendChild(document.createTextNode('随机取值从'));
                var sstep = q.isDecimal ? 0.01 : 1;
                var minInp2 = numberInput(savedS && isFinite(Number(savedS.min)) ? savedS.min : q.min, q.min, q.max, sstep);
                srow.appendChild(minInp2);
                srow.appendChild(document.createTextNode('到'));
                var maxInp2 = numberInput(savedS && isFinite(Number(savedS.max)) ? savedS.max : q.max, q.min, q.max, sstep);
                srow.appendChild(maxInp2);
                srow.appendChild(document.createTextNode('（页面范围 ' + q.min + ' ~ ' + q.max + '，每份在该区间内随机）'));
                card.appendChild(srow);
                refs.push({ q: q, sliderMin: minInp2, sliderMax: maxInp2 });
            } else if (q.kind === 'text') {
                var savedT = (saved.text && saved.text[q.topic]) || (TEXT_ANSWERS[q.topic] || []);
                var ta = document.createElement('textarea');
                ta.rows = 2;
                ta.placeholder = '每行一个候选答案，例如：\n无\n暂无建议';
                ta.style.cssText = 'width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #d0d7de;border-radius:6px;font:13px/1.5 inherit;resize:vertical';
                ta.value = savedT.join('\n');
                card.appendChild(ta);
                refs.push({ q: q, ta: ta });
            } else {
                var note = document.createElement('div');
                note.style.cssText = 'color:#9a6700;font-size:12px';
                note.textContent = '（该题型暂不支持自动作答，提交时会跳过）';
                card.appendChild(note);
            }
            body.appendChild(card);
        });
        panel.appendChild(body);

        var foot = document.createElement('div');
        foot.style.cssText = 'padding:12px 18px;border-top:1px solid #e5e7eb;display:flex;gap:10px;justify-content:flex-end;background:#f6f8fa';
        var btnUniform = makeButton('全部重置为均匀随机', false);
        var btnCancel = makeButton('取消', false);
        var btnSave = makeButton('保存设置并开始自动答题', true);
        foot.appendChild(btnUniform);
        foot.appendChild(btnCancel);
        foot.appendChild(btnSave);
        panel.appendChild(foot);
        overlay.appendChild(panel);

        function collect() {
            var cfg = { single: {}, multi: {}, text: {}, select: {}, matrix: {}, slider: {} };
            refs.forEach(function (r) {
                if (r.q.kind === 'single') {
                    cfg.single[r.q.topic] = r.weights.map(function (i) { return parseWeight(i.value); });
                } else if (r.q.kind === 'multi') {
                    var n = r.q.options.length;
                    var min = Math.round(parseFloat(r.min.value) || 1);
                    var max = Math.round(parseFloat(r.max.value) || min);
                    min = Math.max(1, Math.min(n, min));
                    max = Math.max(min, Math.min(n, max));
                    cfg.multi[r.q.topic] = {
                        w: r.weights.map(function (i) { return parseWeight(i.value); }),
                        min: min,
                        max: max
                    };
                } else if (r.q.kind === 'select') {
                    cfg.select[r.q.topic] = r.weights.map(function (i) { return parseWeight(i.value); });
                } else if (r.q.kind === 'matrix') {
                    cfg.matrix[r.q.topic] = {
                        rows: r.matrixInputs.map(function (row) {
                            return row.map(function (i) { return parseWeight(i.value); });
                        })
                    };
                } else if (r.q.kind === 'slider') {
                    var lo = parseFloat(r.sliderMin.value);
                    var hi = parseFloat(r.sliderMax.value);
                    if (!isFinite(lo)) lo = r.q.min;
                    if (!isFinite(hi)) hi = r.q.max;
                    lo = Math.max(r.q.min, Math.min(r.q.max, lo));
                    hi = Math.max(r.q.min, Math.min(r.q.max, hi));
                    if (lo > hi) { var t = lo; lo = hi; hi = t; }
                    cfg.slider[r.q.topic] = { min: lo, max: hi };
                } else if (r.q.kind === 'text') {
                    cfg.text[r.q.topic] = r.ta.value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
                }
            });
            return cfg;
        }

        btnUniform.addEventListener('click', function () {
            refs.forEach(function (r) {
                if (r.weights) r.weights.forEach(function (i) { i.value = '1'; });
                if (r.matrixInputs) r.matrixInputs.forEach(function (row) { row.forEach(function (i) { i.value = '1'; }); });
                if (r.min) r.min.value = String(r.q.options.length <= 2 ? 1 : 2);
                if (r.max) r.max.value = String(r.q.options.length <= 2 ? 1 : Math.min(4, r.q.options.length - 1));
                if (r.sliderMin) r.sliderMin.value = String(r.q.min);
                if (r.sliderMax) r.sliderMax.value = String(r.q.max);
                if (r.update) r.update();
            });
        });
        btnSave.addEventListener('click', function () {
            saveConfig(collect());
            closeConfigPanel();
            location.reload();
        });
        btnCancel.addEventListener('click', function () {
            closeConfigPanel();
            pause('未开始自动答题（未保存题目设置）');
        });

        (document.body || document.documentElement).appendChild(overlay);
    }

    function ensureGear(getQuestions) {
        if (document.getElementById(GEAR_ID)) return;
        var g = document.createElement('button');
        g.id = GEAR_ID;
        g.type = 'button';
        g.textContent = '⚙ 题目设置';
        g.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483645;background:#24292f;color:#fff;border:0;border-radius:18px;padding:7px 14px;font:13px system-ui,sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.3)';
        g.addEventListener('click', function () {
            if (busy) return;
            if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
            openConfigPanel(getQuestions(), loadConfig() || {});
        });
        (document.body || document.documentElement).appendChild(g);
    }

    // ======== 分页 ========
    function visibleFieldset() {
        var sets = all('fieldset.fieldset');
        for (var i = 0; i < sets.length; i++) if (visible(sets[i])) return sets[i];
        return null;
    }
    function pageReady() {
        var next = document.getElementById('divNext');
        var sub = document.getElementById('divSubmit');
        var hasField = all('#form1 .field').some(visible);
        return hasField && ((sub && visible(sub)) || (next && visible(next)));
    }
    function firstVisibleLayer() {
        return all('.layui-layer').filter(visible)[0];
    }

    // 逐页填完，最后一页填完后回调 done()
    function fillLoop(cfg, done) {
        var guard = 0;
        (function step() {
            if (++guard > 30) { pause('分页过多，已停止'); return; }
            fillAll(cfg);
            var next = document.getElementById('divNext');
            var sub = document.getElementById('divSubmit');
            if (next && visible(next) && !(sub && visible(sub))) {
                var before = visibleFieldset();
                var link = next.querySelector('a') || next;
                link.click();
                waitFor(function () {
                    return visibleFieldset() !== before || (sub && visible(sub)) || !!firstVisibleLayer();
                }, 8000, function () {
                    var layer = firstVisibleLayer();
                    if (layer && visibleFieldset() === before) {
                        pause('问卷星提示：' + textOf(layer).slice(0, 50) + respInfo());
                        return;
                    }
                    step();
                }, function () {
                    pause('等待下一页加载超时');
                }, 150);
                return;
            }
            done();
        })();
    }

    // ======== 提交与结果判断 ========
    var clickedLayers = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
    var busy = false;          // 正在提交/等待验证时不允许打开设置面板
    var pendingTimer = null;   // 填完后等待提交的定时器

    function checkOutcome() {
        var txt = ((document.getElementById('ValError') || {}).textContent || '') + ' ' +
                  ((document.getElementById('captchaTit') || {}).textContent || '');
        if (txt.indexOf('提交成功') >= 0) return { type: 'success' };

        var layer = firstVisibleLayer();
        if (layer) {
            var t = textOf(layer);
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
        busy = true;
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
                busy = false;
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
                busy = false;
                pause(r.msg + respInfo());
                return;
            }

            var limit = verifying ? 300000 : 20000;
            if (Date.now() - start > limit) {
                clearInterval(timer);
                busy = false;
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

        waitFor(pageReady, 15000, function () {
            var startBtn = document.getElementById('cgstartbutton');
            if (startBtn && visible(startBtn)) startBtn.click();

            ensureGear(function () { return detectSurvey(); });
            var cfg = loadConfig();
            if (!cfg) {
                // 第一次打开这份问卷：先检测题目，让用户配置随机概率和主观题答案
                var questions = detectSurvey();
                setBanner('已检测到 ' + questions.length + ' 道题，请在弹出的面板里设置后开始…', false);
                openConfigPanel(questions, {});
                return;
            }
            fillLoop(cfg, function () {
                var delay = randint(MIN_DELAY, MAX_DELAY);
                setBanner('已自动填完，' + (delay / 1000).toFixed(1) + ' 秒后自动提交…', false);
                pendingTimer = setTimeout(function () { pendingTimer = null; submit(); }, delay);
            });
        }, function () {
            pause('等待页面加载超时');
        });
    })();
})();
