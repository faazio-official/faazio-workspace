import { useMemo, useState } from "react";
import { HiOutlineArrowPath, HiOutlineChevronDown, HiOutlineXMark } from "react-icons/hi2";

/** One row the picker can offer: a taxonomy category, at either depth the shop picks at. */
export interface PickerOption {
  id: string;
  name: string;
}

/**
 * The multi-pick field "Sell with us" uses wherever a shop chooses several taxonomy rows at once:
 * a FOOD shop's restaurant types (the roots, 0229) and any shop's sub-categories (the leaves, 0211).
 * It is one picker so both read, open, search and clear the same way — the trigger shows how many
 * are picked, the menu offers every row with an "All" shortcut, and each pick is a removable chip.
 *
 * The open/query state is the picker's own: what it shows never outlives one visit to the menu, and
 * the picked set is the caller's (it lives on the draft, next to the single field it mirrors).
 */
export function MultiPickerField({
  id,
  label,
  picked,
  options,
  placeholder,
  searchPlaceholder,
  allLabel,
  emptyHint,
  hint,
  disabled,
  loading,
  error,
  chipsLabel,
  onToggle,
  onToggleAll,
  onRetry,
}: {
  /** The trigger's element id, so the label and the button are announced as one control. */
  id: string;
  label: string;
  picked: string[];
  options: PickerOption[];
  /** What the trigger says while nothing is picked (a loading or empty list shows its own line). */
  placeholder: string;
  searchPlaceholder: string;
  allLabel: string;
  /** Shown inside the menu when no row is published at all (not when a search matched nothing). */
  emptyHint?: string | undefined;
  /** The line under the menu that tells the merchant what several picks mean. */
  hint: string;
  disabled?: boolean | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
  chipsLabel: string;
  onToggle: (id: string, on: boolean) => void;
  onToggleAll: (on: boolean) => void;
  onRetry: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? options.filter((row) => row.name.toLowerCase().includes(needle)) : options;
  }, [options, query]);
  const allPicked = options.length > 0 && picked.length === options.length;
  const labelId = `${id}-label`;

  return (
    <>
      <span className="sell-location-label" id={labelId}>
        {label}
      </span>
      <button
        type="button"
        id={id}
        className="sell-leaf-trigger"
        aria-labelledby={labelId}
        aria-expanded={open}
        disabled={disabled || loading || options.length === 0}
        onClick={() => setOpen((was) => !was)}
      >
        <span className={picked.length === 0 ? "sell-leaf-placeholder" : undefined}>
          {picked.length === 0 ? placeholder : `${picked.length} selected`}
        </span>
        <HiOutlineChevronDown aria-hidden="true" />
      </button>

      {picked.length > 0 ? (
        <ul className="sell-leaf-chips" aria-label={chipsLabel}>
          {picked.map((pickedId) => {
            const name = options.find((row) => row.id === pickedId)?.name ?? pickedId;
            return (
              <li key={pickedId}>
                <span className="sell-leaf-chip">
                  {name}
                  <button type="button" aria-label={`Remove ${name}`} onClick={() => onToggle(pickedId, false)}>
                    <HiOutlineXMark aria-hidden="true" />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}

      {open && options.length > 0 ? (
        <div className="sell-leaf-menu">
          <input
            type="search"
            className="sell-leaf-search"
            placeholder={searchPlaceholder}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <label className="sell-check sell-leaf-all">
            <input
              type="checkbox"
              checked={allPicked}
              onChange={(event) => onToggleAll(event.target.checked)}
            />
            <span>{allLabel}</span>
          </label>
          <ul className="sell-leaf-list">
            {rows.map((row) => (
              <li key={row.id}>
                <label className="sell-check">
                  <input
                    type="checkbox"
                    checked={picked.includes(row.id)}
                    onChange={(event) => onToggle(row.id, event.target.checked)}
                  />
                  <span>{row.name}</span>
                </label>
              </li>
            ))}
          </ul>
          {rows.length === 0 ? (
            <p className="field-hint">No row matches “{query.trim()}”.</p>
          ) : null}
          <p className="field-hint">{hint}</p>
        </div>
      ) : null}

      {!loading && options.length === 0 && emptyHint ? (
        <span className="field-hint">{emptyHint}</span>
      ) : null}

      {error ? (
        <div className="field-retry-row">
          <span className="field-error" role="alert">
            {error}
          </span>
          <button type="button" className="field-retry" onClick={onRetry}>
            <HiOutlineArrowPath aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : null}
    </>
  );
}
