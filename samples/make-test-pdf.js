// 產生 samples/links-test.pdf：5 頁，第 1 頁有外部連結與「跳到第 4 頁」的內部連結
// 用法：node samples/make-test-pdf.js
import fs from 'node:fs';

const N = 5;
const objs = []; // objs[i] = 物件 i+1 的內容
const add = (s) => (objs.push(s), objs.length);

const catalog = add('');
const pagesId = add('');
const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
const pageIds = [];
for (let i = 1; i <= N; i++) {
  let text = `BT /F1 48 Tf 72 300 Td (Page ${i}) Tj ET`;
  let annots = '';
  if (i === 1) {
    text += ' BT /F1 20 Tf 0 0 1 rg 72 200 Td (Open example.com) Tj ET';
    text += ' BT /F1 20 Tf 0 0 1 rg 72 150 Td (Jump to page 4) Tj ET';
  }
  const content = add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  const page = add('');
  pageIds.push(page);
  if (i === 1) {
    const ext = add('<< /Type /Annot /Subtype /Link /Rect [70 195 260 220] /Border [0 0 0] /A << /S /URI /URI (https://example.com/) >> >>');
    const int = add(`<< /Type /Annot /Subtype /Link /Rect [70 145 230 170] /Border [0 0 0] /Dest [__P4__ /Fit] >>`);
    annots = ` /Annots [${ext} 0 R ${int} 0 R]`;
  }
  objs[page - 1] = `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 720 405] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R${annots} >>`;
}
objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
objs[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(' ')}] /Count ${N} >>`;

let out = '%PDF-1.4\n';
const offsets = objs.map((o, i) => {
  const at = out.length;
  out += `${i + 1} 0 obj\n${o.replace('__P4__', `${pageIds[3]} 0 R`)}\nendobj\n`;
  return at;
});
const xref = out.length;
out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
fs.writeFileSync(new URL('./links-test.pdf', import.meta.url), out, 'latin1');
console.log('wrote samples/links-test.pdf');
