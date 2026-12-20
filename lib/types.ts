export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** 좌표는 원본 이미지의 픽셀 정수다. */
export interface Region extends Rect {
  id: string
  colors: string[]
  size: number
  seed: number
}

declare global {
  interface Window {
    EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> }
  }
}
