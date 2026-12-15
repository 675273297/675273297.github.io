/**
 * 慢岛 · 岛上小铺（商城）数据层
 *
 * 和 shop-core.js（堂食点单）是两套东西：
 *   · 点单：桌号、取餐号、本机 localStorage，一台平板用
 *   · 小铺：外地人也能买，订单在云端，要登录
 *
 * 所有写操作都走 Supabase 里的函数（见 tools/supabase-patch-4-mall.sql），
 * 前端不直接写表，也改不了价格。
 *
 * 用法：
 *   await MandaoMall.list({ category: 'tea', q: '茶' })   // { categories, products }
 *   await MandaoMall.get('yang-sheng-cha')               // 商品详情
 *   MandaoMall.cart.add(slug, 1);                        // 本地购物车
 *   await MandaoMall.createOrder({ ship:'express', receiver:{...}, remark:'' })
 *   await MandaoMall.claimPaid(orderNo, proof)
 *   await MandaoMall.myOrders()
 *   await MandaoMall.myEntitlements()
 *   MandaoMall.admin.*                                   // 店家（后台页用）
 */
(function (global) {
  'use strict';

  var CART_KEY = 'mandao_mall_cart_v1';

  function B() { return global.MandaoBackend; }

  /* ---------- 小工具 ---------- */

  function yuan(fen) {
    var n = Number(fen || 0);
    if (!isFinite(n)) n = 0;
    return (n % 100 === 0) ? String(n / 100) : (n / 100).toFixed(2);
  }

  /** 用户填的「12.5」→ 1250 分 */
  function fen(text) {
    var n = parseFloat(String(text == null ? '' : text).replace(/[^\d.]/g, ''));
    if (!isFinite(n) || n < 0) return 0;
    return Math.round(n * 100);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** 把底层报错翻译成人话 */
  function friendly(e) {
    var BE = B();
    if (BE && BE.isMissingFn && BE.isMissingFn(e)) {
      var err = new Error('小铺还没开通：店家要先在 Supabase 里跑 tools/supabase-patch-4-mall.sql');
      err.code = 'NOT_READY';
      return err;
    }
    if (e && /JWT expired|invalid JWT|jwt malformed|token is expired/i.test(e.message || '')) {
      var e2 = new Error('登录状态过期了，刷新一下页面；还不行就重新登录一次。');
      e2.code = 'LOGIN';
      return e2;
    }
    return e;
  }

  function call(fn, args) {
    var BE = B();
    if (!BE || typeof BE.rpc !== 'function') {
      return Promise.reject(new Error('后端脚本没加载'));
    }
    return BE.rpc(fn, args || {}).catch(function (e) { throw friendly(e); });
  }

  function needLogin() {
    var BE = B();
    if (!BE || !BE.loggedIn()) {
      var e = new Error('请先登录');
      e.code = 'LOGIN';
      return Promise.reject(e);
    }
    return (BE.ensureSession ? BE.ensureSession() : Promise.resolve()).then(function (s) {
      if (!s) {
        var err = new Error('登录过期了，重新登录一次');
        err.code = 'LOGIN';
        throw err;
      }
      return s;
    });
  }

  /* ---------- 逛 ---------- */

  function list(opts) {
    opts = opts || {};
    return call('mall_list_products', {
      p_category: opts.category || null,
      p_q: opts.q || null
    }).then(function (r) {
      return {
        categories: (r && r.categories) || [],
        products: (r && r.products) || []
      };
    });
  }

  function get(slug) {
    return call('mall_get_product', { p_slug: slug });
  }

  /* ---------- 本地购物车 ---------- */

  function readCart() {
    try {
      var raw = global.localStorage.getItem(CART_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function writeCart(arr) {
    try { global.localStorage.setItem(CART_KEY, JSON.stringify(arr)); } catch (e) {}
    try { global.dispatchEvent(new CustomEvent('mandao:mall-cart')); } catch (e2) {}
    return arr;
  }

  var cart = {
    items: readCart,

    add: function (p, qty) {
      if (!p || !p.slug) return readCart();
      var n = Math.max(1, parseInt(qty, 10) || 1);
      var arr = readCart();
      var hit = null;
      for (var i = 0; i < arr.length; i++) if (arr[i].slug === p.slug) hit = arr[i];

      if (hit) {
        hit.qty = Math.min(hit.qty + n, 99);
        // 顺手把展示用的快照刷新一下（价格仍以服务端为准）
        hit.title = p.title || hit.title;
        hit.price_fen = p.price_fen;
        hit.cover_url = p.cover_url || hit.cover_url;
        hit.kind = p.kind || hit.kind;
        hit.pickup_ok = p.pickup_ok !== false;
        hit.express_ok = p.express_ok !== false;
      } else {
        arr.push({
          slug: p.slug,
          title: p.title || p.slug,
          price_fen: Number(p.price_fen || 0),
          cover_url: p.cover_url || '',
          kind: p.kind === 'virtual' ? 'virtual' : 'physical',
          pickup_ok: p.pickup_ok !== false,
          express_ok: p.express_ok !== false,
          qty: n
        });
      }
      return writeCart(arr);
    },

    setQty: function (slug, qty) {
      var n = parseInt(qty, 10) || 0;
      var arr = readCart();
      for (var i = 0; i < arr.length; i++) {
        if (arr[i].slug === slug) {
          if (n <= 0) { arr.splice(i, 1); }
          else { arr[i].qty = Math.min(n, 99); }
          break;
        }
      }
      return writeCart(arr);
    },

    remove: function (slug) { return cart.setQty(slug, 0); },
    clear: function () { return writeCart([]); },

    /**
     * 用服务端最新的商品表校对本地购物车：
     *   · 商品被删 / 下架了 → 从车里拿掉
     *   · 价格、名字、封面变了 → 换成新的（下单金额本来就以服务端为准，这里只为显示一致）
     * 返回被拿掉了几件。
     */
    sync: function (products) {
      var items = readCart();
      if (!items.length) return 0;
      var by = {}, keep = [], dropped = 0, changed = false;
      (products || []).forEach(function (p) { by[p.slug] = p; });

      items.forEach(function (it) {
        var p = by[it.slug];
        if (!p) { dropped += 1; changed = true; return; }
        if (p.price_fen !== it.price_fen || p.title !== it.title ||
            (p.cover_url || '') !== (it.cover_url || '')) {
          it.title = p.title;
          it.price_fen = p.price_fen;
          it.cover_url = p.cover_url || '';
          it.kind = p.kind;
          it.pickup_ok = p.pickup_ok !== false;
          it.express_ok = p.express_ok !== false;
          changed = true;
        }
        keep.push(it);
      });

      if (changed) writeCart(keep);
      return dropped;
    },

    count: function () {
      return readCart().reduce(function (n, it) { return n + (it.qty || 0); }, 0);
    },

    totalFen: function () {
      return readCart().reduce(function (n, it) {
        return n + (Number(it.price_fen || 0) * (it.qty || 0));
      }, 0);
    },

    hasPhysical: function () {
      return readCart().some(function (it) { return it.kind !== 'virtual'; });
    },

    /** 店里自提可选？全车实物都允许自提才行 */
    canPickup: function () {
      var list0 = readCart();
      var phys = list0.filter(function (it) { return it.kind !== 'virtual'; });
      return phys.length > 0 && phys.every(function (it) { return it.pickup_ok !== false; });
    },

    canExpress: function () {
      var list0 = readCart();
      var phys = list0.filter(function (it) { return it.kind !== 'virtual'; });
      return phys.length > 0 && phys.every(function (it) { return it.express_ok !== false; });
    },

    /** 交给服务端的只有 slug + qty，价格不传 */
    payload: function () {
      return readCart().map(function (it) {
        return { slug: it.slug, qty: it.qty };
      });
    }
  };

  /* ---------- 下单与付款 ---------- */

  function createOrder(opts) {
    opts = opts || {};
    var items = opts.items || cart.payload();
    if (!items.length) return Promise.reject(new Error('购物车是空的'));

    return needLogin()
      .then(function () {
        return call('mall_create_order', {
          p_items: items,
          p_ship: opts.ship || 'none',
          p_receiver: opts.receiver || {},
          p_remark: opts.remark || ''
        });
      })
      .then(function (r) {
        if (!r || !r.ok) throw new Error('下单没成功，稍后再试');
        return r;
      });
  }

  function claimPaid(orderNo, proof) {
    return needLogin().then(function () {
      return call('mall_claim_paid', { p_order_no: orderNo, p_proof: proof });
    });
  }

  function cancelOrder(orderNo) {
    return needLogin().then(function () {
      return call('mall_cancel_order', { p_order_no: orderNo });
    });
  }

  function myOrders() {
    return call('mall_my_orders').then(function (r) { return r || []; });
  }

  function myEntitlements() {
    return call('mall_my_entitlements').then(function (r) { return r || []; });
  }

  /* ---------- 店家后台 ---------- */

  function adminCall(fn, args) {
    return needLogin().then(function () {
      var BE = B();
      return (BE.isAdmin ? BE.isAdmin() : Promise.resolve(false)).then(function (ok) {
        if (!ok) {
          var e = new Error('这个账号不是店家');
          e.code = 'FORBIDDEN';
          throw e;
        }
        return call(fn, args);
      });
    });
  }

  var admin = {
    stats: function () { return adminCall('mall_admin_stats'); },

    categories: function () { return adminCall('mall_admin_list_categories'); },
    saveCategory: function (c) { return adminCall('mall_admin_upsert_category', { p_cat: c }); },
    deleteCategory: function (id) { return adminCall('mall_admin_delete_category', { p_id: id }); },

    products: function () { return adminCall('mall_admin_list_products'); },
    saveProduct: function (p) { return adminCall('mall_admin_upsert_product', { p_prod: p }); },
    setProductSale: function (id, on) {
      return adminCall('mall_admin_set_product', { p_id: id, p_on_sale: !!on });
    },

    addCodes: function (productId, text) {
      return adminCall('mall_admin_add_codes', { p_product: productId, p_text: text });
    },
    codesLeft: function () { return adminCall('mall_admin_codes_left', { p_products: null }); },

    orders: function (status, q) {
      return adminCall('mall_admin_list_orders', { p_status: status || null, p_q: q || null });
    },
    confirmPaid: function (id) { return adminCall('mall_admin_confirm_paid', { p_id: id }); },
    ship: function (id, co, no) {
      return adminCall('mall_admin_ship', { p_id: id, p_co: co, p_no: no });
    },
    setStatus: function (id, next, note) {
      return adminCall('mall_admin_set_status', { p_id: id, p_next: next, p_note: note || '' });
    }
  };

  /* ---------- 界面小工具（几个页面共用） ---------- */

  var STATUS_TEXT = {
    unpaid: '待付款',
    claimed: '待店家确认',
    paid: '已确认收款',
    shipped: '已发货',
    done: '已完成',
    cancelled: '已取消',
    refunded: '已退款'
  };

  var STATUS_CLASS = {
    unpaid: 'is-wait',
    claimed: 'is-wait',
    paid: 'is-ok',
    shipped: 'is-ok',
    done: 'is-done',
    cancelled: 'is-off',
    refunded: 'is-off'
  };

  function statusText(s) { return STATUS_TEXT[s] || s || ''; }
  function statusClass(s) { return STATUS_CLASS[s] || ''; }

  function shipText(o) {
    if (o.ship_method === 'pickup') return '到店自提';
    if (o.ship_method === 'express') return '快递寄出';
    return '无需收货';
  }

  /** 极简 Markdown → HTML：只认空行分段、**加粗**、- 列表、链接 */
  function md(text) {
    var s = esc(text || '');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    var blocks = s.split(/\n{2,}/);
    return blocks.map(function (b) {
      var lines = b.split('\n');
      if (lines.every(function (l) { return /^\s*[-·]\s+/.test(l); })) {
        return '<ul>' + lines.map(function (l) {
          return '<li>' + l.replace(/^\s*[-·]\s+/, '') + '</li>';
        }).join('') + '</ul>';
      }
      return '<p>' + lines.join('<br>') + '</p>';
    }).join('');
  }

  global.MandaoMall = {
    list: list,
    get: get,
    cart: cart,
    createOrder: createOrder,
    claimPaid: claimPaid,
    cancelOrder: cancelOrder,
    myOrders: myOrders,
    myEntitlements: myEntitlements,
    admin: admin,
    yuan: yuan,
    fen: fen,
    esc: esc,
    md: md,
    statusText: statusText,
    statusClass: statusClass,
    shipText: shipText,
    CART_KEY: CART_KEY
  };

})(window);
