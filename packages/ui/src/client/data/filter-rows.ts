import type { ListFilter } from "@plainworks/std/list"
import { filterSetsEqual } from "./filter-model"

/**
 * One editor row's local state. Without a `draft`, a row shows the next filter of the value. A
 * draft holds an edit the value does not carry yet: an incomplete filter, or a change the parent
 * has not committed. `stands` and `removing` hold the value entry a pending change replaces; they
 * match by reference, so an equal neighbour never stands in for it.
 */
export interface FilterSlot {
  readonly id: number
  readonly draft?: ListFilter
  readonly stands?: ListFilter
  /** The value entry the user removed; shown only until the parent drops it. */
  readonly removing?: ListFilter
}

export interface FilterRows {
  readonly slots: readonly FilterSlot[]
  readonly nextId: number
}

export interface FilterRow {
  readonly slot: FilterSlot
  readonly filter: ListFilter
  /** The row's place in the value, or `undefined` for a draft the value does not carry. */
  readonly valueIndex: number | undefined
  /** Where the row's filter goes in the value when it applies. */
  readonly insertAt: number
}

/** A filter with a value to apply, or a presence check that needs none. */
export function isCompleteFilter(filter: ListFilter): boolean {
  if (!("value" in filter)) return true
  return Array.isArray(filter.value) ? filter.value.length > 0 : filter.value !== ""
}

const same = (a: ListFilter, b: ListFilter): boolean => filterSetsEqual([a], [b])

export function initialFilterRows(value: readonly ListFilter[]): FilterRows {
  return { slots: value.map((_, id) => ({ id })), nextId: value.length }
}

/**
 * Pair the local rows with the controlled `value`, in order. A draft the value now carries becomes
 * a plain row, value entries without a row get a new one, and rows without an entry are dropped.
 * Pure and idempotent; returns `state` itself when nothing changes.
 */
export function reconcileFilterRows(
  state: FilterRows,
  value: readonly ListFilter[],
): { readonly rows: readonly FilterRow[]; readonly state: FilterRows } {
  const rows: FilterRow[] = []
  let used = 0
  let changed = false
  const take = (slot: FilterSlot, filter: ListFilter): void => {
    rows.push({ slot, filter, valueIndex: used, insertAt: used })
    used++
  }
  for (const slot of state.slots) {
    const entry = value[used]
    if (slot.draft !== undefined) {
      if (slot.stands !== undefined && entry === slot.stands) take(slot, slot.draft)
      else if (isCompleteFilter(slot.draft) && entry !== undefined && same(entry, slot.draft)) {
        changed = true
        take({ id: slot.id }, entry)
      } else rows.push({ slot, filter: slot.draft, valueIndex: undefined, insertAt: used })
    } else if (entry !== undefined && (slot.removing === undefined || entry === slot.removing)) {
      take(slot, entry)
    } else {
      changed = true
    }
  }
  let nextId = state.nextId
  for (const entry of value.slice(used)) {
    changed = true
    take({ id: nextId++ }, entry)
  }
  return {
    rows,
    state: changed ? { slots: rows.map((row) => row.slot), nextId } : state,
  }
}
