import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ModelOption } from "./api";

/** A long list is a search problem, not a scrolling one. */
const MAX_SHOWN = 60;

interface ModelFieldProps {
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  /** Empty until loaded, or when the provider has no list: typing still works. */
  models: ModelOption[];
  /** The field was opened: load the list if that has not happened yet. */
  onOpen: () => void;
  error: string | null;
}

function contextLabel(tokens: number): string {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M context`;
  return `${Math.round(tokens / 1000)}k context`;
}

function matching(models: ModelOption[], query: string): ModelOption[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter((m) => words.every((w) => m.id.toLowerCase().includes(w))).slice(0, MAX_SHOWN);
}

/** A text field with a searchable list (the ARIA "combobox with listbox" pattern). */
export function ModelField({ label, hint, value, onChange, models, onOpen, error }: ModelFieldProps) {
  const [open, setOpen] = useState(false);
  /** Until something is typed, opening the field shows every model, not just the current one. */
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const listRef = useRef<HTMLUListElement>(null);
  const ids = { input: useId(), list: useId(), hint: useId() };

  const shown = useMemo(() => matching(models, typed ? value : ""), [models, typed, value]);
  const expanded = open && shown.length > 0;

  function show(): void {
    setOpen(true);
    setTyped(false);
    setActive(-1);
    onOpen();
  }

  function pick(id: string): void {
    onChange(id);
    setOpen(false);
    setActive(-1);
  }

  function move(step: number): void {
    const next = (active + step + shown.length + (active < 0 && step < 0 ? 1 : 0)) % shown.length;
    setActive(next);
    listRef.current?.children[next]?.scrollIntoView({ block: "nearest" });
  }

  function handleKey(e: KeyboardEvent): void {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!expanded) show();
      else move(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter" && expanded && shown[active]) {
      e.preventDefault(); // choose, rather than submit the form
      pick(shown[active].id);
    } else if (e.key === "Escape" && expanded) {
      e.preventDefault();
      setOpen(false);
    }
  }

  return (
    <div className="model-field">
      <label className="field-label" htmlFor={ids.input}>
        {label}
      </label>
      <input
        id={ids.input}
        className="field mono model-input"
        role="combobox"
        aria-expanded={expanded}
        aria-haspopup="listbox"
        aria-controls={expanded ? ids.list : undefined}
        aria-autocomplete="list"
        aria-activedescendant={expanded && active >= 0 ? `${ids.list}-${active}` : undefined}
        aria-describedby={ids.hint}
        aria-invalid={error !== null}
        autoComplete="off"
        spellCheck={false}
        maxLength={200}
        placeholder={models.length > 0 ? `Search ${models.length} models` : "Model name"}
        value={value}
        onFocus={show}
        onClick={() => !open && show()}
        onBlur={() => setOpen(false)}
        onKeyDown={handleKey}
        onChange={(e) => {
          onChange(e.target.value);
          setTyped(true);
          setOpen(true);
          setActive(-1);
        }}
      />
      {expanded && (
        <ul
          id={ids.list}
          ref={listRef}
          className="model-list"
          role="listbox"
          aria-label={label}
          // Keep focus in the field, so a click or a scrollbar drag does not close the list.
          onMouseDown={(e) => e.preventDefault()}
        >
          {shown.map((m, i) => (
            <li
              key={m.id}
              id={`${ids.list}-${i}`}
              role="option"
              aria-selected={i === active}
              data-current={m.id === value || undefined}
              className="model-option"
              data-active={i === active || undefined}
              onClick={() => pick(m.id)}
            >
              <span className="mono model-option-id">{m.id}</span>{" "}
              <span className="model-option-context num">{contextLabel(m.contextLength)}</span>
            </li>
          ))}
        </ul>
      )}
      <p id={ids.hint} className={error ? "field-hint field-error" : "field-hint"}>
        {error ?? hint}
      </p>
    </div>
  );
}
