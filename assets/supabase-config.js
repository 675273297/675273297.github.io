/**
 * 慢岛 · Supabase 连接配置
 *
 * 这里只有一个 URL 和一个 publishable key。
 * publishable key 本来就是公开的（它会出现在每个访客的浏览器里），
 * 真正的门禁是数据库里的 RLS 策略，不是这把钥匙。
 *
 * 千万不要把 sb_secret_ 开头的密钥、或者数据库密码写进这个文件。
 */
window.MANDAO_SUPABASE = {
  url: 'https://zfnmgikmsvbpooyxtntd.supabase.co',
  key: 'sb_publishable_uVFE7NUT0vkNMFEi72b8Cw_RnRD1SL9',

  // 手机号当假邮箱用：13800138000 -> 13800138000@mandao.life
  // 这样不用买短信服务，Supabase 的邮箱登录直接就能用。
  emailDomain: 'mandao.life'
};
