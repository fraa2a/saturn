import {
  SATURN_MARK_VIEWBOX,
  SATURN_PLANET_PATH,
  SATURN_RING_PATH,
} from "@t3tools/shared/saturnMarkPath";
import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);
const VIEWBOX = `${SATURN_MARK_VIEWBOX.x} ${SATURN_MARK_VIEWBOX.y} ${SATURN_MARK_VIEWBOX.width} ${SATURN_MARK_VIEWBOX.height}`;

/** The Saturn mark in one color. */
export function SaturnMark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const paint = {
    color: props.color,
    colorClassName: props.colorClassName,
    fill: "currentColor",
  };
  return (
    <Svg
      accessibilityLabel="Saturn"
      height={props.height}
      width={(props.height * SATURN_MARK_VIEWBOX.width) / SATURN_MARK_VIEWBOX.height}
      viewBox={VIEWBOX}
    >
      <ThemedPath d={SATURN_PLANET_PATH} {...paint} />
      <ThemedPath d={SATURN_RING_PATH} {...paint} fillOpacity={0.7} />
    </Svg>
  );
}
