import { decodeState, freshState, isLegacyState, legacyKey, loadState, schemaVersion, storageKey } from './storage.mjs';

export const initialState = freshState;

function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

function equal(a,b) {
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(key=>Object.hasOwn(b,key)&&equal(a[key],b[key]));
}

export function validateState(value) {
  if (!object(value) || value.version !== schemaVersion) throw new Error('番时记录版本不受支持');
  for (const key of Object.keys(freshState())) {
    if (!Object.hasOwn(value, key)) throw new Error('番时记录缺少完整字段');
  }
  const normalized=decodeState(value);
  // The old browser decoder may discard malformed entries. Server writes must
  // reject such payloads rather than silently replacing historical records.
  if(!equal(value,normalized))throw new Error('番时记录含有无法无损识别的字段');
  return normalized;
}

// Formats 2 and 3 predate plans and/or the workspace landing preference.
// Fill only the documented missing fields, then enforce the same exact
// normalization check; no existing record or unknown field may disappear.
export function upgradeStoredState(value) {
  if (!object(value)) throw new Error('番时记录格式无效');
  if (value.version === schemaVersion) return validateState(value);
  if (![2, 3, 4, 5].includes(value.version)) throw new Error('番时记录版本不受支持');
  const additions = {...(value.version === 2 ? {plans:{},homeView:null,weeklyDrafts:{}} : value.version===3 ? {homeView:null,weeklyDrafts:{}} : value.version===4 ? {weeklyDrafts:{}} : {}),weeklyImprovement:{}};
  if (Object.keys(additions).some(key => Object.hasOwn(value, key))) throw new Error('番时旧版字段不一致');
  return validateState({ ...value, ...additions, version: schemaVersion });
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
  if(records[storageKey]!==null)upgradeStoredState(JSON.parse(records[storageKey]));
  if(records[legacyKey]!==null&&!isLegacyState(JSON.parse(records[legacyKey])))throw new Error('旧版资料需要人工检查');
  const loaded = loadState({getItem: key => records[key] ?? null});
  if (!loaded.writable) throw new Error(loaded.notice);
  return validateState(loaded.state);
}
