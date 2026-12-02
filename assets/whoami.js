/**
 * 慢岛 · 导航上的「我是谁」小点
 *
 * 每个页面的导航里都有一个「我的」。这个脚本只做一件事：
 * 在那个链接后面点一个小点。
 *   偏暖的（clay）＝登录了，还不是会员
 *   绿的（moss）  ＝会员有效
 *
 * 它不发任何请求，也不依赖别的脚本，只读本地已经存好的东西：
 *   mandao_acct_v1   上次「我的」页面查到的账户摘要
 *   mandao_session_v1 单机模式的登录记录
 * 所以后端挂了、断网了，导航也不会卡住或者闪一下。
 * 首页这种连 shop-core 都没加载的页面也能正常显示。
 */
(function (global) {
  'use strict';

  var ACCT_KEY = 'mandao_acct_v1';     // 与 assets/backend.js 里的同一个键
  var SHOP_SESSION = 'mandao_session_v1';
  var SHOP_MEMBER = 'mandao_member_v1';
  var DONE = 'data-who';

  function ls(key) {
    try {
      var raw = global.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function fromAccount(a) {
    if (!a || !a.phone) return null;
    var active = a.status === 'active';
    return {
      on: true,
      member: active,
      label: active
        ? '会员有效' + (a.expires_at ? ' · 至 ' + String(a.expires_at).slice(0, 10) : '')
        : (a.name ? '已登录 · ' + a.name : '已登录')
    };
  }

  function pick() {
    var B = global.MandaoBackend;

    // ① 后端页面留下的摘要（最准）
    if (B && typeof B.cachedAccount === 'function') {
      var a = B.cachedAccount();
      if (a) return fromAccount(a);
    }

    // ② 没有后端脚本的页面（首页等）：直接读同一个键
    var raw = ls(ACCT_KEY);
    if (raw) return fromAccount(raw);

    // ③ 后端说了登录着，但还没查过资料
    if (B && typeof B.loggedIn === 'function' && B.loggedIn()) {
      return { on: true, member: false, label: '已登录' };
    }

    // ④ 退回单机模式
    var sess = ls(SHOP_SESSION);
    if (sess) {
      var m = ls(SHOP_MEMBER) || {};
      return {
        on: true,
        member: !!m.active,
        label: m.active ? '会员有效' : '已登录'
      };
    }

    return null;
  }

  function links() {
    return document.querySelectorAll(
      '.site-nav a[href="account.html"], .footer-links a[href="account.html"]'
    );
  }

  function paint() {
    var who = pick();
    var all = links();

    if (!who || !who.on) {
      // 退出登录之后把点收回去
      Array.prototype.forEach.call(all, function (a) {
        var dot = a.querySelector('.who-dot');
        if (dot) dot.parentNode.removeChild(dot);
        a.removeAttribute(DONE);
        a.removeAttribute('title');
        a.removeAttribute('aria-label');
      });
      return;
    }

    Array.prototype.forEach.call(all, function (a) {
      a.setAttribute(DONE, '1');
      a.setAttribute('title', who.label);
      a.setAttribute('aria-label', '我的 · ' + who.label);

      var dot = a.querySelector('.who-dot');
      if (!dot) {
        dot = document.createElement('i');
        dot.setAttribute('aria-hidden', 'true');
        a.appendChild(dot);
      }
      dot.className = 'who-dot' + (who.member ? ' is-member' : '');
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', paint);
  } else {
    paint();
  }

  // 「我的」页查到资料后会派一个事件过来，这时候把点换成会员色
  global.addEventListener('mandao:account', paint);

})(window);
