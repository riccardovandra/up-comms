import { useEffect, useRef, useState } from "react";

import type { CommsSource } from "../../shared/comms.ts";
import { Icon, sourceIcon } from "../icons.tsx";
import { ALL_SOURCES } from "../router.ts";
import { sourceGroups } from "./inboxModel.ts";

/** Which list shows: every account together, or one. */
export function ViewPicker(props: {
  readonly sources: ReadonlyArray<CommsSource>;
  readonly view: string;
  /** Unread messages by source id, for those that have answered. */
  readonly unread: ReadonlyMap<string, number>;
  readonly onView: (view: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = props.sources.find((source) => source.id === props.view);
  const icon = current ? sourceIcon(current.kind) : "inbox";
  const label = current?.name ?? "All inboxes";
  if (props.sources.length < 2) {
    return (
      <div className="picker">
        <span className="picker-btn still">
          <Icon name={icon} />
          <span className="lbl">{label}</span>
        </span>
      </div>
    );
  }
  const item = (view: string, name: string, source?: CommsSource) => {
    const count = props.unread.get(view) ?? 0;
    return (
      <button
        key={view}
        type="button"
        aria-current={props.view === view ? "true" : undefined}
        onClick={() => {
          setOpen(false);
          props.onView(view);
        }}
      >
        <Icon name={source ? sourceIcon(source.kind) : "inbox"} />
        <span className="lbl">{name}</span>
        {count > 0 ? (
          <span className="badge" aria-label={`${count} unread`}>
            {count}
          </span>
        ) : null}
      </button>
    );
  };
  return (
    <div className="picker" ref={root}>
      <button
        ref={button}
        type="button"
        className="picker-btn"
        aria-label={`Inbox: ${label}`}
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
      >
        <Icon name={icon} />
        <span className="lbl">{label}</span>
        <Icon name="chevron" className="chev" />
      </button>
      {open ? (
        <div className="menu">
          {item(ALL_SOURCES, "All inboxes")}
          {sourceGroups(props.sources).map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <div className="grp">{group.label}</div>
              {group.sources.map((source) => item(source.id, source.name, source))}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
