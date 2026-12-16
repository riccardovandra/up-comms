import { useEffect, useRef } from "react";

import { setFocusMode } from "../focus.ts";
import { Icon } from "../icons.tsx";

/** All there is to see in focus mode. */
export function FocusPage() {
  const button = useRef<HTMLButtonElement>(null);
  // The button that led here is gone, so the keyboard starts at the only one left.
  useEffect(() => button.current?.focus(), []);
  return (
    <main className="empty">
      <div className="media">
        <Icon name="focus" />
      </div>
      <h1 className="t">Focus mode is on</h1>
      <p className="d">Your messages are hidden. New ones will be here when you turn it off.</p>
      <button
        ref={button}
        type="button"
        className="btn outline"
        onClick={() => setFocusMode(false)}
      >
        Turn off focus mode
      </button>
    </main>
  );
}
