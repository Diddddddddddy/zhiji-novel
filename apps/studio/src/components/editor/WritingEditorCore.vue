<template>
  <div class="writing-editor-container" :class="{ 'is-fullscreen': isFullscreen }">
    <!-- Editor Toolbar -->
    <div class="editor-toolbar" role="toolbar" aria-label="写作工具栏">
      <!-- History Group -->
      <div class="toolbar-group">
        <button
          type="button"
          class="tool-btn"
          title="撤销 (Ctrl+Z)"
          :disabled="readonly || !canUndo"
          @click="editor?.chain().focus().undo().run()"
        >
          <i class="fa-solid fa-rotate-left"></i>
        </button>
        <button
          type="button"
          class="tool-btn"
          title="重做 (Ctrl+Y)"
          :disabled="readonly || !canRedo"
          @click="editor?.chain().focus().redo().run()"
        >
          <i class="fa-solid fa-rotate-right"></i>
        </button>
      </div>

      <div class="toolbar-divider"></div>

      <!-- Formatting Group -->
      <div class="toolbar-group">
        <button
          type="button"
          class="tool-btn"
          :class="{ 'is-active': editor?.isActive('bold') }"
          title="加粗 (Ctrl+B)"
          :disabled="readonly"
          @click="editor?.chain().focus().toggleBold().run()"
        >
          <i class="fa-solid fa-bold"></i>
        </button>
        <button
          type="button"
          class="tool-btn"
          :class="{ 'is-active': editor?.isActive('italic') }"
          title="斜体 (Ctrl+I)"
          :disabled="readonly"
          @click="editor?.chain().focus().toggleItalic().run()"
        >
          <i class="fa-solid fa-italic"></i>
        </button>
        <button
          type="button"
          class="tool-btn"
          :class="{ 'is-active': editor?.isActive('strike') }"
          title="删除线"
          :disabled="readonly"
          @click="editor?.chain().focus().toggleStrike().run()"
        >
          <i class="fa-solid fa-strikethrough"></i>
        </button>
      </div>

      <div class="toolbar-divider"></div>

      <!-- Structure Group -->
      <div class="toolbar-group">
        <button
          type="button"
          class="tool-btn"
          :class="{ 'is-active': editor?.isActive('heading', { level: 2 }) }"
          title="二级标题"
          :disabled="readonly"
          @click="editor?.chain().focus().toggleHeading({ level: 2 }).run()"
        >
          <i class="fa-solid fa-heading"></i>2
        </button>
        <button
          type="button"
          class="tool-btn"
          :class="{ 'is-active': editor?.isActive('heading', { level: 3 }) }"
          title="三级标题"
          :disabled="readonly"
          @click="editor?.chain().focus().toggleHeading({ level: 3 }).run()"
        >
          <i class="fa-solid fa-heading"></i>3
        </button>
        <button
          type="button"
          class="tool-btn"
          :class="{ 'is-active': editor?.isActive('bulletList') }"
          title="无序列表"
          :disabled="readonly"
          @click="editor?.chain().focus().toggleBulletList().run()"
        >
          <i class="fa-solid fa-list-ul"></i>
        </button>
        <button
          type="button"
          class="tool-btn"
          :class="{ 'is-active': editor?.isActive('orderedList') }"
          title="有序列表"
          :disabled="readonly"
          @click="editor?.chain().focus().toggleOrderedList().run()"
        >
          <i class="fa-solid fa-list-ol"></i>
        </button>
        <button
          type="button"
          class="tool-btn"
          :class="{ 'is-active': editor?.isActive('blockquote') }"
          title="引用"
          :disabled="readonly"
          @click="editor?.chain().focus().toggleBlockquote().run()"
        >
          <i class="fa-solid fa-quote-left"></i>
        </button>
        <button
          type="button"
          class="tool-btn"
          title="水平分割线"
          :disabled="readonly"
          @click="editor?.chain().focus().setHorizontalRule().run()"
        >
          <i class="fa-solid fa-minus"></i>
        </button>
      </div>

      <div class="toolbar-divider"></div>

      <!-- Typography Dropdown -->
      <div class="toolbar-group typography-group">
        <button
          type="button"
          class="tool-btn typography-btn"
          :class="{ 'is-active': showTypographyMenu }"
          title="排版与字体"
          @click="showTypographyMenu = !showTypographyMenu"
        >
          <i class="fa-solid fa-font"></i>
          <span class="btn-label">排版</span>
        </button>

        <div v-if="showTypographyMenu" class="typography-popover">
          <div class="popover-row">
            <label>字体</label>
            <select :value="editorStore.fontFamily" @change="editorStore.setFontFamily(($event.target as HTMLSelectElement).value)">
              <option v-for="opt in fontPresetOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
            </select>
          </div>
          <div class="popover-row">
            <label>字号 ({{ editorStore.fontSize }}px)</label>
            <input type="range" min="14" max="24" step="1" :value="editorStore.fontSize" @input="editorStore.setFontSize(Number(($event.target as HTMLInputElement).value))" />
          </div>
          <div class="popover-row">
            <label>行距 ({{ editorStore.fontLineHeight.toFixed(2) }})</label>
            <input type="range" min="1.4" max="2.4" step="0.05" :value="editorStore.fontLineHeight" @input="editorStore.setFontLineHeight(Number(($event.target as HTMLInputElement).value))" />
          </div>
          <div class="popover-row">
            <label>版心宽度 ({{ editorStore.contentWidth }}%)</label>
            <input type="range" min="48" max="96" step="2" :value="editorStore.contentWidth" @input="editorStore.setContentWidth(Number(($event.target as HTMLInputElement).value))" />
          </div>
        </div>
      </div>

      <div class="toolbar-spacer"></div>

      <!-- Find & Fullscreen Group -->
      <div class="toolbar-group">
        <button
          type="button"
          class="tool-btn"
          :class="{ 'is-active': showFindReplace }"
          title="查找与替换 (Ctrl+F)"
          @click="toggleFindReplace"
        >
          <i class="fa-solid fa-magnifying-glass"></i>
        </button>
        <button
          type="button"
          class="tool-btn"
          title="全屏专注写作"
          @click="isFullscreen = !isFullscreen"
        >
          <i :class="isFullscreen ? 'fa-solid fa-compress' : 'fa-solid fa-expand'"></i>
        </button>
      </div>
    </div>

    <!-- Find & Replace Bar -->
    <div v-if="showFindReplace" class="find-replace-bar">
      <div class="find-inputs">
        <div class="input-with-icon">
          <i class="fa-solid fa-magnifying-glass"></i>
          <input
            ref="findInputRef"
            v-model="searchQuery"
            placeholder="在文本中查找…"
            @keydown.enter="findNext"
          />
          <span v-if="searchQuery" class="match-count">
            {{ matchCount > 0 ? `${currentMatchIndex + 1}/${matchCount}` : '无匹配' }}
          </span>
        </div>
        <div class="input-with-icon">
          <i class="fa-solid fa-arrow-right-arrow-left"></i>
          <input
            v-model="replaceText"
            placeholder="替换为…"
            @keydown.enter="replaceCurrent"
          />
        </div>
      </div>
      <div class="find-actions">
        <button type="button" class="btn-text" :disabled="matchCount === 0" @click="findPrev">上一个</button>
        <button type="button" class="btn-text" :disabled="matchCount === 0" @click="findNext">下一个</button>
        <button type="button" class="btn-text" :disabled="matchCount === 0 || readonly" @click="replaceCurrent">替换</button>
        <button type="button" class="btn-text" :disabled="matchCount === 0 || readonly" @click="replaceAll">全部替换</button>
        <button type="button" class="btn-close" @click="showFindReplace = false"><i class="fa-solid fa-xmark"></i></button>
      </div>
    </div>

    <!-- Floating Selection Bubble Menu -->
    <div
      v-if="bubbleMenu.visible"
      class="selection-bubble-menu"
      :style="{ left: `${bubbleMenu.x}px`, top: `${bubbleMenu.y}px` }"
    >
      <button type="button" class="bubble-btn" @click="editor?.chain().focus().toggleBold().run()">
        <i class="fa-solid fa-bold"></i>
      </button>
      <button type="button" class="bubble-btn" @click="editor?.chain().focus().toggleItalic().run()">
        <i class="fa-solid fa-italic"></i>
      </button>
      <div class="bubble-divider"></div>
      <button
        type="button"
        class="bubble-btn bubble-ai-btn"
        title="直接让 AI 润色选中段落"
        @click="sendSelectionToPi('polish')"
      >
        <i class="fa-solid fa-wand-magic-sparkles"></i>
        <span>润色</span>
      </button>
      <button
        type="button"
        class="bubble-btn bubble-ai-btn"
        title="直接让 AI 扩写选中段落"
        @click="sendSelectionToPi('expand')"
      >
        <i class="fa-solid fa-up-right-and-down-left-from-center"></i>
        <span>扩写</span>
      </button>
      <button
        type="button"
        class="bubble-btn bubble-ai-btn"
        title="直接让 AI 讨论这段剧情与人物"
        @click="sendSelectionToPi('discuss')"
      >
        <i class="fa-solid fa-comments"></i>
        <span>讨论</span>
      </button>
    </div>

    <!-- Main Editor Content Area -->
    <div
      class="editor-scroller"
      :class="{ 'is-paragraph-gap': editorStore.isParagraphGap }"
      :style="typographyStyle"
      @mouseup="handleMouseUp"
    >
      <div class="editor-page-column" :style="pageColumnStyle">
        <EditorContent :editor="editor" class="writing-editor-core" />
      </div>
    </div>

    <!-- Editor Status Footer -->
    <div class="editor-footer">
      <div class="stats-group">
        <span class="stat-pill"><i class="fa-solid fa-font"></i> 正文字数: {{ cjkCharCount }}</span>
        <span class="stat-pill"><i class="fa-solid fa-pen-ruler"></i> 总字符: {{ charCount }}</span>
      </div>
      <div class="footer-hint">
        <span>划选任意段落即可一键润色、扩写或讨论</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Editor, EditorContent } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import CharacterCount from '@tiptap/extension-character-count'
