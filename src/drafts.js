// 本机草稿缓存（键名保持不变，供快速/工作台共用）
import { readLocal, writeLocal } from './storage.js'

const DRAFT_KEY = 'pideck.drafts.v1'

export function loadDrafts() {
  const d = readLocal(DRAFT_KEY, {})
  return (d && typeof d === 'object') ? d : {}
}

export function saveDrafts(drafts) {
  writeLocal(DRAFT_KEY, drafts)
}
