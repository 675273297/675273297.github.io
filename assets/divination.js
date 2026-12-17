/**
 * 慢岛 · 占卜模块公共部分
 *
 * 管三件事：
 *   1. 会员判定（游客能看，会员能玩完整解读）
 *   2. 占卜记录（本地存一份，登录了再往 Supabase 写一份）
 *   3. 一点点小工具
 *
 * 记录结构（对上 public.divinations 表）：
 *   { kind: 'zhouyi' | 'tarot', question, summary, payload }
 */
(function (global) {
  'use strict';

  var KEY = 'mandao_divine_v1';
  var MAX_LOCAL = 200;

  // 云端登录态缓存
  var cloud = { checked: false, on: false, profile: null, member: null, account: null, error: '' };

  /* ---------- 小工具 ---------- */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function read(key, fallback) {
    try {
      var raw = global.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }

  function write(key, val) {
    try { global.localStorage.setItem(key, JSON.stringify(val)); return true; }
    catch (e) { return false; }
  }

  function uid() {
    return 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function fmtTime(ts) {
    var d = new Date(ts);
    function p(n) { return n < 10 ? '0' + n : String(n); }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /* ---------- 启动：先把云端登录态查清楚 ---------- */

  /**
   * 页面加载时调一次。没有配置后端、或者没登录，会立刻回调。
   *   D.init(function () { render(); });
   */
  function init(cb) {
    cb = cb || function () {};
    var B = global.MandaoBackend;

    if (!B || !B.configured || !B.loggedIn()) {
      cloud.checked = true;
      cb();
      return;
    }

    B.ensureSession()
      .then(function (s) {
        if (!s) return null;
        return B.myAccount().then(function (a) {
          if (!a) return null;
          return {
            profile: { id: a.id, email: a.email || '', phone: a.phone, name: a.name, role: a.role },
            account: a
          };
        });
      })
      .then(function (res) {
        if (res) {
          cloud.on = true;
          cloud.profile = res.profile;
          cloud.account = res.account;
          cloud.member = res.account;
        }
      })
      .catch(function (e) {
        cloud.error = (e && e.message) || '云端没连上';
      })
      .then(function () {
        cloud.checked = true;
        cb();
      });
  }

  /* ---------- 会员 ---------- */

  /** 本地那份会员状态（单机模式） */
  function localMe() {
    var Shop = global.MandaoShop;
    if (!Shop || typeof Shop.getMember !== 'function') {
      return { loggedIn: false, active: false, status: '', name: '', phone: '', cardNo: '', expiresAtText: '' };
    }
    var m = Shop.getMember();
    var session = typeof Shop.getSession === 'function' ? Shop.getSession() : null;
    return {
      loggedIn: !!session,
      active: !!m.active,
      status: m.status || '',
      name: m.name || (session && session.name) || '',
      phone: m.phone || (session && session.phone) || '',
      cardNo: m.cardNo || '',
      expiresAtText: m.expiresAtText || ''
    };
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  /**
   * 本机这份记录归谁。
   * 以前拿手机号认人，邮箱登录之后手机号可能一直是空的，
   * 所以改成：登录了就用账号 id，没登录才退回本地会话。
   */
  function ownerKey() {
    var p = cloud.on && cloud.profile;
    if (p && p.id) return 'u:' + p.id;

    var Shop = global.MandaoShop;
    var s = (Shop && typeof Shop.getSession === 'function') ? Shop.getSession() : null;
    if (s && (s.phone || s.name)) return 'l:' + (s.phone || s.name);

    return '';
  }

  /** 本地自动起的占位名（「岛民0002」）不算名字 */
  function realName(s) {
    s = String(s || '').trim();
    if (!s) return '';
    if (/^岛民\d{3,4}$/.test(s)) return '';
    return s;
  }

  /** 2027-12-02 */
  function fmtDate(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /** 当前是谁、能不能看完整解读。云端优先，云端不通就退回本地。 */
  function me() {
    var local = localMe();
    var a = (cloud.on && cloud.profile) ? cloud.account : null;
    if (!a) return local;

    var ms = a.status || 'none';
    return {
      loggedIn: true,
      // 云端还没开卡但本地有卡，先认本地，别把人挡在外面
      active: ms === 'active' || local.active,
      status: ms !== 'none' ? ms : (local.status || 'none'),
      source: 'cloud',
      role: a.role || 'member',
      name: a.name || realName(local.name),
      email: a.email || '',
      phone: a.phone || local.phone,
      cardNo: a.card_no || local.cardNo,
      activatedAt: a.activated_at || '',
      activatedAtText: fmtDate(a.activated_at),
      expiresAt: a.expires_at || '',
      expiresAtText: a.expires_at ? fmtDate(a.expires_at) : (local.expiresAtText || ''),
      daysLeft: a.days_left == null ? 0 : a.days_left,
      note: a.note || '',
      appliedAt: a.applied_at || '',
      appliedAtText: a.applied_at ? fmtDate(a.applied_at) : '',
      proof: a.proof || '',
      divinations: a.divinations,
      orders: a.orders,
      localActive: local.active
    };
  }

  /* ---------- 占卜记录 ---------- */

  function list() {
    var all = read(KEY, []);
    return Array.isArray(all) ? all : [];
  }

  /**
   * 存一条记录：本地一定存；登录了再往云端写一份。
   * entry: { kind, question, summary, payload }
   */
  function record(entry) {
    var who = me();
    var row = {
      id: uid(),
      at: Date.now(),
      kind: entry.kind || '',
      owner: ownerKey(),
      phone: who.phone || '',
      member: who.active ? 1 : 0,
      question: String(entry.question || '').slice(0, 80),
      summary: String(entry.summary || '').slice(0, 120),
      payload: entry.payload || null
    };

    var all = list();
    all.unshift(row);
    if (all.length > MAX_LOCAL) all = all.slice(0, MAX_LOCAL);
    write(KEY, all);

    var B = global.MandaoBackend;
    if (B && cloud.on && B.loggedIn()) {
      B.addDivination({
        kind: row.kind,
        question: row.question,
        summary: row.summary,
        payload: row.payload
      }).catch(function (e) {
        // 写不进去不影响用户看结果，只在控制台留一句
        if (global.console) console.warn('占卜记录没写进云端：', e && e.message);
      });
    }

    return row;
  }

  function belongsTo(r, key, phone) {
    if (r.owner) return r.owner === key;
    // 老记录没有 owner，按手机号认；两边都没手机号就当是本机的游客记录
    return !r.phone || (!!phone && r.phone === phone);
  }

  function mine() {
    var key = ownerKey();
    if (!key) return [];
    var who = localMe();
    var all = list();
    return all.filter(function (r) { return belongsTo(r, key, who.phone); });
  }

  function clearMine() {
    var key = ownerKey();
    if (!key) return 0;
    var who = localMe();
    var all = list();
    var keep = all.filter(function (r) { return !belongsTo(r, key, who.phone); });
    write(KEY, keep);
    return all.length - keep.length;
  }

  /* ---------- 会员引导 ---------- */

  function joinHtml(text) {
    return '<div class="div-lock">' +
        '<span class="div-lock-mark">岛民专享</span>' +
        '<p>' + esc(text || '这一卦的完整解读，留给岛上的人。') + '</p>' +
        '<a class="div-btn" href="member.html">看看会员</a>' +
      '</div>';
  }

  /** 退出登录之后把缓存清掉，再 init 一次就能回到游客视角 */
  function reset() {
    cloud.checked = false;
    cloud.on = false;
    cloud.profile = null;
    cloud.member = null;
    cloud.account = null;
    cloud.error = '';
  }

  /** 会员状态的中文说法 */
  function statusText(status) {
    return status === 'active' ? '会员有效'
      : status === 'pending' ? '等你确认到账'
      : status === 'expired' ? '已过期'
      : status === 'frozen' ? '已冻结'
      : '还没开卡';
  }

  global.MandaoDivine = {
    esc: esc,
    read: read,
    write: write,
    uid: uid,
    fmtTime: fmtTime,
    fmtDate: fmtDate,
    init: init,
    reset: reset,
    cloud: cloud,
    me: me,
    statusText: statusText,
    list: list,
    mine: mine,
    record: record,
    clearMine: clearMine,
    joinHtml: joinHtml
  };

})(window);
