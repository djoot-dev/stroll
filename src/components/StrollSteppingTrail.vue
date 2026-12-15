<script setup lang="ts">
withDefaults(
  defineProps<{
    variant?: 'trail' | 'footprint'
    size?: 'sm' | 'md' | 'lg'
  }>(),
  {
    variant: 'trail',
    size: 'md',
  },
)
</script>

<template>
  <!-- 3-stone curved footpath loader derived from public/logo.svg -->
  <svg
    v-if="variant === 'trail'"
    viewBox="0 0 120 56"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    :class="size === 'sm' ? 'h-9 w-20' : size === 'lg' ? 'h-16 w-36' : 'h-12 w-28'"
  >
    <!-- Soft sage organic backdrop -->
    <ellipse cx="60" cy="28" rx="48" ry="22" fill="var(--stroll-sage-soft)" opacity="0.85" />

    <!-- Curved terracotta footpath -->
    <path
      d="M 16 40 C 38 40, 44 18, 62 18 C 80 18, 84 36, 104 34"
      stroke="var(--stroll-terra)"
      stroke-width="6"
      stroke-linecap="round"
      stroke-opacity="0.28"
    />

    <!-- Stepping Stone 1 -->
    <g class="stroll-stone-1" transform="translate(24, 37)">
      <ellipse cx="0" cy="2.5" rx="11" ry="7.5" fill="var(--stroll-terra)" opacity="0.28" />
      <ellipse
        cx="0"
        cy="0"
        rx="11"
        ry="7.5"
        fill="var(--stroll-canvas-subtle)"
        stroke="var(--stroll-terra-border)"
        stroke-width="1.2"
      />
      <g transform="rotate(-18) scale(0.11)">
        <path
          d="M -21 -12 C -23 -32, -11 -44, 3 -43 C 17 -42, 23 -28, 21 -12 C 19 -1, 14 5, 13 11 L -13 11 C -15 4, -19 -1, -21 -12 Z"
          fill="var(--stroll-terra)"
        />
        <path
          d="M -13 18 L 13 18 C 14 29, 9 39, 0 39 C -9 39, -14 29, -13 18 Z"
          fill="var(--stroll-terra)"
        />
      </g>
    </g>

    <!-- Stepping Stone 2 -->
    <g class="stroll-stone-2" transform="translate(60, 19)">
      <ellipse cx="0" cy="2.5" rx="11" ry="7.5" fill="var(--stroll-terra)" opacity="0.28" />
      <ellipse
        cx="0"
        cy="0"
        rx="11"
        ry="7.5"
        fill="var(--stroll-canvas-subtle)"
        stroke="var(--stroll-terra-border)"
        stroke-width="1.2"
      />
      <g transform="rotate(14) scale(-0.11, 0.11)">
        <path
          d="M -21 -12 C -23 -32, -11 -44, 3 -43 C 17 -42, 23 -28, 21 -12 C 19 -1, 14 5, 13 11 L -13 11 C -15 4, -19 -1, -21 -12 Z"
          fill="var(--stroll-terra)"
        />
        <path
          d="M -13 18 L 13 18 C 14 29, 9 39, 0 39 C -9 39, -14 29, -13 18 Z"
          fill="var(--stroll-terra)"
        />
      </g>
    </g>

    <!-- Stepping Stone 3 (Pine destination) -->
    <g class="stroll-stone-3" transform="translate(96, 33)">
      <ellipse cx="0" cy="2.5" rx="11" ry="7.5" fill="var(--stroll-pine)" opacity="0.25" />
      <ellipse
        cx="0"
        cy="0"
        rx="11"
        ry="7.5"
        fill="var(--stroll-canvas-subtle)"
        stroke="var(--stroll-pine-border)"
        stroke-width="1.2"
      />
      <g transform="rotate(-12) scale(0.11)">
        <path
          d="M -21 -12 C -23 -32, -11 -44, 3 -43 C 17 -42, 23 -28, 21 -12 C 19 -1, 14 5, 13 11 L -13 11 C -15 4, -19 -1, -21 -12 Z"
          fill="var(--stroll-pine)"
        />
        <path
          d="M -13 18 L 13 18 C 14 29, 9 39, 0 39 C -9 39, -14 29, -13 18 Z"
          fill="var(--stroll-pine)"
        />
      </g>
    </g>
  </svg>

  <!-- Crisp single shoeprint mark derived from public/logo.svg -->
  <svg
    v-else
    viewBox="-26 -48 52 92"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <path
      d="M -21 -12 C -23 -32, -11 -44, 3 -43 C 17 -42, 23 -28, 21 -12 C 19 -1, 14 5, 13 11 L -13 11 C -15 4, -19 -1, -21 -12 Z"
    />
    <path d="M -13 18 L 13 18 C 14 29, 9 39, 0 39 C -9 39, -14 29, -13 18 Z" />
  </svg>
</template>
