import { defineStore } from 'pinia'
import { ref } from 'vue'

const FOCUS_STORAGE_KEY = 'nos-focus-split-mode'

export const useFocusLayoutStore = defineStore('focus-layout', () => {
  const focusMode = ref(localStorage.getItem(FOCUS_STORAGE_KEY) === '1')
  const chapterSidebarCollapsed = ref(false)
  const wikiSidebarCollapsed = ref(false)

  const setFocusMode = (value: boolean) => {
    focusMode.value = value
    localStorage.setItem(FOCUS_STORAGE_KEY, value ? '1' : '0')
  }

  const toggleFocusMode = () => {
    setFocusMode(!focusMode.value)
    return focusMode.value
  }

  const toggleChapterSidebar = () => {
    chapterSidebarCollapsed.value = !chapterSidebarCollapsed.value
  }

  const toggleWikiSidebar = () => {
    wikiSidebarCollapsed.value = !wikiSidebarCollapsed.value
  }

  return {
    focusMode,
    chapterSidebarCollapsed,
    wikiSidebarCollapsed,
    setFocusMode,
    toggleFocusMode,
    toggleChapterSidebar,
    toggleWikiSidebar,
  }
})
