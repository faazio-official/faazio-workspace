"use client";
// Where the person can actually see the page, in window coordinates.
//
// Three keyboard behaviours exist and all three are covered: Android `adjustResize` shrinks the
// layout viewport, iOS Safari / WKWebView shrink the visual viewport (and scroll it), and a
// pan-only WebView changes neither. Measuring the *box* works for each of them, where
// `window.innerHeight - visualViewport.height - visualViewport.offsetTop` cancels out to zero as
// soon as the browser scrolls the visual viewport to reveal the focused field — which is how a
// bottom sheet ends up sitting under the keyboard instead of above it.
import { useEffect, useState } from "react";

export interface VisibleViewport {
  /** Distance from the top of the window to the visible box. */
  top: number;
  /** Height of the visible box: nothing may grow past it. */
  height: number;
  /** The box is shorter than the window, so something (the keyboard) covers the rest. */
  covered: boolean;
}

export function useVisibleViewport(active: boolean): VisibleViewport | null {
  const [box, setBox] = useState<VisibleViewport | null>(null);

  useEffect(() => {
    if (!active || typeof window === "undefined") {
      setBox(null);
      return;
    }
    const update = () => {
      const vv = window.visualViewport;
      const layout = document.documentElement.clientHeight || window.innerHeight;
      // A pan-only WebView reports neither a shorter layout nor a shorter visual viewport; the
      // window height is then the honest answer and the focused field is scrolled into view instead.
      const height = Math.min(layout, vv ? vv.height : layout);
      setBox({
        top: vv ? Math.round(vv.offsetTop) : 0,
        height: Math.round(height),
        covered: height < layout - 120,
      });
    };
    update();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
    };
  }, [active]);

  return box;
}
