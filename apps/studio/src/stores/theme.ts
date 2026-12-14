import { defineStore } from 'pinia'
import { clearCustomSkinImage, loadCustomSkinImage, saveCustomSkinImage } from '@/storage/local-skin'
import { ref, watch } from 'vue'

// 皮肤定义
export interface Skin {
  name: string
  img: string
  style: string
}

// 皮肤组定义
export interface SkinGroup {
  name: string
  icon: string
  skins: Skin[]
}

// 主题类型定义
export interface ThemeConfig {
  value: string
  label: string
  icon: string
  colors: {
    main: string      // 主要文字颜色
    secondary: string // 次要文字颜色
    accent: string    // 强调色
    bg: string        // 背景色
  }
  filter: string          // 图片滤镜效果
  opacity: number         // 图片透明度
}

// 主题配置：三套完整一致的叙事创作工作台主题
const themeConfigs: Record<string, ThemeConfig> = {
  zhiji: {
    value: 'zhiji',
    label: '织机 · 安静文学工作台',
    icon: 'fa-solid fa-feather-pointed',
    colors: {
      main: '#1C1917',
      secondary: '#57534E',
      accent: '#0F766E',
      bg: '#FAF8F4'
    },
    filter: 'none',
    opacity: 0
  },
  new: {
    value: 'new',
    label: '蓝白叙事工作站',
    icon: 'fa-solid fa-sun',
    colors: {
      main: '#172033',
      secondary: '#4E5B70',
      accent: '#2563EB',
      bg: '#F5F7FA'
    },
    filter: 'none',
    opacity: 0
  },
  dark: {
    value: 'dark',
    label: '织机 · 夜墨深灰',
    icon: 'fa-solid fa-moon',
    colors: {
      main: '#F5F5F4',
      secondary: '#A8A9B2',
      accent: '#2DD4BF',
      bg: '#121418'
    },
    filter: 'none',
    opacity: 0
  }
}

// 所有可用皮肤（背景）：默认纯净无图，保留分组结构与自定义背景机制供未来扩展
const skinGroups: SkinGroup[] = [
  {
    name: '工作区背景',
    icon: 'fa-solid fa-desktop',
    skins: [
      { name: '默认纯净', img: '', style: '' }
      // [扩展槽位] 后续预设背景可直接在此注册扩充
    ]
  }
]

// 创建皮肤映射表，方便查找
const skinMap = new Map<string, Skin>()
skinGroups.forEach(group => {
  group.skins.forEach(skin => {
    skinMap.set(skin.name, skin)
  })
})

// 默认皮肤
const DEFAULT_SKIN = skinGroups[0].skins[0]

const STORAGE_KEY = 'ew-theme'
const SKIN_STORAGE_KEY = 'ew-skin'
const CUSTOM_SKIN_URL_KEY = 'ew-custom-skin-url'
const CUSTOM_SKIN_NAME = '__custom__'

