<script setup lang="ts">
import { reactive } from 'vue'
import type { AccountSummary } from '../../src/contracts.js'

defineProps<{ sources: AccountSummary[]; disabled: boolean }>()
const selected = defineModel<string>({ required: true })
const failedAvatars = reactive(new Set<string>())

function initial(name: string): string {
  for (const character of name) return character.toUpperCase()
  return '?'
}
</script>

<template>
  <fieldset id="account" class="account-choices" :disabled="disabled">
    <legend>本机读取账号</legend>
    <p v-if="!sources.length" class="account-empty">尚未添加本机资料</p>
    <div v-else class="account-list">
      <label v-for="source in sources" :key="source.id" class="account-choice">
        <input v-model="selected" type="radio" name="account" :value="source.id" required>
        <span class="account-avatar" aria-hidden="true">
          <img v-if="source.avatarUrl && !failedAvatars.has(source.avatarUrl)"
            :src="source.avatarUrl" alt="" width="32" height="32" loading="lazy" decoding="async" referrerpolicy="no-referrer"
            @error="failedAvatars.add(source.avatarUrl)">
          <span v-else>{{ initial(source.label || source.account) }}</span>
        </span>
        <span class="account-choice-text">
          <strong>{{ source.label || source.account }}</strong>
          <span v-if="source.label && source.label !== source.account">{{ source.account }}</span>
        </span>
      </label>
    </div>
  </fieldset>
</template>

<style scoped>
.account-choices { flex: 1; min-inline-size: 0; margin: 0; border: 0; padding: 0; }
.account-choices legend { padding: 0; margin-bottom: 6px; color: var(--muted); font-size: 14px; }
.account-list, .account-empty { border: 1px solid var(--line); border-radius: 6px; background: #fff; }
.account-list { max-height: 12.5rem; overflow-y: auto; }
.account-empty { margin: 0; padding: 10px; color: var(--muted); font-size: 14px; }
.account-choice {
  display: grid;
  grid-template-columns: 16px 32px minmax(0, 1fr);
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  cursor: pointer;
}
.account-choice + .account-choice { border-top: 1px solid var(--line); }
.account-choice:has(:checked) { background: var(--tint); }
.account-choice:hover:not(:has(:disabled)) { background: var(--tint); }
.account-choice:has(:disabled) { cursor: default; }
.account-choice input { margin: 0; width: 16px; height: 16px; accent-color: var(--accent); }
.account-avatar {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 7px;
  overflow: hidden;
  background: #dce9dc;
  color: var(--accent-hover);
  font-size: 14px;
  font-weight: 650;
}
.account-avatar img { display: block; object-fit: cover; }
.account-choice-text { display: grid; gap: 1px; overflow-wrap: anywhere; }
.account-choice-text strong { font-size: 15px; font-weight: 650; line-height: 1.35; }
.account-choice-text > span { color: var(--muted); font-size: 12px; line-height: 1.35; }
</style>
