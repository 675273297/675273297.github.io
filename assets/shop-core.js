/**
 * 慢岛 · 点单核心数据层
 *
 * 这一层负责所有业务逻辑：菜单、购物车、订单、取餐号、会员。
 * 页面只调这里的方法，不直接碰 localStorage，也不直接算钱。
 *
 * 设计原则（沿用小程序那套）：
 *   1. 金额一律用「分」存，显示时才换元，避免浮点误差
 *   2. 商品价格来自菜单，购物车只记 goodsId + qty
 *   3. 订单状态只能按 STATE_FLOW 规定的路径走，不能随便跳
 *
 * 后端：
 *   backend = 'local'     数据在本机 localStorage，单台设备可用
 *   backend = 'cloudbase' 数据在腾讯云开发（见 MIAOMIAO-WEB.md）
 */
(function (global) {
  'use strict';

  var CFG = global.MANDAO_SHOP_CONFIG || {};
  var BACKEND = CFG.backend === 'cloudbase' ? 'cloudbase' : 'local';

  /* ============================================================
     存储
     ============================================================ */

  var K = {
    goods: 'mandao_goods_v1',
    cart: 'mandao_cart_v1',
    orders: 'mandao_orders_v1',
    counter: 'mandao_counter_v1',
    member: 'mandao_member_v1',
    members: 'mandao_members_v1',
    session: 'mandao_session_v1',
    admin: 'mandao_admin_v1',
    categories: 'mandao_categories_v1'
  };

  function read(key, fallback) {
    try {
      var raw = global.localStorage.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return (v === null || v === undefined) ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function write(key, value) {
    try {
      global.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      // 存储满了或被禁用时不影响页面运行
    }
    return value;
  }

  /* ============================================================
     工具
     ============================================================ */

  function pad(n, len) {
    var s = String(n);
    while (s.length < (len || 2)) s = '0' + s;
    return s;
  }

  /** 分 -> 元，去掉无意义的 .00：1200 -> '12'，1250 -> '12.50' */
  function fen2yuan(fen) {
    var n = Math.round(Number(fen) || 0);
    var y = n / 100;
    return y % 1 === 0 ? String(y) : y.toFixed(2);
  }

  /** 元 -> 分 */
  function yuan2fen(yuan) {
    return Math.round((Number(yuan) || 0) * 100);
  }

  function dayKey(d) {
    var t = d || new Date();
    return String(t.getFullYear()) + pad(t.getMonth() + 1) + pad(t.getDate());
  }

  /** 11-26 14:05 */
  function formatTime(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
           pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /** 14:05 */
  function formatClock(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /** 刚刚 / 3 分钟前 / 11-26 14:05 */
  function fromNow(ts) {
    if (!ts) return '';
    var diff = Date.now() - ts;
    if (diff < 60 * 1000) return '刚刚';
    if (diff < 3600 * 1000) return Math.floor(diff / 60000) + ' 分钟前';
    return formatTime(ts);
  }

  /** 2026-11-26 */
  function formatDate(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) +
           Math.random().toString(36).slice(2, 6);
  }

  /* ============================================================
     菜单（种子数据，来自小程序 cloudfunctions/initShop/seed.js）
     ============================================================ */

  var SEED_CATEGORIES = [
    { _id: 'signature', name: '招牌甜品', sort: 1 },
    { _id: 'snack', name: '现烤小食', sort: 2 },
    { _id: 'drink', name: '咖啡茶饮', sort: 3 },
    { _id: 'combo', name: '超值套餐', sort: 4 }
  ];

  var SEED_GOODS = [
    { _id: 'g_durian', categoryId: 'signature', name: '榴莲千层', desc: '猫山王果肉 · 8 层薄饼 · 冷藏 2 小时', price: 2800, emoji: '🍰', tag: '招牌', stock: 30, sold: 328, onSale: true, sort: 1 },
    { _id: 'g_tiramisu', categoryId: 'signature', name: '提拉米苏', desc: '马斯卡彭芝士 · 咖啡酒香 · 撒可可粉', price: 2600, emoji: '🍮', tag: '', stock: 24, sold: 210, onSale: true, sort: 2 },
    { _id: 'g_cheese', categoryId: 'signature', name: '半熟芝士', desc: '北海道芝士 · 入口即化 · 建议冷藏即食', price: 2400, emoji: '🧁', tag: '', stock: 18, sold: 176, onSale: true, sort: 3 },
    { _id: 'g_mango', categoryId: 'signature', name: '芒果班戟', desc: '当季大芒果 · 淡奶油轻盈不腻', price: 1800, emoji: '🥭', tag: '当季', stock: 12, sold: 268, onSale: true, sort: 4 },
    { _id: 'g_tart', categoryId: 'snack', name: '葡式蛋挞（2 只）', desc: '现烤酥皮 · 焦糖脆面 · 出炉即食', price: 1200, emoji: '🥧', tag: '热销', stock: 40, sold: 512, onSale: true, sort: 5 },
    { _id: 'g_puff', categoryId: 'snack', name: '蝴蝶酥（6 片）', desc: '黄油千层 · 微微咸香 · 佐咖啡很搭', price: 1200, emoji: '🥐', tag: '', stock: 26, sold: 143, onSale: true, sort: 6 },
    { _id: 'g_cookie', categoryId: 'snack', name: '手作曲奇礼盒', desc: '混合四味 · 铁盒装 · 送人体面', price: 3800, emoji: '🍪', tag: '礼盒', stock: 9, sold: 66, onSale: true, sort: 7 },
    { _id: 'g_americano', categoryId: 'drink', name: '冰美式', desc: '中深烘豆 · 冰镇清爽 · 解腻首选', price: 1500, emoji: '☕', tag: '', stock: 50, sold: 231, onSale: true, sort: 8 },
    { _id: 'g_latte', categoryId: 'drink', name: '燕麦拿铁', desc: '燕麦奶 · 绵密奶泡 · 可选冰/热', price: 1800, emoji: '🥛', tag: '', stock: 50, sold: 189, onSale: true, sort: 9 },
    { _id: 'g_grape', categoryId: 'drink', name: '青提气泡', desc: '新鲜阳光玫瑰 · 苏打气泡水', price: 2000, emoji: '🍹', tag: '新品', stock: 30, sold: 97, onSale: true, sort: 10 },
    { _id: 'g_jasmine', categoryId: 'drink', name: '茉莉冷萃', desc: '冷萃 12 小时 · 茉莉花香回甘', price: 2200, emoji: '🍵', tag: '', stock: 25, sold: 58, onSale: true, sort: 11 },
    { _id: 'g_combo2', categoryId: 'combo', name: '双人下午茶套餐', desc: '任选甜品 2 份 + 饮品 2 杯，到店堂食更划算', price: 6800, emoji: '🎁', tag: '省 20 元', stock: 15, sold: 42, onSale: true, sort: 12 },
    { _id: 'g_combo1', categoryId: 'combo', name: '单人轻享套餐', desc: '甜品 1 份 + 饮品 1 杯，一个人也要甜甜的', price: 3600, emoji: '🎁', tag: '省 7 元', stock: 20, sold: 88, onSale: true, sort: 13 }
  ];

  function ensureSeed() {
    if (!read(K.goods, null)) write(K.goods, SEED_GOODS);
    if (!read(K.categories, null)) write(K.categories, SEED_CATEGORIES);
  }

  /* ============================================================
     店铺
     ============================================================ */

  function getShop() {
    var s = CFG.shop || {};
    return {
      name: s.name || '慢岛',
      slogan: s.slogan || '',
      openTime: s.openTime || '',
      address: s.address || '',
      tel: s.tel || '',
      notice: s.notice || ''
    };
  }

  function getCategories() {
    ensureSeed();
    return read(K.categories, []).slice().sort(function (a, b) {
      return (a.sort || 0) - (b.sort || 0);
    });
  }

  /* ============================================================
     商品
     ============================================================ */

  function decorateGoods(g) {
    var stock = Number(g.stock) || 0;
    return {
      _id: g._id,
      categoryId: g.categoryId,
      name: g.name,
      desc: g.desc || '',
      price: g.price,
      priceText: fen2yuan(g.price),
      emoji: g.emoji || '🍽',
      tag: g.tag || '',
      stock: stock,
      sold: Number(g.sold) || 0,
      soldText: Number(g.sold) > 0 ? '已售 ' + g.sold : '',
      onSale: !!g.onSale,
      sort: Number(g.sort) || 0,
      soldOut: stock <= 0
    };
  }

  /**
   * 菜单列表
   * opts.includeOffSale：连下架的一起返回（店家管理用）
   */
  function getGoods(opts) {
    ensureSeed();
    var o = opts || {};
    var list = read(K.goods, []).slice();
    list.sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
    if (!o.includeOffSale) {
      list = list.filter(function (g) { return g.onSale; });
    }
    return list.map(decorateGoods);
  }

  function findGoods(id) {
    var list = read(K.goods, []);
    for (var i = 0; i < list.length; i++) {
      if (list[i]._id === id) return list[i];
    }
    return null;
  }

  /** 改库存（下单 / 取消退库存） */
  function bumpStock(id, stockDelta, soldDelta) {
    var list = read(K.goods, []);
    for (var i = 0; i < list.length; i++) {
      if (list[i]._id === id) {
        list[i].stock = Math.max(0, (Number(list[i].stock) || 0) + stockDelta);
        list[i].sold = Math.max(0, (Number(list[i].sold) || 0) + (soldDelta || 0));
        break;
      }
    }
    write(K.goods, list);
  }

  /* ============================================================
     菜单管理（店家后台用）
     ============================================================ */

  function bySort(a, b) {
    return (a.sort || 0) - (b.sort || 0);
  }

  /** 按「分类顺序 + 分类内顺序」把 sort 重排成 1..n，避免出现并列的 sort */
  function reindexGoods(list) {
    var cats = getCategories();
    var order = {};
    cats.forEach(function (c, i) { order[c._id] = i; });

    var ordered = list.slice().sort(function (a, b) {
      var ai = order[a.categoryId];
      var bi = order[b.categoryId];
      if (ai === undefined) ai = 999;
      if (bi === undefined) bi = 999;
      if (ai !== bi) return ai - bi;
      return (a.sort || 0) - (b.sort || 0);
    });

    ordered.forEach(function (g, i) { g.sort = i + 1; });
    return ordered;
  }

  function newGoodsId() {
    return 'g_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  }

  function newCategoryId() {
    return 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  }

  /**
   * 新增或修改一道菜
   * d: { _id?, categoryId, name, desc, price(分), emoji, tag, stock, onSale }
   */
  function saveGoods(d) {
    var input = d || {};

    var name = String(input.name || '').trim();
    if (!name) return { ok: false, msg: '请填写名称' };
    if (name.length > 24) return { ok: false, msg: '名称最多 24 个字' };

    var price = Math.round(Number(input.price) || 0);
    if (price <= 0) return { ok: false, msg: '价格要大于 0' };
    if (price > 100000) return { ok: false, msg: '价格超过 1000 元了，检查一下' };

    var stock = Math.floor(Number(input.stock));
    if (!isFinite(stock) || stock < 0) return { ok: false, msg: '库存要填 0 或正整数' };

    var cats = getCategories();
    if (!cats.length) return { ok: false, msg: '还没有分类，先建一个分类' };

    var catId = String(input.categoryId || '');
    var hit = false;
    cats.forEach(function (c) { if (c._id === catId) hit = true; });
    if (!hit) catId = cats[0]._id;

    var list = read(K.goods, []);
    var item = null;

    if (input._id) {
      for (var i = 0; i < list.length; i++) {
        if (list[i]._id === input._id) { item = list[i]; break; }
      }
      if (!item) return { ok: false, msg: '没找到这道菜' };
    }

    var fields = {
      categoryId: catId,
      name: name,
      desc: String(input.desc || '').trim().slice(0, 60),
      price: price,
      emoji: String(input.emoji || '🍽').trim().slice(0, 4) || '🍽',
      tag: String(input.tag || '').trim().slice(0, 6),
      stock: stock,
      onSale: input.onSale !== false
    };

    var isNew = !input._id;

    if (isNew) {
      var maxSort = 0;
      list.forEach(function (g) { if ((g.sort || 0) > maxSort) maxSort = g.sort; });
      item = Object.assign({ _id: newGoodsId(), sold: 0, sort: maxSort + 1 }, fields);
      list.push(item);
    } else {
      var prevCat = item.categoryId;
      Object.assign(item, fields);
      if (prevCat !== catId) {
        // 换了分类，排到新分类最后
        var maxS = 0;
        list.forEach(function (g) {
          if (g.categoryId === catId && g._id !== item._id && (g.sort || 0) > maxS) maxS = g.sort;
        });
        item.sort = maxS + 1;
      }
    }

    write(K.goods, reindexGoods(list));
    return { ok: true, goods: decorateGoods(item), isNew: isNew };
  }

  function removeGoods(id) {
    var list = read(K.goods, []);
    var next = [];
    var found = false;
    list.forEach(function (g) {
      if (g._id === id) { found = true; return; }
      next.push(g);
    });
    if (!found) return { ok: false, msg: '没找到这道菜' };

    write(K.goods, reindexGoods(next));
    cartRemove(id);   // 购物车里残留的也清掉，免得下单时找不到
    return { ok: true };
  }

  function setGoodsOnSale(id, onSale) {
    var list = read(K.goods, []);
    for (var i = 0; i < list.length; i++) {
      if (list[i]._id === id) {
        list[i].onSale = !!onSale;
        write(K.goods, list);
        return { ok: true, onSale: list[i].onSale };
      }
    }
    return { ok: false, msg: '没找到这道菜' };
  }

  /** 直接设库存（补货用） */
  function setGoodsStock(id, stock) {
    var n = Math.floor(Number(stock));
    if (!isFinite(n) || n < 0) return { ok: false, msg: '库存要填 0 或正整数' };
    var list = read(K.goods, []);
    for (var i = 0; i < list.length; i++) {
      if (list[i]._id === id) {
        list[i].stock = n;
        write(K.goods, list);
        return { ok: true, stock: n };
      }
    }
    return { ok: false, msg: '没找到这道菜' };
  }

  /** 分类内上移/下移。dir = -1 上移，1 下移 */
  function moveGoods(id, dir) {
    var list = read(K.goods, []);
    var target = null;
    list.forEach(function (g) { if (g._id === id) target = g; });
    if (!target) return { ok: false, msg: '没找到这道菜' };

    var same = list.filter(function (g) {
      return g.categoryId === target.categoryId;
    }).sort(bySort);

    var pos = same.indexOf(target);
    var to = pos + (dir < 0 ? -1 : 1);
    if (to < 0 || to >= same.length) return { ok: false, msg: '已经到头了' };

    same.splice(pos, 1);
    same.splice(to, 0, target);
    same.forEach(function (g, i) { g.sort = i + 1; });

    write(K.goods, reindexGoods(list));
    return { ok: true };
  }

  /* ---------------- 分类 ---------------- */

  function saveCategory(d) {
    var input = d || {};
    var name = String(input.name || '').trim();
    if (!name) return { ok: false, msg: '请填写分类名' };
    if (name.length > 8) return { ok: false, msg: '分类名最多 8 个字' };

    var list = read(K.categories, []);
    var dup = false;
    list.forEach(function (c) {
      if (c.name === name && c._id !== input._id) dup = true;
    });
    if (dup) return { ok: false, msg: '已经有同名分类了' };

    if (input._id) {
      for (var i = 0; i < list.length; i++) {
        if (list[i]._id === input._id) {
          list[i].name = name;
          write(K.categories, list);
          return { ok: true };
        }
      }
      return { ok: false, msg: '没找到这个分类' };
    }

    var maxSort = 0;
    list.forEach(function (c) { if ((c.sort || 0) > maxSort) maxSort = c.sort; });
    list.push({ _id: newCategoryId(), name: name, sort: maxSort + 1 });
    write(K.categories, list);
    return { ok: true };
  }

  function removeCategory(id) {
    var used = 0;
    read(K.goods, []).forEach(function (g) {
      if (g.categoryId === id) used++;
    });
    if (used > 0) {
      return { ok: false, msg: '这个分类下还有 ' + used + ' 道菜，先把它们改到别的分类' };
    }

    var list = read(K.categories, []);
    var next = list.filter(function (c) { return c._id !== id; });
    if (next.length === list.length) return { ok: false, msg: '没找到这个分类' };
    if (!next.length) return { ok: false, msg: '至少要留一个分类' };

    write(K.categories, next);
    return { ok: true };
  }

  function moveCategory(id, dir) {
    var list = read(K.categories, []).slice().sort(bySort);
    var pos = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i]._id === id) pos = i;
    }
    if (pos < 0) return { ok: false, msg: '没找到这个分类' };

    var to = pos + (dir < 0 ? -1 : 1);
    if (to < 0 || to >= list.length) return { ok: false, msg: '已经到头了' };

    var item = list.splice(pos, 1)[0];
    list.splice(to, 0, item);
    list.forEach(function (c, i) { c.sort = i + 1; });

    write(K.categories, list);
    write(K.goods, reindexGoods(read(K.goods, [])));
    return { ok: true };
  }

  /** 恢复成初始菜单。会覆盖所有改动，谨慎用 */
  function resetMenu() {
    write(K.goods, SEED_GOODS);
    write(K.categories, SEED_CATEGORIES);
    return { ok: true };
  }

  /* ============================================================
     购物车
     ============================================================ */

  function cartList() {
    return read(K.cart, []);
  }

  /** { goodsId: qty }，菜单页标数量用 */
  function cartMap() {
    var map = {};
    cartList().forEach(function (i) { map[i.goodsId] = i.qty; });
    return map;
  }

  /**
   * 加/减一份
   * 返回 { ok: true, qty } 或 { ok: false, msg }
   */
  function cartAdd(goodsId, delta) {
    var goods = findGoods(goodsId);
    if (!goods) return { ok: false, msg: '这道甜点已经没有了' };
    if (!goods.onSale) return { ok: false, msg: goods.name + ' 已下架' };

    var items = cartList();
    var index = -1;
    for (var i = 0; i < items.length; i++) {
      if (items[i].goodsId === goodsId) { index = i; break; }
    }
    var current = index > -1 ? items[index].qty : 0;
    var next = current + (delta || 1);
    var stock = Number(goods.stock) || 0;

    if (next <= 0) {
      if (index > -1) items.splice(index, 1);
      write(K.cart, items);
      return { ok: true, qty: 0 };
    }
    if (next > stock) {
      return { ok: false, msg: goods.name + ' 只剩 ' + stock + ' 份' };
    }

    if (index > -1) {
      items[index].qty = next;
      // 顺手同步快照，避免店家改价后购物车显示旧价
      items[index].name = goods.name;
      items[index].price = goods.price;
      items[index].emoji = goods.emoji;
      items[index].stock = stock;
    } else {
      items.push({
        goodsId: goodsId,
        name: goods.name,
        price: goods.price,
        emoji: goods.emoji,
        stock: stock,
        qty: next
      });
    }
    write(K.cart, items);
    return { ok: true, qty: next };
  }

  function cartSetQty(goodsId, qty) {
    var items = cartList();
    var index = -1;
    for (var i = 0; i < items.length; i++) {
      if (items[i].goodsId === goodsId) { index = i; break; }
    }
    if (index < 0) return;
    if (qty <= 0) {
      items.splice(index, 1);
    } else {
      var stock = Number(items[index].stock) || 0;
      items[index].qty = stock > 0 && qty > stock ? stock : qty;
    }
    write(K.cart, items);
  }

  function cartRemove(goodsId) {
    write(K.cart, cartList().filter(function (i) { return i.goodsId !== goodsId; }));
  }

  function cartClear() {
    write(K.cart, []);
  }

  /** 结算栏 / 确认页用 */
  function cartSummary() {
    var items = cartList().map(function (item) {
      var amount = item.price * item.qty;
      return {
        goodsId: item.goodsId,
        name: item.name,
        emoji: item.emoji,
        price: item.price,
        qty: item.qty,
        stock: item.stock,
        priceText: fen2yuan(item.price),
        amount: amount,
        amountText: fen2yuan(amount)
      };
    });
    var count = 0, total = 0;
    items.forEach(function (i) { count += i.qty; total += i.amount; });
    return { items: items, count: count, total: total, totalText: fen2yuan(total) };
  }

  /* ============================================================
     订单
     ============================================================ */

  var STATUS_TEXT = {
    unpaid: '待支付',
    claimed: '待确认',
    pending: '待接单',
    accepted: '制作中',
    ready: '待取餐',
    done: '已完成',
    cancelled: '已取消'
  };

  var STATUS_HINT = {
    unpaid: '订单已生成，付款并填写单号后，店家确认就会开始准备',
    claimed: '付款单号已提交，店家核对到账后开始制作',
    pending: '已收款，等待店家接单',
    accepted: '店家已接单，正在为你现做',
    ready: '甜点已备好，请凭取餐码到吧台取餐',
    done: '订单已完成，感谢光临',
    cancelled: '订单已取消'
  };

  /** 制作进度条上显示的四个状态 */
  var FLOW = ['pending', 'accepted', 'ready', 'done'];

  /** 允许的状态流转：from -> [可去的 to] */
  var TRANSITIONS = {
    unpaid: ['claimed', 'cancelled'],
    claimed: ['pending', 'cancelled'],
    pending: ['accepted', 'cancelled'],
    accepted: ['ready'],
    ready: ['done']
  };

  function canTransition(from, to) {
    var list = TRANSITIONS[from] || [];
    return list.indexOf(to) > -1;
  }

  /** 当日取餐号，按天重置 */
  function nextPickNo() {
    var today = dayKey(new Date());
    var c = read(K.counter, null);
    if (!c || c.day !== today) {
      c = { day: today, pick: 0, seq: 0 };
    }
    c.pick += 1;
    c.seq += 1;
    write(K.counter, c);
    return { pick: c.pick, seq: c.seq, day: today };
  }

  function buildOrderNo(day, seq) {
    return 'MD' + day.slice(2) + '-' + pad(seq, 4);
  }

  /**
   * 下单
   * payload: { mode: 'pickup'|'dinein', tableNo, remark }
   * 返回 { ok: true, order } 或 { ok: false, msg }
   *
   * 注意：金额在这里重新按菜单算，不信任购物车里存的价格。
   */
  function createOrder(payload) {
    var p = payload || {};
    var summary = cartSummary();
    if (!summary.count) return { ok: false, msg: '购物车是空的' };

    var mode = p.mode === 'dinein' ? 'dinein' : 'pickup';
    var tableNo = String(p.tableNo || '').trim().slice(0, 20);
    var remark = String(p.remark || '').trim().slice(0, 100);
    if (mode === 'dinein' && !tableNo) return { ok: false, msg: '请先填写桌号' };

    // 先整体校验库存，任何一项不够就整单不成立，避免扣了一半
    var items = [], total = 0;
    for (var i = 0; i < summary.items.length; i++) {
      var it = summary.items[i];
      var goods = findGoods(it.goodsId);
      if (!goods) return { ok: false, msg: it.name + ' 已经下架了，请返回菜单刷新' };
      if (!goods.onSale) return { ok: false, msg: goods.name + ' 已下架' };
      if ((Number(goods.stock) || 0) < it.qty) {
        return { ok: false, msg: goods.name + ' 库存不足，只剩 ' + goods.stock + ' 份' };
      }
      var amount = goods.price * it.qty;
      total += amount;
      items.push({
        goodsId: goods._id,
        name: goods.name,
        emoji: goods.emoji,
        price: goods.price,
        qty: it.qty,
        amount: amount
      });
    }

    var now = Date.now();
    var no = nextPickNo();
    var order = {
      _id: uid('o'),
      orderNo: buildOrderNo(no.day, no.seq),
      pickNo: no.pick,
      status: 'unpaid',
      payStatus: 'unpaid',
      payProof: '',
      mode: mode,
      tableNo: tableNo,
      remark: remark,
      items: items,
      total: total,
      createdAt: now,
      updatedAt: now,
      paidAt: 0,
      timeline: [{ status: 'unpaid', at: now }]
    };

    // 库存落账
    items.forEach(function (it) { bumpStock(it.goodsId, -it.qty, it.qty); });

    var orders = read(K.orders, []);
    orders.unshift(order);
    write(K.orders, orders);
    cartClear();

    return { ok: true, order: decorateOrder(order) };
  }

  function decorateOrder(order) {
    if (!order) return null;
    var currentIndex = FLOW.indexOf(order.status);
    var progress = FLOW.map(function (status, index) {
      var hit = null;
      (order.timeline || []).forEach(function (t) {
        if (t.status === status) hit = t;
      });
      return {
        status: status,
        text: STATUS_TEXT[status],
        done: currentIndex >= index && order.status !== 'cancelled',
        at: hit ? formatClock(hit.at) : ''
      };
    });

    var items = (order.items || []).map(function (i) {
      return {
        goodsId: i.goodsId,
        name: i.name,
        emoji: i.emoji,
        price: i.price,
        qty: i.qty,
        priceText: fen2yuan(i.price),
        amount: i.amount,
        amountText: fen2yuan(i.amount)
      };
    });

    var count = 0;
    items.forEach(function (i) { count += i.qty; });

    return {
      _id: order._id,
      orderNo: order.orderNo,
      pickNo: order.pickNo,
      status: order.status,
      payStatus: order.payStatus,
      payProof: order.payProof || '',
      mode: order.mode,
      tableNo: order.tableNo,
      remark: order.remark,
      items: items,
      total: order.total,
      totalText: fen2yuan(order.total),
      createdAt: order.createdAt,
      paidAt: order.paidAt,
      timeline: order.timeline || [],
      statusText: STATUS_TEXT[order.status] || order.status,
      statusHint: STATUS_HINT[order.status] || '',
      timeText: formatTime(order.createdAt),
      fromNowText: fromNow(order.createdAt),
      itemCount: count,
      itemsSummary: items.map(function (i) { return i.name + ' ×' + i.qty; }).join('、'),
      modeText: order.mode === 'dinein'
        ? '堂食 · ' + (order.tableNo || '未填桌号')
        : '到店自取',
      progress: progress,
      canPay: order.status === 'unpaid',
      canCancel: order.status === 'unpaid' || order.status === 'claimed',
      isFinished: order.status === 'done' || order.status === 'cancelled',
      // 店家确认台用
      waitingConfirm: order.status === 'claimed',
      waitingAccept: order.status === 'pending'
    };
  }

  function allOrders() {
    return read(K.orders, []);
  }

  function getOrder(id) {
    var list = allOrders();
    for (var i = 0; i < list.length; i++) {
      if (list[i]._id === id) return decorateOrder(list[i]);
    }
    return null;
  }

  /**
   * 订单列表
   * filter: 'active' 进行中 / 'done' 已结束 / 'all'
   */
  function listOrders(filter) {
    var list = allOrders();
    var activeSet = ['unpaid', 'claimed', 'pending', 'accepted', 'ready'];

    if (filter === 'active') {
      list = list.filter(function (o) { return activeSet.indexOf(o.status) > -1; });
    } else if (filter === 'done') {
      list = list.filter(function (o) { return ['done', 'cancelled'].indexOf(o.status) > -1; });
    }

    list.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    return list.map(decorateOrder);
  }

  /** 顾客填付款单号 -> 订单进入「待确认」 */
  function claimPaid(orderId, proof) {
    var text = String(proof || '').trim();
    var max = (CFG.pay && CFG.pay.proofMax) || 40;
    if (text.length < 4) return { ok: false, msg: '请填写完整的付款单号' };
    if (text.length > max) return { ok: false, msg: '单号太长了，请只填交易单号' };

    var list = allOrders();
    for (var i = 0; i < list.length; i++) {
      if (list[i]._id !== orderId) continue;
      if (!canTransition(list[i].status, 'claimed')) {
        return { ok: false, msg: '这个订单现在不能提交付款信息了' };
      }
      var now = Date.now();
      list[i].status = 'claimed';
      list[i].payProof = text;
      list[i].payClaimedAt = now;
      list[i].updatedAt = now;
      list[i].timeline.push({ status: 'claimed', at: now });
      write(K.orders, list);
      return { ok: true, order: decorateOrder(list[i]) };
    }
    return { ok: false, msg: '没找到这个订单' };
  }

  /** 店家确认收款：claimed -> pending */
  function confirmPayment(orderId) {
    return setStatus(orderId, 'pending', 'admin');
  }

  /**
   * 状态流转
   * 取消时会退回库存；已收款的单退款这件事本地做不了，只是标记。
   */
  function setStatus(orderId, next, by) {
    var list = allOrders();
    for (var i = 0; i < list.length; i++) {
      var order = list[i];
      if (order._id !== orderId) continue;

      if (!canTransition(order.status, next)) {
        return { ok: false, msg: '「' + (STATUS_TEXT[order.status] || order.status) +
                                '」不能再变成「' + (STATUS_TEXT[next] || next) + '」' };
      }

      var now = Date.now();
      order.status = next;
      order.updatedAt = now;
      order.timeline.push({ status: next, at: now });

      if (next === 'pending') {
        order.payStatus = 'paid';
        order.paidAt = now;
      }
      if (next === 'cancelled') {
        (order.items || []).forEach(function (it) {
          bumpStock(it.goodsId, it.qty, -it.qty);
        });
        if (order.payStatus === 'paid') {
          // 本地模式没有支付通道，退款只能在线下处理，这里如实标记
          order.payStatus = 'refund_pending';
        }
      }

      write(K.orders, list);
      return { ok: true, order: decorateOrder(order) };
    }
    return { ok: false, msg: '没找到这个订单' };
  }

  /** 店家统计（今天卖了多少） */
  function todayStats() {
    var start = new Date();
    start.setHours(0, 0, 0, 0);
    var since = start.getTime();

    var count = 0, amount = 0, doneCount = 0, waiting = 0, pending = 0;
    allOrders().forEach(function (o) {
      if (o.status === 'claimed') waiting += 1;
      if (o.status === 'pending') pending += 1;
      // 营收只算已经确认收款的单：未付款、待确认的都不算
      if (o.payStatus !== 'paid') return;
      if ((o.createdAt || 0) < since) return;
      if (o.status === 'cancelled') return;
      amount += o.total || 0;
      count += 1;
      if (o.status === 'done') doneCount += 1;
    });

    return {
      count: count,
      amount: amount,
      amountText: fen2yuan(amount),
      doneCount: doneCount,
      waitingConfirm: waiting,
      waitingAccept: pending
    };
  }

  /* ============================================================
     会员
     ============================================================ */

  function memberCfg() {
    var m = CFG.member || {};
    return {
      price: Number(m.price) || 100,
      days: Number(m.days) || 365,
      qr: m.qr || (CFG.pay && CFG.pay.qr) || '',
      perks: Array.isArray(m.perks) ? m.perks : []
    };
  }

  function getSession() {
    return read(K.session, null);
  }

  /** 本地登录：手机号 + 称呼。云端模式后换成真实登录 */
  function signIn(phone, name) {
    var p = String(phone || '').trim();
    if (!/^1[3-9]\d{9}$/.test(p)) return { ok: false, msg: '请填写 11 位手机号' };
    var n = String(name || '').trim().slice(0, 12);
    var session = { phone: p, name: n || ('岛民' + p.slice(-4)), at: Date.now() };
    write(K.session, session);
    return { ok: true, session: session };
  }

  function signOut() {
    try { global.localStorage.removeItem(K.session); } catch (e) {}
  }

  /* ---------- 会员名单 ----------
     一个手机号一条记录。以前只存「当前这台设备的一个人」，现在改成名单，
     店家后台能看全部、能手动加人、能续费、能停用。
     老的单条记录会在第一次读取时自动搬进名单，不会丢。 */

  var MEMBER_STATUS = {
    none: '未开通',
    pending: '待确认',
    active: '生效中',
    expired: '已过期',
    frozen: '已停用'
  };

  function mix(a, b) {
    var out = {}, k;
    for (k in a) if (Object.prototype.hasOwnProperty.call(a, k)) out[k] = a[k];
    for (k in b) if (Object.prototype.hasOwnProperty.call(b, k)) out[k] = b[k];
    return out;
  }

  function normalizeMember(raw) {
    var m = raw || {};
    return {
      id: m.id || uid('mem'),
      phone: String(m.phone || ''),
      name: String(m.name || ''),
      cardNo: String(m.cardNo || ''),
      status: m.status || 'pending',
      note: String(m.note || ''),
      proof: String(m.proof || ''),
      appliedAt: Number(m.appliedAt) || 0,
      activatedAt: Number(m.activatedAt) || 0,
      expiresAt: Number(m.expiresAt) || 0,
      createdAt: Number(m.createdAt) || Date.now(),
      history: Array.isArray(m.history) ? m.history : []
    };
  }

  /** 读整份名单，顺手把老的单条记录迁过来 */
  function allMembers() {
    var list = read(K.members, null);

    if (!Array.isArray(list)) {
      list = [];
      var old = read(K.member, null);
      if (old && old.phone) list.push(normalizeMember(old));
      write(K.members, list);
    }

    var out = list.map(normalizeMember);

    // 老记录没有卡号，补一个
    var dirty = false;
    out.forEach(function (m) {
      if (!m.cardNo) {
        m.cardNo = nextCardNo(out);
        dirty = true;
      }
    });
    if (dirty) write(K.members, out);

    return out;
  }

  /** 给一条记录补上算出来的字段：状态文字、剩余天数、文本日期 */
  function decorateMember(m) {
    var now = Date.now();
    var stillValid = m.status === 'active' && m.expiresAt > now;
    var status = (m.status === 'active' && !stillValid) ? 'expired' : m.status;
    var daysLeft = stillValid ? Math.ceil((m.expiresAt - now) / 86400000) : 0;

    return mix(m, {
      status: status,
      statusText: MEMBER_STATUS[status] || status,
      active: status === 'active',
      daysLeft: daysLeft,
      expiringSoon: stillValid && daysLeft <= 30,
      expiresAtText: m.expiresAt ? formatDate(m.expiresAt) : '',
      activatedAtText: m.activatedAt ? formatDate(m.activatedAt) : '',
      appliedAtText: m.appliedAt ? formatDate(m.appliedAt) : ''
    });
  }

  /** 卡号：MD-0001，按已有最大号往后排 */
  function nextCardNo(list) {
    var max = 0;
    list.forEach(function (m) {
      var n = parseInt(String(m.cardNo || '').replace(/\D/g, ''), 10);
      if (n > max) max = n;
    });
    var s = String(max + 1);
    while (s.length < 4) s = '0' + s;
    return 'MD-' + s;
  }

  function listMembers() {
    return allMembers().map(decorateMember);
  }

  function getMemberById(id) {
    var list = allMembers();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return decorateMember(list[i]);
    }
    return null;
  }

  function findMemberByPhone(phone) {
    var p = String(phone || '').trim();
    if (!p) return null;
    var list = allMembers();
    for (var i = 0; i < list.length; i++) {
      if (list[i].phone === p) return decorateMember(list[i]);
    }
    return null;
  }

  function findPendingMember() {
    var list = listMembers();
    for (var i = 0; i < list.length; i++) {
      if (list[i].status === 'pending') return list[i];
    }
    return null;
  }

  /** 当前登录者的会员状态（member.html 用） */
  function getMember() {
    var cfg = memberCfg();
    var session = getSession();
    var m = session ? findMemberByPhone(session.phone) : null;

    if (!m) {
      return {
        status: 'none', statusText: MEMBER_STATUS.none, active: false,
        price: cfg.price, days: cfg.days,
        expiresAtText: '', daysLeft: 0, expiringSoon: false,
        proof: '', phone: '', name: '', cardNo: '', note: '',
        appliedAt: 0, activatedAt: 0, activatedAtText: '', appliedAtText: ''
      };
    }
    return mix(m, { price: cfg.price, days: cfg.days });
  }

  /**
   * 新增或修改一位会员。
   * input: { id, phone, name, note, activate, days, amount }
   *   带 id        -> 改这一条的基本信息
   *   不带 id      -> 新加一条
   *   activate=true -> 加完直接开通
   */
  function saveMember(input) {
    var opt = input || {};
    var now = Date.now();
    var phone = String(opt.phone || '').trim();
    if (!/^1[3-9]\d{9}$/.test(phone)) return { ok: false, msg: '请填写 11 位手机号' };

    var name = String(opt.name || '').trim().slice(0, 12);
    var note = String(opt.note || '').trim().slice(0, 60);
    var list = allMembers();

    var idx = -1;
    if (opt.id) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === opt.id) { idx = i; break; }
      }
      if (idx < 0) return { ok: false, msg: '没找到这位会员' };
    }

    for (var j = 0; j < list.length; j++) {
      if (list[j].phone === phone && j !== idx) {
        return { ok: false, msg: '这个手机号已经有记录了' };
      }
    }

    var id;
    if (idx >= 0) {
      list[idx].phone = phone;
      if (name) list[idx].name = name;
      list[idx].note = note;
      id = list[idx].id;
      write(K.members, list);
    } else {
      var m = normalizeMember({
        phone: phone, name: name, note: note,
        cardNo: nextCardNo(list),
        status: 'none', createdAt: now
      });
      list.push(m);
      id = m.id;
      write(K.members, list);

      if (opt.activate) {
        return activateMemberById(id, opt.days, opt.amount);
      }
    }

    return { ok: true, member: getMemberById(id) };
  }

  /**
   * 开通 / 续费。
   * 还在有效期内的，从原到期日往后顺延；已过期或没开通的，从今天算起。
   */
  function activateMemberById(id, days, amount) {
    var cfg = memberCfg();
    var d = Number(days) || cfg.days;
    var list = allMembers();
    var m = null;

    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) { m = list[i]; break; }
    }
    if (!m) return { ok: false, msg: '没找到这位会员' };

    var now = Date.now();
    var base = (m.status === 'active' && m.expiresAt > now) ? m.expiresAt : now;

    m.status = 'active';
    if (!m.activatedAt) m.activatedAt = now;
    m.expiresAt = base + d * 86400000;
    m.updatedAt = now;
    m.history.push({
      at: now,
      type: m.history.length ? 'renew' : 'activate',
      days: d,
      amount: Number(amount) || 0,
      until: m.expiresAt
    });

    write(K.members, list);
    return { ok: true, member: decorateMember(m) };
  }

  /** 停用（不删记录，续费时还能救回来） */
  function freezeMember(id, frozen) {
    var list = allMembers();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id !== id) continue;
      if (frozen === false) {
        list[i].status = list[i].expiresAt > Date.now() ? 'active' : 'expired';
      } else {
        list[i].status = 'frozen';
      }
      list[i].updatedAt = Date.now();
      write(K.members, list);
      return { ok: true, member: decorateMember(list[i]) };
    }
    return { ok: false, msg: '没找到这位会员' };
  }

  function removeMember(id) {
    var list = allMembers();
    var out = [];
    var hit = false;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) { hit = true; continue; }
      out.push(list[i]);
    }
    if (!hit) return { ok: false, msg: '没找到这位会员' };
    write(K.members, out);
    return { ok: true };
  }

  /** 店家统计：总人数、生效、待确认、快到期 */
  function memberStats() {
    var list = listMembers();
    var out = { total: list.length, active: 0, pending: 0, expired: 0, frozen: 0, expiringSoon: 0 };

    list.forEach(function (m) {
      if (m.status === 'active') out.active += 1;
      else if (m.status === 'pending') out.pending += 1;
      else if (m.status === 'expired') out.expired += 1;
      else if (m.status === 'frozen') out.frozen += 1;
      if (m.expiringSoon) out.expiringSoon += 1;
    });
    return out;
  }

  /* ---------- 顾客侧：申请开通 ---------- */

  /** 提交会员申请（填了付款单号） */
  function applyMember(proof) {
    var session = getSession();
    if (!session) return { ok: false, msg: '请先登录' };

    var text = String(proof || '').trim();
    var max = (CFG.pay && CFG.pay.proofMax) || 40;
    if (text.length < 4) return { ok: false, msg: '请填写完整的付款单号' };
    if (text.length > max) return { ok: false, msg: '单号太长了，请只填交易单号' };

    var now = Date.now();
    var list = allMembers();
    var idx = -1;

    for (var i = 0; i < list.length; i++) {
      if (list[i].phone === session.phone) { idx = i; break; }
    }

    if (idx >= 0) {
      var m = list[idx];
      if (m.status === 'pending') return { ok: false, msg: '申请已经提交了，等店家确认就好' };
      if (m.status === 'active' && m.expiresAt > now) return { ok: false, msg: '会员还在有效期内' };

      m.status = 'pending';
      m.proof = text;
      m.appliedAt = now;
      if (!m.name) m.name = session.name;
      write(K.members, list);
      return { ok: true };
    }

    list.push(normalizeMember({
      phone: session.phone,
      name: session.name,
      cardNo: nextCardNo(list),
      status: 'pending',
      proof: text,
      appliedAt: now
    }));
    write(K.members, list);
    return { ok: true };
  }

  /** 兼容老调用：开通「当前登录的人」那条待确认记录 */
  function activateMember() {
    var m = getMember();
    if (!m || !m.id) return { ok: false, msg: '没有待开通的申请' };
    if (m.status !== 'pending') return { ok: false, msg: '这条申请已经处理过了' };
    return activateMemberById(m.id);
  }

  /** 驳回「当前登录的人」的申请 */
  function rejectMember() {
    var m = getMember();
    if (!m || !m.id || m.status !== 'pending') {
      return { ok: false, msg: '没有待处理的申请' };
    }
    return removeMember(m.id);
  }

  /* ---------- 备份：导出 / 导入 ---------- */

  function exportMembersJson() {
    return JSON.stringify({
      shop: (CFG.shop && CFG.shop.name) || '慢岛',
      at: Date.now(),
      members: allMembers()
    }, null, 2);
  }

  /** CSV 带 BOM，双击用 Excel 打开不会乱码 */
  function exportMembersCsv() {
    var head = ['卡号', '称呼', '手机号', '状态', '开通日期', '到期日期', '剩余天数', '备注'];
    var rows = listMembers().map(function (m) {
      return [m.cardNo, m.name, m.phone, m.statusText,
              m.activatedAtText, m.expiresAtText,
              m.active ? m.daysLeft : '', m.note];
    });

    var lines = [head].concat(rows).map(function (r) {
      return r.map(function (c) {
        var s = String(c == null ? '' : c);
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    });

    return '\ufeff' + lines.join('\r\n') + '\r\n';
  }

  /** 导入 JSON（合并：同手机号的覆盖，新的追加） */
  function importMembersJson(text) {
    var data;
    try {
      data = JSON.parse(String(text || ''));
    } catch (e) {
      return { ok: false, msg: 'JSON 格式不对，请用导出的文件' };
    }

    var incoming = data && Array.isArray(data.members) ? data.members
      : (Array.isArray(data) ? data : null);
    if (!incoming) return { ok: false, msg: '文件里没有会员数据' };

    var list = allMembers();
    var byPhone = {};
    list.forEach(function (m) { byPhone[m.phone] = m; });

    var added = 0, updated = 0;
    incoming.forEach(function (raw) {
      var m = normalizeMember(raw);
      if (!m.phone) return;
      if (byPhone[m.phone]) {
        var exist = byPhone[m.phone];
        exist.name = m.name || exist.name;
        exist.note = m.note || exist.note;
        exist.status = m.status;
        exist.activatedAt = m.activatedAt;
        exist.expiresAt = m.expiresAt;
        exist.cardNo = exist.cardNo || m.cardNo;
        updated += 1;
      } else {
        if (!m.cardNo) m.cardNo = nextCardNo(list);
        list.push(m);
        byPhone[m.phone] = m;
        added += 1;
      }
    });

    write(K.members, list);
    return { ok: true, added: added, updated: updated, total: list.length };
  }


  /* ============================================================
     店家口令
     ============================================================ */

  function isAdminUnlocked() {
    return read(K.admin, false) === true;
  }

  function unlockAdmin(pin) {
    var expect = String((CFG.admin && CFG.admin.pin) || '');
    if (String(pin || '').trim() !== expect) {
      return { ok: false, msg: '口令不对' };
    }
    write(K.admin, true);
    return { ok: true };
  }

  function lockAdmin() {
    try { global.localStorage.removeItem(K.admin); } catch (e) {}
  }

  /* ============================================================
     导出
     ============================================================ */

  global.MandaoShop = {
    backend: BACKEND,
    config: CFG,

    // 工具
    fen2yuan: fen2yuan,
    yuan2fen: yuan2fen,
    formatTime: formatTime,
    formatClock: formatClock,
    formatDate: formatDate,
    fromNow: fromNow,

    // 店铺 / 菜单
    getShop: getShop,
    getCategories: getCategories,
    getGoods: getGoods,
    findGoods: findGoods,

    // 菜单管理（店家后台）
    saveGoods: saveGoods,
    removeGoods: removeGoods,
    setGoodsOnSale: setGoodsOnSale,
    setGoodsStock: setGoodsStock,
    moveGoods: moveGoods,
    saveCategory: saveCategory,
    removeCategory: removeCategory,
    moveCategory: moveCategory,
    resetMenu: resetMenu,

    // 购物车
    cartList: cartList,
    cartMap: cartMap,
    cartAdd: cartAdd,
    cartSetQty: cartSetQty,
    cartRemove: cartRemove,
    cartClear: cartClear,
    cartSummary: cartSummary,

    // 订单
    STATUS_TEXT: STATUS_TEXT,
    STATUS_HINT: STATUS_HINT,
    createOrder: createOrder,
    getOrder: getOrder,
    listOrders: listOrders,
    claimPaid: claimPaid,
    confirmPayment: confirmPayment,
    setStatus: setStatus,
    todayStats: todayStats,

    // 会员
    MEMBER_STATUS: MEMBER_STATUS,
    memberCfg: memberCfg,
    getSession: getSession,
    signIn: signIn,
    signOut: signOut,
    getMember: getMember,
    listMembers: listMembers,
    getMemberById: getMemberById,
    decorateMember: decorateMember,
    findMemberByPhone: findMemberByPhone,
    findPendingMember: findPendingMember,
    saveMember: saveMember,
    activateMemberById: activateMemberById,
    freezeMember: freezeMember,
    removeMember: removeMember,
    memberStats: memberStats,
    applyMember: applyMember,
    activateMember: activateMember,
    rejectMember: rejectMember,
    exportMembersJson: exportMembersJson,
    exportMembersCsv: exportMembersCsv,
    importMembersJson: importMembersJson,

    // 店家
    isAdminUnlocked: isAdminUnlocked,
    unlockAdmin: unlockAdmin,
    lockAdmin: lockAdmin
  };

})(window);
