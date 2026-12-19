const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const { openDb, nextOrderId } = require('./src/db');
const { CHANGEABLE_FIELDS, applyChanges, buildShippingList } = require('./src/reconcile');
const { shippingWorkbook } = require('./src/excel');
const { parseOptionsText, presentProduct, priceFor } = require('./src/products');

const SHOP_NAME = process.env.SHOP_NAME || '밭뜨레정원';
const SHOP_TAGLINE = process.env.SHOP_TAGLINE || '흙에서 자란 무농약 샐러드 채소';
const SHOP_LOCATION = process.env.SHOP_LOCATION || '경북 청도';
const UNIT = process.env.UNIT || '팩'; // 새 상품의 기본 수량 단위 (팩, 봉, 박스 ...)
const BANK_ACCOUNT = process.env.BANK_ACCOUNT || '(입금 계좌를 BANK_ACCOUNT 환경변수에 적어 주세요)';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin1234';
// 판매자가 올린 상품 사진 (데이터베이스처럼 지워지지 않는 곳에 둔다)
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'data', 'uploads');

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => new Date().toISOString();

// 상품 등록/수정 값 검사. 용량별 가격이 있으면 대표 가격은 가장 싼 옵션 가격으로 맞춘다.
function productFields(b, creating) {
  const f = {};
  if (creating || 'name' in b) {
    if (!String(b.name ?? '').trim()) throw new Error('상품명을 적어 주세요.');
    f.name = String(b.name).trim();
  }
  for (const k of ['description', 'image_url']) if (k in b) f[k] = String(b[k] ?? '');
  if ('unit' in b) f.unit = String(b.unit || '').trim() || UNIT;
  if ('min_qty' in b) {
    const n = Number(b.min_qty || 1);
    if (!(Number.isInteger(n) && n >= 1)) throw new Error('최소 주문 수량을 확인해 주세요.');
    f.min_qty = n;
  }
  if ('active' in b) f.active = b.active ? 1 : 0;
  let options = null;
  if ('options_text' in b) options = parseOptionsText(b.options_text);
  else if (Array.isArray(b.options)) options = b.options;
  if (options) f.options = JSON.stringify(options);
  if (options && options.length) {
    f.price = Math.min(...options.map((o) => o.price));
  } else if (creating || ('price' in b && b.price !== '')) {
    const n = Number(b.price);
    if (b.price === '' || b.price == null || !(Number.isInteger(n) && n >= 0)) throw new Error('가격을 확인해 주세요.');
    f.price = n;
  }
  return f;
}

// 사진 파일인지 첫 바이트로 확인한다.
function imageExt(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}

