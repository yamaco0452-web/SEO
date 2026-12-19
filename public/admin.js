const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const localTime = (iso) => new Date(iso).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const won = (n) => Number(n).toLocaleString('ko-KR');
const FIELD_LABEL = { quantity: '수량', address: '배송지', memo: '배송메모', buyer_name: '받는 분', phone: '연락처', status: '주문 상태' };

async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && url !== '/api/admin/login') showLogin();
  if (!res.ok) throw new Error(data.error || '오류가 났어요.');
  return data;
}

// ---------- 로그인 ----------
function showLogin() { $('#login').classList.remove('hidden'); $('#app').classList.add('hidden'); $('#logout').classList.add('hidden'); }
function showApp() { $('#login').classList.add('hidden'); $('#app').classList.remove('hidden'); $('#logout').classList.remove('hidden'); refresh(); }
$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/api/admin/login', { method: 'POST', body: { password: e.target.password.value } }); showApp(); }
  catch (err) { $('#login-err').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { await api('/api/admin/logout', { method: 'POST' }); showLogin(); });
api('/api/admin/me').then(showApp).catch(() => {});

// ---------- 탭 ----------
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('[data-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== b.dataset.tab));
}));

// ---------- 데이터 그리기 ----------
let orders = [];
let products = [];

async function refresh() {
  [orders, products] = await Promise.all([api('/api/admin/orders'), api('/api/admin/products')]);
  renderShipping(await api('/api/admin/shipping'));
  renderOrders();
  renderChanges();
  renderProducts();
}

function renderShipping({ ship, excluded, count, byProduct }) {
  $('#ship-summary').textContent = `오늘 보낼 주문 ${count}건`;
  $('#ship-by-product').innerHTML = byProduct.map((r) => `<span>${esc(r.product_name)} ${r.quantity}${esc(r.unit)}</span>`).join('');
  $('#ship-table').innerHTML = '<tr><th>주문번호</th><th>받는 분</th><th>연락처</th><th>배송지</th><th>상품명</th><th>수량</th><th>배송메모</th></tr>' +
    (ship.map((o) => `<tr><td>${esc(o.id)}</td><td>${esc(o.buyer_name)}</td><td>${esc(o.phone)}</td><td>${esc(o.address)}</td>
      <td>${esc(o.product_name)}</td><td>${esc(o.quantity)}${esc(o.unit)}</td><td>${esc(o.memo)}</td></tr>`).join('') ||
      '<tr><td colspan="7" class="muted">보낼 주문이 없어요.</td></tr>');
  $('#excl-table').innerHTML = '<tr><th>주문번호</th><th>주문자</th><th>사유</th></tr>' +
    (excluded.map((o) => `<tr><td>${esc(o.id)}</td><td>${esc(o.buyer_name)}</td><td><span class="tag warn">${esc(o.reason)}</span></td></tr>`).join('') ||
      '<tr><td colspan="3" class="muted">제외된 주문이 없어요.</td></tr>');
}

// 변경된 값은 "원래 → 최종"으로 보여 준다.
const cell = (o, k) => (String(o[k] ?? '') !== String(o.final[k] ?? '')
  ? `<span class="muted"><s>${esc(o[k])}</s></span> <span class="changed">${esc(o.final[k])}</span>`
  : esc(o[k]));