import { useWorkingContextStore } from '@/stores/working-context'
import { useWritingEditorStore } from '@/stores/writing-editor'
import { useWorkbenchDeliveryStore, type PiSelectionAction, type WorkbenchDeliveryTarget } from '@/stores/workbench-delivery'
import { usePiDock } from '@/composables/usePiDock'
import { applyManuscriptWorkingChanges, type ManuscriptWorkingEdit } from '@narrative-os/studio/http'

const props = withDefaults(defineProps<{
  modelValue: string
  editorDocument?: object
  readonly?: boolean
  placeholder?: string
}>(), {
  readonly: false,
  placeholder: '开始写作…',
})

const emit = defineEmits<{
  'update:modelValue': [content: string]
  plainTextChanged: [plainText: string]
  editorDocumentChanged: [document: object]
  selectionChanged: [selectedText: string]
}>()

const workingContextStore = useWorkingContextStore()
const editorStore = useWritingEditorStore()
const deliveryStore = useWorkbenchDeliveryStore()
const piDock = usePiDock()

function documentPositionForTextOffset(offset: number): number {
  const doc = editor.state.doc
  const bounded = Math.max(0, Math.min(offset, editor.getText().length))
  let low = 0
  let high = doc.content.size
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (doc.textBetween(0, middle, '\n\n').length < bounded) low = middle + 1
    else high = middle
  }
  return low
}

