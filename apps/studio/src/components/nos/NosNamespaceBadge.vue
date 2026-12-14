<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  namespace: 'workspace' | 'design' | 'plan' | 'source' | 'canon' | 'evidence' | 'knowledge' | 'soft' | string
  label?: string
  icon?: string
}>()

const badgeClass = computed(() => {
  const ns = props.namespace.toLowerCase()
  return `nos-ns-badge ${ns}`
})

const defaultLabel = computed(() => {
  if (props.label) return props.label
  return props.namespace.toUpperCase()
})
</script>

<template>
  <span :class="badgeClass">
    <i v-if="icon" :class="icon"></i>
    <span>{{ defaultLabel }}</span>
  </span>
</template>
