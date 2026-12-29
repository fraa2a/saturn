import type { SVGProps } from "react";

import { SATURN_MARK_VIEWBOX, SATURN_PLANET_PATH, SATURN_RING_PATH } from "./saturnMarkPath";

const VIEWBOX = `${SATURN_MARK_VIEWBOX.x} ${SATURN_MARK_VIEWBOX.y} ${SATURN_MARK_VIEWBOX.width} ${SATURN_MARK_VIEWBOX.height}`;

/** The Saturn mark in one color, so it follows the text around it. */
export function SaturnMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox={VIEWBOX} xmlns="http://www.w3.org/2000/svg">
      <path d={SATURN_PLANET_PATH} fill="currentColor" />
      <path d={SATURN_RING_PATH} fill="currentColor" fillOpacity="0.7" />
    </svg>
  );
}
