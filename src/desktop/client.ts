;(() => {
  type FooterProps = { wide: boolean }
  type ElementFactory = (tag: 'a', attributes: Record<string, string>, label: string) => unknown
  type Component = (props: FooterProps) => unknown
  type Slots = {
    inject(name: 'sidebar.footer.action', register: () => () => void): void
    register(
      options: { name: 'sidebar.footer.action'; id: string },
      component: Component,
    ): () => void
  }
  type Loader = {
    load(module: {
      id: string
      factory(require: (id: 'react') => { createElement: ElementFactory }): {
        inject: ['slots']
        apply(context: { slots: Slots }): void
      }
    }): void
  }
  const loader = (window as Window & { __ModuleLoader__?: Loader }).__ModuleLoader__
  if (!loader) return

  loader.load({
    id: 'dsh-plugin-a-letter-at-year-end-in-wechat',
    factory(require) {
      const { createElement } = require('react')
      const label = '岁末来信'
      function LetterLink({ wide }: FooterProps) {
        return createElement('a', {
          href: '/wechat-year-end-letter/',
          title: label,
          'aria-label': label,
        }, wide ? label : '来信')
      }
      return {
        inject: ['slots'],
        apply(context) {
          context.slots.inject('sidebar.footer.action', () =>
            context.slots.register({ name: 'sidebar.footer.action', id: 'wechat-year-end-letter' }, LetterLink))
        },
      }
    },
  })
})()
