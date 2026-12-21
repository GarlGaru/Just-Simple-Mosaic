import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import Help from '@/components/Help'
import MaskCanvas from '@/components/MaskCanvas'
import { pastedName } from '@/lib/format'
import {
  clampPoint,
  intersect,
  moveRect,
  rectFromPoints,
  resizeBounds,
  resizeRect,
  type Point,
} from '@/lib/geometry'
import {
  beginStep,
  edit,
  EMPTY_HISTORY,
  endStep,
  redo,
  reseed,
  undo,
  type History,
} from '@/lib/history'
import { createJob, readJob } from '@/lib/jobs'
import { createMask, MAX_COLORS, newSeed, toBlob } from '@/lib/mask'
import { detectColors } from '@/lib/palette'
import { createSaver, type Saver, type SaveStatus } from '@/lib/saver'
import { decode, readSource } from '@/lib/source'
import type { Rect, Region } from '@/lib/types'

interface Doc {
  id: string
  name: string
  /** 입력 파일의 형식. 저장할 때의 형식을 정한다. */
  type: string
  url: string
  image: HTMLImageElement
  width: number
  height: number
  saver: Saver
}

/** 열거나 복원한 작업. rev와 history는 브라우저에 저장되어 있는 내용이다. */
interface Opened extends Omit<Doc, 'saver'> {
  rev: number
  history: History
}

interface DragBase {
  handle: string
  start: Point
  client: Point
  active: boolean
}

interface RegionDrag extends DragBase {
  mode: 'new' | 'move' | 'resize'
  region: Region
  /** 마지막으로 계산한 범위 */
  rect?: Rect
}

interface CropDrag extends DragBase {
  mode: 'crop'
  /** 끌기 시작할 때 남길 범위 */
  crop: Rect
}

