// 안내문 예시(S01~S08)와 같은 데모 데이터를 넣는다.  사용법: npm run demo
const { openDb, nextOrderId } = require('../src/db');

const db = openDb();
if (db.prepare('SELECT COUNT(*) AS n FROM orders').get().n > 0) {
  console.log('이미 주문이 있어서 데모 데이터를 넣지 않았어요. (data/shop.db 를 지우면 처음부터 시작해요)');
  process.exit(0);
}

const DESC = `경북 청도 밭뜨레정원에서 농약 없이 흙에서 키운 샐러드 채소예요.
여러 가지 잎채소를 한 봉지에 골고루 담았어요.

들어가는 채소 (계절과 밭 상황에 따라 달라져요)
곱슬아삭이, 생채, 청오크, 비타민, 적오크, 적치커리, 황근대, 적근대, 적생채, 적로메인, 적겨자, 세잎겨자, 멀티그린, 그린글레이스, 바티머, 마릴리사`;
// ※ 가격과 용량은 예시예요. 실제 값은 판매자 화면 > 상품에서 바꾸세요.
const pid = db.prepare('INSERT INTO products (name, price, description, image_url) VALUES (?, ?, ?, ?)')
  .run('무농약 허브샐러드 채소 믹스', 15000, DESC, '/images/salad-pack.jpg').lastInsertRowid;

const orders = [
  ['김하늘', 2, '서울시 마포구 1', '문 앞', 1],
  ['이바다', 1, '서울시 강남구 2', '', 1],
  ['박산', 1, '부산시 해운대구 3', '', 1],
  ['최들', 1, '대구시 수성구 4', '', 1],
  ['정숲', 1, '광주시 북구 5', '', 1],
  ['한별', 2, '대전시 유성구 6', '', 0],
  ['오솔', 1, '', '', 1],
  ['유강', 3, '인천시 연수구 8', '', 1],
];
const insOrder = db.prepare(`INSERT INTO orders (id, product_id, product_name, quantity, buyer_name, phone, address, memo, paid, created_at)
  VALUES (?, ?, '무농약 허브샐러드 채소 믹스', ?, ?, '010-0000-0000', ?, ?, ?, ?)`);
for (const [name, q, addr, memo, paid] of orders) {
  insOrder.run(nextOrderId(db), pid, q, name, addr, memo, paid, new Date().toISOString());
}

const t = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
const insChange = db.prepare('INSERT INTO changes (order_id, field, value, received_at, note) VALUES (?, ?, ?, ?, ?)');
insChange.run('S01', 'memo', '경비실', t(9, 10), '문 앞 말고 경비실에 맡겨 주세요');
insChange.run('S02', 'quantity', '3', t(9, 20), '3봉으로 바꿔 주세요');
insChange.run('S02', 'quantity', '2', t(10, 5), '죄송해요, 2봉으로 할게요');
insChange.run('S03', 'status', '취소', t(10, 30), '주문 취소할게요');
insChange.run('S04', 'status', '보류', t(11, 0), '다음 주에 보내 주세요');
insChange.run('S08', 'status', '취소', t(11, 20), '취소 부탁드려요');

console.log('데모 데이터를 넣었어요. npm start 로 실행한 뒤 /admin.html 에서 확인하세요.');
