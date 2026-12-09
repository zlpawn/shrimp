/**
 * adapters/sheet-rows.mjs
 *
 * 声明式飞书表格（Feishu Sheets）文章源适配器。
 *
 * 特性：
 * - 100% 只读：仅调用 `sheets +workbook-info`、`sheets +cells-get`、`drive metas batch_query`。
 * - 零硬编码：列映射、起始行、过滤规则 DSL、冷却周期、目标目录均由 sync-config.json 声明。
 * - 富文本链接提取：从 `rich_text` 的 `link` / `mention_token` 与纯文本 URL 中精确提取真实链接。
 * - 批量元数据校验：通过 `drive metas batch_query` 一次拉取最多 40 篇文档的 `latest_modify_time`。
 */

import { execCmd, extractJson, parseLarkDocUrl } from '../lark-to-craft.mjs';

export function parseSheetSourceConfig(source) {
  let spreadsheetToken = source.spreadsheetToken || '';
  let sheetId = source.sheetId || '';

  if (source.larkUrl) {
    try {
      const u = new URL(source.larkUrl);
      const m = u.pathname.match(/\/sheets\/([a-zA-Z0-9_-]+)/);
      if (m && !spreadsheetToken) spreadsheetToken = m[1];
      const qSheet = u.searchParams.get('sheet');
      if (qSheet && !sheetId) sheetId = qSheet;
    } catch {
      // ignore invalid URL, rely on explicit fields
    }
  }

  if (!spreadsheetToken) {
    throw new Error(`[${source.id}] sheet_rows 缺少 spreadsheetToken 或有效飞书表格 larkUrl`);
  }

  return { spreadsheetToken, sheetId };
}

