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

/** 되돌리기 한 단계에 담는 편집 상태 */
export interface Scene {
  regions: Region[]
  /** 저장할 때 남길 범위. null이면 이미지 전체다. */
  crop: Rect | null
}

declare global {
  interface Window {
    EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> }
  }
}
