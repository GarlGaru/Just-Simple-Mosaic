import type { Rect } from './types'

export interface Point {
  x: number
  y: number
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

/** 두 경계를 정렬하고 이미지 안으로 제한한다. 길이는 최소 1px이다. */
function span(a: number, b: number, limit: number): [start: number, length: number] {
  const start = clamp(Math.floor(Math.min(a, b)), 0, limit - 1)
  const end = clamp(Math.ceil(Math.max(a, b)), start + 1, limit)
  return [start, end - start]
}

/** 드래그한 부분이 빠짐없이 덮이도록 바깥쪽 픽셀로 맞춘다. */
export function rectFromPoints(a: Point, b: Point, width: number, height: number): Rect {
  const [x, w] = span(a.x, b.x, width)
  const [y, h] = span(a.y, b.y, height)
  return { x, y, w, h }
}

export function moveRect(rect: Rect, dx: number, dy: number, width: number, height: number): Rect {
  return {
    x: clamp(rect.x + Math.round(dx), 0, width - rect.w),
    y: clamp(rect.y + Math.round(dy), 0, height - rect.h),
    w: rect.w,
    h: rect.h,
  }
}

/** handle은 'n', 'se'처럼 움직일 변의 방향을 담는다. */
export function resizeRect(
  rect: Rect,
  handle: string,
  dx: number,
  dy: number,
  width: number,
  height: number
): Rect {
  const edge = (value: number, side: string, delta: number) =>
    handle.includes(side) ? value + Math.round(delta) : value
  const [x, w] = span(edge(rect.x, 'w', dx), edge(rect.x + rect.w, 'e', dx), width)
  const [y, h] = span(edge(rect.y, 'n', dy), edge(rect.y + rect.h, 's', dy), height)
  return { x, y, w, h }
}

/** 겹치는 부분. 겹치지 않으면 null이다. */
export function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const w = Math.min(a.x + a.w, b.x + b.w) - x
  const h = Math.min(a.y + a.h, b.y + b.h) - y
  return w > 0 && h > 0 ? { x, y, w, h } : null
}

export function clampPoint({ x, y }: Point, rect: Rect): Point {
  return { x: clamp(x, rect.x, rect.x + rect.w), y: clamp(y, rect.y, rect.y + rect.h) }
}

/** 변이 반대쪽 변을 넘지 않게 옮긴다. 길이는 최소 min px이다. */
function edges(
  start: number,
  end: number,
  limit: number,
  move: string,
  delta: number,
  min: number
): [start: number, length: number] {
  const gap = Math.min(min, limit)
  const step = Math.round(delta)
  if (move === 'start') start = clamp(start + step, 0, end - gap)
  if (move === 'end') end = clamp(end + step, start + gap, limit)
  return [start, end - start]
}

/** resizeRect와 같지만 변이 뒤집히지 않는다. */
export function resizeBounds(
  rect: Rect,
  handle: string,
  dx: number,
  dy: number,
  width: number,
  height: number,
  min: number
): Rect {
  const side = (start: string, end: string) =>
    handle.includes(start) ? 'start' : handle.includes(end) ? 'end' : ''
  const [x, w] = edges(rect.x, rect.x + rect.w, width, side('w', 'e'), dx, min)
  const [y, h] = edges(rect.y, rect.y + rect.h, height, side('n', 's'), dy, min)
  return { x, y, w, h }
}
