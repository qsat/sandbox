<script setup lang="ts">
import { computed, ref } from 'vue'

export interface TraceState {
  // この状態に入るときに起きたアクション（例：'init'、'withdraw("alice", 1)'）
  action: string
  // 変数名 → 値（quint の出力と同じ書き方の文字列）
  state: Record<string, string>
  note: string
  // この状態で破れている不変条件の名前
  violated?: string[]
}

const props = defineProps<{
  title?: string
  // 反例を出したコマンド（表示用）
  command?: string
  steps: TraceState[]
}>()

const current = ref(0)
const step = computed(() => props.steps[current.value])
const vars = computed(() => Object.keys(props.steps[0]?.state ?? {}))

function changed(name: string): boolean {
  if (current.value === 0) return false
  return props.steps[current.value - 1].state[name] !== step.value.state[name]
}

function prev() {
  if (current.value > 0) current.value--
}
function next() {
  if (current.value < props.steps.length - 1) current.value++
}
</script>

<template>
  <div class="trace-box">
    <div class="trace-header">
      <div class="trace-title">
        <span class="trace-badge">トレースのステップ解説</span>
        <strong v-if="title">{{ title }}</strong>
      </div>
      <code v-if="command" class="trace-command">$ {{ command }}</code>
    </div>

    <div class="trace-timeline" role="tablist">
      <button
        v-for="(s, i) in steps"
        :key="i"
        type="button"
        class="trace-tab"
        :class="{ active: i === current, violated: s.violated && s.violated.length }"
        @click="current = i"
      >
        <span class="trace-tab-state">State {{ i }}</span>
        <span class="trace-tab-action">{{ s.action }}</span>
      </button>
    </div>

    <div class="trace-body">
      <div class="trace-action">
        <span class="pane-label">このステップで起きたアクション</span>
        <code>{{ step.action }}</code>
      </div>
      <table class="trace-state">
        <thead>
          <tr>
            <th>変数</th>
            <th>[State {{ current }}] の値</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="v in vars" :key="v" :class="{ changed: changed(v) }">
            <td><code>{{ v }}</code></td>
            <td>
              <code>{{ step.state[v] }}</code>
              <span v-if="changed(v)" class="changed-mark">変化</span>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="step.violated && step.violated.length" class="trace-violation">
        ❌ この状態で不変条件 <code v-for="n in step.violated" :key="n">{{ n }}</code> が破れています
      </div>
      <div class="trace-note">
        <p>{{ step.note }}</p>
      </div>
    </div>

    <div class="trace-nav">
      <button type="button" class="nav-btn" :disabled="current === 0" @click="prev">← 前の状態</button>
      <span class="step-counter">{{ current + 1 }} / {{ steps.length }}</span>
      <button type="button" class="nav-btn" :disabled="current === steps.length - 1" @click="next">
        次の状態 →
      </button>
    </div>
  </div>
</template>

<style scoped>
.trace-box {
  margin: 1.5rem 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  overflow: hidden;
  background: var(--vp-c-bg-soft);
}

.trace-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.7rem 1rem;
  background: var(--vp-c-bg-alt);
  border-bottom: 1px solid var(--vp-c-divider);
  flex-wrap: wrap;
}

.trace-title {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.95rem;
}

.trace-badge {
  font-size: 0.72rem;
  font-weight: 700;
  padding: 0.15rem 0.55rem;
  border-radius: 999px;
  background: #0b7285;
  color: #ffffff;
}

.trace-command {
  font-size: 0.78rem;
  color: var(--vp-c-text-2);
}

.trace-timeline {
  display: flex;
  gap: 0.4rem;
  padding: 0.7rem 1rem;
  overflow-x: auto;
  border-bottom: 1px solid var(--vp-c-divider);
}

.trace-tab {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-width: 7.5rem;
  padding: 0.35rem 0.6rem;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  cursor: pointer;
  text-align: left;
}

.trace-tab.active {
  border-color: var(--vp-c-brand-1);
  box-shadow: 0 0 0 1px var(--vp-c-brand-1);
}

.trace-tab.violated {
  border-color: #e03131;
  background: rgba(224, 49, 49, 0.08);
}

.trace-tab-state {
  font-size: 0.72rem;
  font-weight: 700;
  color: var(--vp-c-text-2);
}

.trace-tab-action {
  font-family: var(--vp-font-family-mono);
  font-size: 0.75rem;
  color: var(--vp-c-text-1);
  white-space: nowrap;
}

.trace-body {
  padding: 0.9rem 1rem;
}

.pane-label {
  display: block;
  font-size: 0.75rem;
  font-weight: 700;
  color: var(--vp-c-text-2);
  margin-bottom: 0.25rem;
}

.trace-action code {
  font-size: 0.88rem;
}

.trace-state {
  display: table;
  width: 100%;
  margin: 0.8rem 0 0 0;
  font-size: 0.85rem;
}

.trace-state tr.changed td {
  background: rgba(250, 176, 5, 0.16);
}

.changed-mark {
  margin-left: 0.5rem;
  font-size: 0.7rem;
  font-weight: 700;
  color: #e67700;
}

.trace-violation {
  margin-top: 0.8rem;
  padding: 0.5rem 0.75rem;
  border-radius: 6px;
  background: rgba(224, 49, 49, 0.1);
  color: #c92a2a;
  font-size: 0.88rem;
  font-weight: 600;
}

.dark .trace-violation {
  color: #ffa8a8;
}

.trace-violation code {
  margin: 0 0.2rem;
}

.trace-note {
  margin-top: 0.8rem;
  padding: 0.6rem 0.8rem;
  border-left: 4px solid var(--vp-c-brand-1);
  background: var(--vp-c-bg);
  border-radius: 0 6px 6px 0;
  font-size: 0.9rem;
}

.trace-note p {
  margin: 0;
}

.trace-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.6rem 1rem;
  border-top: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-alt);
}

.nav-btn {
  padding: 0.3rem 0.8rem;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  font-size: 0.84rem;
  font-weight: 600;
  cursor: pointer;
}

.nav-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.step-counter {
  font-size: 0.82rem;
  color: var(--vp-c-text-2);
}
</style>