function createApp(db = openDb(), { uploadDir = UPLOAD_DIR } = {}) {
  const app = express();
  app.set('trust proxy', true); // 호스팅(https) 뒤에서도 올바른 주소로 OG 링크를 만들기 위해
  app.use(express.json());
  app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));
  app.use('/uploads', express.static(uploadDir, { maxAge: '30d', immutable: true }));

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
    res.json(db.prepare('SELECT * FROM products WHERE active = 1 ORDER BY id').all().map(presentProduct));
  });

  // 상품 상세: 인스타그램 공유 시 미리보기(OG 태그)가 보이도록 서버에서 HTML을 만든다.
  app.get('/p/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(req.params.id);
    if (!row) return res.status(404).send('상품을 찾을 수 없어요.');
    const p = presentProduct(row);
    const priceText = p.options.length
      ? p.options.map((o) => `${o.label} ${o.price.toLocaleString('ko-KR')}원`).join(' / ')
      : `${p.price.toLocaleString('ko-KR')}원`;
    const firstPrice = p.options.length ? p.options[0].price : p.price;
    const unit = p.unit || UNIT;
    const url = `${req.protocol}://${req.get('host')}/p/${p.id}`;
    const imageUrl = p.image_url && p.image_url.startsWith('/') ? `${req.protocol}://${req.get('host')}${p.image_url}` : p.image_url;
    res.send(`<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.name)} | ${esc(SHOP_NAME)}</title>
<meta property="og:type" content="product">
<meta property="og:title" content="${esc(p.name)}">
<meta property="og:description" content="${esc(`${priceText}${p.description ? ' · ' + p.description.split('\n')[0] : ''}`)}">
${imageUrl ? `<meta property="og:image" content="${esc(imageUrl)}">` : ''}
<meta property="og:url" content="${esc(url)}">
<link rel="stylesheet" href="/style.css">
</head><body>
<header class="top"><a href="/">${esc(SHOP_NAME)}</a><span class="right">${esc(SHOP_TAGLINE)}</span></header>
<main class="wrap product" data-product-id="${p.id}" data-price="${firstPrice}">
  ${p.image_url ? `<img class="hero" src="${esc(p.image_url)}" alt="${esc(p.name)}">` : ''}
  <h1>${esc(p.name)}</h1>
  <p class="price">${esc(priceText)}</p>
  ${p.min_qty > 1 ? `<p class="tag warn">${p.min_qty}${esc(unit)}부터 주문할 수 있어요</p>` : ''}
  <p class="desc">${esc(p.description)}</p>
  <button class="ghost" id="share">링크 복사 (인스타그램 공유용)</button>

  <form id="order-form" class="card">
    <h2>주문하기</h2>
    ${p.options.length ? `<fieldset class="opts"><legend>용량</legend>${p.options.map((o, i) => `
      <label><input type="radio" name="option" value="${esc(o.label)}" data-price="${o.price}" ${i === 0 ? 'checked' : ''}>
      ${esc(o.label)} <b>${o.price.toLocaleString('ko-KR')}원</b></label>`).join('')}</fieldset>` : ''}
    <label>수량 (${esc(unit)}) <input name="quantity" type="number" min="${p.min_qty}" value="${p.min_qty}" required></label>
    <label>받는 분 <input name="buyer_name" required></label>
    <label>연락처 <input name="phone" type="tel" placeholder="010-0000-0000" required></label>
    <label>배송지 <input name="address" required></label>
    <label>배송메모 <input name="memo" placeholder="예: 문 앞"></label>
    <p class="total">합계 <b id="total">${(firstPrice * p.min_qty).toLocaleString('ko-KR')}</b>원</p>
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
    if (quantity < p.min_qty) return res.status(400).json({ error: `${p.min_qty}${p.unit}부터 주문할 수 있어요.` });
    const priced = priceFor(p, b.option);
    if (!priced) return res.status(400).json({ error: '용량을 골라 주세요.' });
    if (!b.buyer_name || !b.phone) return res.status(400).json({ error: '이름과 연락처를 적어 주세요.' });
    const id = db.transaction(() => {
      const id = nextOrderId(db);
      db.prepare(
        `INSERT INTO orders (id, product_id, product_name, unit, quantity, buyer_name, phone, address, memo, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, p.id, priced.productName, p.unit, quantity, b.buyer_name, b.phone, b.address || '', b.memo || '', now());
      return id;
    })();
    res.json({ id, productName: priced.productName, unit: p.unit, amount: priced.price * quantity, bankAccount: BANK_ACCOUNT });
  });

  // ---------- 판매자: 사진 올리기 ----------
  // 화면에서 줄인 사진을 그대로 받아 저장하고, 사진 주소를 돌려준다.
  app.post(
    '/api/admin/uploads',
    requireAdmin,
    express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '8mb' }),
    (req, res) => {
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const ext = buf.length ? imageExt(buf) : null;
      if (!ext) return res.status(400).json({ error: 'JPG, PNG, WEBP 사진만 올릴 수 있어요.' });
      fs.mkdirSync(uploadDir, { recursive: true });
      const name = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(uploadDir, name), buf);
      res.json({ url: `/uploads/${name}` });
    }
  );

  // ---------- 판매자: 상품 ----------
  app.get('/api/admin/products', requireAdmin, (req, res) => {
    res.json(db.prepare('SELECT * FROM products ORDER BY id').all().map(presentProduct));
  });
  app.post('/api/admin/products', requireAdmin, (req, res) => {
    const b = { unit: UNIT, min_qty: 1, description: '', image_url: '', ...(req.body || {}) };
    let fields;
    try { fields = productFields(b, true); } catch (err) { return res.status(400).json({ error: err.message }); }
    const cols = Object.keys(fields);
    const r = db
      .prepare(`INSERT INTO products (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...Object.values(fields));
    res.json({ id: r.lastInsertRowid });
  });
  app.patch('/api/admin/products/:id', requireAdmin, (req, res) => {
    const b = req.body || {};
    if (!db.prepare('SELECT 1 FROM products WHERE id = ?').get(req.params.id)) {
      return res.status(404).json({ error: '없는 상품이에요.' });
    }
    let fields;
    try { fields = productFields(b, false); } catch (err) { return res.status(400).json({ error: err.message }); }
    // 이미 들어온 주문의 상품명은 주문 당시 이름 그대로 남는다.
    for (const [k, v] of Object.entries(fields)) {
      db.prepare(`UPDATE products SET ${k} = ? WHERE id = ?`).run(v, req.params.id);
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
    if (!b.buyer_name || !(quantity >= 1)) return res.status(400).json({ error: '주문자와 수량을 적어 주세요.' });
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(b.product_id);
    if (!p) return res.status(400).json({ error: '상품을 골라 주세요.' });
    const priced = priceFor(p, b.option);
    if (!priced) return res.status(400).json({ error: '용량을 골라 주세요.' });
    // 판매자가 직접 받은 주문은 최소 수량보다 적어도 등록할 수 있게 둔다.
    const id = db.transaction(() => {
      const id = nextOrderId(db);
      db.prepare(
        `INSERT INTO orders (id, product_id, product_name, unit, quantity, buyer_name, phone, address, memo, paid, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, p.id, priced.productName, p.unit, quantity, b.buyer_name, b.phone || '', b.address || '',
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
  if (process.env.NODE_ENV === 'production' && !process.env.ADMIN_PASSWORD) {
    console.error('ADMIN_PASSWORD 환경변수를 설정해야 서버를 켤 수 있어요. (기본 비밀번호로 공개되는 것을 막기 위해)');
    process.exit(1);
  }
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port, () => {
    console.log(`${SHOP_NAME} 실행 중: http://localhost:${port}`);
    console.log(`판매자 관리: http://localhost:${port}/admin.html`);
    if (!process.env.ADMIN_PASSWORD) console.log('경고: ADMIN_PASSWORD 를 설정하지 않아 기본 비밀번호(admin1234)를 사용 중이에요.');
  });
}

module.exports = { createApp };
