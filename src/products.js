// 상품의 용량별 가격(옵션) 다루기
// 판매자는 한 줄에 하나씩 "50g=3500" 처럼 적는다. 저장은 JSON 배열 [{label, price}].

function parseOptionsText(text) {
  const options = [];
  for (const raw of String(text || '').split(/\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(.+?)\s*[=:]\s*([\d,]+)\s*원?$/);
    if (!m) throw new Error(`용량별 가격을 "50g=3500" 형식으로 적어 주세요: ${line}`);
    options.push({ label: m[1].trim(), price: Number(m[2].replace(/,/g, '')) });
  }
  return options;
}

const optionsToText = (options) => (options || []).map((o) => `${o.label}=${o.price}`).join('\n');

function readOptions(product) {
  try {
    const v = JSON.parse(product.options || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// DB 행을 화면/API용으로 바꾼다.
function presentProduct(p) {
  const options = readOptions(p);
  return { ...p, options, options_text: optionsToText(options) };
}

// 주문한 옵션의 가격과 주문서에 적힐 상품명
function priceFor(product, optionLabel) {
  const options = readOptions(product);
  if (!options.length) return { price: product.price, productName: product.name };
  const opt = options.find((o) => o.label === optionLabel);
  if (!opt) return null;
  return { price: opt.price, productName: `${product.name} ${opt.label}` };
}

module.exports = { parseOptionsText, optionsToText, readOptions, presentProduct, priceFor };
