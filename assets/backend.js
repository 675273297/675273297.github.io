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
 *   await MandaoBackend.myAccount()   档案 + 会员卡 + 统计（一次拿全）
 *   await MandaoBackend.updateName(昵称)
 *   await MandaoBackend.changePassword(手机号, 旧密码, 新密码)
 *   await MandaoBackend.memberStatus() 我的会员卡 { status, expires_at, card_no }
 *   MandaoBackend.cachedAccount()     上次拿到的账户摘要（不发请求）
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

  /** 这个错是不是「登录凭证过期了」 */
  function tokenExpired(e) {
    return !!e && (e.status === 401 ||
      /JWT expired|invalid JWT|jwt malformed|token is expired/i.test(e.message || ''));
  }

  /**
   * 带着会话发请求的兜底：一旦报「登录过期」，先续一次期再重试；
   * 续不上（refresh_token 也废了）就把本地会话清掉，**退回匿名**再试一次。
   *
   * 这么做是因为：浏览商品、看菜单这些接口本来匿名就能读，
   * 但浏览器里存着一个过期令牌时，Supabase 会直接 401，页面就整块打不开了。
   */
  function withSessionRetry(run) {
    return run().catch(function (e) {
      if (!tokenExpired(e) || !readSession()) throw e;
      return ensureSession().catch(function () { return null; }).then(function (s) {
        // 续不上就把本地的会话和账户摘要一起清掉，导航立刻回到「登录」
        if (!s) { saveSession(null); cacheAccount(null); }
        return run();
      });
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
    return withSessionRetry(function () {
      return fetch(BASE + '/rest/v1/' + path, {
        method: opts.method || 'GET',
        headers: authHeaders(opts.headers),
        body: opts.body ? JSON.stringify(opts.body) : undefined
      }).then(parse);
    }).then(function (data) {
      if (opts.minimal) return data;
      return data;
    });
  }

  /** 调数据库里的函数（rpc） */
  function rpc(fn, args) {
    return withSessionRetry(function () {
      return fetch(BASE + '/rest/v1/rpc/' + fn, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(args || {})
      }).then(parse);
    });
  }

  /**
   * 调 Edge Function（服务端才有的本事，比如拿模型帮着改文案）。
   * 没部署 / 没配密钥时后端会回 503，调用方按「没开通」处理，别当故障。
   */
  function fn(name, body) {
    return withSessionRetry(function () {
      return fetch(BASE + '/functions/v1/' + name, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(body || {})
      }).then(parse);
    });
  }

  /** 这个函数在库里还不存在？（还没跑对应的 SQL 补丁） */
  function isMissingFn(e) {
    return !!e && (e.status === 404 ||
      /PGRST20[0-9]|Could not find the function|does not exist/i.test(e.message || ''));
  }

  /* ---------- 手机号 ↔ 邮箱 ---------- */

  function phone2email(phone) {
    return String(phone || '').replace(/\D/g, '') + '@' + (CFG.emailDomain || 'mandao.life');
  }

  function email2phone(email) {
    var m = String(email || '').match(/^(\d+)@/);
    return m ? m[1] : '';
  }

  /* ---------- 邮箱（主身份） ---------- */

  function normEmail(email) {
    return String(email || '').trim().toLowerCase();
  }

  function isEmail(email) {
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normEmail(email));
  }

  /**
   * 开发白名单：这几个邮箱不发信，输固定码就能进，方便本地把流程点通。
   * 上线前把 supabase-config.js 里的 devLogin 改成 false，这条路立刻断掉。
   */
  var DEV_EMAILS = [
    'test1@mandao.life', 'test2@mandao.life', 'test3@mandao.life',
    'test4@mandao.life', 'test5@mandao.life'
  ];
  var DEV_CODE = '888888';

  function isDevEmail(email) {
    return !!(CFG.devLogin && DEV_EMAILS.indexOf(normEmail(email)) >= 0);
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

  /* ---------- 邮箱验证码登录（主路径） ---------- */

  /**
   * 发验证码。
   * 真发：Supabase 邮箱 OTP，会往这个邮箱寄一封信；
   * 白名单：直接返回，不发信，页面上提示固定码。
   */
  function sendCode(email) {
    email = normEmail(email);
    if (!isEmail(email)) return Promise.reject(new Error('邮箱格式不太对'));

    if (isDevEmail(email)) return Promise.resolve({ dev: true });

    return auth('otp', { email: email, create_user: true })
      .then(function () { return { dev: false }; });
  }

  /**
   * 校验验证码，验过就拿到登录态。
   * 第一次用某个邮箱进来时，库里触发器会自动建档发卡。
   */
  function verifyCode(email, code, name) {
    email = normEmail(email);
    code = String(code || '').replace(/\D/g, '');

    var task;
    if (isDevEmail(email)) {
      if (code !== DEV_CODE) return Promise.reject(new Error('验证码不对'));
      // 白名单没走 OTP，用预置密码换登录态；密码只存在配置里，页面上找不到
      task = auth('token?grant_type=password', {
        email: email,
        password: String(CFG.devPassword || '')
      }).then(adoptAuth);
    } else {
      if (code.length < 6) return Promise.reject(new Error('验证码是 6 位数字'));
      task = auth('verify', { type: 'email', email: email, token: code }).then(adoptAuth);
    }

    var nick = String(name || '').trim().slice(0, 12);

    return task.then(function (s) {
      return ensureProfile().then(function (p) {
        if (nick && p && !p.name) {
          return rest('rpc/update_my_profile', { method: 'POST', body: { p_name: nick } })
            .then(function () { _profile = null; return s; })
            .catch(function () { return s; });
        }
        return s;
      });
    });
  }

  function signOut() {
    var s = readSession();
    saveSession(null);
    _profile = null;
    cacheAccount(null);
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
    return rest('profiles?select=id,email,phone,name,role,auth_id,created_at&auth_id=eq.' + s.user.id)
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
      return rest('memberships?select=card_no,status,expires_at,activated_at,applied_at,proof&profile_id=eq.' + p.id)
        .then(function (rows) { return (rows && rows[0]) || null; });
    });
  }

  /* ---------- 我的账户 ---------- */

  var ACCT_KEY = 'mandao_acct_v1';

  /**
   * 把「我是谁、卡到什么时候」缓存下来，好让每个页面的导航
   * 不用发请求就知道现在是不是会员。
   */
  function cacheAccount(a) {
    try {
      if (a) global.localStorage.setItem(ACCT_KEY, JSON.stringify({
        id: a.id || '', email: a.email || '',
        name: a.name || '', phone: a.phone || '',
        card_no: a.card_no || '', status: a.status || '',
        expires_at: a.expires_at || '', days_left: a.days_left || 0,
        role: a.role || 'member', at: Date.now()
      }));
      else global.localStorage.removeItem(ACCT_KEY);
    } catch (e) {}
    // 让导航上的小点跟着变
    try { global.dispatchEvent(new CustomEvent('mandao:account')); } catch (e2) {}
    return a;
  }

  function cachedAccount() {
    try {
      var raw = global.localStorage.getItem(ACCT_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  /**
   * 一次拿到档案 + 会员卡 + 统计。
   * 后端没跑补丁 3 的话，退回旧的两次查询，页面不至于空着。
   */
  function myAccount(force) {
    var s = readSession();
    if (!s) return Promise.resolve(null);

    return rpc('my_account').then(function (a) {
      if (!a) return null;
      _profile = null;    // 顺手让 profile() 重新读一次
      return cacheAccount(a);
    }).catch(function (e) {
      if (!isMissingFn(e)) throw e;
      // 退回：老办法，自己拼
      return Promise.all([profile(force), memberStatus()]).then(function (res) {
        var p = res[0], m = res[1];
        if (!p) return null;
        var ms = (m && m.status) || 'none';
        var days = 0;
        if (ms === 'active' && m && m.expires_at) {
          days = Math.max(0, Math.ceil((new Date(m.expires_at).getTime() - Date.now()) / 86400000));
          if (days <= 0) ms = 'expired';
        }
        return cacheAccount({
          id: p.id, phone: p.phone, name: p.name, role: p.role,
          joined_at: p.created_at || '',
          card_no: (m && m.card_no) || '', status: ms,
          activated_at: (m && m.activated_at) || '',
          expires_at: (m && m.expires_at) || '',
          days_left: days, note: (m && m.note) || '',
          applied_at: (m && m.applied_at) || '',
          proof: (m && m.proof) || '',
          divinations: null, orders: null
        });
      });
    });
  }

  /** 改自己的昵称 */
  function updateName(name) {
    return rpc('update_my_profile', { p_name: String(name || '') })
      .catch(function (e) {
        if (isMissingFn(e)) {
          var err = new Error('改名功能还没开通，店家要先跑一段 SQL（见手册「我的账户」）');
          err.status = 501;
          throw err;
        }
        throw e;
      })
      .then(function (res) {
        _profile = null;
        var c = cachedAccount();
        if (c) { c.name = (res && res.name) || name; try { global.localStorage.setItem(ACCT_KEY, JSON.stringify(c)); } catch (e2) {} }
        return res;
      });
  }

  /** 换密码（先给旧密码，验过了才改） */
  function changePassword(phone, oldPw, newPw) {
    return signIn(phone, oldPw).then(function () {
      return fetch(BASE + '/auth/v1/user', {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({ password: newPw })
      }).then(parse);
    }).then(function (u) {
      return { ok: true, user: u };
    });
  }

  /* ---------- 店家：会员名册 ---------- */

  /**
   * 名册一次拿全：档案 + 会员卡。
   * 能看到谁、能改谁，全在库里判（RLS + 函数里的 is_admin），前端不另做判断。
   * 店家手动建档的人是「先有档案、还没注册」，注册时会自动认领，卡号不变。
   */
  function adminListMembers() {
    var P = 'profiles?select=id,email,phone,name,role,created_at&order=created_at.asc';
    var M = 'memberships?select=profile_id,card_no,status,activated_at,' +
            'expires_at,applied_at,proof,note,updated_at';

    return Promise.all([rest(P), rest(M)]).then(function (res) {
      var by = {};
      (res[1] || []).forEach(function (m) { by[m.profile_id] = m; });

      return (res[0] || []).map(function (p) {
        var m = by[p.id] || {};
        return {
          profile_id: p.id,
          email: p.email || '',
          phone: p.phone || '',
          name: p.name || '',
          role: p.role || 'member',
          joined_at: p.created_at || '',
          card_no: m.card_no || '',
          status: m.status || 'none',
          activated_at: m.activated_at || '',
          expires_at: m.expires_at || '',
          applied_at: m.applied_at || '',
          proof: m.proof || '',
          note: m.note || '',
          updated_at: m.updated_at || ''
        };
      });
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
    var q = 'divinations?select=id,created_at,kind,question,summary,profile_id,profiles(email,phone,name)' +
            '&order=created_at.desc&limit=' + limit;
    if (opts.kind) q += '&kind=eq.' + encodeURIComponent(opts.kind);
    return rest(q);
  }

  global.MandaoBackend = {
    configured: configured,
    base: BASE,
    phone2email: phone2email,
    email2phone: email2phone,
    isEmail: isEmail,
    isDevEmail: isDevEmail,
    sendCode: sendCode,
    verifyCode: verifyCode,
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
    rpc: rpc,
    fn: fn,
    isMissingFn: isMissingFn,
    myAccount: myAccount,
    cachedAccount: cachedAccount,
    updateName: updateName,
    changePassword: changePassword,
    adminListMembers: adminListMembers,
    addDivination: addDivination,
    listDivinations: listDivinations,
    listDivinationsWithPeople: listDivinationsWithPeople
  };

})(window);
