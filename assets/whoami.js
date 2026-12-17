/**
 * 慢岛 · 导航右上角那个「登录 / 我的」
 *
 * 每个页面的导航最后都有一个 .nav-auth。这个脚本只做一件事：
 *   没登录  → 显示「登录」，点到 login.html
 *   登录了  → 显示「我的」（或者你的名字），点到 member.html
 *             后面点一个小点：偏暖＝登录了还不是会员，绿＝会员有效
 *
 * 它不发任何请求，也不依赖别的脚本，只读本地已经存好的东西：
 *   mandao_acct_v1    上次会员页查到的账户摘要
 *   mandao_session_v1 单机模式的登录记录
 * 所以后端挂了、断网了，导航也不会卡住或者闪一下。
 * 首页这种连 shop-core 都没加载的页面也能正常显示。
 */
(function (global) {
  'use strict';

  var ACCT_KEY = 'mandao_acct_v1';     // 与 assets/backend.js 里的同一个键
  var SHOP_SESSION = 'mandao_session_v1';
  var SHOP_MEMBER = 'mandao_member_v1';

  function ls(key) {
    try {
      var raw = global.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function fromAccount(a) {
    if (!a) return null;
    // 邮箱登录的人没有手机号，别因为缺 phone 就当成没登录
    if (!a.id && !a.email && !a.phone) return null;
    var active = a.status === 'active';
    return {
      on: true,
      member: active,
      name: a.name || '',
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

    // ③ 后端在页面上：它说登录着就显示登录，说没登录就到此为止
    //    （别再去看下面单机模式的老键，那是早期版本留下的，可能是过期的记录）
    if (B && typeof B.loggedIn === 'function') {
      return B.loggedIn() ? { on: true, member: false, name: '', label: '已登录' } : null;
    }

    // ④ 页面没加载后端脚本（纯静态页）：退回单机模式的老记录
    var sess = ls(SHOP_SESSION);
    if (sess) {
      var m = ls(SHOP_MEMBER) || {};
      return {
        on: true,
        member: !!m.active,
        name: m.name || '',
        label: m.active ? '会员有效' : '已登录'
      };
    }

    return null;
  }

  /** 文字单独放一个 span，免得改文案时把后面的小点冲掉 */
  function ensureText(el) {
    var t = el.querySelector('.nav-auth-text');
    if (t) return t;

    Array.prototype.slice.call(el.childNodes).forEach(function (n) {
      if (n.nodeType === 3) el.removeChild(n);
    });

    t = document.createElement('span');
    t.className = 'nav-auth-text';
    el.insertBefore(t, el.firstChild);
    return t;
  }

  function paint() {
    var who = pick();
    var el = document.querySelector('.site-nav .nav-auth') ||
             document.querySelector('.nav-auth');
    if (!el) return;

    var label = ensureText(el);
    var dot = el.querySelector('.who-dot');

    if (!who || !who.on) {
      el.setAttribute('href', 'login.html');
      label.textContent = '登录';
      el.classList.remove('is-in', 'is-member');
      el.removeAttribute('title');
      el.removeAttribute('aria-label');
      if (dot) dot.parentNode.removeChild(dot);
      return;
    }

    el.setAttribute('href', 'member.html');
    label.textContent = who.name || '我的';
    el.classList.add('is-in');
    el.classList.toggle('is-member', !!who.member);

    el.setAttribute('title', who.label);
    el.setAttribute('aria-label', '会员 · ' + who.label);

    if (!dot) {
      dot = document.createElement('i');
      dot.setAttribute('aria-hidden', 'true');
      el.appendChild(dot);
    }
    dot.className = 'who-dot' + (who.member ? ' is-member' : '');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', paint);
  } else {
    paint();
  }

  // 会员页查到资料后会派一个事件过来，这时候把点换成会员色
  global.addEventListener('mandao:account', paint);

})(window);
