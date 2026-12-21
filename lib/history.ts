import type { Scene } from './types'

/** 되돌릴 수 있는 최대 단계 수 */
export const MAX_STEPS = 100

export interface History {
  /** 이전 상태. 마지막이 가장 최근이다. */
  past: Scene[]
  present: Scene
  /** 되돌린 상태. 처음이 바로 다음이다. */
  future: Scene[]
  /** 드래그처럼 한 단계로 묶는 조작이 시작될 때의 상태 */
  base?: Scene
}

export const EMPTY_SCENE: Scene = { regions: [], crop: null }

export const EMPTY_HISTORY: History = { past: [], present: EMPTY_SCENE, future: [] }

const isSame = (a: Scene, b: Scene) => a === b || JSON.stringify(a) === JSON.stringify(b)

function commit({ past, future }: History, before: Scene, present: Scene): History {
  if (isSame(before, present)) return { past, present: before, future }
  return { past: [...past, before].slice(-MAX_STEPS), present, future: [] }
}

/** 여기부터 endStep까지의 수정을 한 단계로 묶는다. */
export function beginStep(history: History): History {
  return history.base ? history : { ...history, base: history.present }
}

export function endStep(history: History): History {
  return history.base ? commit(history, history.base, history.present) : history
}

export function edit(history: History, update: (scene: Scene) => Scene): History {
  const present = update(history.present)
  return history.base ? { ...history, present } : commit(history, history.present, present)
}

export function undo(history: History): History {
  const { past, present, future, base } = history
  if (base || !past.length) return history
  return { past: past.slice(0, -1), present: past[past.length - 1], future: [present, ...future] }
}

export function redo(history: History): History {
  const { past, present, future, base } = history
  if (base || !future.length) return history
  return { past: [...past, present], present: future[0], future: future.slice(1) }
}

/** 다시 섞기는 단계로 남기지 않는다. 되돌려도 무늬가 유지되게 모든 단계의 seed를 바꾼다. */
export function reseed(history: History, id: string, seed: number): History {
  const { past, present, future, base } = history
  const apply = (scene: Scene): Scene => ({
    ...scene,
    regions: scene.regions.map((region) => (region.id === id ? { ...region, seed } : region)),
  })
  return {
    past: past.map(apply),
    present: apply(present),
    future: future.map(apply),
    ...(base && { base: apply(base) }),
  }
}
