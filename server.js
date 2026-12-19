const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { openDb, nextOrderId } = require('./src/db');
const { CHANGEABLE_FIELDS, applyChanges, buildShippingList } = require('./src/reconcile');
const { shippingWorkbook } = require('./src/excel');

const SHOP_NAME = process.env.SHOP_NAME || '밭뜨레정원';
const SHOP_TAGLINE = process.env.SHOP_TAGLINE || '흙에서 자란 무농약 샐러드 채소';
const SHOP_LOCATION = process.env.SHOP_LOCATION || '경북 청도';
const UNIT = process.env.UNIT || '봉'; // 수량 단위 (봉, 팩, 박스 ...)
const BANK_ACCOUNT = process.env.BANK_ACCOUNT || '(입금 계좌를 BANK_ACCOUNT 환경변수에 적어 주세요)';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin1234';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => new Date().toISOString();

function createApp(db = openDb()) {
  const app = express();
  app.set('trust proxy', true); // 호스팅(https) 뒤에서도 올바른 주소로 OG 링크를 만들기 위해
  app.use(express.json());
  app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));

  // ---------- 판매자 로그인 (비밀번호 하나, 쿠키 세션) ----------
  const sessions = new Set();
  const getCookie = (req, name) =>
    (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).find(([k]) => k === name)?.[1];
  const requireAdmin = (req, res, next) =>
    sessions.has(getCookie(req, 'sid')) ? next() : res.status(401).json({ error: '로그인이 필요해요.' });

  app.post('/api/admin/login', (req, res) => {
    const given = Buffer.from(String(req.body?.password || ''));
    const want = Buffer.from(ADMIN_PASSWORD);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      return res.status(401).json({ error: '비밀번호가 맞지 않아요.' });
    }
    const sid = crypto.randomBytes(24).toString('hex');
    sessions.add(sid);
    res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 12}`);
    res.json({ ok: true });
  });
  app.post('/api/admin/logout', (req, res) => {
    sessions.delete(getCookie(req, 'sid'));
    res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
    res.json({ ok: true });
  });
  app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ok: true }));

  // ---------- 구매자 ----------
  app.get('/api/shop', (req, res) => res.json({ name: SHOP_NAME, tagline: SHOP_TAGLINE, location: SHOP_LOCATION, unit: UNIT, bankAccount: BANK_ACCOUNT }));
  app.get('/api/products', (req, res) => {
    res.json(db.prepare('SELECT * FROM products WHERE active = 1 ORDER BY id DESC').all());
  });

  // 상품 상세: 인스타그램 공유 시 미리보기(OG 태그)가 보이도록 서버에서 HTML을 만든다.
  app.get('/p/:id', (req, res) => {
    const p = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(req.params.id);
    if (!p) return res.status(404).send('상품을 찾을 수 없어요.');
    const url = `${req.protocol}://${req.get('host')}/p/${p.id}`;
    const imageUrl = p.image_url && p.image_url.startsWith('/') ? `${req.protocol}://${req.get('host')}${p.image_url}` : p.image_url;
    res.send(`<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.name)} | ${esc(SHOP_NAME)}</title>
<meta property="og:type" content="product">
<meta property="og:title" content="${esc(p.name)}">
<meta property="og:description" content="${esc(p.description || `${p.price.toLocaleString('ko-KR')}원`)}">
${imageUrl ? `<meta property="og:image" content="${esc(imageUrl)}">` : ''}
<meta property="og:url" content="${esc(url)}">
<link rel="stylesheet" href="/style.css">
</head><body>
<header class="top"><a href="/">${esc(SHOP_NAME)}</a><span class="right">${esc(SHOP_TAGLINE)}</span></header>
<main class="wrap product" data-product-id="${p.id}" data-price="${p.price}">
  ${p.image_url ? `<img class="hero" src="${esc(p.image_url)}" alt="${esc(p.name)}">` : ''}
  <h1>${esc(p.name)}</h1>
  <p class="price">${p.price.toLocaleString('ko-KR')}원</p>
  <p class="desc">${esc(p.description)}</p>
  <button class="ghost" id="share">링크 복사 (인스타그램 공유용)</button>

  <form id="order-form" class="card">
    <h2>주문하기</h2>
    <label>수량 (${esc(UNIT)}) <input name="quantity" type="number" min="1" value="1" required></label>
    <label>받는 분 <input name="buyer_name" required></label>
    <label>연락처 <input name="phone" type="tel" placeholder="010-0000-0000" required></label>
    <label>배송지 <input name="address" required></label>
    <label>배송메모 <input name="memo" placeholder="예: 문 앞"></label>
    <p class="total">합계 <b id="total">${p.price.toLocaleString('ko-KR')}</b>원</p>
    <button type="submit">주문하기</button>
  </form>
  <div id="done" class="card hidden"></div>
</main>
<script src="/product.js"></script>
</body></html>`);
  });

  app.post('/api/orders', (req, res) => {
    const b = req.body || {};
    const p = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(b.product_id);
    const quantity = Number(b.quantity);
    if (!p) return res.status(400).json({ error: '상품을 찾을 수 없어요.' });
    if (!Number.isInteger(quantity) || quantity < 1) return res.status(400).json({ error: '수량을 확인해 주세요.' });
    if (!b.buyer_name || !b.phone) return res.status(400).json({ error: '이름과 연락처를 적어 주세요.' });
    const id = db.transaction(() => {
      const id = nextOrderId(db);
      db.prepare(
        `INSERT INTO orders (id, product_id, product_name, quantity, buyer_name, phone, address, memo, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, p.id, p.name, quantity, b.buyer_name, b.phone, b.address || '', b.memo || '', now());
      return id;
    })();
    res.json({ id, amount: p.price * quantity, bankAccount: BANK_ACCOUNT });
  });

  // ---------- 판매자: 상품 ----------
  app.get('/api/admin/products', requireAdmin, (req, res) => {
    res.json(db.prepare('SELECT * FROM products ORDER BY id DESC').all());
  });
  app.post('/api/admin/products', requireAdmin, (req, res) => {
    const { name, price, description = '', image_url = '' } = req.body || {};
    if (!name || !(Number(price) >= 0)) return res.status(400).json({ error: '상품명과 가격을 적어 주세요.' });
    const r = db
      .prepare('INSERT INTO products (name, price, description, image_url) VALUES (?, ?, ?, ?)')
      .run(name, Number(price), description, image_url);
    res.json({ id: r.lastInsertRowid });
  });
  app.patch('/api/admin/products/:id', requireAdmin, (req, res) => {
    const b = req.body || {};
    if (!db.prepare('SELECT 1 FROM products WHERE id = ?').get(req.params.id)) {
      return res.status(404).json({ error: '없는 상품이에요.' });
    }
    if ('name' in b && !String(b.name).trim()) return res.status(400).json({ error: '상품명을 적어 주세요.' });
    if ('price' in b && !(Number.isInteger(Number(b.price)) && Number(b.price) >= 0)) {
      return res.status(400).json({ error: '가격을 확인해 주세요.' });
    }
    if ('price' in b) b.price = Number(b.price);
    if ('active' in b) b.active = b.active ? 1 : 0;
    // 이미 들어온 주문의 상품명은 주문 당시 이름 그대로 남는다.
    const allowed = ['name', 'price', 'description', 'image_url', 'active'];
    for (const [k, v] of Object.entries(b)) {
      if (allowed.includes(k)) db.prepare(`UPDATE products SET ${k} = ? WHERE id = ?`).run(v, req.params.id);
    }
    res.json({ ok: true });
  });

  // ---------- 판매자: 주문과 변경 요청 ----------
  app.get('/api/admin/orders', requireAdmin, (req, res) => {
    const orders = db.prepare('SELECT * FROM orders ORDER BY CAST(SUBSTR(id, 2) AS INTEGER) DESC').all();
    const changes = db.prepare('SELECT * FROM changes ORDER BY received_at').all();
    res.json(
      orders.map((o) => ({ ...o, final: applyChanges(o, changes), changes: changes.filter((c) => c.order_id === o.id) }))
    );
  });

  // 인스타그램 DM이나 전화로 받은 주문을 판매자가 직접 등록
  app.post('/api/admin/orders', requireAdmin, (req, res) => {
    const b = req.body || {};
    const quantity = Number(b.quantity);
    if (!b.product_name || !b.buyer_name || !(quantity >= 1)) {
      return res.status(400).json({ error: '상품명, 주문자, 수량을 적어 주세요.' });
    }
    const id = db.transaction(() => {
      const id = nextOrderId(db);
      db.prepare(
        `INSERT INTO orders (id, product_id, product_name, quantity, buyer_name, phone, address, memo, paid, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, b.product_id || null, b.product_name, quantity, b.buyer_name, b.phone || '', b.address || '',
        b.memo || '', b.paid ? 1 : 0, now());
      return id;
    })();
    res.json({ id });
  });

  app.patch('/api/admin/orders/:id', requireAdmin, (req, res) => {
    const b = req.body || {};
    if ('paid' in b) db.prepare('UPDATE orders SET paid = ? WHERE id = ?').run(b.paid ? 1 : 0, req.params.id);
    res.json({ ok: true });
  });

  // 고객 문자/DM으로 들어온 변경 요청 기록 (수량, 배송지, 메모, 취소, 보류 ...)
  app.post('/api/admin/changes', requireAdmin, (req, res) => {
    const { order_id, field, value, received_at, note = '' } = req.body || {};
    if (!db.prepare('SELECT 1 FROM orders WHERE id = ?').get(order_id)) {
      return res.status(400).json({ error: '없는 주문번호예요.' });
    }
    if (!(field in CHANGEABLE_FIELDS)) return res.status(400).json({ error: '바꿀 수 없는 항목이에요.' });
    if (field === 'quantity' && !(Number(value) >= 1)) return res.status(400).json({ error: '수량을 확인해 주세요.' });
    const r = db
      .prepare('INSERT INTO changes (order_id, field, value, received_at, note) VALUES (?, ?, ?, ?, ?)')
      .run(order_id, field, String(value), received_at || now(), note);
    res.json({ id: r.lastInsertRowid });
  });
  app.delete('/api/admin/changes/:id', requireAdmin, (req, res) => {
    db.prepare('DELETE FROM changes WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  // ---------- 판매자: 오늘 발송 목록 ----------
  const currentShipping = () =>
    buildShippingList(
      db.prepare('SELECT * FROM orders ORDER BY CAST(SUBSTR(id, 2) AS INTEGER)').all(),
      db.prepare('SELECT * FROM changes').all()
    );

  app.get('/api/admin/shipping', requireAdmin, (req, res) => res.json(currentShipping()));

  app.get('/api/admin/shipping.xlsx', requireAdmin, async (req, res) => {
    const buf = await shippingWorkbook(currentShipping());
    const day = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`발송목록_${day}.xlsx`)}`);
    res.send(Buffer.from(buf));
  });

  // 발송 목록에 있던 주문을 '발송 완료'로 표시 (다음 발송 목록에서 빠짐)
  app.post('/api/admin/shipping/complete', requireAdmin, (req, res) => {
    const { ship } = currentShipping();
    const t = now();
    const mark = db.prepare('UPDATE orders SET shipped_at = ? WHERE id = ?');
    db.transaction(() => ship.forEach((o) => mark.run(t, o.id)))();
    res.json({ shipped: ship.map((o) => o.id) });
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port, () => {
    console.log(`${SHOP_NAME} 실행 중: http://localhost:${port}`);
    console.log(`판매자 관리: http://localhost:${port}/admin.html`);
    if (!process.env.ADMIN_PASSWORD) console.log('경고: ADMIN_PASSWORD 를 설정하지 않아 기본 비밀번호(admin1234)를 사용 중이에요.');
  });
}

module.exports = { createApp };
