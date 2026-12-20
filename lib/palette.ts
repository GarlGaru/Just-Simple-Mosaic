import type { Rect } from './types'

/** RGB 거리가 이 값 이하인 색은 같은 색으로 본다. */
const SAME_COLOR = 24
/** 배경과 이 거리 이상 다른 색만 글자색 후보로 둔다. */
const MIN_DISTANCE = 64
/** 배경에서 본 두 색의 방향 코사인이 이 값 이상이면 같은 글자색 묶음으로 본다. */
const SAME_DIRECTION = 0.95
/** 묶음에서 가장 많은 색 대비 이 비율 미만인 색은 잡티로 보고 글자색 후보에서 뺀다. */
const MIN_SHARE = 0.1

type Color = { rgb: number[]; count: number }

const toHex = (rgb: number[]) => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`

/** 비슷한 색을 4096칸에 모아 센 뒤 많은 순으로 돌려준다. 한 색은 채널 값 `stride`개를 차지한다. */
function countColors(data: ArrayLike<number>, stride: number): Color[] {
  const counts = new Uint32Array(4096)
  const sums = new Float64Array(4096 * 3)
  for (let i = 0; i < data.length; i += stride) {
    const bin = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4)
    counts[bin]++
    sums[bin * 3] += data[i]
    sums[bin * 3 + 1] += data[i + 1]
    sums[bin * 3 + 2] += data[i + 2]
  }
  const colors: Color[] = []
  counts.forEach((count, bin) => {
    if (count) colors.push({ rgb: [0, 1, 2].map((c) => Math.round(sums[bin * 3 + c] / count)), count })
  })
  return colors.sort((a, b) => b.count - a.count)
}

/** 칸 경계에 걸쳐 갈라진 색을 합쳐 센 뒤 가장 많은 색을 고른다. */
function findBackground(colors: Color[]): number[] {
  const merged: Color[] = []
  for (const { rgb, count } of colors) {
    const near = merged.find(
      (m) => Math.hypot(m.rgb[0] - rgb[0], m.rgb[1] - rgb[1], m.rgb[2] - rgb[2]) <= SAME_COLOR,
    )
    if (near) near.count += count
    else merged.push({ rgb, count })
  }
  return merged.reduce((a, b) => (b.count > a.count ? b : a)).rgb
}

/**
 * 가로로 이어진 배경 아닌 픽셀을 한 획으로 보고, 획마다 채널별로 배경에서 가장 먼 값을 모은다.
 * ClearType은 채널마다 조금씩 어긋나게 번지므로, 이렇게 모으면 변색된 테두리가 아닌 원래 색이 나온다.
 */
function strokeColors(data: Uint8ClampedArray, width: number, [r, g, b]: number[]): number[] {
  const strokes: number[] = []
  const limit = SAME_COLOR ** 2
  for (let row = 0; row < data.length; row += width * 4) {
    let inside = false
    let peak = [0, 0, 0]
    for (let i = row; i < row + width * 4; i += 4) {
      const dr = data[i] - r
      const dg = data[i + 1] - g
      const db = data[i + 2] - b
      if (dr * dr + dg * dg + db * db > limit) {
        inside = true
        if (Math.abs(dr) > Math.abs(peak[0])) peak[0] = dr
        if (Math.abs(dg) > Math.abs(peak[1])) peak[1] = dg
        if (Math.abs(db) > Math.abs(peak[2])) peak[2] = db
      } else if (inside) {
        strokes.push(r + peak[0], g + peak[1], b + peak[2])
        inside = false
        peak = [0, 0, 0]
      }
    }
    if (inside) strokes.push(r + peak[0], g + peak[1], b + peak[2])
  }
  return strokes
}

/** 획 색을 배경에서 본 방향으로 묶고, 가장 큰 묶음에서 배경과 가장 먼 색을 고른다. */
function findText(colors: Color[], base: number[]): number[] | undefined {
  const groups: (Color & { distance: number; dir: number[] })[][] = []
  for (const color of colors) {
    const diff = color.rgb.map((c, i) => c - base[i])
    const distance = Math.hypot(...diff)
    if (distance < MIN_DISTANCE) continue
    const dir = diff.map((d) => d / distance)
    const group = groups.find(
      ([lead]) => lead.dir.reduce((sum, d, i) => sum + d * dir[i], 0) >= SAME_DIRECTION,
    )
    if (group) group.push({ ...color, distance, dir })
    else groups.push([{ ...color, distance, dir }])
  }
  if (!groups.length) return undefined

  const total = (group: Color[]) => group.reduce((sum, c) => sum + c.count, 0)
  const group = groups.reduce((a, b) => (total(b) > total(a) ? b : a))
  return group
    .filter((c) => c.count >= group[0].count * MIN_SHARE)
    .reduce((a, b) => (b.distance > a.distance ? b : a)).rgb
}

/** RGBA 픽셀에서 [배경색, 글자색]을 뽑는다. 글자색이 없으면 배경색만 돌려준다. */
export function pickColors(data: Uint8ClampedArray, width: number): string[] {
  const base = findBackground(countColors(data, 4))
  const text = findText(countColors(strokeColors(data, width, base), 3), base)
  return text ? [toHex(base), toHex(text)] : [toHex(base)]
}

/** 이미지의 영역에서 배경색과 글자색을 뽑는다. */
export function detectColors(image: HTMLImageElement, { x, y, w, h }: Rect): string[] {
  const width = Math.max(1, Math.round(w))
  const height = Math.max(1, Math.round(h))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(image, x, y, w, h, 0, 0, width, height)
  return pickColors(ctx.getImageData(0, 0, width, height).data, width)
}
