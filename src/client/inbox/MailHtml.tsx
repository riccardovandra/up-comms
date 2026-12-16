import { useEffect, useMemo, useRef, useState } from "react";

import { mailDocument } from "./mailHtml.ts";

const MAX_HEIGHT = 10_000;
/** A mail whose layout depends on the frame's height could change it for ever. */
const MAX_FITS = 200;

/**
 * The frame's full height, so that the mail never scrolls inside it: the body's
 * height can be a fraction, and the frame's own border takes room as well.
 */
export const frameHeight = (
  body: { readonly scrollHeight: number; readonly height: number },
  border: number,
  scrollBar: number,
): number =>
  Math.min(Math.ceil(Math.max(body.scrollHeight, body.height)) + border + scrollBar, MAX_HEIGHT);

/** A mail's own layout, in a frame that can run nothing and load nothing. */
export function MailHtml(props: { readonly html: string }) {
  const [showImages, setShowImages] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const { html, blockedImages } = useMemo(
    () => mailDocument(props.html, showImages),
    [props.html, showImages],
  );

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let observer: ResizeObserver | undefined;
    const onLoad = () => {
      observer?.disconnect();
      const body = element.contentDocument?.body;
      if (!body) return;
      let fits = 0;
      const fit = () => {
        if ((fits += 1) > MAX_FITS) observer?.disconnect();
        // The extra room is for a horizontal scroll bar under a wide mail.
        const wide = body.scrollWidth > element.clientWidth ? 16 : 0;
        const { height } = body.getBoundingClientRect();
        const border = element.offsetHeight - element.clientHeight;
        element.style.height = `${frameHeight({ scrollHeight: body.scrollHeight, height }, border, wide)}px`;
      };
      observer = new ResizeObserver(fit);
      observer.observe(body);
      fit();
    };
    element.addEventListener("load", onLoad);
    // Set here rather than in the markup, so the listener is there before the load.
    element.srcdoc = html;
    return () => {
      observer?.disconnect();
      element.removeEventListener("load", onLoad);
    };
  }, [html]);

  return (
    <>
      {blockedImages ? (
        <div className="images-note">
          <span>Remote images are not loaded, so the sender cannot tell you opened this.</span>
          <button type="button" className="link" onClick={() => setShowImages(true)}>
            Load remote images
          </button>
        </div>
      ) : null}
      {/* Never add allow-scripts: with allow-same-origin it would undo the sandbox. */}
      <iframe
        ref={frame}
        className="mail-html"
        title="Message"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
      />
    </>
  );
}
