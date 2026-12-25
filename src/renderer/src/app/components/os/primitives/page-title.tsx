"use client";

/* The name of a page is said once. While its large heading is on screen the
   bar above stays empty; when the heading scrolls away the bar takes the name
   over, so you always know where you are. A page with no heading of its own
   registers nothing and the bar carries its name throughout. */

import { useEffect, useRef, type ComponentProps, type RefObject } from "react";
import { create } from "zustand";

const useHeading = create<{ onScreen: Element | null }>(() => ({ onScreen: null }));

/** Put this on a page's one heading. A page kept behind another gives up its
 *  effects, so only the page in front ever speaks. */
export function usePageTitle(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const heading = ref.current;
    if (!heading || typeof IntersectionObserver === "undefined") return;
    const leave = () => useHeading.setState((now) => (now.onScreen === heading ? { onScreen: null } : now));
    const watch = new IntersectionObserver(
      ([seen]) => (seen?.isIntersecting ? useHeading.setState({ onScreen: heading }) : leave()),
      { threshold: 0.35 },
    );
    watch.observe(heading);
    return () => {
      watch.disconnect();
      leave();
    };
  }, [ref]);
}

export const usePageSaysItsName = (): boolean => useHeading((now) => now.onScreen !== null);

/** A page's one heading, for pages that draw their own top. */
export function PageTitle(props: ComponentProps<"h1">) {
  const heading = useRef<HTMLHeadingElement>(null);
  usePageTitle(heading);
  return <h1 ref={heading} {...props} />;
}
