import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { EXTENSIONS, MAX_BYTES, sniff, TYPES } from './format'
import { EMPTY_HISTORY, MAX_STEPS } from './history'
import type { Region } from './types'

const ROOT = path.join(process.cwd(), 'tmp')
const HOSTS = ['127.0.0.1:3040', 'localhost:3040']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ORIGINAL_FILE = new RegExp(`^original\\.(${Object.values(EXTENSIONS).join('|')})$`)
const MASK_FILE = /^mask-(.+)\.png$/
const MAX_SIDE = 100_000

interface Job {
  id: string
  name: string
  /** 입력 파일의 형식. 움직이는 이미지는 PNG로 바꿔 저장하므로 저장된 형식과 다를 수 있다. */
  type: string
  width: number
  height: number
  rev: number
  regions: Region[]
}

/** 실행 취소 기록. rev가 작업과 같을 때만 쓴다. */
interface StoredHistory {
  rev: number
  past: Region[][]
  future: Region[][]
}

class HttpError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** 다른 사이트에서 온 요청과 지나치게 큰 요청을 거부한다. */
function guard(request: Request) {
  const host = request.headers.get('host') ?? ''
  if (!HOSTS.includes(host) || request.headers.get('origin') !== `http://${host}`)
    throw new HttpError(403, '허용되지 않은 요청입니다.')
  const length = Number(request.headers.get('content-length'))
  if (!length) throw new HttpError(411, '빈 요청입니다.')
  if (length > MAX_BYTES) throw new HttpError(413, '파일은 100MB까지 열 수 있습니다.')
}

/** 조회 요청에는 Origin이 없으므로 브라우저가 붙이는 Sec-Fetch-Site로 확인한다. */
function guardRead(request: Request) {
  const { headers } = request
  if (
    !HOSTS.includes(headers.get('host') ?? '') ||
    headers.get('sec-fetch-site') !== 'same-origin'
  )
    throw new HttpError(403, '허용되지 않은 요청입니다.')
}

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function respond(action: () => Promise<unknown>) {
  try {
    const result = await action()
    return result instanceof Response ? result : Response.json(result, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof HttpError)
      return Response.json({ error: error.message }, { status: error.status })
    console.error(error)
    return Response.json({ error: '임시 폴더를 처리하지 못했습니다.' }, { status: 500 })
  }
}

function requirePng(bytes: Buffer) {
  if (sniff(bytes) !== 'image/png') throw new HttpError(415, 'PNG만 저장할 수 있습니다.')
}

const isInt = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max

function parseRegions(value: unknown, width: number, height: number): Region[] {
  const invalid = () => new HttpError(400, '범위 정보가 올바르지 않습니다.')
  if (!Array.isArray(value)) throw invalid()
  const regions = value.map((item): Region => {
    const { id, x, y, w, h, colors, size, seed, auto } = (item ?? {}) as Region
    const valid =
      typeof id === 'string' &&
      UUID.test(id) &&
      isInt(x, 0, width - 1) &&
      isInt(y, 0, height - 1) &&
      isInt(w, 1, width - x) &&
      isInt(h, 1, height - y) &&
      isInt(size, 1, 1000) &&
      isInt(seed, 0, 2 ** 32 - 1) &&
      (auto === undefined || typeof auto === 'boolean') &&
      Array.isArray(colors) &&
      colors.length <= 2 &&
      colors.every((color) => typeof color === 'string' && /^#[0-9a-f]{6}$/.test(color))
    if (!valid) throw invalid()
    return { id, x, y, w, h, colors, size, seed, auto: auto ?? false }
  })
  if (new Set(regions.map(({ id }) => id)).size !== regions.length) throw invalid()
  return regions
}

function parseSteps(
  input: { past?: unknown; future?: unknown } | null,
  width: number,
  height: number
) {
  const { past, future } = input ?? {}
  if (!Array.isArray(past) || !Array.isArray(future) || past.length + future.length > MAX_STEPS)
    throw new HttpError(400, '실행 취소 기록이 올바르지 않습니다.')
  const parse = (regions: unknown) => parseRegions(regions, width, height)
  return { past: past.map(parse), future: future.map(parse) }
}

async function writeText(file: string, text: string) {
  await writeFile(`${file}.part`, text)
  await rename(`${file}.part`, file)
}

const writeJob = (folder: string, job: Job) =>
  writeText(path.join(folder, 'job.json'), JSON.stringify(job, null, 2))

const writeHistory = (folder: string, history: StoredHistory) =>
  writeText(path.join(folder, 'history.json'), JSON.stringify(history))

export async function createJob(request: Request) {
  guard(request)
  const params = new URL(request.url).searchParams
  const width = Number(params.get('width'))
  const height = Number(params.get('height'))
  if (!isInt(width, 1, MAX_SIDE) || !isInt(height, 1, MAX_SIDE))
    throw new HttpError(400, '이미지 크기가 올바르지 않습니다.')
  const type = params.get('type') ?? ''
  if (!TYPES.includes(type)) throw new HttpError(400, '이미지 형식이 올바르지 않습니다.')
  const bytes = Buffer.from(await request.arrayBuffer())
  const stored = sniff(bytes)
  if (!stored) throw new HttpError(415, '지원하지 않는 이미지 형식입니다.')

  await rm(ROOT, { recursive: true, force: true })
  const id = randomUUID()
  const folder = path.join(ROOT, id)
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, `original.${EXTENSIONS[stored]}`), bytes)
  const name = (params.get('name') ?? '').slice(0, 255)
  await writeJob(folder, { id, name, type, width, height, rev: 0, regions: [] })
  return { id }
}

