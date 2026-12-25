/** Saturn's own startup header: the planet with its turning ring, the version and the first keys to know. */

import { setStartupHeader } from "../../modes/interactive/startup-header.ts";
import { SaturnHeader } from "./header.ts";

export default function saturnLookExtension(): void {
	setStartupHeader((options) => new SaturnHeader(options));
}
