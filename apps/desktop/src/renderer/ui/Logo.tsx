/** Saturn's mark. The drawing is resources/logo.svg, the source of the app's icon too. */

export function Logo({ size }: { size: number }) {
	return <img className="logo" src="/logo.svg" width={size} height={size} alt="" draggable={false} />;
}
