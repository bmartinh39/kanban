import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, CircleAlert, Plus, SignalHigh, SignalLow, SignalMedium } from "lucide-react";
import { cardPriorities, type Card, type CardPriority } from "./board-state";

export const priorityLabels: Record<CardPriority, string> = { low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };
const priorityOptions: readonly (CardPriority | null)[] = [null, ...cardPriorities];

const priorityIcons = { low: SignalLow, medium: SignalMedium, high: SignalHigh, urgent: CircleAlert };

// Each level is named and has an icon (1 to 3 signal bars, alert for Urgent), so it never depends on color alone.
export function PriorityLabel({ priority }: { priority?: CardPriority }) {
  if (!priority) return null;
  const Icon = priorityIcons[priority];
  return <span className="priority-label" aria-hidden="true"><Icon size={15} strokeWidth={3} />{priorityLabels[priority]}</span>;
}

const priorityName = (priority?: CardPriority) => priority ? priorityLabels[priority] : "None";

/** A button that opens the priority menu; used on cards and in the add-card dialog (issue #58). */
export function PriorityMenuButton({ id, priority, name, disabled, className, onChoose, children }: {
  id?: string;
  priority?: CardPriority;
  /** Names the button (followed by the current level) and its menu. */
  name: string;
  disabled: boolean;
  className: string;
  onChoose: (priority: CardPriority | null) => void;
  children: ReactNode;
}) {
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    if (!open) return;
    const menu = popup.current!;
    const button = trigger.current!;
    function positionMenu() {
      const anchor = button.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = menu;
      const { clientWidth, clientHeight } = document.documentElement;
      const left = Math.min(Math.max(8, anchor.left + (anchor.width - width) / 2), clientWidth - width - 8);
      const below = anchor.bottom + 5;
      const top = below + height <= clientHeight - 8 ? below : anchor.top - height - 5;
      menu.style.left = `${left}px`;
      menu.style.top = `${Math.max(8, top)}px`;
    }
    positionMenu();
    menu.style.visibility = "visible";
    (menu.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? menu.querySelector("button"))?.focus({ preventScroll: true });
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, { passive: true });
    return () => {
      menu.style.visibility = "";
      window.removeEventListener("resize", positionMenu);
      window.removeEventListener("scroll", positionMenu);
    };
  }, [open]);

  function handleMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") {
      event.currentTarget.hidePopover();
      return;
    }
    const options = Array.from(event.currentTarget.querySelectorAll("button"));
    const index = options.findIndex(option => option === event.target);
    const next = event.key === "ArrowDown" ? (index + 1) % options.length
      : event.key === "ArrowUp" ? (index - 1 + options.length) % options.length
      : event.key === "Home" ? 0
      : event.key === "End" ? options.length - 1
      : undefined;
    if (next === undefined) return;
    event.preventDefault();
    options[next].focus();
  }

  function choose(next: CardPriority | null) {
    popup.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
    if (!disabled && next !== (priority ?? null)) onChoose(next);
  }

  return <>
    <button type="button" id={id} ref={trigger} className={className} data-priority={priority} popoverTarget={menuId}
      aria-label={`${name}: ${priorityName(priority)}`}
      aria-haspopup="menu" aria-expanded={open} aria-disabled={disabled} onClick={event => { if (disabled) event.preventDefault(); }}>
      {children}
    </button>
    <div id={menuId} ref={popup} className="priority-menu" popover="auto" role="menu" aria-label={name}
      onToggle={event => setOpen(event.newState === "open")} onKeyDown={handleMenuKey}>
      {priorityOptions.map(option => <button type="button" key={option ?? "none"} role="menuitemradio" tabIndex={-1}
        aria-checked={(priority ?? null) === option} onClick={() => choose(option)}>
        <span className="priority-swatch" data-priority={option ?? undefined} aria-hidden="true" />
        {option === null ? "No priority" : priorityLabels[option]}
        {(priority ?? null) === option && <Check size={14} aria-hidden="true" />}
      </button>)}
    </div>
  </>;
}

export function CardPriorityButton({ card, busy, onChange }: {
  card: Card;
  busy: boolean;
  onChange: (priority: CardPriority | null) => Promise<void>;
}) {
  const [pendingPriority, setPendingPriority] = useState<CardPriority | null>();
  const priority = pendingPriority === undefined ? card.priority : pendingPriority ?? undefined;

  async function choose(next: CardPriority | null) {
    setPendingPriority(next);
    try { await onChange(next); }
    finally { setPendingPriority(undefined); }
  }

  return <PriorityMenuButton priority={priority} name={`Priority for ${card.title}`} className="priority-bar"
    disabled={busy || pendingPriority !== undefined} onChoose={next => void choose(next)}>
    {priority ? <>
      <PriorityLabel priority={priority} />
      <ChevronDown className="priority-chevron" size={16} aria-hidden="true" />
    </> : <span className="priority-add" aria-hidden="true"><Plus size={12} strokeWidth={2.6} />Priority</span>}
  </PriorityMenuButton>;
}
