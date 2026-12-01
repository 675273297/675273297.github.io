/**
 * 慢岛 · 后端客户端
 *
 * 不引 SDK、不打包，直接用 fetch 跟 Supabase 的 REST 和 Auth 说话。
 * 站点是纯静态的，加一个 npm 依赖就会破坏「零构建」这件事。
 *
 * 用法：
 *   MandaoBackend.configured          有没有配连接
 *   await MandaoBackend.signUp(手机号, 密码, 昵称)
 *   await MandaoBackend.signIn(手机号, 密码)
 *   await MandaoBackend.profile()     我的档案 { id, phone, name, role }
 *   await MandaoBackend.memberStatus() 我的会员卡 { status, expires_at, card_no }
 *   await MandaoBackend.addDivination({ kind, question, summary, payload })
 *   await MandaoBackend.listDivinations({ limit })
 */
(function (global) {
  'use strict';

  var CFG = global.MANDAO_SUPABASE || {};
  var KEY = 'mandao_sb_v1';
  var configured = !!(CFG.url && CFG.key);

  var _session = null;     // { access_token, refresh_token, expires_at, user }
  var _profile = null;     // 缓存，避免每页都查一次

  var BASE = (CFG.url || '').replace(/\/+$/, '');

  /* ---------- 会话存取 ---------- */

  function readSession() {
    if (_session) return _session;
    try {
      var raw = global.localStorage.getItem(KEY);
      _session = raw ? JSON.parse(raw) : null;
    } catch (e) { _session = null; }
    return _session;
  }

  function saveSession(s) {
    _session = s;
    try {
      if (s) global.localStorage.setItem(KEY, JSON.stringify(s));
      else global.localStorage.removeItem(KEY);
    } catch (e) {}
  }

  function session() { return readSession(); }
  function loggedIn() { return !!readSession(); }

  /* ---------- HTTP ---------- */

  function authHeaders(extra) {
    var h = { apikey: CFG.key, 'Content-Type': 'application/json' };
    var s = readSession();
    h.Authorization = 'Bearer ' + (s && s.access_token ? s.access_token : CFG.key);
    if (extra) for (var k in extra) h[k] = extra[k];
    return h;
  }

  function parse(res) {
    return res.text().then(function (t) {
      var data = null;
      if (t) { try { data = JSON.parse(t); } catch (e) { data = t; } }
      if (!res.ok) {
        var msg = (data && (data.message || data.msg || data.error_description || data.error)) ||
                  ('请求失败 ' + res.status);
        var err = new Error(msg);
        err.status = res.status;
        err.data = data;
        throw err;
      }
      return data;
    });
  }

  function auth(path, body, extraHeaders) {
    return fetch(BASE + '/auth/v1/' + path, {
      method: 'POST',
      headers: authHeaders(extraHeaders),
      body: JSON.stringify(body || {})
    }).then(parse);
  }

  function rest(path, opts) {
    opts = opts || {};
    return fetch(BASE + '/rest/v1/' + path, {
      method: opts.method || 'GET',
      headers: authHeaders(opts.headers),
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(parse).then(function (data) {
      if (opts.minimal) return data;
      return data;
    });
  }

  /* ---------- 手机号 ↔ 邮箱 ---------- */

  function phone2email(phone) {
    return String(phone || '').replace(/\D/g, '') + '@' + (CFG.emailDomain || 'mandao.life');
  }

  function email2phone(email) {
    var m = String(email || '').match(/^(\d+)@/);
    return m ? m[1] : '';
  }

  /* ---------- 登录态 ---------- */

  function adoptAuth(res) {
    // GoTrue 有时把字段放在顶层，有时放在 .session 里，两处都认
    var s = res && (res.access_token ? res : res.session);
    if (!s || !s.access_token) throw new Error('没拿到登录凭证');

    var user = s.user || (res && res.user) || {};
    var expires = s.expires_at || (s.expires_in ? Math.floor(Date.now() / 1000) + s.expires_in : 0);

    saveSession({
      access_token: s.access_token,
      refresh_token: s.refresh_token || '',
      expires_at: expires,
      user: { id: user.id || '', email: user.email || '' }
    });
    _profile = null;
    return _session;
  }

  function refresh() {
    var s = readSession();
    if (!s || !s.refresh_token) return Promise.reject(new Error('没有可续期的会话'));
    return auth('token?grant_type=refresh_token', { refresh_token: s.refresh_token })
      .then(adoptAuth);
  }

  /** 快过期就先续一下（留 60 秒余量） */
  function ensureSession() {
    var s = readSession();
    if (!s) return Promise.resolve(null);
    var now = Math.floor(Date.now() / 1000);
    if (!s.expires_at || s.expires_at - 60 > now) return Promise.resolve(s);
    return refresh().catch(function () {
      saveSession(null);
      return null;
    });
  }

  /* ---------- 注册 / 登录 / 登出 ---------- */

  function signUp(phone, password, name) {
    return auth('signup', { email: phone2email(phone), password: password })
      .then(function (res) {
        // 邮箱验证是关的，正常会直接给 session；万一没给，再登一次
        if (res && (res.access_token || (res.session && res.session.access_token))) {
          return adoptAuth(res);
        }
        return signIn(phone, password);
      })
      .then(function (s) {
        // 触发器已经建好档案和会员卡（卡号自动生成），这里只是确认一下
        return ensureProfile().then(function () { return s; });
      });
  }

  function signIn(phone, password) {
    return auth('token?grant_type=password', {
      email: phone2email(phone),
      password: password
    }).then(adoptAuth);
  }

  function signOut() {
    var s = readSession();
    saveSession(null);
    _profile = null;
    if (!s) return Promise.resolve();
    return fetch(BASE + '/auth/v1/logout', {
      method: 'POST',
      headers: authHeaders()
    }).catch(function () {}).then(function () {});
  }

  /* ---------- 档案 / 会员卡 ---------- */

  function ensureProfile() {
    return profile(true).then(function (p) { return p; });
  }

  function profile(force) {
    if (_profile && !force) return Promise.resolve(_profile);
    var s = readSession();
    if (!s || !s.user.id) return Promise.resolve(null);
    return rest('profiles?select=id,phone,name,role,auth_id&auth_id=eq.' + s.user.id)
      .then(function (rows) {
        _profile = (rows && rows[0]) || null;
        return _profile;
      });
  }

  function isAdmin() {
    return profile().then(function (p) { return !!(p && p.role === 'admin'); });
  }

  function memberStatus() {
    return profile().then(function (p) {
      if (!p) return null;
      return rest('memberships?select=card_no,status,expires_at&profile_id=eq.' + p.id)
        .then(function (rows) { return (rows && rows[0]) || null; });
    });
  }

  /* ---------- 占卜记录 ---------- */

  function addDivination(entry) {
    return profile().then(function (p) {
      if (!p) throw new Error('还没登录');
      var row = {
        profile_id: p.id,
        kind: entry.kind === 'tarot' ? 'tarot' : 'zhouyi',
        question: String(entry.question || '').slice(0, 200),
        summary: String(entry.summary || '').slice(0, 300),
        payload: entry.payload || {}
      };
      return rest('divinations', {
        method: 'POST',
        body: row,
        headers: { Prefer: 'return=minimal' }
      });
    });
  }

  function listDivinations(opts) {
    opts = opts || {};
    var limit = Math.min(opts.limit || 100, 500);
    var q = 'divinations?select=id,created_at,kind,question,summary,payload,profile_id' +
            '&order=created_at.desc&limit=' + limit;
    if (opts.kind) q += '&kind=eq.' + encodeURIComponent(opts.kind);
    if (opts.profileId) q += '&profile_id=eq.' + opts.profileId;
    return rest(q);
  }

  /** 店家看全部，带上会员手机号和名字 */
  function listDivinationsWithPeople(opts) {
    opts = opts || {};
    var limit = Math.min(opts.limit || 200, 500);
    var q = 'divinations?select=id,created_at,kind,question,summary,profile_id,profiles(phone,name)' +
            '&order=created_at.desc&limit=' + limit;
    if (opts.kind) q += '&kind=eq.' + encodeURIComponent(opts.kind);
    return rest(q);
  }

  global.MandaoBackend = {
    configured: configured,
    base: BASE,
    phone2email: phone2email,
    email2phone: email2phone,
    session: session,
    loggedIn: loggedIn,
    signUp: signUp,
    signIn: signIn,
    signOut: signOut,
    ensureSession: ensureSession,
    refresh: refresh,
    profile: profile,
    isAdmin: isAdmin,
    memberStatus: memberStatus,
    addDivination: addDivination,
    listDivinations: listDivinations,
    listDivinationsWithPeople: listDivinationsWithPeople
  };

})(window);