// State
const isFullscreen = ref(false)
const showTypographyMenu = ref(false)
const showFindReplace = ref(false)
const findInputRef = ref<HTMLInputElement | null>(null)
const searchQuery = ref('')
const replaceText = ref('')
const currentMatchIndex = ref(0)
const matchCount = ref(0)

// Connected directly to persisted useWritingEditorStore() so SettingsCenter & toolbar stay in sync
const fontPresetOptions = [
  { label: '思源宋体', value: '"Noto Serif SC", "Songti SC", SimSun, serif' },
  { label: '系统黑体', value: 'system-ui, -apple-system, Segoe UI, Roboto, Noto Sans, Arial, PingFang SC, Microsoft YaHei' },
  { label: '楷体', value: '"Kaiti SC", "KaiTi", "STKaiti", serif' },
  { label: '仿宋', value: 'FangSong, STFangsong, "Noto Serif SC", serif' },
]

const typographyStyle = computed(() => ({
  fontFamily: editorStore.fontFamily || 'var(--nos-font-manuscript)',
  fontSize: `${editorStore.fontSize || 16}px`,
  lineHeight: `${editorStore.fontLineHeight || 1.85}`,
  fontWeight: editorStore.fontBold ? '600' : '400',
  color: editorStore.activeFontColor,
  textAlign: editorStore.alignMode || 'left',
}))

