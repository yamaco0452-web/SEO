const test = require('node:test');
const assert = require('node:assert');
const ExcelJS = require('exceljs');
const { buildShippingList } = require('../src/reconcile');
const { shippingWorkbook } = require('../src/excel');
const { openDb } = require('../src/db');
const { createApp } = require('../server');

const P = '감말랭이 선물세트';
const order = (id, quantity, extra = {}) => ({
  id, product_name: P, quantity, buyer_name: `고객${id}`, phone: '010-0000-0000',
  address: `서울시 ${id}동`, memo: '', status: '접수', paid: 1, created_at: '2026-12-18T09:00:00Z', shipped_at: null, ...extra,
});

// 안내문의 예시 상황
const orders = [
  order('S01', 2, { memo: '문 앞' }),
  order('S02', 1),
  order('S03', 1),
  order('S04', 1),
  order('S05', 1),
  order('S06', 2, { paid: 0 }),
  order('S07', 1, { address: '' }),
  order('S08', 3),
];
let n = 0;
const ch = (order_id, field, value, received_at) => ({ id: ++n, order_id, field, value, received_at });
const changes = [
  ch('S01', 'memo', '경비실', '2026-12-18T10:00:00Z'),
  // 순서가 뒤섞여 들어와도 받은 시각으로 마지막 요청을 고른다
  ch('S02', 'quantity', '2', '2026-12-18T11:30:00Z'),
  ch('S02', 'quantity', '3', '2026-12-18T10:10:00Z'),
  ch('S03', 'status', '취소', '2026-12-18T12:00:00Z'),
  ch('S04', 'status', '보류', '2026-12-18T12:10:00Z'),
  ch('S08', 'address', '', '2026-12-18T12:20:00Z'),
  ch('S08', 'status', '취소', '2026-12-18T12:30:00Z'),
];

test('주문서와 문자를 대조해 오늘 발송 목록을 만든다', () => {
  const r = buildShippingList(orders, changes);
  assert.deepStrictEqual(r.ship.map((o) => o.id), ['S01', 'S02', 'S05']);
  assert.strictEqual(r.count, 3);
  assert.strictEqual(r.totalQuantity, 5);

  const s01 = r.ship.find((o) => o.id === 'S01');
  assert.strictEqual(s01.quantity, 2); // 수량은 그대로
  assert.strictEqual(s01.memo, '경비실'); // 메모만 변경

  assert.strictEqual(r.ship.find((o) => o.id === 'S02').quantity, 2); // 마지막 요청 반영

  const reasons = Object.fromEntries(r.excluded.map((o) => [o.id, o.reason]));
  assert.deepStrictEqual(reasons, {
    S03: '취소',
    S04: '발송 보류',
    S06: '미입금',
    S07: '배송지 누락',
    S08: '취소, 배송지 누락',
  });
});

test('이미 발송한 주문은 다시 나오지 않는다', () => {
  const r = buildShippingList([order('S01', 1, { shipped_at: '2026-12-17T09:00:00Z' }), order('S02', 1)], []);
  assert.deepStrictEqual(r.ship.map((o) => o.id), ['S02']);
  assert.strictEqual(r.excluded.length, 0);
});

test('엑셀: 1번째 시트는 발송목록 한 건당 한 줄, 2번째 시트는 제외 사유', async () => {
  const buf = await shippingWorkbook(buildShippingList(orders, changes));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const [s1, s2] = wb.worksheets;
  assert.strictEqual(s1.name, '발송목록');
  assert.strictEqual(s2.name, '제외목록');
  const rows = s1.getSheetValues().slice(2).map((r) => [r[1], r[5], r[6], r[8]]);
  assert.deepStrictEqual(rows, [
    ['S01', P, 2, '경비실'],
    ['S02', P, 2, ''],
    ['S05', P, 1, ''],
  ]);
  assert.deepStrictEqual(s2.getSheetValues().slice(2).map((r) => r[1]), ['S03', 'S04', 'S06', 'S07', 'S08']);
});

