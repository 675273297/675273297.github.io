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
  var cloud = { checked: false, on: false, profile: null, member: null, error: '' };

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
        return Promise.all([B.profile(), B.memberStatus()]);
      })
      .then(function (res) {
        if (res) {
          cloud.on = true;
          cloud.profile = res[0] || null;
          cloud.member = res[1] || null;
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

  /** 当前是谁、能不能看完整解读。云端优先，云端不通就退回本地。 */
  function me() {
    var local = localMe();
    if (!cloud.on || !cloud.profile) return local;

    var ms = cloud.member && cloud.member.status;
    var cloudActive = ms === 'active';

    return {
      loggedIn: true,
      // 云端还没开卡但本地有卡，先认本地，别把人挡在外面
      active: cloudActive || local.active,
      status: ms || local.status,
      source: 'cloud',
      name: cloud.profile.name || local.name,
      phone: cloud.profile.phone || local.phone,
      cardNo: (cloud.member && cloud.member.card_no) || local.cardNo,
      expiresAtText: local.expiresAtText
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

  function mine() {
    var who = localMe();
    var all = list();
    if (!who.phone) return all;
    return all.filter(function (r) { return r.phone === who.phone || !r.phone; });
  }

  function clearMine() {
    var who = localMe();
    var all = list();
    if (!who.phone) { write(KEY, []); return 0; }
    var keep = all.filter(function (r) { return r.phone && r.phone !== who.phone; });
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

  global.MandaoDivine = {
    esc: esc,
    read: read,
    write: write,
    uid: uid,
    fmtTime: fmtTime,
    init: init,
    cloud: cloud,
    me: me,
    list: list,
    mine: mine,
    record: record,
    clearMine: clearMine,
    joinHtml: joinHtml
  };

})(window);
