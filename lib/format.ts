export const MAX_BYTES = 100 * 1024 * 1024
/** 열 수 있는 형식과 임시 폴더에 저장할 때의 확장자 */
export const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
}
export const TYPES = Object.keys(EXTENSIONS)

/** 파일 이름이 아닌 실제 내용으로 형식을 판별한다. 지원하지 않으면 null이다. */
export function sniff(bytes: Uint8Array) {
  const text = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end))
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png'
  if (text(0, 3) === '\xff\xd8\xff') return 'image/jpeg'
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp'
  if (text(0, 4) === 'GIF8') return 'image/gif'
  if (['ftypavif', 'ftypavis'].includes(text(4, 12))) return 'image/avif'
  if (text(0, 2) === 'BM') return 'image/bmp'
  return null
}

/** 클립보드 이미지는 이름이 없거나 모두 image.png이므로 붙여넣은 시각으로 이름을 정한다. */
export function pastedName(name: string, now: Date) {
  if (name && name !== 'image.png') return name
  const pad = (value: number) => String(value).padStart(2, '0')
  const date = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('')
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join('')
  return `캡처-${date}-${time}.png`
}
