<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 32 32"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    class="zhiji-brand-logo"
    :class="{ 'is-solid': variant === 'solid' }"
    role="img"
    aria-label="织机"
  >
    <defs>
      <mask :id="`zhiji-warp-${uid}`">
        <rect width="32" height="32" fill="white" />
        <circle cx="11.62" cy="16" r="2.7" fill="black" />
        <circle cx="20.38" cy="16" r="2.7" fill="black" />
      </mask>
      <mask :id="`zhiji-weft-${uid}`">
        <rect width="32" height="32" fill="white" />
        <circle cx="16" cy="11.62" r="2.7" fill="black" />
        <circle cx="16" cy="20.38" r="2.7" fill="black" />
      </mask>
    </defs>

    <!-- 主题自适应圆角底座 -->
    <rect x="0.75" y="0.75" width="30.5" height="30.5" rx="8" class="logo-surface" />

    <!-- 经线（主墨色 / 反白） -->
    <g :mask="`url(#zhiji-warp-${uid})`" class="logo-warp" stroke-width="2.55" stroke-linecap="round">
      <line x1="8.72" y1="13.10" x2="18.90" y2="23.28" />
      <line x1="13.10" y1="8.72" x2="23.28" y2="18.90" />
    </g>

    <!-- 纬线（主题强调色：青碧 / 叙事蓝 / 夜墨碧） -->
    <g :mask="`url(#zhiji-weft-${uid})`" class="logo-weft" stroke-width="2.55" stroke-linecap="round">
      <line x1="8.72" y1="18.90" x2="18.90" y2="8.72" />
      <line x1="13.10" y1="23.28" x2="23.28" y2="13.10" />
    </g>
  </svg>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number
    variant?: 'tinted' | 'solid'
  }>(),
  {
    size: 34,
    variant: 'tinted',
  }
)

const uid = Math.random().toString(36).slice(2, 8)
</script>

<style scoped>
.zhiji-brand-logo {
  display: block;
  flex-shrink: 0;
}

.logo-surface {
  fill: var(--surface-selected, var(--nos-accent-bg, #e6f3f0));
  stroke: color-mix(in srgb, var(--ink-accent, #0f766e) 26%, transparent);
  stroke-width: 1;
}

.logo-warp {
  stroke: var(--ink-main, #1c1917);
}

.logo-weft {
  stroke: var(--ink-accent, #0f766e);
}

.zhiji-brand-logo.is-solid .logo-surface {
  fill: var(--ink-accent, #0f766e);
  stroke: none;
}

.zhiji-brand-logo.is-solid .logo-warp {
  stroke: #ffffff;
}

.zhiji-brand-logo.is-solid .logo-weft {
  stroke: rgba(255, 255, 255, 0.72);
}
</style>