const pageColumnStyle = computed(() => {
  const pct = Math.max(48, Math.min(100, Number(editorStore.contentWidth) || 68))
  return {
    width: `${pct}%`,
    maxWidth: '960px',
    minWidth: 'min(100%, 420px)',
    margin: '0 auto',
  }
})

// Bubble Menu state
const bubbleMenu = ref({
  visible: false,
  x: 0,
  y: 0,
  selectedText: '',
  startOffset: 0,
  endOffset: 0,
})

// TipTap Editor instance
let syncing = false
let lastEmittedPlainText: string | null = null
const canUndo = ref(false)
const canRedo = ref(false)
const wordCount = ref(0)
const charCount = ref(0)
const cjkCharCount = ref(0)

const editor = new Editor({
  extensions: [
    StarterKit,
    Placeholder.configure({ placeholder: props.placeholder }),
    CharacterCount,
  ],
  editable: !props.readonly,
  content: props.modelValue,
  onUpdate: ({ editor: current }) => {
    if (syncing) return
    // Keystroke fast-path: emit plain text only; NEVER serialize full ProseMirror JSON
    // or run double SHA-256 hash on every keystroke!
    const plainText = current.getText({ blockSeparator: '\n\n' })
    lastEmittedPlainText = plainText
    updateCounters(current, plainText)
    emit('update:modelValue', plainText)
    emit('plainTextChanged', plainText)
    if (showFindReplace.value && searchQuery.value) {
      updateFindMatches()
    }
  },
  onSelectionUpdate: ({ editor: current }) => {
    canUndo.value = current.can().undo()
    canRedo.value = current.can().redo()
  },
})

const unregisterWorkingContextReducer = workingContextStore.registerReducer('MANUSCRIPT', (payload) => {
  const edits: ManuscriptWorkingEdit[] = Array.isArray(payload.edits)
    ? payload.edits.filter((item): item is ManuscriptWorkingEdit => Boolean(item && typeof item === 'object'))
    : []
  if (typeof payload.content === 'string' || typeof payload.text === 'string' || typeof payload.draft === 'string') {
    edits.push({ kind: 'REPLACE_WHOLE', content: String(payload.content ?? payload.text ?? payload.draft) })
  }
  if (edits.length === 0 && !payload.editorDocument) return false
  const previousDocument = editor.getJSON()
  const currentText = editor.getText()
  let content: string
  try {
    if (edits.length === 0 && payload.editorDocument && typeof payload.editorDocument === 'object') {
      editor.commands.setContent(JSON.parse(JSON.stringify(payload.editorDocument)), { emitUpdate: true })
      content = editor.getText()
    } else {
      content = applyManuscriptWorkingChanges(currentText, edits)
      const whole = edits.find((edit) => edit.kind === 'REPLACE_WHOLE')
      if (whole) {
        editor.commands.setContent(content, { emitUpdate: true })
      } else {
        // Apply ranges in reverse source order in one ProseMirror transaction.
        // This preserves all untouched marks/blocks and keeps offsets anchored
        // to the immutable base text used by the Runtime preparation.
        const ordered = [...edits].sort((a, b) => Number(b.startOffset ?? b.offset ?? 0) - Number(a.startOffset ?? a.offset ?? 0))
        const transaction = editor.state.tr
        for (const edit of ordered) {
          const start = Number(edit.startOffset ?? edit.offset)
          const end = Number(edit.endOffset ?? start)
          const replacement = String(edit.replacement ?? edit.content ?? edit.text ?? '')
          transaction.insertText(replacement, documentPositionForTextOffset(start), documentPositionForTextOffset(end))
        }
        editor.view.dispatch(transaction)
      }
    }
  } catch (error) {
    console.warn('Rejected invalid manuscript change set:', error)
    return false
  }
  if (editor.getText() !== content) {
    editor.commands.setContent(previousDocument, { emitUpdate: false })
    return false
  }
  const editorDocument = editor.getJSON() as unknown as Record<string, unknown>
  if (workingContextStore.focusedObjectType === 'CHAPTER') {
    const chapterDraft = workingContextStore.localWorkingCopy.chapterDraft as Record<string, unknown> | undefined
    return { chapterDraft: { ...chapterDraft, content, editorDocument } }
  }
  return { content, editorDocument }
}, () => workingContextStore.scopeKey)

