/**
 * 慢岛 · Supabase 连接配置
 *
 * 这里只有一个 URL 和一个 publishable key。
 * publishable key 本来就是公开的（它会出现在每个访客的浏览器里），
 * 真正的门禁是数据库里的 RLS 策略，不是这把钥匙。
 *
 * 千万不要把 sb_secret_ 开头的密钥、或者数据库密码写进这个文件。
 */
window.MANDAO_SUPABASE = (function () {
  var host = (window.location.hostname || '');

  // 只有在自己电脑上跑（localhost / 局域网 IP）才开开发登录通道。
  // 放到线上域名下，这个开关自动是 false，白名单那条路根本走不到。
  var localDev = /^(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/
    .test(host) || host === '';

  return {
    url: 'https://zfnmgikmsvbpooyxtntd.supabase.co',
    key: 'sb_publishable_uVFE7NUT0vkNMFEi72b8Cw_RnRD1SL9',

    // 老逻辑：手机号当假邮箱用（13800138000 -> 13800138000@mandao.life）
    // 只留给历史账号兜底，新注册一律走真邮箱
    emailDomain: 'mandao.life',

    // ---------- 开发登录通道（只在本地生效）----------
    // 打开后，白名单里的几个 test 邮箱不用收邮件，输 888888 就能登进去，
    // 方便在还没配邮件服务器的时候把登录流程点通。
    // 这几个号是纯测试号，上线前要删掉（tools/supabase-test-email-accounts.sql 末尾有删除语句）。
    devLogin: localDev,
    devPassword: 'MandaoTest2026'
  };
})();