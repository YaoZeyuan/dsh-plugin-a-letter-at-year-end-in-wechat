import { onBeforeUnmount, ref } from 'vue'

const unavailable = '当前窗口无法打开目录选择器，可以手动填写微信资料目录。'

export function useDirectoryPicker() {
  const embedded = window.self !== window.top
  const picking = ref(false)
  const origin = window.location.origin
  let sequence = 0
  let cancel: (() => void) | undefined

  function pick(): Promise<string | null> {
    if (!embedded || origin === 'null') return Promise.reject(new Error(unavailable))
    if (picking.value) return Promise.resolve(null)
    picking.value = true
    const requestId = typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : String(performance.timeOrigin) + '.' + (++sequence)
    return new Promise((resolve, reject) => {
      function cleanup() {
        window.removeEventListener('message', receive)
        window.clearTimeout(timer)
        picking.value = false
        cancel = undefined
      }

      function receive(event: MessageEvent<unknown>) {
        if (event.origin !== origin || event.source !== window.parent) return
        const data = event.data
        if (typeof data !== 'object' || data === null || !('type' in data) ||
            data.type !== 'year-end-letter:directory-result' ||
            !('requestId' in data) || data.requestId !== requestId || !('status' in data)) return
        cleanup()
        if (data.status === 'cancelled') resolve(null)
        else if (data.status === 'picked' && 'directory' in data && typeof data.directory === 'string' && data.directory) {
          resolve(data.directory)
        } else if (data.status === 'unavailable') reject(new Error(unavailable))
        else reject(new Error('未能打开目录选择器，可以重试或手动填写微信资料目录。'))
      }

      const timer = window.setTimeout(() => {
        cleanup()
        reject(new Error(unavailable))
      }, 10 * 60 * 1000)
      cancel = () => { cleanup(); resolve(null) }
      window.addEventListener('message', receive)
      try {
        window.parent.postMessage({ type: 'year-end-letter:pick-directory', requestId }, origin)
      } catch {
        cleanup()
        reject(new Error(unavailable))
      }
    })
  }

  onBeforeUnmount(() => cancel?.())
  return { embedded, picking, pick }
}
