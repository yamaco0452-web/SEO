// 주문서와 고객 변경 요청(문자)을 대조해 최종 주문 내용을 만들고,
// 오늘 발송할 주문과 제외할 주문으로 나눈다.
//
// 규칙
// - 주문번호를 기준으로 대조한다.
// - 같은 항목을 여러 번 바꿨다면 가장 마지막 요청(received_at 기준)을 반영한다.
// - 바꾸지 않은 항목은 주문서 값을 그대로 둔다.
// - 취소, 발송 보류, 미입금, 배송지 누락 건은 발송 목록에서 뺀다.

// 고객이 문자로 바꿀 수 있는 항목
const CHANGEABLE_FIELDS = {
  quantity: '수량',
  buyer_name: '받는 분',
  phone: '연락처',
  address: '배송지',
  memo: '배송메모',
  status: '주문 상태', // 값: '접수' | '취소' | '보류'
};

function applyChanges(order, changes) {
  const final = { ...order };
  const mine = changes
    .filter((c) => c.order_id === order.id)
    .sort((a, b) => String(a.received_at).localeCompare(String(b.received_at)) || a.id - b.id);
  for (const c of mine) {
    if (!(c.field in CHANGEABLE_FIELDS)) continue;
    final[c.field] = c.field === 'quantity' ? Number(c.value) : c.value;
  }
  return final;
}

function exclusionReasons(o) {
  const reasons = [];
  if (o.status === '취소') reasons.push('취소');
  if (o.status === '보류') reasons.push('발송 보류');
  if (!o.paid) reasons.push('미입금');
  if (!o.address || !String(o.address).trim()) reasons.push('배송지 누락');
  if (!(Number(o.quantity) > 0)) reasons.push('수량 오류');
  return reasons;
}

function buildShippingList(orders, changes) {
  const ship = [];
  const excluded = [];
  for (const order of orders) {
    if (order.shipped_at) continue; // 이미 발송 완료된 주문은 대상이 아님
    const final = applyChanges(order, changes);
    const reasons = exclusionReasons(final);
    if (reasons.length) excluded.push({ ...final, reason: reasons.join(', ') });
    else ship.push(final);
  }
  const totalQuantity = ship.reduce((sum, o) => sum + Number(o.quantity), 0);
  // 상품(용량)별 합계: 포장할 때 보는 숫자
  const byProduct = [];
  for (const o of ship) {
    let row = byProduct.find((r) => r.product_name === o.product_name && r.unit === (o.unit || ''));
    if (!row) byProduct.push((row = { product_name: o.product_name, unit: o.unit || '', quantity: 0 }));
    row.quantity += Number(o.quantity);
  }
  return { ship, excluded, count: ship.length, totalQuantity, byProduct };
}

module.exports = { CHANGEABLE_FIELDS, applyChanges, exclusionReasons, buildShippingList };
