/**
 * adapters/registry.mjs
 *
 * 数据源适配器注册表：支持按 source.type 动态路由到不同飞书源解析器。
 * 新增飞书源类型（如 bitable、docx_links 等）时只需在此注册新适配器即可复用全套防风控与 Craft 同步流水线。
 */

export const ADAPTER_ALIASES = {
  wiki: 'wiki_tree',
  wiki_tree: 'wiki_tree',
  sheet: 'sheet_rows',
  sheet_rows: 'sheet_rows',
  sheet_articles: 'sheet_rows'
};

const customAdapters = new Map();

export function registerAdapter(type, handler) {
  if (!type || typeof handler !== 'function') {
    throw new Error('registerAdapter requires type and handler function');
  }
  customAdapters.set(type, handler);
}

export function resolveAdapterType(source) {
  const rawType = String(source?.type || '').trim();
  if (rawType && ADAPTER_ALIASES[rawType]) {
    return ADAPTER_ALIASES[rawType];
  }
  if (rawType) return rawType;
  if (source?.spreadsheetToken || (source?.larkUrl || '').includes('/sheets/')) {
    return 'sheet_rows';
  }
  return 'wiki_tree';
}

export function getCustomAdapter(type) {
  return customAdapters.get(type) || null;
}

export function listRegisteredSourceTypes() {
  return Array.from(new Set([...Object.values(ADAPTER_ALIASES), ...customAdapters.keys()]));
}
