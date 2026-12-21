import { TYPES } from './format'
import { EMPTY_HISTORY, MAX_STEPS } from './history'
import type { Rect, Region, Scene } from './types'

const DB_NAME = 'just-simple-mosaic'
/** 현재 작업 하나만 담는다. 키는 'job'과 'image'다. */
const STORE = 'current'

interface Steps {
  past: Scene[]
  future: Scene[]
}

interface Job extends Steps {
  id: string
  name: string
  /** 입력 파일의 형식. 움직이는 이미지는 PNG로 바꿔 저장하므로 저장된 형식과 다를 수 있다. */
  type: string
  width: number
  height: number
  rev: number
  regions: Region[]
  crop: Rect | null
}

/** 다시 시도해도 저장할 수 없는 요청 */
export class RejectedError extends Error {}

function openDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

const wait = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

/** action의 읽기와 쓰기를 한 번에 반영한다. 하나라도 실패하면 모두 취소한다. */
async function transact<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => Promise<T>
): Promise<T> {
  const db = await openDb()
  try {
    const transaction = db.transaction(STORE, mode)
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      // 저장 공간이 부족하면 쓰기가 끝난 뒤에도 여기서 취소된다.
      transaction.onabort = () => reject(transaction.error)
    })
    const result = action(transaction.objectStore(STORE)).catch((error) => {
      try {
        transaction.abort()
      } catch {
        // 이미 취소되었다.
      }
      throw error
    })
    return (await Promise.all([result, done]))[0]
  } finally {
    db.close()
  }
}

const isInt = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max

const isRect = ({ x, y, w, h }: Rect, width: number, height: number) =>
  isInt(x, 0, width - 1) &&
  isInt(y, 0, height - 1) &&
  isInt(w, 1, width - x) &&
  isInt(h, 1, height - y)

function parseRegions(value: unknown, width: number, height: number): Region[] {
  const invalid = () => new Error('범위 정보가 올바르지 않습니다.')
  if (!Array.isArray(value)) throw invalid()
  const regions = value.map((item): Region => {
    const { id, x, y, w, h, colors, size, seed, auto } = (item ?? {}) as Region
    const valid =
      typeof id === 'string' &&
      isRect({ x, y, w, h }, width, height) &&
      isInt(size, 1, 1000) &&
      isInt(seed, 0, 2 ** 32 - 1) &&
      typeof auto === 'boolean' &&
      Array.isArray(colors) &&
      colors.length <= 2 &&
      colors.every((color) => typeof color === 'string' && /^#[0-9a-f]{6}$/.test(color))
    if (!valid) throw invalid()
    return { id, x, y, w, h, colors, size, seed, auto }
  })
  if (new Set(regions.map(({ id }) => id)).size !== regions.length) throw invalid()
  return regions
}

/** 없으면 이미지 전체를 남긴다. */
function parseCrop(value: unknown, width: number, height: number): Rect | null {
  if (value == null) return null
  const { x, y, w, h } = value as Rect
  if (!isRect({ x, y, w, h }, width, height)) throw new Error('자를 범위 정보가 올바르지 않습니다.')
  return { x, y, w, h }
}

/** 범위 목록만 있는 단계는 이미지 전체를 남긴다. */
function parseScene(value: unknown, width: number, height: number): Scene {
  if (Array.isArray(value)) return { regions: parseRegions(value, width, height), crop: null }
  const { regions, crop } = (value ?? {}) as Partial<Scene>
  return { regions: parseRegions(regions, width, height), crop: parseCrop(crop, width, height) }
}

/** 기록이 깨졌으면 빈 기록을 돌려준다. */
function parseSteps({ past, future }: Partial<Job>, width: number, height: number): Steps {
  try {
    if (Array.isArray(past) && Array.isArray(future) && past.length + future.length <= MAX_STEPS) {
      const parse = (scene: unknown) => parseScene(scene, width, height)
      return { past: past.map(parse), future: future.map(parse) }
    }
  } catch {
    // 기록 없이 작업만 연다.
  }
  return { past: EMPTY_HISTORY.past, future: EMPTY_HISTORY.future }
}

function parseJob(value: Partial<Job>): Job {
  const { id, name, type, width, height, rev, regions, crop } = value
  if (
    typeof id !== 'string' ||
    typeof name !== 'string' ||
    typeof type !== 'string' ||
    !TYPES.includes(type) ||
    !isInt(width, 1, Number.MAX_SAFE_INTEGER) ||
    !isInt(height, 1, Number.MAX_SAFE_INTEGER) ||
    !isInt(rev, 0, Number.MAX_SAFE_INTEGER)
  )
    throw new Error('작업 정보가 올바르지 않습니다.')
  return {
    id,
    name,
    type,
    width,
    height,
    rev,
    regions: parseRegions(regions, width, height),
    crop: parseCrop(crop, width, height),
    ...parseSteps(value, width, height),
  }
}

/** 이전 작업을 지우고 새 작업을 저장한다. 실패하면 이전 작업이 그대로 남는다. */
export async function createJob(
  info: Pick<Job, 'name' | 'type' | 'width' | 'height'>,
  image: Blob
) {
  const job: Job = {
    ...info,
    id: crypto.randomUUID(),
    rev: 0,
    regions: [],
    crop: null,
    past: [],
    future: [],
  }
  try {
    await transact('readwrite', async (store) => {
      store.clear()
      store.put(job, 'job')
      store.put(image, 'image')
    })
  } catch (error) {
    console.error(error)
    throw new Error('임시 저장 실패')
  }
  return job.id
}

/** 저장되어 있는 작업과 원본 이미지. 없으면 null이다. */
export async function readJob() {
  let job: Job
  let image: unknown
  try {
    const [value, blob] = await transact('readonly', (store) =>
      Promise.all([wait(store.get('job')), wait(store.get('image'))])
    )
    if (!value) return null
    job = parseJob(value)
    image = blob
  } catch (error) {
    console.error(error)
    throw new Error('이전 작업을 불러오지 못했습니다.')
  }
  if (!(image instanceof Blob)) throw new Error('이전 작업의 이미지를 찾을 수 없습니다.')
  return { job, image }
}

/** 범위, 자를 범위와 기록을 저장한다. 다른 탭이 새 작업을 열었거나 더 새로운 내용을 저장했으면 거부한다. */
export function updateJob(id: string, changes: Pick<Job, 'rev' | 'regions' | 'crop' | 'past' | 'future'>) {
  return transact('readwrite', async (store) => {
    const job: Job | undefined = await wait(store.get('job'))
    if (job?.id !== id) throw new RejectedError('저장할 작업을 찾을 수 없습니다.')
    if (changes.rev <= job.rev)
      throw new RejectedError('이미 더 새로운 내용이 저장되어 있습니다.')
    store.put({ ...job, ...changes }, 'job')
  })
}
