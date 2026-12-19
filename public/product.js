const main = document.querySelector('.product');
const form = document.getElementById('order-form');
const totalEl = document.getElementById('total');

// 고른 용량의 가격 x 수량
function updateTotal() {
  const opt = form.querySelector('input[name=option]:checked');
  const price = Number(opt ? opt.dataset.price : main.dataset.price);
  totalEl.textContent = (price * (Number(form.quantity.value) || 0)).toLocaleString('ko-KR');
}
form.addEventListener('input', updateTotal);
updateTotal();

document.getElementById('share').addEventListener('click', async (e) => {
  const url = location.href;
  if (navigator.share) {
    try { await navigator.share({ title: document.title, url }); return; } catch (_) { /* 취소 시 복사로 */ }
  }
  await navigator.clipboard.writeText(url);
  e.target.textContent = '복사했어요! 인스타그램 프로필 링크나 스토리 링크에 붙여 넣으세요';
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(form));
  body.product_id = Number(main.dataset.productId);
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  const res = await fetch('/api/orders', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json();
  btn.disabled = false;
  const done = document.getElementById('done');
  done.classList.remove('hidden');
  if (!res.ok) { done.innerHTML = `<p class="err"></p>`; done.firstChild.textContent = data.error; return; }
  form.classList.add('hidden');
  done.innerHTML = `<h2>주문이 접수됐어요</h2>
    <p>주문번호 <b></b></p>
    <p>상품 <span id="done-product"></span></p>
    <p>입금하실 금액 <b>${data.amount.toLocaleString('ko-KR')}원</b></p>
    <p>입금 계좌 <b></b></p>
    <p class="muted">입금이 확인되면 발송해 드려요. 변경이나 취소는 주문번호와 함께 문자/DM으로 알려 주세요.</p>`;
  const bs = done.querySelectorAll('b');
  bs[0].textContent = data.id;
  document.getElementById('done-product').textContent = `${data.productName} ${body.quantity}${data.unit}`;
  bs[2].textContent = data.bankAccount;
});
