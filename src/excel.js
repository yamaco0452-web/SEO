const ExcelJS = require('exceljs');

// 1번째 시트: 발송목록(한 건당 한 줄), 2번째 시트: 제외목록(주문번호와 사유)
async function shippingWorkbook({ ship, excluded }, productNameFallback = '') {
  const wb = new ExcelJS.Workbook();

  const s1 = wb.addWorksheet('발송목록');
  s1.columns = [
    { header: '주문번호', key: 'id', width: 10 },
    { header: '받는 분', key: 'buyer_name', width: 12 },
    { header: '연락처', key: 'phone', width: 16 },
    { header: '배송지', key: 'address', width: 44 },
    { header: '상품명', key: 'product_name', width: 22 },
    { header: '수량', key: 'quantity', width: 8 },
    { header: '단위', key: 'unit', width: 6 },
    { header: '배송메모', key: 'memo', width: 24 },
  ];
  for (const o of ship) {
    s1.addRow({ ...o, product_name: o.product_name || productNameFallback, quantity: Number(o.quantity) });
  }

  const s2 = wb.addWorksheet('제외목록');
  s2.columns = [
    { header: '주문번호', key: 'id', width: 10 },
    { header: '주문자', key: 'buyer_name', width: 12 },
    { header: '사유', key: 'reason', width: 30 },
  ];
  for (const o of excluded) s2.addRow(o);

  for (const s of [s1, s2]) {
    s.getRow(1).font = { bold: true };
    s.views = [{ state: 'frozen', ySplit: 1 }];
  }
  return wb.xlsx.writeBuffer();
}

module.exports = { shippingWorkbook };
