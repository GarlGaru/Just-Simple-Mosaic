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
  /** 색을 자동으로 뽑는지 여부. 사용자가 색을 바꾸면 꺼진다. */
  auto: boolean
}

declare global {
  interface Window {
    EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> }
  }
}