type Drag = RegionDrag | CropDrag

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const DRAG_THRESHOLD = 4
/** 남길 범위의 최소 길이(px) */
const MIN_CROP = 10
const MIN_SIZE = 2
const MAX_SIZE = 50
const MIN_ZOOM = 0.25
const MAX_ZOOM = 10
/** 휠 한 칸(deltaY 100)에 1.15배 */
const ZOOM_SPEED = Math.log(1.15) / 100
/** 확대·축소 버튼 한 번의 배율 */
const ZOOM_STEP = 1.25
/** 조각 크기 슬라이더의 값을 바꾸는 키 */
const SLIDER_KEYS = /^(Arrow|Page|Home$|End$)/
const EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const SAVE_TEXT: Record<SaveStatus, string> = {
  saving: '임시 저장 중',
  saved: '임시 저장됨',
  error: '임시 저장 실패',
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const hasEyeDropper = 'EyeDropper' in window

const ICONS = {
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'm15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  zoomIn: 'M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0ZM20 20l-4.8-4.8M11 8.5v5M8.5 11h5',
  zoomOut: 'M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0ZM20 20l-4.8-4.8M8.5 11h5',
  zoomReset: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
}

interface IconButtonProps {
  icon: keyof typeof ICONS
  label: string
  disabled: boolean
  onClick?: () => void
}

function IconButton({ icon, label, disabled, onClick }: IconButtonProps) {
  return (
    <button
      type="button"
      className="icon"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={ICONS[icon]} />
      </svg>
    </button>
  )
}

/** 브라우저에 저장된 작업을 불러온다. 없으면 null이다. */
async function loadJob(signal: AbortSignal): Promise<Opened | null> {
  const stored = await readJob()
  signal.throwIfAborted()
  if (!stored) return null

  const { id, name, type, width, height, rev, regions, crop, past, future } = stored.job
  const present = { regions, crop }
  const url = URL.createObjectURL(stored.image)
  try {
    const image = await decode(url)
    signal.throwIfAborted()
    return { id, name, type, url, image, width, height, rev, history: { past, present, future } }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

export default function Editor() {
  const [doc, setDoc] = useState<Doc | null>(null)
  const [history, setHistory] = useState(EMPTY_HISTORY)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<{ id: string; status: SaveStatus } | null>(null)
  const [message, setMessage] = useState('')
  /** 처음에는 이전 작업을 확인하는 중이다. */
  const [busy, setBusy] = useState(true)
  const [picking, setPicking] = useState(false)
  const [manual, setManual] = useState('#2f6f73')
  /** 화면 너비에 맞춘 크기를 1로 둔 배율 */
  const [zoom, setZoom] = useState(1)
  const [viewWidth, setViewWidth] = useState(0)
  const [panning, setPanning] = useState(false)

  const fileInput = useRef<HTMLInputElement>(null)
  const viewport = useRef<HTMLElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const zoomTarget = useRef(1)
  /** 확대·축소 뒤 같은 자리에 다시 둘 이미지 위치(0~1)와 화면 좌표 */
  const anchor = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(null)
  const drag = useRef<Drag | null>(null)
  /** 휠 버튼으로 끌기 시작한 커서 좌표와 스크롤 위치 */
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const lastStyle = useRef({ colors: [] as string[], size: 10 })
  const frame = useRef(0)

  const regions = history.present.regions
  /** 저장할 때 남길 범위 */
  const bounds = doc && (history.present.crop ?? { x: 0, y: 0, w: doc.width, h: doc.height })
  const cropped = !!bounds && !!doc && (bounds.w < doc.width || bounds.h < doc.height)
  /** 범위에서 남길 범위 안에 보이는 부분 */
  const visible = (region: Rect) => (bounds ? intersect(region, bounds) : null)
  // 남길 범위 밖으로 완전히 나간 범위는 선택할 수 없다.
  const selected = regions.find((region) => region.id === selectedId && visible(region))
  const status = doc && saveState?.id === doc.id ? saveState.status : 'saved'
  const saveText = doc && saveState?.id === doc.id ? SAVE_TEXT[status] : ''
  const unsaved = status !== 'saved'
  const canStep = !busy && !picking && !history.base

  useEffect(() => {
    doc?.saver.update(history)
  }, [doc, history])

  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  useEffect(() => {
    const element = viewport.current!
    const observer = new ResizeObserver(() => {
      const { paddingLeft, paddingRight } = getComputedStyle(element)
      setViewWidth(element.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  /** 화면 좌표 (clientX, clientY)에 있는 이미지 위치를 고정하고 배율을 바꾼다. */
  function zoomTo(value: number, clientX: number, clientY: number) {
    const box = stage.current?.getBoundingClientRect()
    const next = Math.min(Math.max(value, MIN_ZOOM), MAX_ZOOM)
    if (!box || next === zoomTarget.current) return
    zoomTarget.current = next
    anchor.current = {
      x: (clientX - box.left) / box.width,
      y: (clientY - box.top) / box.height,
      clientX,
      clientY,
    }
    setZoom(next)
  }

  /** 보이는 영역의 중앙을 기준으로 배율을 바꾼다. */
  function zoomAtCenter(value: number) {
    const element = viewport.current
    if (!element) return
    const { left, top } = element.getBoundingClientRect()
    zoomTo(value, left + element.clientWidth / 2, top + element.clientHeight / 2)
  }

  const onWheel = useEffectEvent((event: WheelEvent) => {
    if (!event.ctrlKey) return
    // 브라우저 페이지 확대는 어디서든 막고, 편집 화면(main) 위에서만 이미지를 확대한다.
    event.preventDefault()
    if (!viewport.current?.contains(event.target as Node)) return
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1)
    zoomTo(zoomTarget.current * Math.exp(-delta * ZOOM_SPEED), event.clientX, event.clientY)
  })

  useEffect(() => {
    const listener = (event: WheelEvent) => onWheel(event)
    window.addEventListener('wheel', listener, { passive: false })
    return () => window.removeEventListener('wheel', listener)
  }, [])

  // 기준점에 있던 이미지 위치가 그대로 기준점에 오도록 스크롤을 옮긴다.
  useLayoutEffect(() => {
    const point = anchor.current
    const element = viewport.current
    if (!point || !element || !stage.current) return
    anchor.current = null
    const box = stage.current.getBoundingClientRect()
    element.scrollLeft += box.left + point.x * box.width - point.clientX
    element.scrollTop += box.top + point.y * box.height - point.clientY
  }, [zoom])

  function step(move: typeof undo) {
    if (!canStep || drag.current) return
    const next = move(history)
    setHistory(next)
    if (!next.present.regions.some(({ id }) => id === selectedId)) setSelectedId(null)
  }

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === 'Delete' && selected) removeSelected()
    if (!event.ctrlKey || event.altKey) return
    // 한글 입력 상태에서도 같은 자리의 키로 동작하게 code로 비교한다.
    if (!event.shiftKey && (event.code === 'KeyS' || event.code === 'KeyR')) {
      // 브라우저의 페이지 저장과 새로고침 대신 동작한다.
      event.preventDefault()
      if (event.code === 'KeyR' && doc) zoomAtCenter(1)
      if (event.code === 'KeyS' && !busy && (regions.length || cropped)) void exportImage()
      return
    }
    if (event.code === 'KeyC' && !event.shiftKey) {
      // 입력칸이나 선택한 글자는 브라우저 복사를 그대로 둔다.
      const target = event.target as HTMLElement
      const editing = target.closest?.('input, textarea, [contenteditable]')
      if (editing || window.getSelection()?.toString() || !doc || busy) return
      event.preventDefault()
      void copyImage()
      return
    }
    const isUndo = event.code === 'KeyZ' && !event.shiftKey
    const isRedo = event.code === (event.shiftKey ? 'KeyZ' : 'KeyY')
    if (!isUndo && !isRedo) return
    event.preventDefault()
    step(isUndo ? undo : redo)
  })

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  function cancelDrag() {
    cancelAnimationFrame(frame.current)
    frame.current = 0
    drag.current = null
  }

  function showDoc({ rev, history: opened, ...rest }: Opened) {
    const { id, width, height } = rest
    const saver = createSaver(id, rev, opened, (next) => setSaveState({ id, status: next }))
    if (doc) {
      doc.saver.stop()
      URL.revokeObjectURL(doc.url)
    }
    const size = Math.round(Math.max(width, height) / 100)
    lastStyle.current = { ...lastStyle.current, size: Math.min(Math.max(size, 4), 40) }
    cancelDrag()
    zoomTarget.current = 1
    anchor.current = null
    setZoom(1)
    setDoc({ ...rest, saver })
    setHistory(opened)
    setSelectedId(null)
  }

  const onRestored = useEffectEvent((opened: Opened | null) => {
    if (opened) showDoc(opened)
    setBusy(false)
  })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    loadJob(signal).then(onRestored, (error) => {
      if (signal.aborted) return
      setMessage(error instanceof Error ? error.message : '이전 작업을 불러오지 못했습니다.')
      setBusy(false)
    })
    return () => controller.abort()
  }, [])

  async function openFile(file: File | undefined, name = file?.name ?? '') {
    if (!file || busy) return
    if (doc && !window.confirm('기존 작업이 사라집니다. 진행하시겠습니까?')) return
    setBusy(true)
    setMessage('')
    let openedUrl = ''
    try {
      const { type, animated, file: source, url, image } = await readSource(file)
      openedUrl = url
      const { naturalWidth: width, naturalHeight: height } = image
      const id = await createJob({ name, type, width, height }, source)
      showDoc({ id, name, type, url, image, width, height, rev: 0, history: EMPTY_HISTORY })
      if (animated) setMessage('첫 프레임 로드')
    } catch (error) {
      if (openedUrl) URL.revokeObjectURL(openedUrl)
      setMessage(error instanceof Error ? error.message : '이미지를 열지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  const onPaste = useEffectEvent((event: ClipboardEvent) => {
    const files = Array.from(event.clipboardData?.files ?? [])
    const file = files.find(({ type }) => type.startsWith('image/'))
    if (!file) return
    event.preventDefault()
    void openFile(file, pastedName(file.name, new Date()))
  })

  useEffect(() => {
    const listener = (event: ClipboardEvent) => onPaste(event)
    window.addEventListener('paste', listener)
    return () => window.removeEventListener('paste', listener)
  }, [])

  function onDrop(event: DragEvent) {
    event.preventDefault()
    void openFile(event.dataTransfer.files[0])
  }

  function updateRegions(update: (regions: Region[]) => Region[]) {
    setHistory((prev) => edit(prev, (scene) => ({ ...scene, regions: update(scene.regions) })))
  }

  function restyle(patch: Partial<Pick<Region, 'colors' | 'size'>>) {
    if (!selected) return
    const { id, size } = { ...selected, ...patch }
    const changes = patch.colors ? { ...patch, auto: false } : patch
    lastStyle.current = { colors: patch.colors ?? lastStyle.current.colors, size }
    updateRegions((prev) =>
      prev.map((region) => (region.id === id ? { ...region, ...changes } : region))
    )
  }

  function endSlide() {
    // 이미지에서 끄는 중이면 그 단계를 도중에 끝내지 않는다.
    if (!drag.current) setHistory(endStep)
  }

  /** 슬라이더를 놓을 때까지를 한 단계로 묶는다. 슬라이더 밖에서 놓아도 끝나게 window에서 듣는다. */
  function startSlide() {
    const controller = new AbortController()
    const finish = () => {
      controller.abort()
      endSlide()
    }
    window.addEventListener('pointerup', finish, { signal: controller.signal })
    window.addEventListener('pointercancel', finish, { signal: controller.signal })
    setHistory(beginStep)
  }

  function addColor(value: string) {
    const hex = value.toLowerCase()
    if (!selected || selected.colors.includes(hex)) return
    restyle({ colors: [...selected.colors, hex].slice(-MAX_COLORS) })
  }

  function shuffle() {
    if (!selected) return
    const { id } = selected
    const seed = newSeed()
    setHistory((prev) => reseed(prev, id, seed))
  }

  async function pickColor() {
    if (!window.EyeDropper) return
    setMessage('')
    // 가려진 글자와 배경의 색을 뽑을 수 있게 마스크를 숨기고, 화면에 반영된 뒤 연다.
    setPicking(true)
    try {
      await nextFrame()
      await nextFrame()
      const { sRGBHex } = await new window.EyeDropper().open()
      addColor(sRGBHex)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError'))
        setMessage('스포이드를 열지 못했습니다.')
    } finally {
      setPicking(false)
    }
  }

  function removeSelected() {
    cancelDrag()
    // 끌던 중에 지우면 끌기와 삭제를 한 단계로 끝낸다.
    setHistory((prev) =>
      endStep(
        edit(prev, (scene) => ({
          ...scene,
          regions: scene.regions.filter((region) => region.id !== selectedId),
        }))
      )
    )
    setSelectedId(null)
  }

  /** 저장과 복사에 쓰는 결과물. 남길 범위만 그려 원본과 범위를 함께 자른다. */
  function renderResult(image: Doc, { x, y, w, h }: Rect) {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image.image, -x, -y, image.width, image.height)
    for (const region of regions)
      if (visible(region)) ctx.drawImage(createMask(region), region.x - x, region.y - y)
    return canvas
  }

  async function copyImage() {
    if (!doc || !bounds) return
    setBusy(true)
    setMessage('')
    try {
      // 사용자 입력 직후에 쓰기를 시작해야 하므로 Blob은 Promise로 넘긴다.
      const blob = toBlob(renderResult(doc, bounds))
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      setMessage('클립보드에 복사했습니다.')
    } catch {
      setMessage('클립보드에 복사하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  async function exportImage() {
    if (!doc || !bounds) return
    setBusy(true)
    setMessage('')
    try {
      const canvas = renderResult(doc, bounds)
      const blob = await toBlob(canvas, doc.type in EXTENSION ? doc.type : 'image/png', 0.9)

      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = `${doc.name.replace(/\.[^.]*$/, '')}-masked.${EXTENSION[blob.type] ?? 'png'}`
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10000)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '이미지를 저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  function toImagePoint(event: PointerEvent, { width, height }: Doc): Point {
    // 이미지 밖 좌표도 그대로 둔다. 손잡이가 이미지 밖에 있어 잘라 두면 끝까지 끌 수 없다.
    // 범위는 각 계산 함수가 이미지 안으로 제한한다.
    const box = stage.current!.getBoundingClientRect()
    return {
      x: ((event.clientX - box.left) / box.width) * width,
      y: ((event.clientY - box.top) / box.height) * height,
    }
  }

  function startPan(event: PointerEvent<HTMLElement>) {
    // 이미지 밖의 편집 화면을 눌러도 선택을 푼다. 이미지 안은 onPointerDown이 처리한다.
    const outside = !stage.current?.contains(event.target as Node)
    if (event.button === 0 && outside && !drag.current) setSelectedId(null)
    if (event.button !== 1 || pan.current) return
    event.preventDefault()
    const element = event.currentTarget
    element.setPointerCapture(event.pointerId)
    pan.current = {
      x: event.clientX,
      y: event.clientY,
      left: element.scrollLeft,
      top: element.scrollTop,
    }
    setPanning(true)
  }

  function movePan(event: PointerEvent<HTMLElement>) {
    const start = pan.current
    if (!start) return
    event.currentTarget.scrollLeft = start.left - (event.clientX - start.x)
    event.currentTarget.scrollTop = start.top - (event.clientY - start.y)
  }

  function endPan() {
    pan.current = null
    setPanning(false)
  }

  // 휠 버튼의 자동 스크롤과 붙여넣기 같은 기본 동작을 막는다.
  function preventMiddle(event: MouseEvent) {
    if (event.button === 1) event.preventDefault()
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!doc || !bounds || event.button !== 0 || drag.current) return
    const target = event.target as HTMLElement
    const point = toImagePoint(event, doc)
    const client = { x: event.clientX, y: event.clientY }
    event.currentTarget.setPointerCapture(event.pointerId)
    const edge = target.dataset.crop
    if (edge) {
      drag.current = {
        mode: 'crop',
        handle: edge,
        crop: bounds,
        start: point,
        client,
        active: false,
      }
      return
    }
    const id = target.closest<HTMLElement>('[data-region]')?.dataset.region
    const region = regions.find((item) => item.id === id)
    const handle = target.dataset.handle ?? ''
    setSelectedId(region?.id ?? null)
    const dragged = region ?? {
      id: crypto.randomUUID(),
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      ...lastStyle.current,
      seed: newSeed(),
      auto: !lastStyle.current.colors.length,
    }
    drag.current = {
      mode: !region ? 'new' : handle ? 'resize' : 'move',
      handle,
      region: dragged,
      // 새 범위는 남길 범위 안에만 그린다.
      start: region ? point : clampPoint(point, bounds),
      client,
      active: false,
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    if (!doc || !bounds || !current) return
    if (!current.active) {
      const { x, y } = current.client
      if (Math.hypot(event.clientX - x, event.clientY - y) < DRAG_THRESHOLD) return
      current.active = true
      setHistory(beginStep)
    }
    const { width, height } = doc
    const point = toImagePoint(event, doc)
    const dx = point.x - current.start.x
    const dy = point.y - current.start.y
    if (current.mode === 'crop') {
      const crop = resizeBounds(current.crop, current.handle, dx, dy, width, height, MIN_CROP)
      setHistory((prev) => edit(prev, (scene) => ({ ...scene, crop })))
      return
    }
    const { mode, handle, region, start } = current
    const rect: Rect =
      mode === 'new'
        ? rectFromPoints(start, clampPoint(point, bounds), width, height)
        : mode === 'move'
          ? moveRect(region, dx, dy, width, height)
          : resizeRect(region, handle, dx, dy, width, height)
    // 남길 범위 밖에만 그린 새 범위는 만들지 않는다.
    if (mode === 'new' && !visible(rect)) return

    current.rect = rect
    setSelectedId(region.id)
    if (!region.auto) {
      applyRect(region, rect)
      return
    }
    // 색 인식은 무거우므로 한 프레임에 한 번, 마지막 범위로만 한다.
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      if (drag.current === current) applyAuto(current, doc.image)
    })
  }

  function applyRect(region: Region, rect: Rect, colors?: string[]) {
    const patch = colors ? { ...rect, colors } : rect
    updateRegions((prev) =>
      prev.some((item) => item.id === region.id)
        ? prev.map((item) => (item.id === region.id ? { ...item, ...patch } : item))
        : [...prev, { ...region, ...patch }]
    )
  }

  /** 남길 범위 안에 보이는 부분에서만 색을 뽑는다. */
  function applyAuto({ region, rect }: RegionDrag, image: HTMLImageElement) {
    if (!rect) return
    const part = visible(rect)
    if (!part) applyRect(region, rect)
    else applyRect(region, rect, detectColors(image, part).slice(0, MAX_COLORS))
  }

  function endDrag() {
    const current = drag.current
    cancelDrag()
    if (!current?.active) return
    if (doc && current.mode !== 'crop' && current.region.auto) applyAuto(current, doc.image)
    setHistory(endStep)
  }

  /** 범위 안에서 part 밖을 가린다. 조각 무늬는 범위 기준이라 밀리지 않는다. */
  function clip(region: Rect, part: Rect): CSSProperties {
    const top = part.y - region.y
    const left = part.x - region.x
    const bottom = region.y + region.h - part.y - part.h
    const right = region.x + region.w - part.x - part.w
    if (!top && !left && !bottom && !right) return {}
    const percent = (value: number, length: number) => `${(value / length) * 100}%`
    const inset = [
      percent(top, region.h),
      percent(right, region.w),
      percent(bottom, region.h),
      percent(left, region.w),
    ]
    return { clipPath: `inset(${inset.join(' ')})` }
  }

  /** 남길 범위 밖을 어둡게 덮는 모양 */
  function shade({ x, y, w, h }: Rect): CSSProperties {
    if (!doc) return {}
    const px = (value: number) => `${(value / doc.width) * 100}%`
    const py = (value: number) => `${(value / doc.height) * 100}%`
    const [left, top, right, bottom] = [px(x), py(y), px(x + w), py(y + h)]
    const hole = [
      [left, top],
      [right, top],
      [right, bottom],
      [left, bottom],
      [left, top],
    ]
    const points = hole.map((point) => point.join(' ')).join(', ')
    return { clipPath: `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${points})` }
  }

  function place({ x, y, w, h }: Rect): CSSProperties {
    if (!doc) return {}
    return {
      left: `${(x / doc.width) * 100}%`,
      top: `${(y / doc.height) * 100}%`,
      width: `${(w / doc.width) * 100}%`,
      height: `${(h / doc.height) * 100}%`,
    }
  }

  return (
    <div className="editor" onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
      <header>
        <h1>Just Simple Mosaic</h1>
      </header>

      <main
        ref={viewport}
        className={panning ? 'panning' : undefined}
        onPointerDown={startPan}
        onPointerMove={movePan}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onLostPointerCapture={endPan}
        onMouseDown={preventMiddle}
        onAuxClick={preventMiddle}
      >
        {doc ? (
          <div
            ref={stage}
            className="stage"
            style={{
              width: Math.min(doc.width, viewWidth || doc.width) * zoom,
              aspectRatio: `${doc.width} / ${doc.height}`,
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <img src={doc.url} alt={doc.name} draggable={false} />
            {regions.map((region) => {
              const part = visible(region)
              if (!part) return null
              return (
                <MaskCanvas
                  key={region.id}
                  region={region}
                  style={{ ...place(region), ...clip(region, part) }}
                  hidden={picking && region.id === selectedId}
                />
              )
            })}
            {cropped && bounds && <div className="shade" style={shade(bounds)} />}
            {regions.map((region) => {
              const part = visible(region)
              if (!part) return null
              const isSelected = region.id === selected?.id
              return (
                <div
                  key={region.id}
                  data-region={region.id}
                  className={isSelected ? 'frame selected' : 'frame'}
                  // 선택한 범위는 크기를 조절할 수 있게 잘린 부분까지 보여 준다.
                  style={place(isSelected ? region : part)}
                >
                  {isSelected &&
                    HANDLES.map((handle) => (
                      <span key={handle} data-handle={handle} className={`handle ${handle}`} />
                    ))}
                </div>
              )
            })}
            {!selected && bounds && (
              <div className="crop" style={place(bounds)}>
                {HANDLES.map((handle) => (
                  <span key={handle} data-crop={handle} className={`handle ${handle}`} />
                ))}
              </div>
            )}
          </div>
        ) : (
          <button
            type="button"
            className="empty"
            disabled={busy}
            onClick={() => fileInput.current?.click()}
          >
            {busy ? '불러오는 중' : '이미지 열기'}
          </button>
        )}
      </main>

      <aside>
        <fieldset aria-label="편집 도구">
          <div className="row">
            <IconButton
              icon="undo"
              label="실행 취소"
              disabled={!canStep || !history.past.length}
              onClick={() => step(undo)}
            />
            <IconButton
              icon="redo"
              label="다시 실행"
              disabled={!canStep || !history.future.length}
              onClick={() => step(redo)}
            />
            <IconButton
              icon="zoomIn"
              label="확대"
              disabled={!doc || zoom >= MAX_ZOOM}
              onClick={() => zoomAtCenter(zoomTarget.current * ZOOM_STEP)}
            />
            <IconButton
              icon="zoomOut"
              label="축소"
              disabled={!doc || zoom <= MIN_ZOOM}
              onClick={() => zoomAtCenter(zoomTarget.current / ZOOM_STEP)}
            />
            <IconButton
              icon="zoomReset"
              label="배율 초기화"
              disabled={!doc || zoom === 1}
              onClick={() => zoomAtCenter(1)}
            />
          </div>
        </fieldset>
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp"
          aria-label="이미지 파일"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            void openFile(file)
          }}
        />
        <fieldset aria-label="파일">
          <div className="title">
            파일
            <Help>
              <div className="danger">움직이는 이미지는 지원하지 않습니다</div>
              <div>지원 형식: PNG, JPEG, WebP, GIF, AVIF, BMP</div>
            </Help>
          </div>
          <div className="row">
            <button
              type="button"
              disabled={busy || !doc}
              onClick={() => fileInput.current?.click()}
            >
              다른 이미지
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || (!regions.length && !cropped)}
              onClick={exportImage}
            >
              저장
            </button>
          </div>
        </fieldset>

        <fieldset disabled={!selected || picking}>
          <legend>선택한 범위</legend>
          {hasEyeDropper ? (
            <button type="button" onClick={pickColor}>
              색 뽑기
            </button>
          ) : (
            <div className="row">
              <input
                type="color"
                aria-label="색"
                value={manual}
                onChange={(event) => setManual(event.target.value)}
              />
              <button type="button" onClick={() => addColor(manual)}>
                색 추가
              </button>
            </div>
          )}
          <ul aria-label="뽑은 색">
            {selected?.colors.map((hex) => (
              <li key={hex}>
                <span className="swatch" style={{ background: hex }} />
                {hex.toUpperCase()}
                <button
                  type="button"
                  aria-label={`${hex.toUpperCase()} 삭제`}
                  onClick={() =>
                    restyle({ colors: selected.colors.filter((color) => color !== hex) })
                  }
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <label>
            <span>조각 크기</span>
            <output>{selected ? `${selected.size}px` : ''}</output>
            <input
              type="range"
              min={MIN_SIZE}
              max={MAX_SIZE}
              value={selected?.size ?? MIN_SIZE}
              onChange={(event) => restyle({ size: Number(event.target.value) })}
              onPointerDown={startSlide}
              onKeyDown={(event) => {
                if (SLIDER_KEYS.test(event.key)) setHistory(beginStep)
              }}
              onKeyUp={endSlide}
              onBlur={endSlide}
            />
          </label>
          <div className="row">
            <button type="button" onClick={shuffle}>
              다시 섞기
            </button>
            <button type="button" onClick={removeSelected}>
              삭제
            </button>
          </div>
        </fieldset>

        <p role="status">
          {/* 안내 문구가 떠 있어도 저장 실패는 함께 알린다. */}
          {[message, (!message || status === 'error') && saveText].filter(Boolean).join(' ')}
        </p>
      </aside>
    </div>
  )
}
