// ==UserScript==
// @name         问卷星自动答题（v.wjx.cn 新版页面）
// @namespace    https://github.com/claycleayn/-
// @version      1.1.0
// @description  适配 v.wjx.cn/vm/ 新版问卷页面：检测题目并让你配置每题选项的随机概率与主观题答案 → 自动作答 → 提交 → 成功后自动返回重填；遇到安全校验时协助弹出验证码并在验证通过后自动继续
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

    // ======== 题目检测 ========
    // 返回数组：[{ topic, title, kind, typeName, options?, optionEls?, selectEl?, optOffset?, input? }]
    // kind: single(单选) / multi(多选) / select(下拉) / text(填空) / unknown
    function detectSurvey() {
        var out = [];
        all('#form1 .field').forEach(function (field) {
            var m = /^div(\d+)$/.exec(field.id || '');
            var topic = parseInt(field.getAttribute('topic'), 10) || (m ? parseInt(m[1], 10) : 0);
            if (!topic) return;

            var titleEl = field.querySelector('.topichtml');
            var title = titleEl ? titleEl.textContent.replace(/\s+/g, ' ').trim() : ('第 ' + topic + ' 题');
            var radios = all('.ui-radio', field).filter(visible);
            var checks = all('.ui-checkbox', field).filter(visible);
            var input = field.querySelector('textarea, input[type=text], input[type=number], input[type=email], input[type=tel]');
            var sel = field.querySelector('select');

            var q = { topic: topic, title: title, field: field };
            if (radios.length) {
                q.kind = 'single';
                q.typeName = '单选';
                q.optionEls = radios.map(function (r) { return r.querySelector('.label') || r; });
                q.options = q.optionEls.map(function (el) { return (el.textContent || '').replace(/\s+/g, ' ').trim(); });
            } else if (checks.length) {
                q.kind = 'multi';
                q.typeName = '多选';
                q.optionEls = checks.map(function (r) { return r.querySelector('.label') || r; });
                q.options = q.optionEls.map(function (el) { return (el.textContent || '').replace(/\s+/g, ' ').trim(); });
            } else if (sel && sel.options.length > 1) {
                q.kind = 'select';
                q.typeName = '下拉';
                q.selectEl = sel;
                var opts = Array.prototype.slice.call(sel.options);
                if (opts.length > 2 && /请选择|^--|^$/.test((opts[0].textContent || '').trim())) opts = opts.slice(1);
                q.optOffset = sel.options.length - opts.length;
                q.options = opts.map(function (o) { return (o.textContent || '').replace(/\s+/g, ' ').trim(); });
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

    function defaultWeights(q) {
        // 默认均匀随机；带「只选此项」的互斥选项默认权重 0
        var w = q.options.map(function (t) { return t.indexOf('只选此项') >= 0 ? 0 : 1; });
        if (!w.some(function (x) { return x > 0; })) w = q.options.map(function () { return 1; });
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

    function fillAll(cfg) {
        cfg = cfg || {};
        var skipped = [];
        detectSurvey().forEach(function (q) {
            if (q.kind === 'single') {
                var savedW = cfg.single && cfg.single[q.topic];
                var w = savedW && savedW.length === q.options.length ? cleanWeights(savedW, q.options.length) : defaultWeights(q);
                var idx = pickWeightedIndex(w);
                if (idx < 0) idx = randint(0, q.options.length - 1);
                if (q.optionEls[idx]) q.optionEls[idx].click();
                else skipped.push(q.topic);
            } else if (q.kind === 'multi') {
                var n = q.options.length;
                var mc = cfg.multi && cfg.multi[q.topic];
                var weights = mc && mc.w && mc.w.length === n ? cleanWeights(mc.w, n) : defaultWeights(q);
                var defMin = n <= 2 ? 1 : 2;
                var defMax = n <= 2 ? 1 : Math.min(4, n - 1);
                var minSel = mc && mc.min ? parseInt(mc.min, 10) : defMin;
                var maxSel = mc && mc.max ? parseInt(mc.max, 10) : defMax;
                if (!isFinite(minSel) || minSel < 1) minSel = defMin;
                if (!isFinite(maxSel) || maxSel < 1) maxSel = defMax;
                minSel = Math.max(1, Math.min(minSel, n));
                maxSel = Math.max(minSel, Math.min(maxSel, n));
                var cnt = randint(minSel, maxSel);
                var remaining = q.options.map(function (_, i) { return i; });
                while (cnt > 0 && remaining.length) {
                    var rw = remaining.map(function (i) { return weights[i]; });
                    var pos = pickWeightedIndex(rw);
                    if (pos < 0) pos = randint(0, remaining.length - 1);
                    var oi = remaining.splice(pos, 1)[0];
                    q.optionEls[oi].click();
                    cnt--;
                }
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

    // ======== 题目检测与设置面板 ========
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
    function numberInput(value, min, max) {
        var inp = document.createElement('input');
        inp.type = 'number';
        inp.min = String(min);
        inp.max = String(max);
        inp.step = '1';
        inp.value = String(value);
        inp.style.cssText = 'width:56px;padding:2px 6px;border:1px solid #d0d7de;border-radius:4px;text-align:right;margin:0 2px';
        return inp;
    }

    // questions: detectSurvey() 的结果；saved: 之前保存的设置（可为空对象）
    function openConfigPanel(questions, saved) {
        closeConfigPanel();
        saved = saved || {};
        var overlay = document.createElement('div');
        overlay.id = CFG_OVERLAY_ID;
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483646;display:flex;align-items:center;justify-content:center;font:14px/1.5 system-ui,sans-serif;color:#1f2328';
        var panel = document.createElement('div');
        panel.style.cssText = 'background:#fff;border-radius:10px;width:min(780px,94vw);max-height:88vh;display:flex;flex-direction:column;box-shadow:0 8px 40px rgba(0,0,0,.35);overflow:hidden';

        var head = document.createElement('div');
        head.style.cssText = 'padding:14px 18px;border-bottom:1px solid #e5e7eb';
        var h = document.createElement('div');
        h.style.cssText = 'font-size:16px;font-weight:600';
        h.textContent = '问卷星自动答题 · 题目检测（共 ' + questions.length + ' 题）';
        var tip = document.createElement('div');
        tip.style.cssText = 'color:#57606a;font-size:12px;margin-top:4px';
        tip.textContent = '选择题：给每个选项填权重（相对数值，0=从不选），右侧显示该选项被选中的概率；主观题：每行一个候选答案，每份随机取一行（留空默认填「' + DEFAULT_TEXT + '」）。设置按问卷地址保存在本机浏览器。';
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
                    : (isSelect ? q.options.map(function () { return 1; }) : defaultWeights(q));
                var rows = [];
                var pctSpans = [];
                var update = function () {
                    var vals = rows.map(function (r) { var v = parseFloat(r.value); return isFinite(v) && v > 0 ? v : 0; });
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
            var cfg = { single: {}, multi: {}, text: {}, select: {} };
            refs.forEach(function (r) {
                if (r.q.kind === 'single') {
                    cfg.single[r.q.topic] = r.weights.map(function (i) { var v = parseFloat(i.value); return isFinite(v) && v > 0 ? v : 0; });
                } else if (r.q.kind === 'multi') {
                    var n = r.q.options.length;
                    var min = Math.round(parseFloat(r.min.value) || 1);
                    var max = Math.round(parseFloat(r.max.value) || min);
                    min = Math.max(1, Math.min(n, min));
                    max = Math.max(min, Math.min(n, max));
                    cfg.multi[r.q.topic] = {
                        w: r.weights.map(function (i) { var v = parseFloat(i.value); return isFinite(v) && v > 0 ? v : 0; }),
                        min: min,
                        max: max
                    };
                } else if (r.q.kind === 'select') {
                    cfg.select[r.q.topic] = r.weights.map(function (i) { var v = parseFloat(i.value); return isFinite(v) && v > 0 ? v : 0; });
                } else if (r.q.kind === 'text') {
                    cfg.text[r.q.topic] = r.ta.value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
                }
            });
            return cfg;
        }

        btnUniform.addEventListener('click', function () {
            refs.forEach(function (r) {
                if (r.weights) r.weights.forEach(function (i) { i.value = '1'; });
                if (r.min) r.min.value = String(r.q.options.length <= 2 ? 1 : 2);
                if (r.max) r.max.value = String(r.q.options.length <= 2 ? 1 : Math.min(4, r.q.options.length - 1));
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

    // ======== 提交与结果判断 ========
    var clickedLayers = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
    var busy = false;          // 正在提交/等待验证时不允许打开设置面板
    var pendingTimer = null;   // 填完后等待提交的定时器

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

        waitFor(function () {
            var d = document.getElementById('divSubmit');
            var btn = document.getElementById('ctlNext');
            return d && visible(d) && btn && visible(btn) && all('#form1 .field').length > 0;
        }, 15000, function () {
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
            fillAll(cfg);
            var delay = randint(MIN_DELAY, MAX_DELAY);
            setBanner('已自动填完，' + (delay / 1000).toFixed(1) + ' 秒后自动提交…', false);
            pendingTimer = setTimeout(function () { pendingTimer = null; submit(); }, delay);
        }, function () {
            pause('等待页面加载超时');
        });
    })();
})();
