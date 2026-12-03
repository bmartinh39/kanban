import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, Plus, X } from "lucide-react";
import type { CardPriority } from "./board-state";
import { PriorityMenuButton, priorityLabels } from "./card-priority-button";
import { fieldCharacterLimit } from "./limits";
import { ListColorPicker } from "./list-color-picker";

type AddItemDialogProps = {
  /** The target list for a new card; omitted when creating a list or board. */
  columnName?: string;
  /** Creates a top-level board (issue #13): a name only. */
  board?: boolean;
  /** The preselected dot color when creating a list. */
  defaultColor?: string;
  onClose: () => void;
  /** Saves with a stable ID; resolves to an error message, or null once saved. `color` is set for lists, `priority` for cards. */
  onAdd: (id: string, title: string, details: string, color: string, priority?: CardPriority) => Promise<string | null>;
};

/** Keeps Tab focus inside the modal; the priority menu's items are reached with arrow keys instead. */
function trapFocus(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== "Tab") return;
  const controls = event.currentTarget.querySelectorAll<HTMLElement>(":is(button, input, textarea):not(:disabled, [tabindex='-1'])");
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  }
  if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function AddItemDialog({ columnName, board = false, defaultColor = "", onClose, onAdd }: AddItemDialogProps) {
  const isList = columnName === undefined && !board;
  const isCard = columnName !== undefined;
  // Reused on retry, so a save that committed despite an error cannot be duplicated.
  const [id] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [color, setColor] = useState(defaultColor);
  const [priority, setPriority] = useState<CardPriority>();
  const errorId = useId();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    titleInput.current!.focus();
    return () => element.close();
  }, []);

  async function submit() {
    if (saving || !title.trim()) return;
    setSaving(true);
    setError("");
    // The dialog stays open with its draft until the save is confirmed.
    const failure = await onAdd(id, title, details, color, priority);
    if (failure) {
      setSaving(false);
      setError(failure);
    }
  }

  return <dialog
    ref={dialog}
    aria-labelledby={titleId}
    onCancel={event => { if (saving) event.preventDefault(); else onClose(); }}
    onKeyDown={trapFocus}
    onClick={event => { if (event.target === event.currentTarget && !saving) onClose(); }}
  >
    <form aria-describedby={error ? errorId : undefined} onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="dialog-heading">
        <h2 id={titleId}>{board ? "Create a board" : isList ? "Add a list" : "Add a card"}</h2>
        <button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={20} /></button>
      </div>
      {isCard && <p className="dialog-subtitle">List <strong>{columnName}</strong></p>}
      <label htmlFor="item-title">{board ? "Board name" : isList ? "List name" : "Title"} <span className="required-label">Required</span></label>
      <div className={isList ? "list-name-field" : undefined}>
        {isList && <span className="status-dot" style={{ background: color }} aria-hidden="true" />}
        <input
          id="item-title"
          ref={titleInput}
          placeholder={board ? "What is this board for?" : isList ? "What is this stage called?" : "What needs to happen?"}
          value={title}
          onChange={event => setTitle(event.target.value)}
          maxLength={fieldCharacterLimit}
          required
        />
      </div>
      {isList && <ListColorPicker color={color} onChange={setColor} />}
      {isCard && <>
        <label htmlFor="card-details">Details <span className="optional-label">Optional</span></label>
        <textarea
          id="card-details"
          placeholder="A little context goes a long way..."
          value={details}
          onChange={event => setDetails(event.target.value)}
          maxLength={fieldCharacterLimit}
          rows={4}
        />
        <label htmlFor="card-priority">Priority <span className="optional-label">Optional</span></label>
        <PriorityMenuButton id="card-priority" priority={priority} name="Priority" className="priority-select" disabled={saving}
          onChoose={next => setPriority(next ?? undefined)}>
          <span className="priority-swatch" data-priority={priority} aria-hidden="true" />
          {priority ? priorityLabels[priority] : "No priority"}
          <ChevronDown size={16} aria-hidden="true" />
        </PriorityMenuButton>
      </>}
      {error && <p role="alert" id={errorId} className="form-error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
        <button className="primary-button" disabled={!title.trim() || saving}>
          {/* An icon that names the action leads its label (issue #71); a saving button shows only text. */}
          {saving ? "Saving..." : <><Plus size={16} aria-hidden="true" /> {board ? "Create board" : isList ? "Create list" : "Add card"}</>}
        </button>
      </div>
    </form>
  </dialog>;
}
