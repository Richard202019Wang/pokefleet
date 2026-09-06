/**
 * 最小 xlsx 读取器：只做"把第一张表读成二维字符串数组"这一件事。
 *
 * 为什么自己写而不是引 SheetJS：扩展的 CSP 不允许远程脚本，打包进来又是几百 KB，
 * 而我们只需要读值、不需要样式/公式/日期格式。xlsx 就是个 zip 装 XML，
 * 浏览器原生的 DecompressionStream('deflate-raw') 正好能解 zip 里的 deflate 数据。
 *
 * 不支持：加密表格、zip64（>4GB）。账号表远不到这个量级。
 */

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;

/** 读 zip 的中央目录，拿到每个文件的偏移与压缩方式。 */
function readZipIndex(buf) {
  const dv = new DataView(buf);
  // EOCD 在文件末尾，但后面可能跟着注释，所以要往前扫（注释最长 65535）
  let eocd = -1;
  const min = Math.max(0, buf.byteLength - 65557);
  for (let i = buf.byteLength - 22; i >= min; i -= 1) {
    if (dv.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 xlsx 文件（找不到 zip 结构）');

  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const files = new Map();
  const dec = new TextDecoder();
  for (let i = 0; i < count; i += 1) {
    if (off + 46 > buf.byteLength || dv.getUint32(off, true) !== SIG_CENTRAL) break;
    const method = dv.getUint16(off + 10, true);
    const compSize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const localOff = dv.getUint32(off + 42, true);
    const name = dec.decode(new Uint8Array(buf, off + 46, nameLen));
    files.set(name, { method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return { dv, buf, files };
}

async function readEntry(zip, name) {
  const f = zip.files.get(name);
  if (!f) return null;
  // 本地头长度不固定：30 字节定长 + 文件名 + 扩展字段，且这两个长度可能与中央目录不同
  const nameLen = zip.dv.getUint16(f.localOff + 26, true);
  const extraLen = zip.dv.getUint16(f.localOff + 28, true);
  const start = f.localOff + 30 + nameLen + extraLen;
  const data = new Uint8Array(zip.buf, start, f.compSize);
  if (f.method === 0) return new TextDecoder().decode(data); // stored，未压缩
  if (f.method !== 8) throw new Error(`xlsx 用了不支持的压缩方式（${f.method}）`);
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}

/** "B12" → 1（0 基列号）。合并单元格会跳号，所以必须按 r 属性定位，不能按出现顺序。 */
function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || '');
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  // 一个 <si> 可能被富文本拆成多个 <t>，要拼起来
  return [...doc.getElementsByTagName('si')].map(
    (si) => [...si.getElementsByTagName('t')].map((t) => t.textContent ?? '').join(''),
  );
}

function xmlDoc(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('xlsx 内部 XML 损坏');
  return doc;
}

/**
 * 第一张工作表未必叫 sheet1.xml —— 表格另存、删表重建之后文件名会变，
 * 单纯按文件名排序会读错表。所以先试常见名，不中就顺着 workbook 的关系 id 找。
 */
async function firstWorksheetPath(zip) {
  if (zip.files.has('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml';
  const [wbText, relText] = await Promise.all([
    readEntry(zip, 'xl/workbook.xml'),
    readEntry(zip, 'xl/_rels/workbook.xml.rels'),
  ]);
  if (wbText && relText) {
    const sheet = xmlDoc(wbText).querySelector('sheet');
    const rid = sheet?.getAttribute('r:id')
      ?? sheet?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    const rel = rid && [...xmlDoc(relText).querySelectorAll('Relationship')]
      .find((n) => n.getAttribute('Id') === rid);
    let target = rel?.getAttribute('Target') ?? '';
    if (target) {
      target = target.replace(/^\//, '').replace(/^\.\//, '');
      return target.startsWith('xl/') ? target : `xl/${target}`;
    }
  }
  const fallback = [...zip.files.keys()].filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort()[0];
  if (!fallback) throw new Error('xlsx 里找不到工作表');
  return fallback;
}

function parseSheet(xml, shared) {
  const doc = xmlDoc(xml);
  const grid = [];
  for (const rowNode of doc.querySelectorAll('sheetData > row')) {
    // 用 r 属性定位：Excel 不会为空行写 XML，行号是跳的，按出现顺序堆会整体前移
    const rowNo = Math.max(1, Number(rowNode.getAttribute('r') || grid.length + 1));
    const cells = grid[rowNo - 1] ?? [];
    for (const c of rowNode.querySelectorAll(':scope > c')) {
      const t = c.getAttribute('t') ?? '';
      let val = '';
      if (t === 'inlineStr') {
        val = [...c.querySelectorAll('is t')].map((x) => x.textContent ?? '').join('');
      } else {
        const v = c.querySelector('v')?.textContent ?? '';
        if (t === 's') val = shared[+v] ?? '';
        else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
        else val = v;
      }
      cells[colIndex(c.getAttribute('r'))] = String(val ?? '').trim();
    }
    grid[rowNo - 1] = cells;
  }
  return grid;
}

/**
 * 把 xlsx 读成二维数组（第一张工作表）。空单元格是 undefined，取值时记得兜底。
 * @param {ArrayBuffer} buf
 * @returns {Promise<string[][]>}
 */
export async function readXlsx(buf) {
  const zip = readZipIndex(buf);
  const sheetPath = await firstWorksheetPath(zip);
  const [sheetXml, sharedXml] = await Promise.all([
    readEntry(zip, sheetPath),
    readEntry(zip, 'xl/sharedStrings.xml'),
  ]);
  if (!sheetXml) throw new Error(`xlsx 中读不到 ${sheetPath}`);
  return parseSheet(sheetXml, parseSharedStrings(sharedXml));
}

/**
 * CSV / TSV。必须走引号状态机，不能 split：
 * 密码里带一个逗号（Excel 会导出成 "pa,ss"）就会被劈成两列，而且错得悄无声息。
 */
export function readDelimited(text, delimiter) {
  const d = delimiter ?? (text.includes('\t') ? '\t' : ',');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i <= text.length; i += 1) {
    const ch = text[i] ?? '\n';
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } // "" 是转义的引号
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === d) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n') {
      row.push(cell.replace(/\r$/, '').trim());
      if (row.some((v) => v)) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  return rows;
}

/** 按扩展名选解析方式；.xls 是另一种二进制格式，明确告诉用户怎么办。 */
export async function readAccountFile(file) {
  const name = String(file?.name ?? '').toLowerCase();
  if (/\.(xlsx|xlsm)$/.test(name)) return readXlsx(await file.arrayBuffer());
  if (/\.csv$/.test(name)) return readDelimited(await file.text(), ',');
  if (/\.(tsv|txt)$/.test(name)) return readDelimited(await file.text(), name.endsWith('.tsv') ? '\t' : undefined);
  if (/\.xls$/.test(name)) throw new Error('旧版 .xls 不支持，请在 Excel 里另存为 .xlsx 或导出 CSV');
  throw new Error('仅支持 .xlsx / .xlsm / .csv / .tsv / .txt');
}

/**
 * 从二维表里认出账号/密码/序号三列。
 * 优先读表头（你的表是「账号 密码 序号」），没表头就按前三列的位置来。
 * @returns {{rows:Array<{username,password,label}>, skippedHeader:boolean, badRows:number}}
 */
export function tableToAccounts(table) {
  if (!table?.length) return { rows: [], skippedHeader: false, badRows: 0 };

  const HEAD = {
    username: /^(账号|帐号|用户名|username|user|account)$/i,
    password: /^(密码|password|pass|pwd)$/i,
    label: /^(序号|标签|名称|保存名称|label|name|index)$/i,
  };
  let cu = 0; let cp = 1; let cl = 2;
  let skippedHeader = false;

  const first = table[0].map((s) => String(s ?? '').trim());
  if (first.some((v) => HEAD.username.test(v) || HEAD.password.test(v))) {
    skippedHeader = true;
    first.forEach((v, i) => {
      if (HEAD.username.test(v)) cu = i;
      else if (HEAD.password.test(v)) cp = i;
      else if (HEAD.label.test(v)) cl = i;
    });
  }

  const rows = [];
  let badRows = 0;
  for (const raw of table.slice(skippedHeader ? 1 : 0)) {
    const username = String(raw?.[cu] ?? '').trim();
    const password = String(raw?.[cp] ?? '').trim();
    const label = String(raw?.[cl] ?? '').trim();
    if (!username && !password) continue; // 整行空，跳过不算错
    if (!username || !password) { badRows += 1; continue; }
    rows.push({ username, password, label });
  }
  return { rows, skippedHeader, badRows };
}