export function normalizeTitleForMatch(title) {
  return String(title || '')
    .trim()
    .replace(/[《》「」『』【】]/g, '')
    .replace(/[“”"'`]/g, '')
    .replace(/\s*[：:]\s*/g, ':')
    .replace(/\s*[—–-]+\s*/g, '-')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function compactTitleForMatch(title) {
  return normalizeTitleForMatch(title).replace(/\s+/g, '');
}

export function extractCellText(cell) {
  if (!cell) return '';
  if (cell.value !== undefined && cell.value !== null && String(cell.value) !== '') {
    return String(cell.value).trim();
  }
  if (Array.isArray(cell.rich_text)) {
    return cell.rich_text.map((seg) => seg?.text || '').join('').trim();
  }
  return '';
}

export function extractCellLinks(cell) {
  if (!cell) return [];
  const links = [];

  if (Array.isArray(cell.rich_text)) {
    for (const seg of cell.rich_text) {
      if (seg?.link) {
        links.push(String(seg.link).trim());
      } else if (seg?.mention_token && seg?.mention_type) {
        // mention_type 22 is typically docx/wiki; fallback URL if link absent
        links.push(`https://feishu.cn/docx/${seg.mention_token}`);
      }
    }
  }

  if (links.length === 0) {
    const text = extractCellText(cell);
    const matches = text.match(/https?:\/\/[^\s<>"')\]]+/g);
    if (matches) {
      links.push(...matches);
    }
  }

  return Array.from(new Set(links));
}

export function extractCellBgColor(cell) {
  return String(cell?.cell_styles?.background_color || '').trim().toLowerCase();
}

/**
 * 通用过滤规则求值引擎（支持 all/any 组合与常见字段/样式谓词）
 */
export function evaluateFilterRule(rule, rowData) {
  if (!rule || typeof rule !== 'object') return true;

  if (Array.isArray(rule.all)) {
    return rule.all.every((sub) => evaluateFilterRule(sub, rowData));
  }
  if (Array.isArray(rule.any)) {
    return rule.any.some((sub) => evaluateFilterRule(sub, rowData));
  }

  const col = String(rule.col || rule.column || '').toUpperCase();
  const cell = rowData.cellsByCol[col] || { text: '', links: [], bgColor: '' };
  const text = cell.text || '';

  switch (rule.type) {
    case 'nonEmpty':
      return text.length > 0;
    case 'empty':
      return text.length === 0;
    case 'equals':
      return text === String(rule.value ?? '');
    case 'notEquals':
      return text !== String(rule.value ?? '');
    case 'contains':
      return text.toLowerCase().includes(String(rule.value ?? '').toLowerCase());
    case 'regex': {
      const re = new RegExp(rule.pattern || '', rule.flags || '');
      return re.test(text);
    }
    case 'cellBgColor': {
      const target = String(rule.equals || rule.value || '').trim().toLowerCase();
      return cell.bgColor === target;
    }
    default:
      return true;
  }
}

export function evaluateFilter(filterConfig, rowData) {
  if (!filterConfig) return true;
  if (Array.isArray(filterConfig)) {
    return filterConfig.every((r) => evaluateFilterRule(r, rowData));
  }
  return evaluateFilterRule(filterConfig, rowData);
}

/**
 * 读取并过滤飞书表格行，返回标准化的文章条目列表
 */
export async function fetchSheetArticles(source, deps = {}) {
  const execFn = deps.execCmdFn || execCmd;
  const { spreadsheetToken, sheetId: configuredSheetId } = parseSheetSourceConfig(source);
  const asIdentity = source.asIdentity || 'user';

  let sheetId = configuredSheetId;
  let range = source.range || '';

  if (!sheetId || !range) {
    const infoRes = await execFn(
      `lark-cli sheets +workbook-info --as ${asIdentity} --spreadsheet-token "${spreadsheetToken}" --json`
    );
    if (!infoRes.ok) {
      throw new Error(infoRes.stderr || infoRes.stdout || 'sheets +workbook-info failed');
    }
    const infoJson = extractJson(infoRes.stdout);
    if (infoJson && infoJson.ok === false) {
      throw new Error(infoJson.error?.message || JSON.stringify(infoJson.error));
    }
    const sheets = infoJson?.data?.sheets || [];
    const targetSheet = sheetId
      ? sheets.find((s) => s.sheet_id === sheetId)
      : sheets[0];
    if (!targetSheet) {
      throw new Error(`未找到目标 Sheet (${sheetId || 'first'})`);
    }
    sheetId = targetSheet.sheet_id;
    if (!range) {
      const maxRows = Math.min(Number(targetSheet.row_count) || 200, 1000);
      const maxCols = Math.min(Number(targetSheet.column_count) || 26, 26);
      const lastCol = String.fromCharCode(64 + Math.max(1, maxCols));
      range = `A1:${lastCol}${maxRows}`;
    }
  }

  const cellsRes = await execFn(
    `lark-cli sheets +cells-get --as ${asIdentity} --spreadsheet-token "${spreadsheetToken}" --sheet-id "${sheetId}" --range "${range}" --include value,style --json`
  );
  if (!cellsRes.ok) {
    throw new Error(cellsRes.stderr || cellsRes.stdout || 'sheets +cells-get failed');
  }
  const cellsJson = extractJson(cellsRes.stdout);
  if (cellsJson && cellsJson.ok === false) {
    throw new Error(cellsJson.error?.message || JSON.stringify(cellsJson.error));
  }

  const rangeBlock = cellsJson?.data?.ranges?.[0];
  if (!rangeBlock) {
    throw new Error('sheets +cells-get 未返回有效数据区域');
  }

  const rowIndices = rangeBlock.row_indices || [];
  const colIndices = rangeBlock.col_indices || [];
  const cellsGrid = rangeBlock.cells || [];

  const headerRows = Number.isFinite(Number(source.headerRows)) ? Number(source.headerRows) : 1;
  const colsCfg = source.columns || {};
  const titleCol = String(colsCfg.title || 'A').toUpperCase();
  const linkCol = String(colsCfg.link || 'B').toUpperCase();

  const items = [];
  const skippedNonLark = [];
  const skippedFilteredOut = [];

  for (let i = 0; i < cellsGrid.length; i++) {
    const rowNum = rowIndices[i] ?? (i + 1);
    if (rowNum <= headerRows) continue;

    const rowCells = cellsGrid[i] || [];
    const cellsByCol = {};
    for (let j = 0; j < colIndices.length; j++) {
      const colLetter = String(colIndices[j]).toUpperCase();
      const rawCell = rowCells[j] || null;
      cellsByCol[colLetter] = {
        text: extractCellText(rawCell),
        links: extractCellLinks(rawCell),
        bgColor: extractCellBgColor(rawCell),
        raw: rawCell
      };
    }

    const titleCell = cellsByCol[titleCol] || { text: '', links: [] };
    const linkCell = cellsByCol[linkCol] || { text: '', links: [] };

    // 跳过完全没有标题和链接的空白预留行
    if (!titleCell.text && !linkCell.text && linkCell.links.length === 0) {
      continue;
    }

    const rowData = { rowNum, cellsByCol };
    if (!evaluateFilter(source.filter, rowData)) {
      skippedFilteredOut.push({ rowNum, title: titleCell.text });
      continue;
    }

    const title = titleCell.text || linkCell.text || `Row_${rowNum}`;
    const rawUrl = linkCell.links[0] || '';

    if (!rawUrl) {
      skippedNonLark.push({ rowNum, title, reason: 'NO_URL', rawText: linkCell.text });
      continue;
    }

    const parsed = parseLarkDocUrl(rawUrl);
    if (parsed.type !== 'docx' && parsed.type !== 'wiki') {
      skippedNonLark.push({ rowNum, title, reason: 'NON_LARK_URL', url: rawUrl });
      continue;
    }

    items.push({
      sourceId: source.id,
      rowNum,
      title,
      larkUrl: rawUrl.split('?')[0].split('#')[0],
      nodeToken: parsed.token,
      tokenType: parsed.type,
      origin: parsed.origin || 'https://feishu.cn'
    });
  }

  return {
    spreadsheetToken,
    sheetId,
    items,
    skippedNonLark,
    skippedFilteredOutCount: skippedFilteredOut.length
  };
}

/**
 * 使用 drive metas batch_query 批量获取文档元信息（一次最多 40 篇，大幅减少 API 请求）
 */
export async function batchQueryDocMetas(items = [], asIdentity = 'user', deps = {}) {
  const execFn = deps.execCmdFn || execCmd;
  const metaMap = new Map(); // `${docType}:${docToken}` -> meta
  const batchSize = 40;

  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    const requestDocs = chunk.map((item) => ({
      doc_token: item.nodeToken,
      doc_type: item.tokenType
    }));
    const payloadJson = JSON.stringify({ request_docs: requestDocs, with_url: true });
    const escaped = payloadJson.replace(/'/g, `'\\''`);

    const res = await execFn(
      `lark-cli drive metas batch_query --as ${asIdentity} --data '${escaped}' --json`
    );
    if (!res.ok) {
      throw new Error(res.stderr || res.stdout || 'drive metas batch_query failed');
    }
    const parsed = extractJson(res.stdout);
    if (parsed && parsed.ok === false) {
      throw new Error(parsed.error?.message || JSON.stringify(parsed.error));
    }

    const metas = parsed?.data?.metas || [];
    for (const m of metas) {
      const req = m.request_doc_info || {};
      const key = `${req.doc_type || m.doc_type}:${req.doc_token || m.doc_token}`;
      metaMap.set(key, {
        title: m.title || '',
        objToken: m.doc_token || req.doc_token,
        objType: m.doc_type || req.doc_type || 'docx',
        objEditTime: m.latest_modify_time ? String(m.latest_modify_time) : null,
        url: m.url || ''
      });
    }
  }

  return metaMap;
}
