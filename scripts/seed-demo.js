// 안내문 예시(S01~S08)와 같은 데모 데이터를 넣는다.  사용법: npm run demo
const { openDb, nextOrderId } = require('../src/db');

const db = openDb();
if (db.prepare('SELECT COUNT(*) AS n FROM orders').get().n > 0) {
  console.log('이미 주문이 있어서 데모 데이터를 넣지 않았어요. (data/shop.db 를 지우면 처음부터 시작해요)');
  process.exit(0);
}

const pid = db.prepare('INSERT INTO products (name, price, description) VALUES (?, ?, ?)')
  .run('감말랭이 선물세트', 25000, '상주 곶감으로 만든 감말랭이 선물세트입니다.').lastInsertRowid;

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
  VALUES (?, ?, '감말랭이 선물세트', ?, ?, '010-0000-0000', ?, ?, ?, ?)`);
for (const [name, q, addr, memo, paid] of orders) {
  insOrder.run(nextOrderId(db), pid, q, name, addr, memo, paid, new Date().toISOString());
}

const t = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
const insChange = db.prepare('INSERT INTO changes (order_id, field, value, received_at, note) VALUES (?, ?, ?, ?, ?)');
insChange.run('S01', 'memo', '경비실', t(9, 10), '문 앞 말고 경비실에 맡겨 주세요');
insChange.run('S02', 'quantity', '3', t(9, 20), '3세트로 바꿔 주세요');
insChange.run('S02', 'quantity', '2', t(10, 5), '죄송해요, 2세트로 할게요');
insChange.run('S03', 'status', '취소', t(10, 30), '주문 취소할게요');
insChange.run('S04', 'status', '보류', t(11, 0), '다음 주에 보내 주세요');
insChange.run('S08', 'status', '취소', t(11, 20), '취소 부탁드려요');

console.log('데모 데이터를 넣었어요. npm start 로 실행한 뒤 /admin.html 에서 확인하세요.');