const queues = new Map<string, Promise<unknown>>()

/** 같은 작업의 저장을 차례로 실행한다. */
function enqueue<T>(id: string, action: () => Promise<T>) {
  const result = (queues.get(id) ?? Promise.resolve()).then(action)
  const settled = result.catch(() => {})
  queues.set(id, settled)
  void settled.then(() => {
    if (queues.get(id) === settled) queues.delete(id)
  })
  return result
}

/** 가장 최근 작업의 폴더 이름. 작업 폴더가 아닌 폴더는 무시한다. */
async function findJob() {
  const names = await readdir(ROOT).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  let found: { id: string; time: number } | undefined
  for (const id of names) {
    if (!UUID.test(id)) continue
    const info = await stat(path.join(ROOT, id, 'job.json')).catch(() => null)
    if (info?.isFile() && info.mtimeMs > (found?.time ?? -1)) found = { id, time: info.mtimeMs }
  }
  return found?.id
}

async function readJob(id: string): Promise<Job> {
  try {
    const job = JSON.parse(await readFile(path.join(ROOT, id, 'job.json'), 'utf8'))
    const { name, type = 'image/png', width, height, rev } = job
    if (
      typeof name !== 'string' ||
      !TYPES.includes(type) ||
      !isInt(width, 1, MAX_SIDE) ||
      !isInt(height, 1, MAX_SIDE) ||
      !isInt(rev, 0, Number.MAX_SAFE_INTEGER)
    )
      throw new Error('job.json의 값이 올바르지 않습니다.')
    return { id, name, type, width, height, rev, regions: parseRegions(job.regions, width, height) }
  } catch (error) {
    console.error(error)
    throw new HttpError(500, '이전 작업을 불러오지 못했습니다.')
  }
}

/** 기록이 없거나 깨졌거나 작업과 순번이 다르면 빈 기록을 돌려준다. */
async function readHistory({ id, rev, width, height }: Job) {
  try {
    const history = JSON.parse(await readFile(path.join(ROOT, id, 'history.json'), 'utf8'))
    if (history.rev === rev) return parseSteps(history, width, height)
  } catch {
    // 기록 없이 작업만 연다.
  }
  return { past: EMPTY_HISTORY.past, future: EMPTY_HISTORY.future }
}

/** 임시 폴더에 있는 작업과 기록. 없으면 job이 null이다. */
export async function readCurrentJob(request: Request) {
  guardRead(request)
  const id = await findJob()
  if (!id) return { job: null }
  return enqueue(id, async () => {
    const job = await readJob(id)
    return { job: { ...job, ...(await readHistory(job)) } }
  })
}

export async function readImage(request: Request, id: string) {
  guardRead(request)
  if (!UUID.test(id)) throw new HttpError(400, '작업 ID가 올바르지 않습니다.')
  const folder = path.join(ROOT, id)
  const file = (await readdir(folder).catch(() => [])).find((name) => ORIGINAL_FILE.test(name))
  const bytes = file && (await readFile(path.join(folder, file)).catch(() => null))
  const type = bytes && sniff(bytes)
  if (!type) throw new HttpError(404, '이전 작업의 이미지를 찾을 수 없습니다.')
  return new Response(bytes, {
    headers: { ...NO_STORE, 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' },
  })
}

export async function updateJob(request: Request, id: string) {
  guard(request)
  if (!UUID.test(id)) throw new HttpError(400, '작업 ID가 올바르지 않습니다.')
  const form = await request.formData()
  let input: { rev?: unknown; regions?: unknown; past?: unknown; future?: unknown } | null
  try {
    input = JSON.parse(String(form.get('job')))
  } catch {
    throw new HttpError(400, '범위 정보가 올바르지 않습니다.')
  }

  return enqueue(id, async () => {
    const folder = path.join(ROOT, id)
    const source = await readFile(path.join(folder, 'job.json'), 'utf8').catch(() => {
      throw new HttpError(404, '임시 폴더를 찾을 수 없습니다.')
    })
    const job: Job = JSON.parse(source)
    const rev = input?.rev
    if (!isInt(rev, 1, Number.MAX_SAFE_INTEGER)) throw new HttpError(400, '저장 순번이 없습니다.')
    if (rev <= job.rev) throw new HttpError(409, '이미 더 새로운 내용이 저장되어 있습니다.')
    const regions = parseRegions(input?.regions, job.width, job.height)
    const steps = parseSteps(input, job.width, job.height)

    for (const region of regions) {
      const mask = form.get(region.id)
      if (!(mask instanceof File)) continue
      const bytes = Buffer.from(await mask.arrayBuffer())
      requirePng(bytes)
      await writeFile(path.join(folder, `mask-${region.id}.png`), bytes)
    }
    await writeHistory(folder, { rev, ...steps })
    await writeJob(folder, { ...job, rev, regions })

    const ids = new Set(regions.map((region) => region.id))
    for (const file of await readdir(folder)) {
      const maskId = MASK_FILE.exec(file)?.[1]
      if (maskId && !ids.has(maskId)) await rm(path.join(folder, file), { force: true })
    }
    return { rev }
  })
}
