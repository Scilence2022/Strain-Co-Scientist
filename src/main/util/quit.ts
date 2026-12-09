/** Prevent repeated quit requests from bypassing an in-flight save. */
export function createBeforeQuitHandler(
  close: () => Promise<void> | undefined,
  quit: () => void,
  reportError: (error: unknown) => void
): (event: { preventDefault(): void }) => void {
  let pending = false
  return (event) => {
    if (pending) {
      event.preventDefault()
      return
    }
    const closing = close()
    if (!closing) return
    event.preventDefault()
    pending = true
    void closing.then(
      () => {
        pending = false
        quit()
      },
      (error: unknown) => {
        pending = false
        reportError(error)
      }
    )
  }
}
