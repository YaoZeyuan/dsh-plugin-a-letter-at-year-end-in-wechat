import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { LetterState } from '../../src/contracts.js'
import { getState, postCommand, rankingActive, taskActive, type Command } from './api.js'
import { errorText } from './format.js'

export function useLetterService() {
  const state = shallowRef<LetterState>()
  const operation = ref<Command['kind']>()
  const error = ref('')
  const statusError = ref('')
  let timer: ReturnType<typeof setTimeout> | undefined
  let polling: AbortController | undefined
  let submitting: AbortController | undefined
  let disposed = false

  function stopPolling() {
    clearTimeout(timer)
    polling?.abort()
    polling = undefined
  }

  function scheduleRefresh() {
    clearTimeout(timer)
    const snapshot = state.value
    if (disposed || operation.value || !snapshot?.running) return
    if (snapshot.validating || rankingActive(snapshot.rank) || snapshot.tasks.some(taskActive)) {
      timer = setTimeout(() => void refresh(), 1000)
    }
  }

  async function refresh() {
    if (disposed || operation.value) return
    stopPolling()
    const controller = new AbortController()
    polling = controller
    statusError.value = ''
    try {
      const snapshot = await getState(controller.signal)
      if (!controller.signal.aborted) state.value = snapshot
    } catch (failure) {
      if (!controller.signal.aborted) statusError.value = errorText(failure)
    } finally {
      if (polling === controller) {
        polling = undefined
        scheduleRefresh()
      }
    }
  }

  async function act(command: Command): Promise<LetterState | undefined> {
    if (disposed || operation.value) return
    stopPolling()
    operation.value = command.kind
    error.value = ''
    const controller = new AbortController()
    submitting = controller
    let accepted = false
    try {
      const snapshot = await postCommand(command, controller.signal)
      if (!controller.signal.aborted) {
        accepted = true
        state.value = snapshot
        statusError.value = ''
        return snapshot
      }
    } catch (failure) {
      if (!controller.signal.aborted) error.value = errorText(failure)
    } finally {
      submitting = undefined
      operation.value = undefined
      if (accepted) scheduleRefresh()
      else await refresh()
    }
  }

  function onFocus() { void refresh() }

  onMounted(() => {
    window.addEventListener('focus', onFocus)
    void refresh()
  })
  onBeforeUnmount(() => {
    disposed = true
    stopPolling()
    submitting?.abort()
    window.removeEventListener('focus', onFocus)
  })
  return { state, operation, error, statusError, refresh, act }
}