function renderOrders() {
  $('#orders-table').innerHTML = '<tr><th>주문번호</th><th>주문자</th><th>상품</th><th>수량</th><th>배송지</th><th>배송메모</th><th>상태</th><th>입금</th></tr>' +
    (orders.map((o) => `<tr>
      <td>${esc(o.id)}</td><td>${cell(o, 'buyer_name')}<br><span class="muted">${cell(o, 'phone')}</span></td>
      <td>${esc(o.product_name)}</td><td>${cell(o, 'quantity')}${esc(o.unit)}</td><td>${cell(o, 'address')}</td><td>${cell(o, 'memo')}</td>
      <td>${o.shipped_at ? '<span class="tag ok">발송 완료</span>' : cell(o, 'status')}</td>
      <td><label style="margin:0"><input type="checkbox" style="width:auto" data-paid="${esc(o.id)}" ${o.paid ? 'checked' : ''}> 입금</label></td>
    </tr>`).join('') || '<tr><td colspan="8" class="muted">주문이 없어요.</td></tr>');
  $('#change-order').innerHTML = orders.filter((o) => !o.shipped_at)
    .map((o) => `<option value="${esc(o.id)}">${esc(o.id)} · ${esc(o.buyer_name)} · ${esc(o.product_name)} ${esc(o.final.quantity)}${esc(o.unit)}</option>`).join('');
  const keep = $('#manual-product').value;
  $('#manual-product').innerHTML = products.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  if (keep) $('#manual-product').value = keep;
  renderManualOptions();
}
function renderManualOptions() {
  const p = products.find((x) => String(x.id) === $('#manual-product').value);
  const opts = p ? p.options : [];
  $('#manual-option-wrap').classList.toggle('hidden', !opts.length);
  $('#manual-option').innerHTML = opts.map((o) => `<option value="${esc(o.label)}">${esc(o.label)} (${won(o.price)}원)</option>`).join('');
}
$('#manual-product').addEventListener('change', renderManualOptions);

$('#orders-table').addEventListener('change', async (e) => {
  const id = e.target.dataset.paid;
  if (!id) return;
  await api(`/api/admin/orders/${id}`, { method: 'PATCH', body: { paid: e.target.checked } });
  refresh();
});

function renderChanges() {
  const all = orders.flatMap((o) => o.changes).sort((a, b) => b.received_at.localeCompare(a.received_at));
  $('#changes-table').innerHTML = '<tr><th>받은 시각</th><th>주문번호</th><th>항목</th><th>새 값</th><th>메모</th><th></th></tr>' +
    (all.map((c) => `<tr><td>${esc(localTime(c.received_at))}</td><td>${esc(c.order_id)}</td>
      <td>${esc(FIELD_LABEL[c.field] || c.field)}</td><td>${esc(c.value)}</td><td>${esc(c.note)}</td>
      <td><button class="ghost small" data-del="${c.id}">삭제</button></td></tr>`).join('') ||
      '<tr><td colspan="6" class="muted">기록된 변경 요청이 없어요.</td></tr>');
}
$('#changes-table').addEventListener('click', async (e) => {
  if (!e.target.dataset.del || !confirm('이 변경 요청을 지울까요?')) return;
  await api(`/api/admin/changes/${e.target.dataset.del}`, { method: 'DELETE' });
  refresh();
});

function renderProducts() {
  const priceText = (p) => (p.options.length ? p.options.map((o) => `${esc(o.label)} ${won(o.price)}원`).join('<br>') : `${won(p.price)}원`);
  $('#products-table').innerHTML = '<tr><th>번호</th><th>상품명</th><th>가격</th><th>최소 주문</th><th>판매</th><th>공유 링크</th><th></th></tr>' +
    (products.map((p) => `<tr><td>${p.id}</td><td>${esc(p.name)}</td><td>${priceText(p)}</td><td>${p.min_qty}${esc(p.unit)}</td>
      <td><label style="margin:0"><input type="checkbox" style="width:auto" data-active="${p.id}" ${p.active ? 'checked' : ''}> 판매 중</label></td>
      <td><button class="ghost small" data-copy="${location.origin}/p/${p.id}">링크 복사</button></td>
      <td><button class="ghost small" data-edit="${p.id}">수정</button></td></tr>`).join('') ||
      '<tr><td colspan="7" class="muted">상품이 없어요.</td></tr>');
}
$('#products-table').addEventListener('click', async (e) => {
  if (e.target.dataset.edit) return startEdit(Number(e.target.dataset.edit));
  if (!e.target.dataset.copy) return;
  await navigator.clipboard.writeText(e.target.dataset.copy);
  e.target.textContent = '복사됨';
});

