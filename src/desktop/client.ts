;(() => {
  type FooterProps = { wide: boolean }
  type ElementFactory = (tag: string, attributes: Record<string, unknown> | null, ...children: unknown[]) => unknown
  type Component = (props: FooterProps) => unknown
  type SlotOptions =
    | { name: 'sidebar.footer.action'; id: string }
    | { name: 'sidebar.right.pane.tab'; key: string }
  type Slots = {
    inject(name: SlotOptions['name'], register: () => () => void): void
    register(options: SlotOptions, component: Component): () => void
  }
  type ClientContext = {
    effect(setup: () => () => void): void
    get?(name: 'uiWorkspace'): { openSession?(sessionId: string): void } | undefined
    slots: Slots
    sidebarRight: { openTab(kind: string): void }
    sidebarRightTabs: {
      register(definition: { id: string; kind: string; title(): string; keepMounted: boolean }): () => void
    }
  }
  type Loader = {
    load(module: {
      id: string
      factory(require: (id: 'react') => {
        createElement: ElementFactory
        useState(initial: string): [string, (value: string) => void]
        useRef<T>(initial: T): { current: T }
        useEffect(setup: () => void | (() => void), dependencies: readonly unknown[]): void
      }): {
        inject: ['slots', 'sidebarRight', 'sidebarRightTabs']
        apply(context: ClientContext): void
      }
    }): void
  }
  const loader = (window as Window & { __ModuleLoader__?: Loader }).__ModuleLoader__
  if (!loader) return

  loader.load({
    id: 'dsh-plugin-a-letter-at-year-end-in-wechat',
    factory(require) {
      const { createElement: h, useState, useRef, useEffect } = require('react')
      const label = '岁末来信'
      const tabKind = 'wechat-year-end-letter'
      const sidebarCss = `
        div:has(> [data-slot="sidebar.footer.action"] .year-end-letter-entry[data-wide]) {
          flex-wrap: wrap;
        }
        .year-end-letter-entry {
          box-sizing: border-box;
          min-width: 0;
          padding-block: 4px;
        }
        .year-end-letter-entry[data-wide] {
          flex: 0 0 100%;
          padding-inline: calc(var(--dsh-sidebar-paint-inset, 10px) + 1px);
        }
        .year-end-letter-entry button {
          display: flex;
          align-items: center;
          justify-content: center;
          box-sizing: border-box;
          width: 100%;
          min-height: 30px;
          padding: 3px 7px;
          border-radius: var(--dsw-radius-md, 8px);
          background-color: #172c41;
          border: 1px solid #142b4066;
          color: #fff1d1;
          box-shadow: inset 0 0 0 1px #ffffff0f;
          text-shadow: 0 1px 3px #0a1b2f;
          font: inherit;
          font-weight: 600;
          line-height: 1.2;
          white-space: nowrap;
          cursor: pointer;
        }
        .year-end-letter-entry[data-wide] button {
          --winter-scene: url("/dsh/wechat-year-end-letter/assets/winter-letter.webp");
          min-height: 38px;
          letter-spacing: .1em;
          background-image:
            linear-gradient(90deg, transparent, #142b42aa 28%, #14293ff5 49%, #132a40f2 60%, #10243955 70%, transparent 82%),
            var(--winter-scene), var(--winter-scene);
          background-position: center, right 77%, left 76%;
          background-size: cover, auto 118px, 170% auto;
          background-repeat: no-repeat;
        }
        .year-end-letter-entry button:hover { filter: brightness(1.13); }
        .year-end-letter-entry button:active { filter: brightness(.96); }
        .year-end-letter-entry button:focus-visible { outline: 2px solid #b6733a; outline-offset: 2px; }
        @media (prefers-reduced-motion: no-preference) {
          .year-end-letter-entry button { transition: filter .2s; }
        }
        .year-end-letter-entry [role="status"] { margin: 4px 0 0; font-size: 12px; }
      `

      function createLetterTab(context: ClientContext): Component {
        return function LetterTab() {
          const frame = useRef<HTMLIFrameElement | null>(null)
          useEffect(() => {
            const origin = window.location.origin
            if (origin === 'null') return
            let alive = true
            let picking = false

            function receive(event: MessageEvent<unknown>) {
              const target = frame.current?.contentWindow
              if (!target || event.source !== target || event.origin !== origin) return
              const data = event.data
              if (typeof data !== 'object' || data === null || !('type' in data) || !('requestId' in data) ||
                  typeof data.requestId !== 'string' || !/^[a-z0-9.-]{1,80}$/i.test(data.requestId)) return

              const { requestId } = data
              if (data.type === 'year-end-letter:open-session') {
                if (!('sessionId' in data) || typeof data.sessionId !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(data.sessionId)) return
                let status = 'unavailable'
                try {
                  const workspace = context.get?.('uiWorkspace')
                  if (typeof workspace?.openSession === 'function') {
                    workspace.openSession(data.sessionId)
                    status = 'opened'
                  }
                } catch {
                  status = 'failed'
                }
                target.postMessage({ type: 'year-end-letter:session-result', requestId, status }, origin)
                return
              }
              if (data.type !== 'year-end-letter:pick-directory') return
              function reply(status: 'picked' | 'cancelled' | 'unavailable' | 'failed', directory?: string) {
                if (alive && frame.current?.contentWindow === target) {
                  target?.postMessage({ type: 'year-end-letter:directory-result', requestId, status, directory }, origin)
                }
              }
              const picker = (window as Window & {
                __DSH_DIRECTORY_PICKER__?: { pick(): Promise<string | null> }
              }).__DSH_DIRECTORY_PICKER__
              if (typeof picker?.pick !== 'function') {
                reply('unavailable')
                return
              }
              if (picking) {
                reply('failed')
                return
              }
              picking = true
              void (async () => {
                try {
                  const directory = await picker.pick()
                  if (directory === null) reply('cancelled')
                  else if (typeof directory === 'string' && directory && directory.length <= 4096 && !/\p{Cc}/u.test(directory)) {
                    reply('picked', directory)
                  } else reply('failed')
                } catch {
                  reply('failed')
                } finally {
                  picking = false
                }
              })()
            }
            window.addEventListener('message', receive)
            return () => {
              alive = false
              window.removeEventListener('message', receive)
            }
          }, [])
          return h('iframe', {
            ref: frame,
            src: '/dsh/wechat-year-end-letter/',
            title: label,
            sandbox: 'allow-scripts allow-forms allow-same-origin allow-downloads allow-modals',
            style: { display: 'block', width: '100%', height: '100%', minHeight: 0, border: 0 },
          })
        }
      }

      return {
        inject: ['slots', 'sidebarRight', 'sidebarRightTabs'],
        apply(context) {
          function LetterEntry({ wide }: FooterProps) {
            const [error, setError] = useState('')
            return h('div', { className: 'year-end-letter-entry', 'data-wide': wide ? '' : undefined },
              h('style', null, sidebarCss),
              h('button', {
                type: 'button',
                title: error || label,
                'aria-label': label,
                onClick() {
                  try {
                    context.sidebarRight.openTab(tabKind)
                    setError('')
                  } catch {
                    setError('请先按Ctrl+N，再来点我吧')
                  }
                },
              }, wide ? label : '来信'),
              error && wide ? h('p', { role: 'status' }, error) : null)
          }

          context.effect(() => context.sidebarRightTabs.register({
            id: tabKind, kind: tabKind, title: () => label, keepMounted: true,
          }))
          context.slots.inject('sidebar.right.pane.tab', () =>
            context.slots.register({ name: 'sidebar.right.pane.tab', key: tabKind }, createLetterTab(context)))
          context.slots.inject('sidebar.footer.action', () =>
            context.slots.register({ name: 'sidebar.footer.action', id: tabKind }, LetterEntry))
        },
      }
    },
  })
})()
