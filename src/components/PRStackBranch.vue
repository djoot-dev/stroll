<script setup lang="ts">
import type { PRStackNode } from '@/services/prStack'
import PRStackConnector from './PRStackConnector.vue'
import PRStackNodeButton from './PRStackNodeButton.vue'

defineProps<{ node: PRStackNode }>()
</script>

<template>
  <li class="stack-branch flex items-center py-0.5">
    <PRStackNodeButton :node="node" branched />
    <template v-if="node.children.length">
      <PRStackConnector class="w-4" />
      <ul role="list" class="stack-children">
        <PRStackBranch v-for="child in node.children" :key="child.number" :node="child" />
      </ul>
    </template>
  </li>
</template>

<style scoped>
.stack-children > .stack-branch {
  position: relative;
  padding-inline-start: 0.875rem;
}

.stack-children > .stack-branch::before,
.stack-children > .stack-branch::after {
  position: absolute;
  inset-inline-start: 0;
  background: var(--color-ink-faint);
  content: '';
}

.stack-children > .stack-branch::before {
  top: 50%;
  width: 0.875rem;
  height: 1px;
}

.stack-children > .stack-branch::after {
  inset-block: 0;
  width: 1px;
}

.stack-children > .stack-branch:first-child::after {
  inset-block-start: 50%;
}

.stack-children > .stack-branch:last-child::after {
  inset-block-end: 50%;
}
</style>
