import type { Region } from './types'

type Pattern = Pick<Region, 'w' | 'h' | 'colors' | 'size' | 'seed'>

export const MAX_COLORS = 2
const PLACEHOLDER = '#d3d3d3'

export function newSeed() {
  return (Math.random() * 2 ** 32) >>> 0
}

// 같은 입력이면 항상 같은 값을 내는 32비트 해시
function hash(a: number, b: number, c: number) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 15) ^ b, 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 13) ^ c, 0x27d4eb2f)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  return (h ^ (h >>> 14)) >>> 0
}

function toRgb(hex: string) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
}

function mix(from: number[], to: number[], ratio: number) {
  return from.map((c, i) => Math.round(c + (to[i] - c) * ratio))
}

// 뽑은 색을 포함해 어두운 순으로 4톤을 만든다. 검정이나 흰색을 섞어 색조를 유지한다.
function shadesOf(hex: string) {
  const STEP = 14
  const MAX_MIX = 0.35
  const rgb = toRgb(hex)
  const luma = rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114
  const darkRoom = Math.floor((luma * MAX_MIX) / STEP)
  const lightRoom = Math.floor(((255 - luma) * MAX_MIX) / STEP)
  const darker = Math.max(Math.min(2, darkRoom), 3 - lightRoom)
  return [0, 1, 2, 3].map((i) => {
    const shift = (i - darker) * STEP
    if (!shift) return rgb
    const target = shift < 0 ? 0 : 255
    return mix(rgb, [target, target, target], shift / (target - luma))
  })
}

/** 마스크에 쓸 4톤(RGB). 두 색이면 두 색과 그 사이를 섞은 2톤이다. */
export function tonesOf([first = PLACEHOLDER, second]: string[]) {
  if (!second) return shadesOf(first)
  return [0, 1, 2, 3].map((i) => mix(toRgb(first), toRgb(second), i / 3))
}

/** 조각 하나를 1px로 나타낸 불투명 RGBA 데이터 */
export function maskCells({ w, h, colors, size, seed }: Pattern) {
  const cols = Math.ceil(w / size)
  const rows = Math.ceil(h / size)
  const data = new Uint8ClampedArray(cols * rows * 4)
  const tones = tonesOf(colors)
  for (let row = 0, i = 0; row < rows; row++)
    for (let col = 0; col < cols; col++, i += 4) {
      data.set(tones[hash(seed, col, row) >>> 30], i)
      data[i + 3] = 255
    }
  return { cols, rows, data }
}

/** canvas를 범위와 같은 픽셀 크기로 맞추고 마스크를 그린다. */
export function paintMask(canvas: HTMLCanvasElement, pattern: Pattern) {
  const { cols, rows, data } = maskCells(pattern)
  const cells = document.createElement('canvas')
  cells.width = cols
  cells.height = rows
  cells.getContext('2d')!.putImageData(new ImageData(data, cols, rows), 0, 0)

  canvas.width = pattern.w
  canvas.height = pattern.h
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(cells, 0, 0, cols * pattern.size, rows * pattern.size)
}

export function createMask(pattern: Pattern) {
  const canvas = document.createElement('canvas')
  paintMask(canvas, pattern)
  return canvas
}

/** 값이 같으면 마스크 이미지도 같다. 위치는 영향을 주지 않는다. */
export function maskKey({ w, h, colors, size, seed }: Pattern) {
  return JSON.stringify([w, h, colors, size, seed])
}

export function toBlob(canvas: HTMLCanvasElement, type = 'image/png', quality?: number) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('이미지를 만들지 못했습니다.'))),
      type,
      quality
    )
  )
}
