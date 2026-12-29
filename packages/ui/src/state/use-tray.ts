import { AbortError } from "@plainworks/std/resilience"
import {
  createSourceReconciler,
  type StateReconciler,
  type StateSource,
} from "@plainworks/std/seam"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"

/** Options for {@link useTray}. */
export interface UseTrayOptions<T> {
  /** The stable key of an item; an item whose key is already in the tray is not added again. */
  readonly getKey: (item: T) => string
  /** The most items the tray holds. A positive integer; defaults to 8. */
  readonly limit?: number
  /**
   * Where the tray is kept, such as a source from a session-storage scope so it survives a reload
   * in the same tab. Validate stored items with the scope's schema; they are untrusted. Omit it to
   * keep the tray in memory. Pass the same source on every render; a new one starts an empty tray
   * and reads it from the new source.
   */
  readonly source?: StateSource<readonly T[]> | undefined
}

/** A small, ordered set of picked items, such as the models staged for a comparison. */
export interface Tray<T> {
  /** The items in pick order; an item's place is its slot. */
  readonly items: readonly T[]
  /** False until the stored tray has been read. */
  readonly ready: boolean
  /**
   * True once the tray holds a choice: a stored tray, or any add, remove, replace or clear. An
   * emptied tray stays touched, so a host never refills a tray the user cleared.
   */
  readonly touched: boolean
  readonly full: boolean
  /** The last failed read or write, cleared by the next successful one. */
  readonly error: unknown
  readonly has: (key: string) => boolean
  /** Adds an item at the end. Returns false when it is already there or the tray is full. */
  readonly add: (item: T) => boolean
  readonly remove: (key: string) => void
  /** Sets the items, dropping duplicates and anything past the limit. */
  readonly replace: (items: readonly T[]) => void
  readonly clear: () => void
}

interface TrayState<T> {
  readonly source: StateSource<readonly T[]> | undefined
  readonly items: readonly T[]
  readonly touched: boolean
  readonly ready: boolean
  readonly error: unknown
}

type Update<T> = (from: StateSource<readonly T[]> | undefined, patch: Partial<TrayState<T>>) => void

// The reconciler orders reads and writes; this also reports when a read has answered, for `ready`.
function reconcile<T>(
  source: StateSource<readonly T[]>,
  update: Update<T>,
): StateReconciler<readonly T[]> {
  return createSourceReconciler<readonly T[]>({
    source: {
      capabilities: source.capabilities,
      get: (signal) =>
        source.get(signal).then(
          (value) => {
            if (!signal?.aborted) update(source, { ready: true, error: undefined })
            return value
          },
          (cause: unknown) => {
            if (!signal?.aborted) update(source, { ready: true })
            throw cause
          },
        ),
      set: (value, signal) => source.set(value, signal),
      remove: (signal) => source.remove(signal),
      subscribe: (listener) => source.subscribe(listener),
    },
    adopt: (items) => update(source, { items, touched: true }),
    reset: () => update(source, { items: [], touched: false }),
    report: (error) => update(source, { error }),
  })
}

function fresh<T>(source: StateSource<readonly T[]> | undefined): TrayState<T> {
  return { source, items: [], touched: false, ready: source === undefined, error: undefined }
}

/**
 * Keeps a small ordered set of picked items, optionally in a {@link StateSource} so it survives a
 * reload and follows changes made elsewhere. Order is pick order, so removing an item moves the
 * later ones up a slot. A pick made before the stored tray is read wins over the stored one. A new
 * source starts an empty, unread tray. Reads and writes are ordered by `std`'s source reconciler,
 * so a late older read never replaces a newer one; leaving the source cancels its pending work.
 */
export function useTray<T>({ getKey, limit = 8, source }: UseTrayOptions<T>): Tray<T> {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`Invalid tray limit ${limit}`)
  const [stored, setStored] = useState<TrayState<T>>(() => fresh(source))
  // A new source resets the tray during render, so no frame shows the old source's items.
  let state = stored
  if (stored.source !== source) {
    state = fresh(source)
    setStored(state)
  }
  const update = useCallback(
    (from: StateSource<readonly T[]> | undefined, patch: Partial<TrayState<T>>) =>
      setStored((s) => (s.source === from ? { ...s, ...patch } : s)),
    [],
  )
  const latest = useRef(state)
  latest.current = state
  const keyOf = useRef(getKey)
  keyOf.current = getKey
  // One reconciler per source, built on first use so a pick before mount already goes through it.
  const owned = useRef<{
    readonly source: StateSource<readonly T[]>
    readonly reconciler: StateReconciler<readonly T[]>
  }>(undefined)
  const reconcilerFor = useCallback(
    (from: StateSource<readonly T[]>) => {
      if (owned.current?.source !== from)
        owned.current = { source: from, reconciler: reconcile(from, update) }
      return owned.current.reconciler
    },
    [update],
  )

  useEffect(() => {
    if (source === undefined) return
    return reconcilerFor(source).start()
  }, [source, reconcilerFor])

  const commit = useCallback(
    (next: readonly T[]) => {
      latest.current = { ...latest.current, items: next, touched: true }
      update(source, { items: next, touched: true })
      if (source === undefined) return
      reconcilerFor(source)
        .set(next)
        .then(
          () => update(source, { error: undefined }),
          (cause: unknown) => {
            // A newer write or teardown replaced this one, which is not a failure.
            if (!(cause instanceof AbortError)) update(source, { error: cause })
          },
        )
    },
    [source, update, reconcilerFor],
  )

  const dedupe = useCallback(
    (items: readonly T[]): T[] => {
      const seen = new Set<string>()
      const kept: T[] = []
      for (const item of items) {
        const itemKey = keyOf.current(item)
        if (seen.has(itemKey) || kept.length === limit) continue
        seen.add(itemKey)
        kept.push(item)
      }
      return kept
    },
    [limit],
  )

  const has = useCallback(
    (key: string) => latest.current.items.some((item) => keyOf.current(item) === key),
    [],
  )
  const add = useCallback(
    (item: T) => {
      const items = latest.current.items
      if (items.length >= limit || has(keyOf.current(item))) return false
      commit([...items, item])
      return true
    },
    [commit, has, limit],
  )
  const remove = useCallback(
    (key: string) => commit(latest.current.items.filter((item) => keyOf.current(item) !== key)),
    [commit],
  )
  const replace = useCallback((items: readonly T[]) => commit(dedupe(items)), [commit, dedupe])
  const clear = useCallback(() => commit([]), [commit])

  return useMemo(
    () => ({
      items: state.items,
      ready: state.ready,
      touched: state.touched,
      full: state.items.length >= limit,
      error: state.error,
      has,
      add,
      remove,
      replace,
      clear,
    }),
    [state, limit, has, add, remove, replace, clear],
  )
}
