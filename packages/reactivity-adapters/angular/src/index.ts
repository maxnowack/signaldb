import { assertNotInReactiveContext, signal, untracked } from '@angular/core'
import { createReactivityAdapter } from '@signaldb/core'

/**
 * Checks whether the caller runs inside an Angular reactive context, such as an
 * `effect`, a `computed` or a template.
 * @returns `true` if a reactive context is active, otherwise `false`.
 */
function isInScope() {
  try {
    assertNotInReactiveContext(isInScope)
    return false
  } catch {
    return true
  }
}

const angularReactivityAdapter = createReactivityAdapter({
  create: () => {
    const dependency = signal(0)
    return {
      depend: () => {
        dependency()
      },
      notify: () => {
        dependency.set(untracked(() => dependency() + 1))
      },
    }
  },
  isInScope,
})

export default angularReactivityAdapter
