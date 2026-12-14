import { IndexedDbWritingStorage } from './indexeddb-writing-storage'
import { SqliteWritingStorage } from './sqlite-writing-storage'
import { NarrativeWritingStorage } from './narrative-writing-storage'
import { isTauriRuntime, type WritingStorage } from './writing-storage'

let storage: WritingStorage | null = null

export const getWritingStorage = () => {
  if (!storage) {
    storage = new NarrativeWritingStorage()
  }
  return storage
}

export * from './writing-storage'
export { NarrativeWritingStorage } from './narrative-writing-storage'
