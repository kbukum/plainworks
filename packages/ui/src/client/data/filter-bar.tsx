"use client"

import { Button } from "@plainworks/elements/button"
import { Input } from "@plainworks/elements/input"
import { NativeSelect, NativeSelectOption } from "@plainworks/elements/native-select"
import { NumberField, NumberFieldGroup, NumberFieldInput } from "@plainworks/elements/number-field"
import { Textarea } from "@plainworks/elements/textarea"
import {
  type FilterOperator,
  isListOperator,
  isPresenceOperator,
  type ListFilter,
} from "@plainworks/std/list"
import { cn } from "@plainworks/theme"
import { type ReactElement, useEffect, useRef, useState } from "react"
import {
  buildFilter,
  carryFilterValue,
  encodeListValues,
  type FilterFieldDef,
  filterSetsEqual,
  filterToInputValue,
  operatorsForField,
  parseListValues,
  withFilterField,
  withFilterOperator,
} from "./filter-model"
import {
  type FilterRow,
  type FilterSlot,
  initialFilterRows,
  isCompleteFilter,
  reconcileFilterRows,
} from "./filter-rows"

/** User-facing strings for {@link FilterBar}; every field defaults through {@link defaultFilterBarLabels}. */
export interface FilterBarLabels {
  /** Accessible name for the whole filter group. */
  readonly title: string
  /** Accessible name for one filter row, taking its 1-based position. */
  readonly filterRow: (position: number) => string
  /** Accessible name for a row's field picker. */
  readonly field: string
  /** Accessible name for a row's operator picker. */
  readonly operator: string
  /** Accessible name for a row's value editor. */
  readonly value: string
  /** Label for the add-filter button. */
  readonly addFilter: string
  /** Accessible name for a row's remove button, taking its 1-based position. */
  readonly removeFilter: (position: number) => string
  /** Politely announced summary of how many filters apply, taking the count. */
  readonly applied: (count: number) => string
  /** Label for the button that removes every filter. */
  readonly clearAll: string
  /** Display label per operator, shown in the operator picker. */
  readonly operators: Readonly<Record<FilterOperator, string>>
}

/**
 * A subset override of {@link FilterBarLabels}. The nested `operators` map is itself partial, so a
 * caller can relabel a single operator without restating every one.
 */
export type FilterBarLabelOverrides = Partial<Omit<FilterBarLabels, "operators">> & {
  readonly operators?: Partial<Record<FilterOperator, string>>
}

/** English defaults for every {@link FilterBarLabels} field. */
export const defaultFilterBarLabels: FilterBarLabels = {
  title: "Filters",
  filterRow: (position: number) => `Filter ${position}`,
  field: "Field",
  operator: "Operator",
  value: "Value",
  addFilter: "Add filter",
  removeFilter: (position: number) => `Remove filter ${position}`,
  applied: (count: number) =>
    count === 0 ? "No filters applied" : `${count} ${count === 1 ? "filter" : "filters"} applied`,
  clearAll: "Clear all filters",
  operators: {
    eq: "Equals",
    neq: "Not equals",
    gt: "Greater than",
    gte: "Greater or equal",
    lt: "Less than",
    lte: "Less or equal",
    like: "Contains",
    ilike: "Contains (any case)",
    in: "In",
    nin: "Not in",
    null: "Is empty",
    notNull: "Is not empty",
  },
}

/** Props for {@link FilterBar}. Controlled: `value` is the emitted `std/list` filter set. */
export interface FilterBarProps {
  /** The fields a user can filter on, in picker order. Must be non-empty. */
  readonly fields: readonly FilterFieldDef[]
  /** The current filter set (the `std/list` `ListFilter[]`). */
  readonly value: readonly ListFilter[]
  /** Called with the next filter set on any add, edit, or removal. */
  readonly onChange: (filters: readonly ListFilter[]) => void
  /** Overrides for any subset of the user-facing strings. */
  readonly labels?: FilterBarLabelOverrides
  readonly className?: string
}

/** A requested controlled transition and where focus goes once the parent accepts it. */
interface PendingFocus {
  readonly previous: readonly ListFilter[]
  readonly expected: readonly ListFilter[]
  readonly target: number | "add" | "bar"
}

