import { decodeState, freshState, legacyKey, loadState, schemaVersion, storageKey } from './storage.mjs';

export const initialState = freshState;

function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

export function validateState(value) {
  if (!object(value) || value.version !== schemaVersion) throw new Error('番时记录版本不受支持');
  for (const key of Object.keys(freshState())) {
    if (!Object.hasOwn(value, key)) throw new Error('番时记录缺少完整字段');
  }
  return decodeState(value);
}

export function importOriginal(value) {
  if (!object(value) || value.format !== 'pomo-identity-original' || value.version !== 1) {
    throw new Error('不是番时原始记录备份');
  }
  const records = value.records;
  if (!object(records) || !Object.hasOwn(records, storageKey) || !Object.hasOwn(records, legacyKey) || Object.keys(records).length !== 2) {
    throw new Error('备份必须包含两个已知的存储键');
  }
  if (Object.values(records).every(value => value === null)) throw new Error('此来源没有历史记录');
  for (const raw of Object.values(records)) {
    if (raw !== null && (typeof raw !== 'string' || !object(JSON.parse(raw)))) throw new Error('原始记录格式无效');
  }
  const loaded = loadState({getItem: key => records[key] ?? null});
  if (!loaded.writable) throw new Error(loaded.notice);
  return validateState(loaded.state);
}