onBeforeUnmount(() => {
  unregisterWorkingContextReducer()
})

const updateCounters = (current: any, plainText?: string) => {
  charCount.value = current.storage.characterCount.characters()
  wordCount.value = current.storage.characterCount.words()
  const text = plainText ?? current.getText({ blockSeparator: '\n' })
  cjkCharCount.value = text.replace(/\s+/g, '').length
  canUndo.value = current.can().undo()
  canRedo.value = current.can().redo()
}

const plainTextToTiptapContent = (text: string) => {
  if (!text) return ''
  const trimmed = text.trim()
  if (trimmed.startsWith('<')) return text
  const paragraphs = text
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (paragraphs.length === 0) return ''
  return {
    type: 'doc',
    content: paragraphs.map((line) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: line }],
    })),
  }
}

// Watchers
watch(() => props.readonly, value => editor.setEditable(!value))
watch(() => [props.modelValue, props.editorDocument] as const, ([value, document], prev) => {
  // Fast-path: ignore echo of our own keystroke emit without touching getJSON()!
  if (lastEmittedPlainText !== null && value === lastEmittedPlainText && document === prev?.[1]) {
    return
  }
  const currentPlain = editor.getText({ blockSeparator: '\n\n' })
  if (!document && value === currentPlain) return
  if (document && prev?.[1] === document && value === currentPlain) return
  if (document && JSON.stringify(document) === JSON.stringify(editor.getJSON())) return
  syncing = true
  lastEmittedPlainText = value
  editor.commands.setContent(
    document ? JSON.parse(JSON.stringify(document)) : plainTextToTiptapContent(value),
    { emitUpdate: false }
  )
  updateCounters(editor)
  syncing = false
}, { immediate: true })

// Selection Handling
const handleMouseUp = () => {
  nextTick(() => {
    if (!editorStore.quickPolishToolbarEnabled) {
      bubbleMenu.value.visible = false
      return
    }
    const selection = editor.state.selection
    if (!selection || selection.empty) {
      bubbleMenu.value.visible = false
      return
    }

    const text = editor.state.doc.textBetween(selection.from, selection.to, '\n\n')
    if (!text.trim()) {
      bubbleMenu.value.visible = false
      return
    }

    emit('selectionChanged', text)
    bubbleMenu.value.selectedText = text
    bubbleMenu.value.startOffset = editor.state.doc.textBetween(0, selection.from, '\n\n').length
    bubbleMenu.value.endOffset = editor.state.doc.textBetween(0, selection.to, '\n\n').length

    // Position bubble menu
    const domSelection = window.getSelection()
    if (domSelection && domSelection.rangeCount > 0) {
      const range = domSelection.getRangeAt(0)
      const rect = range.getBoundingClientRect()
      bubbleMenu.value.x = Math.max(10, rect.left + rect.width / 2 - 120)
      bubbleMenu.value.y = Math.max(10, rect.top - 46)
      bubbleMenu.value.visible = true
    }
  })
}

// Send selected text directly to AI assistant (auto-sends instead of only prefilling)
const sendSelectionToPi = (action: PiSelectionAction = 'polish') => {
  if (!bubbleMenu.value.selectedText) return
  if (workingContextStore.focusedObjectType === 'CHAPTER' && workingContextStore.focusedObjectId) {
    workingContextStore.updateWorkingCopy({
      selectedText: bubbleMenu.value.selectedText,
      selection: {
        startOffset: bubbleMenu.value.startOffset,
        endOffset: bubbleMenu.value.endOffset,
        selectedText: bubbleMenu.value.selectedText
      }
    })
  }
  deliveryStore.sendEditorSelectionToPi({
    action,
    selectedText: bubbleMenu.value.selectedText,
    autoSend: true,
    ...(workingContextStore.focusedObjectId ? { chapterId: workingContextStore.focusedObjectId } : {})
  })
  piDock.open()
  bubbleMenu.value.visible = false
}

// Find & Replace implementation
const toggleFindReplace = () => {
  showFindReplace.value = !showFindReplace.value
  if (showFindReplace.value) {
    nextTick(() => {
      findInputRef.value?.focus()
      updateFindMatches()
    })
  }
}