test('API: 구매자 주문부터 판매자 변경 기록, 엑셀 내려받기까지', async () => {
  process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin1234';
  const server = createApp(openDb(':memory:')).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (path, method = 'GET', body) => {
    const res = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body),
    });
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return res;
  };
  try {
    assert.strictEqual((await call('/api/admin/orders')).status, 401);
    assert.strictEqual((await call('/api/admin/login', 'POST', { password: 'wrong' })).status, 401);
    assert.strictEqual((await call('/api/admin/login', 'POST', { password: process.env.ADMIN_PASSWORD })).status, 200);

    const { id: pid } = await (await call('/api/admin/products', 'POST', { name: P, price: 25000 })).json();
    const page = await (await call(`/p/${pid}`)).text();
    assert.match(page, /og:title" content="감말랭이 선물세트"/);

    const o = await (await call('/api/orders', 'POST', {
      product_id: pid, quantity: 1, buyer_name: '김구매', phone: '010-1111-2222', address: '부산시',
    })).json();
    assert.strictEqual(o.id, 'S01');
    assert.strictEqual(o.amount, 25000);

    await call('/api/admin/changes', 'POST', { order_id: 'S01', field: 'quantity', value: 3, received_at: '2026-12-19T01:00:00Z' });
    await call('/api/admin/changes', 'POST', { order_id: 'S01', field: 'quantity', value: 2, received_at: '2026-12-19T02:00:00Z' });

    let ship = await (await call('/api/admin/shipping')).json();
    assert.strictEqual(ship.count, 0); // 아직 미입금
    assert.strictEqual(ship.excluded[0].reason, '미입금');

    await call('/api/admin/orders/S01', 'PATCH', { paid: true });
    ship = await (await call('/api/admin/shipping')).json();
    assert.strictEqual(ship.count, 1);
    assert.strictEqual(ship.totalQuantity, 2);

    const x = await call('/api/admin/shipping.xlsx');
    assert.strictEqual(x.status, 200);
    assert.match(x.headers.get('content-type'), /spreadsheetml/);

    const done = await (await call('/api/admin/shipping/complete', 'POST')).json();
    assert.deepStrictEqual(done.shipped, ['S01']);
    assert.strictEqual((await (await call('/api/admin/shipping')).json()).count, 0);
  } finally {
    server.close();
  }
});

test('API: 상품 수정 (잘못된 값은 막고, 기존 주문의 상품명은 그대로)', async () => {
  process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin1234';
  const server = createApp(openDb(':memory:')).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (path, method = 'GET', body) => {
    const res = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body),
    });
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return res;
  };
  try {
    await call('/api/admin/login', 'POST', { password: process.env.ADMIN_PASSWORD });
    const { id } = await (await call('/api/admin/products', 'POST', { name: '감말랭이', price: 20000 })).json();
    await call('/api/orders', 'POST', { product_id: id, quantity: 1, buyer_name: '김', phone: '010', address: '서울' });

    assert.strictEqual((await call(`/api/admin/products/${id}`, 'PATCH', { name: '  ' })).status, 400);
    assert.strictEqual((await call(`/api/admin/products/${id}`, 'PATCH', { price: -1 })).status, 400);
    assert.strictEqual((await call(`/api/admin/products/${id}`, 'PATCH', { price: 'abc' })).status, 400);
    assert.strictEqual((await call('/api/admin/products/999', 'PATCH', { name: 'x' })).status, 404);

    const ok = await call(`/api/admin/products/${id}`, 'PATCH',
      { name: '감말랭이 선물세트', price: '25000', description: '새 설명', image_url: 'https://example.com/a.jpg' });
    assert.strictEqual(ok.status, 200);
    const [p] = await (await call('/api/products')).json();
    assert.deepStrictEqual([p.name, p.price, p.description, p.image_url],
      ['감말랭이 선물세트', 25000, '새 설명', 'https://example.com/a.jpg']);

    const [o] = await (await call('/api/admin/orders')).json();
    assert.strictEqual(o.product_name, '감말랭이'); // 주문 당시 이름 유지
  } finally {
    server.close();
  }
});

