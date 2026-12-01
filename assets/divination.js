/**
 * 慢岛 · 占卜模块公共部分
 *
 * 管三件事：
 *   1. 会员判定（游客能看，会员能玩完整解读）
 *   2. 占卜记录（现在存本地；接上 Supabase 后改成写远端，结构已经按表设计好）
 *   3. 一点点小工具
 *
 * 记录结构（对上将来的 divinations 表）：
 *   { id, at, kind: 'zhouyi' | 'tarot', phone, question,
 *     summary, payload }
 */
(function (global) {
  'use strict';

  var KEY = 'mandao_divine_v1';
  var MAX_LOCAL = 200;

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

  /* ---------- 会员 ---------- */

  /** 当前登录/会员状态。接后端后这里换成远端查询 */
  function me() {
    var Shop = global.MandaoShop;
    if (!Shop || typeof Shop.getMember !== 'function') {
      return { loggedIn: false, active: false, name: '', phone: '', cardNo: '' };
    }
    var m = Shop.getMember();
    var session = typeof Shop.getSession === 'function' ? Shop.getSession() : null;
    return {
      loggedIn: !!session,
      active: !!m.active,
      status: m.status,
      name: m.name || (session && session.name) || '',
      phone: m.phone || (session && session.phone) || '',
      cardNo: m.cardNo || '',
      expiresAtText: m.expiresAtText || ''
    };
  }

  /* ---------- 占卜记录 ---------- */

  function list() {
    var all = read(KEY, []);
    return Array.isArray(all) ? all : [];
  }

  /**
   * 存一条记录。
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

    // 接后端之后，这里再往远端写一份。现在只留一个挂点。
    if (typeof global.onMandaoDivineRecord === 'function') {
      try { global.onMandaoDivineRecord(row); } catch (e) {}
    }
    return row;
  }

  function mine() {
    var who = me();
    var all = list();
    if (!who.phone) return all;
    return all.filter(function (r) { return r.phone === who.phone || !r.phone; });
  }

  function clearMine() {
    var who = me();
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
    me: me,
    list: list,
    mine: mine,
    record: record,
    clearMine: clearMine,
    joinHtml: joinHtml
  };

})(window);