const updateFindMatches = () => {
  if (!searchQuery.value) {
    matchCount.value = 0
    currentMatchIndex.value = 0
    return
  }
  const text = editor.getText()
  const regex = new RegExp(escapeRegex(searchQuery.value), 'g')
  const matches = text.match(regex)
  matchCount.value = matches ? matches.length : 0
  if (currentMatchIndex.value >= matchCount.value) {
    currentMatchIndex.value = 0
  }
}

watch(searchQuery, () => {
  currentMatchIndex.value = 0
  updateFindMatches()
})

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const findNext = () => {
  if (matchCount.value <= 0) return
  currentMatchIndex.value = (currentMatchIndex.value + 1) % matchCount.value
}

const findPrev = () => {
  if (matchCount.value <= 0) return
  currentMatchIndex.value = (currentMatchIndex.value - 1 + matchCount.value) % matchCount.value
}

const replaceCurrent = () => {
  if (props.readonly || !searchQuery.value || matchCount.value === 0) return
  const currentText = editor.getText()
  const target = searchQuery.value
  const replacement = replaceText.value
  const index = currentText.indexOf(target)
  if (index !== -1) {
    const updated = currentText.slice(0, index) + replacement + currentText.slice(index + target.length)
    editor.commands.setContent(updated)
    updateFindMatches()
  }
}

const replaceAll = () => {
  if (props.readonly || !searchQuery.value || matchCount.value === 0) return
  const currentText = editor.getText()
  const updated = currentText.split(searchQuery.value).join(replaceText.value)
  editor.commands.setContent(updated)
  updateFindMatches()
}

/** Locate an audit evidence span in the live ProseMirror document. */
const focusTextRange = (startOffset: number, endOffset: number) => {
  if (!Number.isInteger(startOffset) || !Number.isInteger(endOffset) || startOffset < 0 || endOffset <= startOffset) {
    return false
  }
  const documentText = editor.getText({ blockSeparator: '\n' })
  if (endOffset > documentText.length) return false

  let matchStart = -1
  let matchEnd = -1
  editor.state.doc.nodesBetween(0, editor.state.doc.content.size, (node, pos) => {
    if (!node.isText || matchStart !== -1) return
    const prefix = editor.state.doc.textBetween(0, pos, '\n')
    const nodeStart = prefix.length
    const nodeEnd = nodeStart + (node.text?.length ?? 0)
    if (startOffset >= nodeStart && startOffset < nodeEnd) {
      matchStart = pos + (startOffset - nodeStart)
      matchEnd = pos + Math.min(endOffset - nodeStart, nodeEnd - nodeStart)
    }
  })
  if (matchStart < 0 || matchEnd <= matchStart) return false
  editor.commands.setTextSelection({ from: matchStart, to: matchEnd })
  editor.commands.focus()
  return true
}

const applyDelivery = (
  target: WorkbenchDeliveryTarget,
  text: string
): { previousPlainText: string; previousDocument: object } => {
  const previousPlainText = editor.getText({ blockSeparator: '\n\n' })
  const previousDocument = editor.getJSON()
  if (!text.trim()) {
    return { previousPlainText, previousDocument }
  }
  if (target === 'editor_append_chapter') {
    const endPos = editor.state.doc.content.size
    const prefix = previousPlainText.trim().length > 0 ? '\n\n' : ''
    editor.chain().focus().insertContentAt(endPos, `${prefix}${text}`).run()
  } else if (target === 'editor_replace_selection') {
    const { from, to } = editor.state.selection
    if (to > from) {
      editor.chain().focus().insertContentAt({ from, to }, text).run()
    } else if (
      bubbleMenu.value.endOffset > bubbleMenu.value.startOffset
    ) {
      const fromPos = documentPositionForTextOffset(bubbleMenu.value.startOffset)
      const toPos = documentPositionForTextOffset(bubbleMenu.value.endOffset)
      editor.chain().focus().insertContentAt({ from: fromPos, to: toPos }, text).run()
    } else {
      editor.chain().focus().insertContent(text).run()
    }
  } else {
    editor.chain().focus().insertContent(text).run()
  }
  return { previousPlainText, previousDocument }
}

const restoreSnapshot = (plainText: string, docJson?: object) => {
  if (docJson) {
    editor.commands.setContent(docJson, { emitUpdate: true })
  } else {
    editor.commands.setContent(plainTextToTiptapContent(plainText), { emitUpdate: true })
  }
}

