import { createMask, maskKey, toBlob } from './mask'
import type { Region } from './types'

export type SaveStatus = 'saving' | 'saved' | 'error'

const DEBOUNCE = 500
const RETRY = 3000

/** 범위 변경을 임시 폴더에 저장한다. 요청은 한 번에 하나만 보내 순서를 지킨다. */
export function createSaver(jobId: string, onStatus: (status: SaveStatus) => void) {
  let latest: Region[] | undefined
  let saved: Region[] | undefined
  let savedKeys = new Map<string, string>()
  let rev = 0
  let running = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function schedule(delay: number) {
    clearTimeout(timer)
    timer = setTimeout(run, delay)
  }

  async function run() {
    if (running) return
    running = true
    onStatus('saving')
    try {
      while (latest && latest !== saved) {
        const regions = latest
        const keys = new Map(regions.map((region) => [region.id, maskKey(region)]))
        const form = new FormData()
        form.set('job', JSON.stringify({ rev: ++rev, regions }))
        for (const region of regions)
          if (savedKeys.get(region.id) !== keys.get(region.id))
            form.set(region.id, await toBlob(createMask(region)), `${region.id}.png`)

        const response = await fetch(`/api/jobs/${jobId}`, { method: 'PUT', body: form })
        if (!response.ok) {
          onStatus('error')
          // 요청 자체가 거부된 경우에는 같은 내용을 다시 보내지 않는다.
          if (response.status >= 500) schedule(RETRY)
          return
        }
        saved = regions
        savedKeys = keys
      }
      onStatus('saved')
    } catch {
      onStatus('error')
      schedule(RETRY)
    } finally {
      running = false
    }
  }

  return {
    update(regions: Region[]) {
      if (regions === latest || (!latest && !regions.length)) return
      latest = regions
      schedule(DEBOUNCE)
    },
  }
}

export type Saver = ReturnType<typeof createSaver>
