import { endStep, type History } from './history'
import { RejectedError, updateJob } from './jobs'

export type SaveStatus = 'saving' | 'saved' | 'error'

const DEBOUNCE = 500
const RETRY = 3000

/**
 * 범위와 기록의 변경을 브라우저에 저장한다. 한 번에 하나씩 저장해 순서를 지킨다.
 * rev와 initial은 이미 저장되어 있는 순번과 내용이다.
 */
export function createSaver(
  jobId: string,
  rev: number,
  initial: History,
  onStatus: (status: SaveStatus) => void
) {
  let latest = initial
  let saved = initial
  let status: SaveStatus = 'saved'
  let running = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function notify(next: SaveStatus) {
    if (stopped || next === status) return
    status = next
    onStatus(next)
  }

  function schedule(delay: number) {
    clearTimeout(timer)
    if (!stopped) timer = setTimeout(run, delay)
  }

  async function run() {
    if (running) return
    running = true
    notify('saving')
    try {
      while (!stopped && latest !== saved) {
        const history = latest
        const { past, present: regions, future } = history
        await updateJob(jobId, { rev: ++rev, regions, past, future })
        saved = history
      }
      notify('saved')
    } catch (error) {
      notify('error')
      // 저장이 거부된 경우에는 같은 내용을 다시 저장하지 않는다.
      if (!(error instanceof RejectedError)) schedule(RETRY)
    } finally {
      running = false
    }
  }

  return {
    update(history: History) {
      // 조작 중이면 지금 끝났을 때의 기록으로 저장한다.
      const next = endStep(history)
      if (
        next.past === latest.past &&
        next.present === latest.present &&
        next.future === latest.future
      )
        return
      latest = next
      notify('saving')
      schedule(DEBOUNCE)
    },
    /** 다른 작업을 열 때 남은 저장을 취소한다. */
    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}

export type Saver = ReturnType<typeof createSaver>