export const useThemeStore = defineStore('theme', () => {
  // 当前主题（默认使用「织机 · 安静文学工作台」温润素纸主题）
  const currentTheme = ref<string>('zhiji')

  // 获取当前主题配置
  const themeConfig = ref<ThemeConfig>(themeConfigs['zhiji'])

  // 所有主题列表
  const themes = Object.values(themeConfigs)

  // 当前皮肤
  const currentSkin = ref<string>(DEFAULT_SKIN.name)

  // 当前皮肤对象
  const currentSkinObj = ref<Skin>(DEFAULT_SKIN)

  // 初始化：从 localStorage 加载主题和皮肤
  const initTheme = () => {
    // 加载主题，旧古风主题不再存在时自动重置为织机安静文学工作台
    const savedTheme = localStorage.getItem(STORAGE_KEY)
    if (savedTheme && themeConfigs[savedTheme]) {
      currentTheme.value = savedTheme
      themeConfig.value = themeConfigs[savedTheme]
    } else {
      currentTheme.value = 'zhiji'
      themeConfig.value = themeConfigs['zhiji']
      localStorage.setItem(STORAGE_KEY, 'zhiji')
    }

    // 加载皮肤
    const savedSkin = localStorage.getItem(SKIN_STORAGE_KEY)
    localStorage.removeItem(CUSTOM_SKIN_URL_KEY)
    if (savedSkin === CUSTOM_SKIN_NAME) {
      void loadCustomSkinImage().then(dataUrl => {
        if (!dataUrl) {
          currentSkin.value = DEFAULT_SKIN.name
          currentSkinObj.value = DEFAULT_SKIN
          localStorage.setItem(SKIN_STORAGE_KEY, DEFAULT_SKIN.name)
          return
        }
        currentSkin.value = CUSTOM_SKIN_NAME
        currentSkinObj.value = {
          name: '自定义背景',
          img: dataUrl,
          style: ''
        }
      })
    } else if (savedSkin && skinMap.has(savedSkin)) {
      currentSkin.value = savedSkin
      currentSkinObj.value = skinMap.get(savedSkin)!
    } else {
      currentSkin.value = DEFAULT_SKIN.name
      currentSkinObj.value = DEFAULT_SKIN
      localStorage.setItem(SKIN_STORAGE_KEY, DEFAULT_SKIN.name)
    }

    applyTheme()
  }

  // 切换主题
  const switchTheme = (theme: string) => {
    if (!themeConfigs[theme]) {
      console.warn(`Theme "${theme}" not found, using default theme`)
      return
    }

    currentTheme.value = theme
    themeConfig.value = themeConfigs[theme]

    // 保存到本地存储
    localStorage.setItem(STORAGE_KEY, theme)

    // 应用主题
    applyTheme()
  }

  // 切换皮肤（背景图）
  const switchSkin = (skinName: string) => {
    const skin = skinMap.get(skinName)
    if (!skin) {
      console.warn(`Skin "${skinName}" not found, using default skin`)
      return
    }

    currentSkin.value = skinName
    currentSkinObj.value = skin
    localStorage.removeItem(CUSTOM_SKIN_URL_KEY)
    void clearCustomSkinImage()

    // 保存到本地存储
    localStorage.setItem(SKIN_STORAGE_KEY, skinName)

    // 应用皮肤
    applySkin()
  }

  const setCustomSkin = (dataUrl: string) => {
    const value = String(dataUrl || '').trim()
    if (!value) return
    currentSkin.value = CUSTOM_SKIN_NAME
    currentSkinObj.value = {
      name: '自定义背景',
      img: value,
      style: ''
    }
    localStorage.setItem(SKIN_STORAGE_KEY, CUSTOM_SKIN_NAME)
    void saveCustomSkinImage(value)
    applySkin()
  }

  // 应用主题到 document（单帧禁用过渡，避免跨明暗切换时局部灰闪）
  const applyTheme = () => {
    const config = themeConfig.value
    const root = document.documentElement

    root.classList.add('theme-switching')

    // 移除所有旧主题类（含 theme-zhiji，防止跨主题切换时类名叠加残留）
    root.classList.remove('theme-zhiji', 'theme-new', 'theme-yellow', 'theme-green', 'theme-dark')

    // 添加当前主题类与语义属性
    root.classList.add(`theme-${config.value}`)
    root.dataset.theme = config.value === 'dark' ? 'dark' : 'light'

    root.style.setProperty('--theme-bg-filter', config.filter)
    root.style.setProperty('--theme-bg-opacity', config.opacity.toString())

    // 强制同步重绘当前帧样式后再恢复交互过渡
    void root.offsetHeight
    requestAnimationFrame(() => {
      root.classList.remove('theme-switching')
    })
  }

  // 应用皮肤
  const applySkin = () => {
    // 皮肤通过 currentSkinObj.img 响应式生效
  }

  // 监听主题变化
  watch(currentTheme, () => {
    applyTheme()
  })

  // 监听皮肤变化
  watch(currentSkin, () => {
    applySkin()
  })

  return {
    currentTheme,
    themeConfig,
    themes,
    themeConfigs,
    switchTheme,
    initTheme,
    // 皮肤相关
    currentSkin,
    currentSkinObj,
    skinGroups,
    switchSkin,
    setCustomSkin
  }
})
