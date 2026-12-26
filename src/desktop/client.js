;(() => {
  const loader = window.__ModuleLoader__
  if (!loader) return

  loader.load({
    id: 'dsh-plugin-a-letter-at-year-end-in-wechat',
    factory(require) {
      const { createElement } = require('react')
      const label = '岁末来信'
      function LetterLink({ wide }) {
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