const getPlainText = () => editor.getText({ blockSeparator: '\n\n' })
const getEditorDocument = () => editor.getJSON()

defineExpose({ focusTextRange, applyDelivery, restoreSnapshot, getPlainText, getEditorDocument })

// Keyboard shortcuts
const handleKeydown = (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    toggleFindReplace()
  }
  if (e.key === 'Escape') {
    if (showFindReplace.value) showFindReplace.value = false
    if (showTypographyMenu.value) showTypographyMenu.value = false
    if (isFullscreen.value) isFullscreen.value = false
    bubbleMenu.value.visible = false
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  updateCounters(editor)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  editor.destroy()
})
</script>

<style scoped>
.writing-editor-container {
  display: flex;
  flex-direction: column;
  flex: 1;
  background: var(--editor-paper-bg, var(--nos-surface-1));
  border: 1px solid var(--editor-border, var(--nos-border));
  border-radius: var(--nos-radius-lg, 12px);
  overflow: hidden;
  position: relative;
  min-height: 460px;
  box-shadow: var(--nos-shadow-xs);
  transition: background-color 0.2s ease, border-color 0.2s ease;
}

.writing-editor-container.is-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 1000;
  border-radius: 0;
  border: none;
  min-height: 100vh;
}

/* Toolbar */
.editor-toolbar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 6px 10px;
  background: var(--editor-toolbar-bg, var(--nos-surface-2));
  border-bottom: 1px solid var(--editor-border, var(--nos-border));
  flex-wrap: wrap;
}

.toolbar-group {
  display: flex;
  align-items: center;
  gap: 2px;
  position: relative;
}

.toolbar-divider {
  width: 1px;
  height: 16px;
  background: var(--editor-border, var(--nos-border));
  margin: 0 4px;
}

.toolbar-spacer {
  flex: 1;
}

.tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px;
  min-width: 26px;
  padding: 0 5px;
  border-radius: var(--nos-radius-xs, 4px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--editor-muted, var(--nos-text-secondary));
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.tool-btn:hover:not(:disabled) {
  background: var(--editor-btn-hover-bg, var(--nos-surface-3));
  color: var(--editor-text, var(--nos-text-primary));
}

.tool-btn.is-active {
  background: var(--editor-btn-active-bg, var(--nos-accent-bg));
  color: var(--editor-btn-active-color, var(--nos-accent));
  border-color: var(--nos-accent-border);
}

.tool-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.btn-label {
  font-size: 12px;
}

/* Typography Popover */
.typography-popover {
  position: absolute;
  top: 34px;
  left: 0;
  z-index: 1100;
  width: 244px;
  padding: 14px;
  background: var(--nos-surface-overlay);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md, 8px);
  box-shadow: var(--nos-shadow-md);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.popover-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.popover-row label {
  font-size: 11px;
  font-weight: 600;
  color: var(--nos-text-secondary);
}

.popover-row select,
.popover-row input[type='range'] {
  width: 100%;
  background: var(--editor-input-bg, var(--nos-surface-1));
  border: 1px solid var(--nos-border);
  color: var(--nos-text-primary);
  padding: 5px 8px;
  border-radius: var(--nos-radius-sm, 6px);
  font-size: 12px;
  accent-color: var(--nos-accent);
}

/* Find & Replace Bar */
.find-replace-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: var(--editor-toolbar-bg, var(--nos-surface-2));
  border-bottom: 1px solid var(--editor-border, var(--nos-border));
  gap: 10px;
  flex-wrap: wrap;
}

.find-inputs {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
}

.input-with-icon {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1;
  max-width: 260px;
}

.input-with-icon i {
  position: absolute;
  left: 9px;
  font-size: 11px;
  color: var(--editor-muted, var(--nos-text-muted));
}

.input-with-icon input {
  width: 100%;
  padding: 5px 8px 5px 28px;
  background: var(--editor-input-bg, var(--nos-surface-1));
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm, 6px);
  color: var(--nos-text-primary);
  font-size: 12px;
  outline: none;
  transition: border-color 0.14s ease;
}

.input-with-icon input:focus {
  border-color: var(--nos-accent);
}

.match-count {
  position: absolute;
  right: 8px;
  font-size: 11px;
  color: var(--nos-text-muted);
}

