/**
 * 慢岛 · 付款弹层
 *
 * 代替以前「页面里嵌一张收款码图片，让顾客自己保存到相册再扫码」的做法。
 *
 * 现在点一下「付款」就从底部弹出这个面板：
 *   - 二维码放大到能长按识别的尺寸，微信里长按 → 识别图中二维码 → 直接进付款页
 *   - 手机浏览器（微信外）额外给一个「直接打开微信/支付宝付款」的按钮，一步跳 App
 *   - 金额大字显示，可一键复制，付款时直接粘给收款方
 *   - 付完在同一层里填单号提交，不用跳来跳去
 *
 * 用法：
 *   MandaoPay.open({
 *     amountText: '56',
 *     subtitle: '订单 A032 · 慢岛',
 *     onSubmitProof: function (code) {
 *       return MandaoShop.claimPaid(orderId, code);   // 返回 { ok, msg }
 *     }
 *   });
 *   MandaoPay.close();
 */
(function (global) {
  'use strict';

  var CFG = global.MANDAO_SHOP_CONFIG || {};
  var STORE_KEY = 'mandao_pay_method_v1';

  var UA = (global.navigator && global.navigator.userAgent) || '';
  var IS_WECHAT = /MicroMessenger/i.test(UA);
  var IS_ALIPAY = /AlipayClient/i.test(UA);
  var IS_MOBILE = /Android|iPhone|iPad|iPod|HarmonyOS|Mobile/i.test(UA) &&
                  !/Windows NT|Macintosh/i.test(UA);
  // 微信内置浏览器会拦外部 App 跳转，所以在微信里只走「长按识别」
  var CAN_DEEPLINK = IS_MOBILE && !IS_WECHAT;

  var root = null;        // 弹层根节点
  var opts = null;        // 当前这次打开的配置
  var methodId = null;    // 当前选中的支付方式
  var lastFocus = null;   // 打开前的焦点，关闭时还回去
  var toastTimer = null;
  var submitting = false;

  /* ---------- 小工具 ---------- */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function methods() {
    var p = CFG.pay || {};
    var list = [];

    if (Array.isArray(p.methods)) {
      list = p.methods.filter(function (m) {
        return m && m.id && m.name && m.qr;
      });
    }
    if (!list.length && p.qr) {
      list = [{ id: 'default', name: '扫码支付', qr: p.qr, payee: '', link: '' }];
    }
    return list;
  }

  function findById(id) {
    var list = methods();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  function cur() {
    return findById(methodId) || methods()[0] || null;
  }

  /** 记住顾客上次选的支付方式 */
  function remember(id) {
    try { global.localStorage.setItem(STORE_KEY, id); } catch (e) {}
  }

  /**
   * 默认选哪个：
   *   在支付宝里 → 支付宝；在微信里 → 微信
   *   否则用上次选的；再否则用配置里的 default
   */
  function pickDefault() {
    var list = methods();
    if (!list.length) return null;

    if (IS_ALIPAY && findById('alipay')) return 'alipay';
    if (IS_WECHAT && findById('wechat')) return 'wechat';

    var saved = null;
    try { saved = global.localStorage.getItem(STORE_KEY); } catch (e) {}
    if (saved && findById(saved)) return saved;

    var def = (CFG.pay && CFG.pay['default']) || list[0].id;
    return findById(def) ? def : list[0].id;
  }

  /* ---------- 文案 ---------- */

  function qrHint(m) {
    if (IS_WECHAT) {
      return m.id === 'wechat'
        ? '长按二维码，选「识别图中二维码」即可付款'
        : '微信里打不开支付宝，切到「微信支付」长按识别';
    }
    if (CAN_DEEPLINK) {
      return '长按二维码识别，或点下面的按钮直接跳 App';
    }
    return '用手机相机或微信「扫一扫」扫描这个二维码';
  }

  function appButtonText(m) {
    if (IS_ALIPAY) return '在支付宝里继续付款';
    if (m.id === 'alipay') return '直接打开支付宝付款';
    if (m.id === 'wechat') return '直接打开微信付款';
    return '在 App 里打开';
  }

  /** 「直接跳 App」那一块（手机上才有） */
  function appSlotHtml(m) {
    if (!CAN_DEEPLINK || !m.link) return '';
    return '<button class="paysheet-app" type="button" data-open-app>' +
        esc(appButtonText(m)) + '</button>' +
      '<p class="paysheet-apptip" data-app-tip hidden>' +
        '没能直接打开？长按上面的二维码识别，一样可以付款。</p>';
  }

  /* ---------- 渲染 ---------- */

  function buildHtml() {
    var list = methods();
    var m = cur();

    if (!m) {
      return '<div class="paysheet-mask" data-mask>' +
        '<div class="paysheet" role="dialog" aria-modal="true" aria-label="付款">' +
          '<button class="paysheet-x" type="button" data-close aria-label="关闭">✕</button>' +
          '<div class="paysheet-empty">收款码还没设置<br>' +
            '<span>把微信/支付宝收款码图片放到 assets/ 下，' +
            '再在 shop-config.js 的 pay.methods 里填上文件名</span></div>' +
        '</div>' +
      '</div>';
    }

    var tabs = list.length > 1
      ? '<div class="paysheet-tabs" role="radiogroup" aria-label="支付方式">' +
          list.map(function (x) {
            var on = x.id === m.id;
            return '<button class="paysheet-tab' + (on ? ' is-on' : '') + '" type="button" ' +
              'role="radio" aria-checked="' + on + '" data-method="' + esc(x.id) + '">' +
              esc(x.name) + '</button>';
          }).join('') +
        '</div>'
      : '';

    return '<div class="paysheet-mask" data-mask>' +
      '<div class="paysheet" role="dialog" aria-modal="true" aria-labelledby="paysheetTitle" tabindex="-1">' +
        '<button class="paysheet-x" type="button" data-close aria-label="关闭">✕</button>' +

        '<div class="paysheet-head">' +
          '<h2 class="paysheet-title" id="paysheetTitle">' + esc(opts && opts.title || '付款') + '</h2>' +
          (opts && opts.subtitle
            ? '<p class="paysheet-sub">' + esc(opts.subtitle) + '</p>' : '') +
        '</div>' +

        '<div class="paysheet-amount">' +
          '<span class="paysheet-cur">¥</span>' +
          '<span class="paysheet-num">' + esc(opts && opts.amountText || '0') + '</span>' +
          '<button class="paysheet-copy" type="button" data-copy-amount ' +
            'title="复制金额">复制金额</button>' +
        '</div>' +

        tabs +

        '<div class="paysheet-qrbox">' +
          '<img class="paysheet-qr" src="' + esc(m.qr) + '" alt="' + esc(m.name) + '收款码" ' +
            'width="260" height="260" draggable="false">' +
          '<p class="paysheet-qrhint">' + esc(qrHint(m)) + '</p>' +
        '</div>' +

        (CAN_DEEPLINK ? '<div data-app-slot>' + appSlotHtml(m) + '</div>' : '') +

        '<div class="paysheet-proof">' +
          '<label class="paysheet-label" for="paysheetCode">付好了？把付款单号填进来</label>' +
          '<div class="paysheet-proofrow">' +
            '<input class="paysheet-input" id="paysheetCode" data-proof type="text" ' +
              'autocomplete="off" inputmode="text" ' +
              'maxlength="' + ((CFG.pay && CFG.pay.proofMax) || 40) + '" ' +
              'placeholder="账单详情里的交易单号">' +
            '<button class="paysheet-submit" type="button" data-submit>提交</button>' +
          '</div>' +
          '<p class="paysheet-proofhint">' +
            '微信：我 → 服务 → 钱包 → 账单 → 点开这笔 → 复制交易单号。<br>' +
            '支付宝：账单 → 点开这笔 → 复制订单号。' +
          '</p>' +
        '</div>' +

        '<p class="paysheet-foot">' +
          (m.payee ? '转给 ' + esc(m.payee) + ' · ' : '') +
          '个人收款码不会自动带金额，付款时请手动输入 ¥' + esc(opts && opts.amountText || '') +
        '</p>' +

        '<div class="paysheet-toast" data-toast role="status" aria-live="polite"></div>' +
      '</div>' +
    '</div>';
  }

  function mount() {
    if (root) return root;
    root = document.createElement('div');
    root.className = 'paysheet-host';
    // 事件只在挂载时绑一次。面板内容会反复重绘，绑在 root 上会被叠成多份。
    root.addEventListener('click', onRootClick);
    document.body.appendChild(root);
    return root;
  }

  function renderSheet() {
    var host = mount();
    host.innerHTML = buildHtml();
    bind();
    return host;
  }

  /**
   * 只换掉跟支付方式有关的那几块，不重绘整个面板。
   * （整块重绘会把 mask 的 is-on 弄丢，面板会闪一下甚至整层透明）
   */
  function syncMethodDom() {
    if (!root) return;
    var m = cur();
    if (!m) return;

    Array.prototype.forEach.call(root.querySelectorAll('[data-method]'), function (b) {
      var on = b.getAttribute('data-method') === m.id;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });

    var img = root.querySelector('.paysheet-qr');
    if (img) {
      img.src = m.qr;
      img.alt = m.name + '收款码';
    }

    var hint = root.querySelector('.paysheet-qrhint');
    if (hint) hint.textContent = qrHint(m);

    var foot = root.querySelector('.paysheet-foot');
    if (foot) {
      foot.textContent = (m.payee ? '转给 ' + m.payee + ' · ' : '') +
        '个人收款码不会自动带金额，付款时请手动输入 ¥' +
        ((opts && opts.amountText) || '');
    }

    var slot = root.querySelector('[data-app-slot]');
    if (slot) slot.innerHTML = appSlotHtml(m);
  }

  /** root 上的事件委托，只绑一次 */
  function onRootClick(e) {
    var t = e.target;

    if (t.closest('[data-close]')) { close(); return; }

    var tab = t.closest('[data-method]');
    if (tab) {
      methodId = tab.getAttribute('data-method');
      remember(methodId);
      syncMethodDom();
      return;
    }

    if (t.closest('[data-copy-amount]')) {
      copyText(opts && opts.amountText || '', '金额已复制');
      return;
    }

    if (t.closest('[data-open-app]')) { openApp(); return; }

    if (t.closest('[data-submit]')) { submitProof(); return; }
  }

  /* ---------- 交互 ---------- */

  function toast(msg) {
    if (!root) return;
    var el = root.querySelector('[data-toast]');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('is-on');
    }, 2200);
  }

  function copyText(text, okMsg) {
    var done = function () { toast(okMsg || '已复制'); };
    var fail = function () { toast('复制失败，请长按选择：' + text); };

    if (global.navigator && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(String(text)).then(done).catch(fail);
      return;
    }
    // 老浏览器兜底
    try {
      var ta = document.createElement('textarea');
      ta.value = String(text);
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand && document.execCommand('copy');
      document.body.removeChild(ta);
      ok ? done() : fail();
    } catch (e) {
      fail();
    }
  }

  /** 跳 App。跳不走就提示长按识别 */
  function openApp() {
    var m = cur();
    if (!m || !m.link) return;

    var stillHere = true;
    var onVis = function () {
      if (document.hidden) stillHere = false;
    };
    document.addEventListener('visibilitychange', onVis);

    try { global.location.href = m.link; } catch (e) {}

    setTimeout(function () {
      document.removeEventListener('visibilitychange', onVis);
      if (!stillHere || document.hidden) return;
      var tip = root && root.querySelector('[data-app-tip]');
      if (tip) tip.hidden = false;
    }, 1600);
  }

  function submitProof() {
    if (submitting) return;

    var input = root.querySelector('[data-proof]');
    var code = input ? String(input.value || '').trim() : '';

    if (!code) {
      toast('请先填写付款单号');
      if (input) input.focus();
      return;
    }

    if (!opts || typeof opts.onSubmitProof !== 'function') {
      close();
      return;
    }

    var btn = root.querySelector('[data-submit]');
    submitting = true;
    if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }

    function settle(res) {
      submitting = false;
      if (btn) { btn.disabled = false; btn.textContent = '提交'; }

      if (!res || res.ok !== false) {
        if (res && res.msg) toast(res.msg);
        var done = opts && opts.onDone;
        close();
        if (typeof done === 'function') done(res);
        return;
      }
      toast(res.msg || '提交失败，再试一次');
    }

    var out;
    try {
      out = opts.onSubmitProof(code);
    } catch (e) {
      settle({ ok: false, msg: '出错了：' + (e && e.message || e) });
      return;
    }

    if (out && typeof out.then === 'function') {
      out.then(settle, function (e) {
        settle({ ok: false, msg: '网络出错，再试一次' });
      });
    } else {
      settle(out);
    }
  }

  function bind() {
    var mask = root.querySelector('[data-mask]');
    if (!mask) return;

    // 点遮罩关闭（点面板本身不关）
    mask.addEventListener('click', function (e) {
      if (e.target === mask) close();
    });

    var input = root.querySelector('[data-proof]');
    if (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); submitProof(); }
      });
    }
  }

  function onKeydown(e) {
    if (e.key === 'Escape') close();
  }

  /* ---------- 开关 ---------- */

  function open(conf) {
    opts = conf || {};
    if (opts.method && findById(opts.method)) {
      methodId = opts.method;
    } else {
      methodId = pickDefault();
    }

    lastFocus = document.activeElement;
    mount();
    root.innerHTML = buildHtml();
    bind();

    // 下一帧加上 is-on 才有过渡动画
    var mask = root.querySelector('[data-mask]');
    if (mask) {
      void mask.offsetWidth;
      mask.classList.add('is-on');
    }

    document.documentElement.classList.add('is-paysheet-open');
    document.addEventListener('keydown', onKeydown);

    var panel = root.querySelector('.paysheet');
    if (panel) {
      setTimeout(function () { panel.focus(); }, 60);
    }
    return root;
  }

  function close() {
    if (!root) return;
    var mask = root.querySelector('[data-mask]');
    document.removeEventListener('keydown', onKeydown);
    document.documentElement.classList.remove('is-paysheet-open');

    var after = function () {
      if (root) root.innerHTML = '';
      opts = null;
      submitting = false;
      if (lastFocus && lastFocus.focus) {
        try { lastFocus.focus(); } catch (e) {}
      }
      lastFocus = null;
    };

    if (mask) {
      mask.classList.remove('is-on');
      setTimeout(after, 200);
    } else {
      after();
    }
  }

  global.MandaoPay = {
    open: open,
    close: close,
    methods: methods,
    isWeChat: IS_WECHAT,
    isAlipay: IS_ALIPAY,
    isMobile: IS_MOBILE
  };

})(window);
