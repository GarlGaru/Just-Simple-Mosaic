import { sniff } from './format'

// 잘린 파일은 범위를 벗어난 바이트가 undefined가 되어 각 함수의 조건에서 멈추고 정지 이미지로 본다.

const textAt = (bytes: Uint8Array, start: number) =>
  String.fromCharCode(...bytes.subarray(start, start + 4))

function uint32(bytes: Uint8Array, start: number) {
  if (start + 4 > bytes.length) return 0
  return new DataView(bytes.buffer, bytes.byteOffset + start, 4).getUint32(0)
}

/** 블록을 차례로 건너뛰며 이미지 블록이 2개 이상인지 확인한다. */
function isAnimatedGif(bytes: Uint8Array) {
  const tableSize = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0)
  let at = 13 + tableSize(bytes[10])
  let frames = 0
  while (at < bytes.length) {
    const block = bytes[at]
    if (block === 0x2c) {
      if (at + 10 > bytes.length) return false
      if (++frames > 1) return true
      // 이미지 정보 10바이트, 색상표, LZW 최소 크기 1바이트
      at += 10 + tableSize(bytes[at + 9]) + 1
    } else if (block === 0x21) {
      at += 2
    } else {
      return false
    }
    while (bytes[at]) at += bytes[at] + 1
    at++
  }
  return false
}

/** 이미지 데이터(IDAT) 앞의 acTL 청크에 적힌 프레임이 2개 이상인지 확인한다. */
function isAnimatedPng(bytes: Uint8Array) {
  let at = 8
  while (at + 8 <= bytes.length) {
    const type = textAt(bytes, at + 4)
    if (type === 'acTL') return uint32(bytes, at + 8) > 1
    if (type === 'IDAT') return false
    at += uint32(bytes, at) + 12
  }
  return false
}

/** VP8X 청크의 애니메이션 표시를 확인한다. */
function isAnimatedWebp(bytes: Uint8Array) {
  return textAt(bytes, 12) === 'VP8X' && (bytes[20] & 2) !== 0
}

/** ftyp 상자의 주 브랜드나 호환 브랜드에 avis가 있는지 확인한다. */
function isAnimatedAvif(bytes: Uint8Array) {
  const end = Math.min(uint32(bytes, 0), bytes.length)
  for (let at = 8; at + 4 <= end; at += 4) {
    // 12번째부터 4바이트는 브랜드가 아닌 버전이다.
    if (at !== 12 && textAt(bytes, at) === 'avis') return true
  }
  return false
}

/** 파일 내용으로 움직이는 이미지인지 확인한다. 깨진 파일은 정지 이미지로 본다. */
export function isAnimated(bytes: Uint8Array) {
  switch (sniff(bytes)) {
    case 'image/gif':
      return isAnimatedGif(bytes)
    case 'image/png':
      return isAnimatedPng(bytes)
    case 'image/webp':
      return isAnimatedWebp(bytes)
    case 'image/avif':
      return isAnimatedAvif(bytes)
    default:
      return false
  }
}