.find-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.btn-text {
  padding: 4px 9px;
  font-size: 12px;
  border-radius: var(--nos-radius-xs, 4px);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  color: var(--nos-text-primary);
  cursor: pointer;
  transition: all 0.14s ease;
}

.btn-text:hover:not(:disabled) {
  background: var(--nos-surface-3);
  border-color: var(--nos-border-strong);
}

.btn-text:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.btn-close {
  background: transparent;
  border: none;
  color: var(--nos-text-muted);
  cursor: pointer;
  padding: 4px 6px;
  border-radius: var(--nos-radius-xs, 4px);
}

.btn-close:hover {
  color: var(--nos-danger);
  background: var(--nos-danger-bg);
}

/* Floating Selection Bubble */
.selection-bubble-menu {
  position: fixed;
  z-index: 1200;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 8px;
  background: var(--nos-surface-overlay);
  border: 1px solid var(--nos-border-strong);
  border-radius: var(--nos-radius-md, 8px);
  box-shadow: var(--nos-shadow-md);
  animation: fadeIn 0.14s ease-out;
}

@keyframes fadeIn {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}

.bubble-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  background: transparent;
  border: none;
  border-radius: var(--nos-radius-xs, 4px);
  color: var(--nos-text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.14s ease;
}

.bubble-btn:hover {
  background: var(--nos-surface-3);
  color: var(--nos-text-primary);
}

.bubble-ai-btn {
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  font-weight: 600;
}

.bubble-ai-btn:hover {
  background: var(--nos-accent);
  color: var(--nos-on-accent);
}

.bubble-divider {
  width: 1px;
  height: 16px;
  background: var(--nos-border);
  margin: 0 3px;
}

/* Editor Scroller & Content — Calm Centered Literary Page */
.editor-scroller {
  flex: 1;
  overflow-y: auto;
  padding: 28px clamp(18px, 4vw, 48px) 40px;
  min-height: 360px;
  background: var(--editor-paper-bg, var(--nos-surface-1));
}

.writing-editor-core {
  max-width: none;
  width: 100%;
  margin: 0 auto;
}

.writing-editor-core :deep(.tiptap) {
  outline: none;
  white-space: pre-wrap;
  color: inherit;
  min-height: 340px;
  letter-spacing: 0.015em;
}

.writing-editor-core :deep(.tiptap p) {
  margin-bottom: 0.35em;
}

.editor-scroller.is-paragraph-gap .writing-editor-core :deep(.tiptap p) {
  margin-bottom: 0.95em;
}

.writing-editor-core :deep(.tiptap h2) {
  font-size: 1.35em;
  font-weight: 700;
  margin: 1.4em 0 0.6em;
  color: var(--nos-text-primary);
}

.writing-editor-core :deep(.tiptap h3) {
  font-size: 1.15em;
  font-weight: 600;
  margin: 1.2em 0 0.5em;
  color: var(--nos-text-primary);
}

.writing-editor-core :deep(.tiptap p.is-editor-empty:first-child::before) {
  content: attr(data-placeholder);
  color: var(--editor-placeholder, var(--nos-text-muted));
  float: left;
  height: 0;
  pointer-events: none;
}

.writing-editor-core :deep(blockquote) {
  border-left: 3px solid var(--nos-accent);
  margin: 1.1em 0;
  padding: 4px 0 4px 14px;
  color: var(--editor-muted, var(--nos-text-secondary));
  background: var(--nos-accent-bg);
  border-radius: 0 var(--nos-radius-xs, 4px) var(--nos-radius-xs, 4px) 0;
  font-style: italic;
}

.writing-editor-core :deep(hr) {
  border: none;
  border-top: 1px solid var(--editor-border, var(--nos-border));
  margin: 2em 0;
}

/* Footer Status Bar */
.editor-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 14px;
  background: var(--statusbar-bg, var(--nos-surface-2));
  border-top: 1px solid var(--editor-border, var(--nos-border));
  font-size: 11px;
  color: var(--editor-muted, var(--nos-text-secondary));
  gap: 12px;
  flex-wrap: wrap;
}

.stats-group {
  display: flex;
  gap: 14px;
  font-family: var(--nos-font-mono);
}

.stat-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.footer-hint {
  font-size: 11px;
  color: var(--nos-text-muted);
}
</style>
