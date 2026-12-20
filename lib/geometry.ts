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