// 상품 수정: 표의 '수정'을 누르면 위 폼에 값이 채워지고, 저장하면 고쳐진다.
let editingId = null;
function startEdit(id) {
  const p = products.find((x) => x.id === id);
  const f = $('#product-form');
  editingId = id;
  for (const k of ['name', 'price', 'image_url', 'description', 'unit', 'min_qty', 'options_text']) f[k].value = p[k] ?? '';
  showPhoto(p.image_url);
  if (p.options.length) f.price.value = '';
  $('#product-form-title').textContent = `상품 수정 (${p.id}번)`;
  $('#product-submit').textContent = '저장';
  $('#product-cancel').classList.remove('hidden');
  f.scrollIntoView({ behavior: 'smooth' });
  f.name.focus();
}
function endEdit() {
  editingId = null;
  $('#product-form').reset();
  showPhoto('');
  $('#product-form-title').textContent = '상품 등록';
  $('#product-submit').textContent = '등록';
  $('#product-cancel').classList.add('hidden');
  $('#product-err').textContent = '';
}
$('#product-cancel').addEventListener('click', endEdit);
$('#products-table').addEventListener('change', async (e) => {
  if (!e.target.dataset.active) return;
  await api(`/api/admin/products/${e.target.dataset.active}`, { method: 'PATCH', body: { active: e.target.checked ? 1 : 0 } });
  refresh();
});

// ---------- 사진 올리기 ----------
// 휴대폰 사진은 크기 때문에 긴 쪽 1200px JPG로 줄여서 올린다.
function shrinkImage(file, max = 1200) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('사진을 줄이지 못했어요.'))), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이 사진 형식은 열 수 없어요. JPG나 PNG로 골라 주세요.')); };
    img.src = url;
  });
}
function showPhoto(url) {
  const f = $('#product-form');
  f.image_url.value = url || '';
  $('#photo-preview').classList.toggle('hidden', !url);
  $('#photo-remove').classList.toggle('hidden', !url);
  if (url) $('#photo-preview').src = url;
}
$('#photo-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const status = $('#photo-status');
  status.textContent = '사진을 올리는 중이에요…';
  try {
    const blob = await shrinkImage(file);
    const res = await fetch('/api/admin/uploads', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '사진을 올리지 못했어요.');
    showPhoto(data.url);
    status.textContent = editingId ? '사진을 올렸어요. 저장을 눌러야 상품에 반영돼요.' : '사진을 올렸어요.';
  } catch (err) {
    status.textContent = err.message;
  }
});
$('#photo-remove').addEventListener('click', () => showPhoto(''));

// ---------- 폼 ----------
$('#product-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  try {
    if (editingId) await api(`/api/admin/products/${editingId}`, { method: 'PATCH', body });
    else await api('/api/admin/products', { method: 'POST', body });
    endEdit();
    refresh();
  } catch (err) { $('#product-err').textContent = err.message; }
});

$('#manual-order').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  body.paid = !!body.paid;
  try { await api('/api/admin/orders', { method: 'POST', body }); e.target.reset(); refresh(); }
  catch (err) { alert(err.message); }
});

function renderValueInput() {
  $('#value-slot').innerHTML = $('#change-field').value === 'status'
    ? '<select name="value"><option value="취소">취소</option><option value="보류">발송 보류</option><option value="접수">다시 접수(보류 해제)</option></select>'
    : `<input name="value" ${$('#change-field').value === 'quantity' ? 'type="number" min="1"' : ''} required>`;
}
$('#change-field').addEventListener('change', renderValueInput);
renderValueInput();

function nowLocal() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}
$('#change-time').value = nowLocal();

$('#change-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  body.received_at = new Date(body.received_at || Date.now()).toISOString();
  try {
    await api('/api/admin/changes', { method: 'POST', body });
    $('#change-err').textContent = '';
    e.target.value.value = '';
    e.target.note.value = '';
    $('#change-time').value = nowLocal();
    refresh();
  } catch (err) { $('#change-err').textContent = err.message; }
});

$('#complete').addEventListener('click', async () => {
  if (!confirm('발송 목록에 있는 주문을 모두 발송 완료로 표시할까요?')) return;
  const { shipped } = await api('/api/admin/shipping/complete', { method: 'POST' });
  alert(`${shipped.length}건을 발송 완료로 표시했어요.`);
  refresh();
});