/**
 * A controlled filter builder that emits the neutral `std/list` `ListFilter[]`. Each row picks a
 * field, an operator (constrained to what the field allows), and — unless the operator is a
 * presence check — a value, coerced to the correct discriminated filter shape. It reuses the
 * elements inputs downward. The value is fully controlled and holds only filters that apply: a new
 * row, or one whose value was cleared, is a local draft until it is complete, so an empty filter
 * never reaches the query. Every applied edit derives from `value` and reports the next set through
 * `onChange`, so the same filter set keys a `std/list` query and this UI. A filter whose field is
 * absent from `fields` (a stale saved view) is preserved and shown as its own picker option rather
 * than silently rewritten to another field.
 *
 * Rows adapt to the bar's own width (a `filter-bar` container), stacking controls full-width when
 * narrow. A polite status announces how many filters apply. Focus never falls to the page: adding
 * a row focuses its field picker, removing one focuses the next row (else the previous, else the
 * add button), and clearing all returns to the add button.
 */
export function FilterBar({
  fields,
  value,
  onChange,
  labels: labelOverrides,
  className,
}: FilterBarProps): ReactElement {
  const labels: FilterBarLabels = {
    ...defaultFilterBarLabels,
    ...labelOverrides,
    operators: { ...defaultFilterBarLabels.operators, ...labelOverrides?.operators },
  }

  // Rows stay bound to their logical filter, so a list editor's text buffer never moves to another
  // row. Drafts live here; the value holds only what applies.
  const [local, setLocal] = useState(() => initialFilterRows(value))
  const { rows, state } = reconcileFilterRows(local, value)
  if (state !== local) setLocal(state)

  // A focus request waits for the exact transition it requested. A parent can commit later, reject
  // it, or replace it with another controlled value; only the accepted transition moves focus.
  const fieldPickers = useRef(new Map<number, HTMLSelectElement>())
  const addButton = useRef<HTMLButtonElement>(null)
  const bar = useRef<HTMLFieldSetElement>(null)
  const [pendingFocus, setPendingFocus] = useState<PendingFocus | null>(null)
  useEffect(() => {
    if (pendingFocus === null) return
    if (!filterSetsEqual(value, pendingFocus.expected)) {
      if (!filterSetsEqual(value, pendingFocus.previous)) setPendingFocus(null)
      return
    }
    const { target: requestedTarget } = pendingFocus
    let target: HTMLElement | null | undefined =
      requestedTarget === "bar" ? bar.current : addButton.current
    if (typeof requestedTarget === "number") target = fieldPickers.current.get(requestedTarget)
    if (target === null || target === undefined) return
    target.focus()
    setPendingFocus(null)
  }, [pendingFocus, value])

  const firstField = fields[0]

  // Preserve an unrecognized field instead of aliasing it to `firstField`: a synthetic def keeps
  // the row's own `field` (as a plain text editor) so an edit never rewrites it to another column.
  const findDef = (field: string): FilterFieldDef =>
    fields.find((candidate) => candidate.field === field) ?? { field, label: field }

  const putSlot = (slot: FilterSlot): void => {
    setLocal({ ...state, slots: state.slots.map((other) => (other.id === slot.id ? slot : other)) })
  }

  // A complete filter applies to the value; an incomplete one leaves it and stays a draft.
  const edit = (row: FilterRow, next: ListFilter): void => {
    const { id } = row.slot
    const { valueIndex } = row
    if (valueIndex === undefined) {
      if (isCompleteFilter(next)) onChange(value.toSpliced(row.insertAt, 0, next))
      putSlot({ id, draft: next })
      return
    }
    const stands = value[valueIndex]
    if (!isCompleteFilter(next)) {
      onChange(value.toSpliced(valueIndex, 1))
      putSlot({ id, draft: next, ...(stands === undefined ? {} : { stands }) })
      return
    }
    onChange(value.with(valueIndex, next))
    if (row.slot.draft !== undefined && stands !== undefined) putSlot({ id, draft: next, stands })
  }

  const changeField = (row: FilterRow, field: string): void => {
    const def = findDef(field)
    const operators = operatorsForField(def)
    const op = operators.includes(row.filter.op) ? row.filter.op : operators[0]
    edit(row, buildFilter(def, op, carryFilterValue(row.filter, op)))
  }

  const changeOperator = (row: FilterRow, op: FilterOperator): void => {
    edit(row, buildFilter(findDef(row.filter.field), op, carryFilterValue(row.filter, op)))
  }

  const changeValue = (row: FilterRow, raw: string): void => {
    edit(row, buildFilter(findDef(row.filter.field), row.filter.op, raw))
  }

  const addFilter = (): void => {
    if (firstField === undefined) return
    const draft = buildFilter(firstField, operatorsForField(firstField)[0], "")
    const id = state.nextId
    setLocal({ slots: [...state.slots, { id, draft }], nextId: id + 1 })
    // A select default is already a real choice; anything else waits for a value.
    const expected = isCompleteFilter(draft) ? [...value, draft] : value
    if (expected !== value) onChange(expected)
    setPendingFocus({ previous: value, expected, target: id })
  }

  const removeFilter = (row: FilterRow, index: number): void => {
    const { valueIndex } = row
    const removing = valueIndex === undefined ? undefined : value[valueIndex]
    const expected = valueIndex === undefined ? value : value.toSpliced(valueIndex, 1)
    if (expected !== value) onChange(expected)
    setLocal({
      ...state,
      slots:
        removing === undefined
          ? state.slots.filter((slot) => slot.id !== row.slot.id)
          : state.slots.map((slot) => (slot.id === row.slot.id ? { id: slot.id, removing } : slot)),
    })
    // The next row slides into `index`; the last row falls back to the previous one.
    const others = rows.filter((other) => other !== row)
    const next = others[index] ?? others[index - 1]
    const target = next?.slot.id ?? (firstField === undefined ? "bar" : "add")
    setPendingFocus({ previous: value, expected, target })
  }

  const clearAll = (): void => {
    const expected: readonly ListFilter[] = []
    onChange(expected)
    setLocal({
      ...state,
      slots: rows.flatMap((row) => {
        const removing = row.valueIndex === undefined ? undefined : value[row.valueIndex]
        return removing === undefined ? [] : [{ id: row.slot.id, removing }]
      }),
    })
    setPendingFocus({
      previous: value,
      expected,
      target: firstField === undefined ? "bar" : "add",
    })
  }

  return (
    <fieldset
      ref={bar}
      aria-label={labels.title}
      tabIndex={firstField === undefined ? -1 : undefined}
      className={cn(
        "@container/filter-bar flex min-w-0 flex-col gap-3 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
    >
      {rows.map((row, index) => {
        const { filter } = row
        const def = findDef(filter.field)
        const operators = withFilterOperator(operatorsForField(def), filter.op)
        const fieldChoices = withFilterField(fields, filter.field)
        const position = index + 1
        const rowId = row.slot.id
        return (
          <fieldset
            key={rowId}
            aria-label={labels.filterRow(position)}
            className="flex min-w-0 flex-wrap items-start gap-2"
          >
            <NativeSelect
              ref={(element: HTMLSelectElement | null) => {
                if (element === null) fieldPickers.current.delete(rowId)
                else fieldPickers.current.set(rowId, element)
              }}
              className={CONTROL_CLASS}
              aria-label={labels.field}
              value={filter.field}
              onChange={(event) => changeField(row, event.target.value)}
            >
              {fieldChoices.map((candidate) => (
                <NativeSelectOption key={candidate.field} value={candidate.field}>
                  {candidate.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              className={CONTROL_CLASS}
              aria-label={labels.operator}
              value={filter.op}
              onChange={(event) => changeOperator(row, event.target.value as FilterOperator)}
            >
              {operators.map((op) => (
                <NativeSelectOption key={op} value={op}>
                  {labels.operators[op]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {isPresenceOperator(filter.op)
              ? null
              : renderValueEditor({
                  def,
                  filter,
                  label: labels.value,
                  onValueChange: (raw) => changeValue(row, raw),
                })}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={labels.removeFilter(position)}
              onClick={() => removeFilter(row, index)}
            >
              <span aria-hidden="true">×</span>
            </Button>
          </fieldset>
        )
      })}
      <div className="flex flex-wrap items-center gap-2">
        {firstField === undefined ? null : (
          <Button ref={addButton} type="button" variant="outline" size="sm" onClick={addFilter}>
            {labels.addFilter}
          </Button>
        )}
        {rows.length > 0 ? (
          <Button type="button" variant="ghost" size="sm" onClick={clearAll}>
            {labels.clearAll}
          </Button>
        ) : null}
        <p role="status" className="text-caption text-muted-foreground">
          {labels.applied(value.length)}
        </p>
      </div>
    </fieldset>
  )
}

// Full-width when the bar is narrow so controls stack instead of overflowing; natural width once
// the bar itself has room.
const CONTROL_CLASS = "w-full @md/filter-bar:w-auto"
const VALUE_EDITOR_CLASS = "w-full @md/filter-bar:w-40"

// The value editor for a non-presence operator: a native select for a `select` field on a scalar
// operator, a multi-line editor (one value per line) for a list operator, a number field for a
// numeric field, otherwise a text input.
function renderValueEditor({
  def,
  filter,
  label,
  onValueChange,
}: {
  readonly def: FilterFieldDef
  readonly filter: ListFilter
  readonly label: string
  readonly onValueChange: (raw: string) => void
}): ReactElement {
  const current = filterToInputValue(filter)
  if (isListOperator(filter.op)) {
    return <ListValueEditor filter={filter} label={label} onValueChange={onValueChange} />
  }
  if (def.type === "select") {
    return (
      <NativeSelect
        className={CONTROL_CLASS}
        aria-label={label}
        value={current}
        onChange={(event) => onValueChange(event.target.value)}
      >
        {def.options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    )
  }
  if (def.type === "number") {
    // The number-field atom parses by locale and reports only numbers (or null when cleared). A
    // value it cannot show, such as text from a saved URL, is flagged instead of shown as blank.
    const number = "value" in filter && typeof filter.value === "number" ? filter.value : null
    const invalid = number === null && current !== ""
    return (
      <NumberField
        className={VALUE_EDITOR_CLASS}
        value={number}
        onValueChange={(next) => onValueChange(next === null ? "" : String(next))}
      >
        <NumberFieldGroup>
          <NumberFieldInput aria-label={label} aria-invalid={invalid || undefined} />
        </NumberFieldGroup>
      </NumberField>
    )
  }
  return (
    <Input
      aria-label={label}
      className={cn("h-8", VALUE_EDITOR_CLASS)}
      value={current}
      onChange={(event) => onValueChange(event.target.value)}
    />
  )
}

// The multi-line value editor for a list operator (`in`/`nin`): one value per line, so a value
// containing a comma survives (unlike a single-delimiter split). It keeps a raw text buffer so an
// in-progress space or blank line is not reformatted away on each keystroke; the parsed values are
// emitted upward, and the buffer resyncs only when the underlying filter changes from outside.
function ListValueEditor({
  filter,
  label,
  onValueChange,
}: {
  readonly filter: ListFilter
  readonly label: string
  readonly onValueChange: (raw: string) => void
}): ReactElement {
  const external = filterToInputValue(filter)
  const [text, setText] = useState(external)
  const [syncedExternal, setSyncedExternal] = useState(external)
  if (external !== syncedExternal) {
    setSyncedExternal(external)
    setText(external)
  }
  return (
    <Textarea
      aria-label={label}
      rows={2}
      className={cn("h-auto min-h-16 py-1.5", VALUE_EDITOR_CLASS)}
      value={text}
      onChange={(event) => {
        const raw = event.target.value
        setText(raw)
        // The value the parent echoes back once it re-encodes the parsed values — tracked so a
        // genuine external change resyncs the buffer while our own edit does not.
        setSyncedExternal(encodeListValues(parseListValues(raw)))
        onValueChange(raw)
      }}
    />
  )
}
