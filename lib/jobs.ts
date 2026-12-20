import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { MAX_BYTES, sniff } from './format'
import type { Region } from './types'

const ROOT = path.join(process.cwd(), 'tmp')
const HOSTS = ['127.0.0.1:3040', 'localhost:3040']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MASK_FILE = /^mask-(.+)\.png$/
const MAX_SIDE = 100_000

interface Job {
  id: string
  name: string
  width: number
  height: number
  rev: number
  regions: Region[]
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

export async function respond(action: () => Promise<unknown>) {
  try {
    return Response.json(await action())
  } catch (error) {
    if (error instanceof HttpError)
      return Response.json({ error: error.message }, { status: error.status })
    console.error(error)
    return Response.json({ error: '임시 폴더에 저장하지 못했습니다.' }, { status: 500 })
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
    const { id, x, y, w, h, colors, size, seed } = (item ?? {}) as Region
    const valid =
      typeof id === 'string' &&
      UUID.test(id) &&
      isInt(x, 0, width - 1) &&
      isInt(y, 0, height - 1) &&
      isInt(w, 1, width - x) &&
      isInt(h, 1, height - y) &&
      isInt(size, 1, 1000) &&
      isInt(seed, 0, 2 ** 32 - 1) &&
      Array.isArray(colors) &&
      colors.length <= 2 &&
      colors.every((color) => typeof color === 'string' && /^#[0-9a-f]{6}$/.test(color))
    if (!valid) throw invalid()
    return { id, x, y, w, h, colors, size, seed }
  })
  if (new Set(regions.map(({ id }) => id)).size !== regions.length) throw invalid()
  return regions
}

async function writeJob(folder: string, job: Job) {
  const file = path.join(folder, 'job.json')
  await writeFile(`${file}.part`, JSON.stringify(job, null, 2))
  await rename(`${file}.part`, file)
}

export async function createJob(request: Request) {
  guard(request)
  const params = new URL(request.url).searchParams
  const width = Number(params.get('width'))
  const height = Number(params.get('height'))
  if (!isInt(width, 1, MAX_SIDE) || !isInt(height, 1, MAX_SIDE))
    throw new HttpError(400, '이미지 크기가 올바르지 않습니다.')
  const bytes = Buffer.from(await request.arrayBuffer())
  requirePng(bytes)

  await rm(ROOT, { recursive: true, force: true })
  const id = randomUUID()
  const folder = path.join(ROOT, id)
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, 'original.png'), bytes)
  const name = (params.get('name') ?? '').slice(0, 255)
  await writeJob(folder, { id, name, width, height, rev: 0, regions: [] })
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

export async function updateJob(request: Request, id: string) {
  guard(request)
  if (!UUID.test(id)) throw new HttpError(400, '작업 ID가 올바르지 않습니다.')
  const form = await request.formData()
  let input: { rev?: unknown; regions?: unknown } | null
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

    for (const region of regions) {
      const mask = form.get(region.id)
      if (!(mask instanceof File)) continue
      const bytes = Buffer.from(await mask.arrayBuffer())
      requirePng(bytes)
      await writeFile(path.join(folder, `mask-${region.id}.png`), bytes)
    }
    await writeJob(folder, { ...job, rev, regions })

    const ids = new Set(regions.map((region) => region.id))
    for (const file of await readdir(folder)) {
      const maskId = MASK_FILE.exec(file)?.[1]
      if (maskId && !ids.has(maskId)) await rm(path.join(folder, file), { force: true })
    }
    return { rev }
  })
}
