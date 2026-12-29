"""Draws resources/logo.svg and, on a carbon tile, resources/icon.svg: the terminal's Saturn as filled shapes, with a
crack in the ring.

The proportions are those of packages/coding-agent/src/extensions/saturn-look/logo.ts, at rest. Lengths are in planet
radii; x runs along the ring and y across it. Usage: npm run logo, which also makes the
icon files of the app.
"""

from math import cos, degrees, sin, sqrt
from pathlib import Path

ROLL = -0.31
TILT = 0.29
INNER, OUTER = 1.42, 2.04
GAP = 1.1 / 8.9
PLANET_COLOR, RING_COLOR, CARBON = "#fff", "#74c5f7", "#161616"
# Half of the 512 pixel square, less a little for the round ends of the ring.
SCALE = 246 / OUTER

# The crack: points of each broken edge as the angle on the ring and the place from its inner (0) to its outer edge (1).
CRACKS = [
    [(1.41, 1), (1.40, 0.74), (1.35, 0.52), (1.385, 0.32), (1.375, 0)],
    [(1.245, 0), (1.255, 0.2), (1.21, 0.5), (1.265, 0.8), (1.27, 1)],
    [(1.08, 1), (1.065, 0.62), (1.005, 0.32), (1.02, 0)],
    [(0.875, 0), (0.88, 0.38), (0.94, 0.7), (0.945, 1)],
]


def point(x, y):
    return f"{x * SCALE:.1f} {y * SCALE:.1f}"


def on_ring(angle, place):
    radius = INNER + (OUTER - INNER) * place
    return point(radius * cos(angle), radius * TILT * sin(angle))


def arc(a, b, sweep, end, large=0):
    return f"A{a * SCALE:.1f} {b * SCALE:.1f} 0 {large} {sweep} {end}"


def crossing(radius, a, b):
    """Where a circle meets an ellipse with the same centre, in the first quadrant."""
    y = sqrt((a * a - radius * radius) / (a * a / (b * b) - 1))
    return sqrt(radius * radius - y * y), y


def planet():
    above, below = (INNER - GAP, INNER * TILT - GAP), (OUTER + GAP, OUTER * TILT + GAP)
    (ax, ay), (bx, by) = crossing(1, *above), crossing(1, *below)
    top = f"M{point(-ax, ay)} {arc(*above, 0, point(ax, ay))} {arc(1, 1, 0, point(-ax, ay), 1)}Z"
    bottom = f"M{point(bx, by)} {arc(*below, 1, point(-bx, by))} {arc(1, 1, 0, point(bx, by))}Z"
    return f"{top} {bottom}"


def line(points):
    return " ".join(f"L{at}" for at in points)


def ring():
    inner, outer, hidden = (INNER, INNER * TILT), (OUTER, OUTER * TILT), 1 + GAP
    (ix, iy), (ox, oy) = crossing(hidden, *inner), crossing(hidden, *outer)
    edges = [[on_ring(*at) for at in crack] for crack in CRACKS]
    left = (
        f"M{point(-ix, -iy)} {arc(hidden, hidden, 1, point(-ox, -oy))} {arc(*outer, 0, point(-OUTER, 0))} "
        f"{arc(*outer, 0, edges[0][0])} {line(edges[0][1:])} {arc(*inner, 1, point(-INNER, 0))} "
        f"{arc(*inner, 1, point(-ix, -iy))}Z"
    )
    piece = f"M{edges[1][0]} {line(edges[1][1:])} {arc(*outer, 0, edges[2][0])} {line(edges[2][1:])} {arc(*inner, 1, edges[1][0])}Z"
    right = (
        f"M{point(ox, -oy)} {arc(hidden, hidden, 1, point(ix, -iy))} {arc(*inner, 1, point(INNER, 0))} "
        f"{arc(*inner, 1, edges[3][0])} {line(edges[3][1:])} {arc(*outer, 0, point(OUTER, 0))} "
        f"{arc(*outer, 0, point(ox, -oy))}Z"
    )
    return f"{left} {piece} {right}"


def svg(content):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">{content}</svg>\n'


mark = f"""
  <g transform="translate(256 256) rotate({degrees(ROLL):.2f})">
    <path fill="{PLANET_COLOR}" d="{planet()}"/>
    <path fill="{RING_COLOR}" d="{ring()}"/>
  </g>
"""
tile = f"""
  <rect width="512" height="512" rx="112" fill="{CARBON}"/>
  <g transform="translate(20 20) scale(0.922)">{mark}</g>
"""
resources = Path(__file__).parent.parent / "resources"
(resources / "logo.svg").write_text(svg(mark), encoding="utf-8", newline="\n")
(resources / "icon.svg").write_text(svg(tile), encoding="utf-8", newline="\n")