test('API: 용량별 가격, 최소 주문 수량, 상품별 발송 합계', async () => {
  process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin1234';
  const server = createApp(openDb(':memory:')).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (path, method = 'GET', body) => {
    const res = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body),
    });
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return res;
  };
  const buyer = { buyer_name: '서', phone: '010', address: '청도' };
  try {
    await call('/api/admin/login', 'POST', { password: process.env.ADMIN_PASSWORD });
    const salad = (await (await call('/api/admin/products', 'POST',
      { name: '무농약 허브샐러드 200g', price: 4500, unit: '팩', min_qty: 2 })).json()).id;
    const rucola = (await (await call('/api/admin/products', 'POST',
      { name: '루꼴라', unit: '팩', options_text: '50g=3500\n100g=5,000원' })).json()).id;
    assert.strictEqual((await call('/api/admin/products', 'POST', { name: 'x', options_text: '50g 3500' })).status, 400);

    const [, r] = await (await call('/api/products')).json();
    assert.deepStrictEqual(r.options, [{ label: '50g', price: 3500 }, { label: '100g', price: 5000 }]);
    assert.strictEqual(r.price, 3500); // 대표 가격 = 가장 싼 옵션

    // 최소 수량
    const one = await call('/api/orders', 'POST', { product_id: salad, quantity: 1, ...buyer });
    assert.strictEqual(one.status, 400);
    assert.match((await one.json()).error, /2팩부터/);
    const o1 = await (await call('/api/orders', 'POST', { product_id: salad, quantity: 2, ...buyer })).json();
    assert.strictEqual(o1.amount, 9000);

    // 용량 선택
    assert.strictEqual((await call('/api/orders', 'POST', { product_id: rucola, quantity: 1, ...buyer })).status, 400);
    assert.strictEqual((await call('/api/orders', 'POST', { product_id: rucola, option: '1kg', quantity: 1, ...buyer })).status, 400);
    const o2 = await (await call('/api/orders', 'POST', { product_id: rucola, option: '100g', quantity: 2, ...buyer })).json();
    assert.strictEqual(o2.amount, 10000);
    assert.strictEqual(o2.productName, '루꼴라 100g');

    // 판매자 직접 등록은 최소 수량 예외
    const m = await call('/api/admin/orders', 'POST', { product_id: salad, quantity: 1, buyer_name: '김', address: '서울', paid: true });
    assert.strictEqual(m.status, 200);

    for (const id of ['S01', 'S02']) await call(`/api/admin/orders/${id}`, 'PATCH', { paid: true });
    const ship = await (await call('/api/admin/shipping')).json();
    assert.deepStrictEqual(ship.byProduct, [
      { product_name: '무농약 허브샐러드 200g', unit: '팩', quantity: 3 },
      { product_name: '루꼴라 100g', unit: '팩', quantity: 2 },
    ]);

    const page = await (await call(`/p/${rucola}`)).text();
    assert.match(page, /value="100g" data-price="5000"/);
    assert.match(await (await call(`/p/${salad}`)).text(), /2팩부터 주문할 수 있어요/);
  } finally {
    server.close();
  }
});

test('API: 상품 사진 올리기', async () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin1234';
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-'));
  const server = createApp(openDb(':memory:'), { uploadDir }).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
  const upload = (body, type, cookie = '') =>
    fetch(base + '/api/admin/uploads', { method: 'POST', headers: { 'Content-Type': type, cookie }, body });
  try {
    assert.strictEqual((await upload(jpg, 'image/jpeg')).status, 401);
    const login = await fetch(base + '/api/admin/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];

    // 사진이 아닌 파일(이름만 사진인 것 포함)은 막는다
    assert.strictEqual((await upload(Buffer.from('<script>'), 'image/jpeg', cookie)).status, 400);
    assert.strictEqual((await upload(Buffer.from('hello'), 'text/plain', cookie)).status, 400);

    const r = await upload(jpg, 'image/jpeg', cookie);
    assert.strictEqual(r.status, 200);
    const { url } = await r.json();
    assert.match(url, /^\/uploads\/\d+-[0-9a-f]+\.jpg$/);
    const served = await fetch(base + url);
    assert.strictEqual(served.status, 200);
    assert.deepStrictEqual(Buffer.from(await served.arrayBuffer()), jpg);
  } finally {
    server.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
});
