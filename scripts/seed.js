// 처음 실행할 때 판매 상품 3가지를 넣는다.          사용법: npm run setup
// --demo 를 붙이면 연습용 예시 주문(S01~S08)도 넣는다. 사용법: npm run demo
// 상품이 이미 있으면 아무것도 하지 않는다. (판매자 화면에서 고친 내용을 덮어쓰지 않기 위해)
const DEMO = process.argv.includes('--demo');
const { openDb, nextOrderId } = require('../src/db');

const db = openDb();
if (db.prepare('SELECT COUNT(*) AS n FROM products').get().n > 0) {
  console.log('이미 상품이 있어서 그대로 두었어요.');
  process.exit(0);
}

const SALAD_DESC = `경북 청도 밭뜨레정원에서 농약 없이 흙에서 키운 샐러드 채소예요.
여러 가지 잎채소를 한 팩(200g)에 골고루 담았어요. 2팩부터 주문할 수 있어요.

들어가는 채소 (계절과 밭 상황에 따라 달라져요)
곱슬아삭이, 생채, 청오크, 비타민, 적오크, 적치커리, 황근대, 적근대, 적생채, 적로메인, 적겨자, 세잎겨자, 멀티그린, 그린글레이스, 바티머, 마릴리사`;

const addProduct = db.prepare(`INSERT INTO products (name, price, description, image_url, unit, min_qty, options)
  VALUES (@name, @price, @description, @image_url, @unit, @min_qty, @options)`);
const salad = addProduct.run({
  name: '무농약 허브샐러드 200g', price: 4500, description: SALAD_DESC, image_url: '/images/salad-pack.jpg',
  unit: '팩', min_qty: 2, options: '[]',
}).lastInsertRowid;
const sizes = JSON.stringify([{ label: '50g', price: 3500 }, { label: '100g', price: 5000 }]);
addProduct.run({
  name: '무농약 루꼴라', price: 3500,
  description: '경북 청도 밭뜨레정원의 땅에서 키운 루꼴라예요.\n무농약 인증 (농림축산식품부, 인증 제16305384호)',
  image_url: '/images/rucola.jpg', unit: '팩', min_qty: 1, options: sizes,
});
addProduct.run({
  name: '무농약 딜', price: 3500, description: '경북 청도 밭뜨레정원에서 농약 없이 키운 딜이에요.',
  image_url: '', unit: '팩', min_qty: 1, options: sizes,
});

if (!DEMO) {
  console.log('판매 상품 3가지를 넣었어요.');
  process.exit(0);
}

// 예시 주문: [받는 분, 상품명(주문서에 적히는 이름), 수량, 배송지, 메모, 입금]
const S = '무농약 허브샐러드 200g';
const orders = [
  ['김하늘', S, 2, '서울시 마포구 1', '문 앞', 1],
  ['이바다', S, 2, '서울시 강남구 2', '', 1],
  ['박산', '무농약 루꼴라 100g', 1, '부산시 해운대구 3', '', 1],
  ['최들', S, 2, '대구시 수성구 4', '', 1],
  ['정숲', '무농약 딜 50g', 1, '광주시 북구 5', '', 1],
  ['한별', S, 4, '대전시 유성구 6', '', 0],
  ['오솔', '무농약 루꼴라 50g', 2, '', '', 1],
  ['유강', S, 3, '인천시 연수구 8', '', 1],
];
const insOrder = db.prepare(`INSERT INTO orders (id, product_id, product_name, unit, quantity, buyer_name, phone, address, memo, paid, created_at)
  VALUES (?, ?, ?, '팩', ?, ?, '010-0000-0000', ?, ?, ?, ?)`);
for (const [name, product, q, addr, memo, paid] of orders) {
  insOrder.run(nextOrderId(db), product === S ? salad : null, product, q, name, addr, memo, paid, new Date().toISOString());
}

const t = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
const insChange = db.prepare('INSERT INTO changes (order_id, field, value, received_at, note) VALUES (?, ?, ?, ?, ?)');
insChange.run('S01', 'memo', '경비실', t(9, 10), '문 앞 말고 경비실에 맡겨 주세요');
insChange.run('S02', 'quantity', '4', t(9, 20), '4팩으로 늘려 주세요');
insChange.run('S02', 'quantity', '3', t(10, 5), '죄송해요, 3팩으로 할게요');
insChange.run('S03', 'status', '취소', t(10, 30), '주문 취소할게요');
insChange.run('S04', 'status', '보류', t(11, 0), '다음 주에 보내 주세요');
insChange.run('S08', 'status', '취소', t(11, 20), '취소 부탁드려요');

console.log('판매 상품 3가지와 연습용 예시 주문을 넣었어요. npm start 로 실행한 뒤 /admin.html 에서 확인하세요.');
