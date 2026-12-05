import { api, errorMessage } from "./api"

// Refresh visible views immediately on return, with at most one read in flight.
export function watchData<T>(
  path: string, receive: (result: T) => void, reportError: (message: string) => void,
  controller = new AbortController(), interval = 2000,
) {
  let timer: ReturnType<typeof setTimeout>
  let pending = false

  async function read() {
    clearTimeout(timer)
    if (pending || controller.signal.aborted || document.hidden) return
    pending = true
    try {
      const result = await api<T>(path, "GET", undefined,
        AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]))
      if (!controller.signal.aborted) {
        receive(result)
        reportError("")
      }
    } catch (error) {
      if (!controller.signal.aborted) reportError(errorMessage(error))
    } finally {
      pending = false
      if (!controller.signal.aborted && !document.hidden) timer = setTimeout(read, interval)
    }
  }

  window.addEventListener("online", read)
  document.addEventListener("visibilitychange", read)
  void read()
  return () => {
    controller.abort()
    clearTimeout(timer)
    window.removeEventListener("online", read)
    document.removeEventListener("visibilitychange", read)
  }
}
