#!/usr/bin/env python3
"""Pulsidian Sans + Pulsidian Serif — the app's own typeface pair.

One parametric script draws the whole pair: an original geometric sans and an
original slab serif that share one skeleton (the serif adds slabs to the same
limbs). Nine styles match the shipped fonts.css contract exactly: Sans
Regular/Medium/SemiBold/Bold, Serif Regular/Medium/SemiBold/Italic (oblique),
Serif Display SemiBold. Coverage is Basic Latin, Latin-1 supplements, and the
symbols the interface actually ships (arrows, checks, quotes, maths, currency).
Every outline is drawn here — no borrowed glyphs, nothing renamed from another
foundry. Outlines are sampled arcs and quads wound CCW; TrueType fill (nonzero)
unions overlapping limbs and punches ring holes.

  python build-fonts.py   ->  *.ttf, *.woff2, specimen.png, sheet-*.png
"""
import math
import os

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

HERE = os.path.dirname(os.path.abspath(__file__))
UPM = 1000
CAP = 700          # cap height
XH = 500           # x-height
ASC = 720          # b d f h k l
DESC = -200        # g j p q y
OVER = 15          # round overshoot
STEP = 3           # arc sampling, degrees

# ——— primitives (all contours CCW positive; rings get one negative hole) ———

def _norm(pts):
    area = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        area += x1 * y2 - x2 * y1
    return pts if area > 0 else pts[::-1]

def rect(x0, y0, x1, y1):
    return [[(x0, y0), (x1, y0), (x1, y1), (x0, y1)]]

def quad(p0, p1, p2, p3):
    return [_norm([p0, p1, p2, p3])]

def tri(p0, p1, p2):
    return [_norm([p0, p1, p2])]

def bar2(x0, y0, x1, y1, t):
    """Stroke of thickness t from (x0, y0) to (x1, y1)."""
    dx, dy = x1 - x0, y1 - y0
    length = math.hypot(dx, dy) or 1.0
    nx, ny = -dy / length * t / 2, dx / length * t / 2
    return quad((x0 + nx, y0 + ny), (x1 + nx, y1 + ny), (x1 - nx, y1 - ny), (x0 - nx, y0 - ny))

def disc(cx, cy, r):
    pts = [(cx + r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a)))
           for a in range(0, 360, STEP)]
    return [pts]

def ring(cx, cy, rxo, ryo, rxi, ryi):
    outer = [(cx + rxo * math.cos(math.radians(a)), cy + ryo * math.sin(math.radians(a)))
             for a in range(0, 360, STEP)]
    inner = [(cx + rxi * math.cos(math.radians(a)), cy + ryi * math.sin(math.radians(a)))
             for a in range(0, 360, STEP)]
    return [_norm(outer), _norm(inner)[::-1]]

def arc_band(cx, cy, rxo, ryo, rxi, ryi, a0, a1):
    """Filled band of an elliptical arc, angles in degrees (a1 > a0 = CCW)."""
    n = max(2, int(abs(a1 - a0) / STEP))
    outer, inner = [], []
    for i in range(n + 1):
        a = math.radians(a0 + (a1 - a0) * i / n)
        outer.append((cx + rxo * math.cos(a), cy + ryo * math.sin(a)))
        inner.append((cx + rxi * math.cos(a), cy + ryi * math.sin(a)))
    return [_norm(outer + inner[::-1])]

# ——— glyph assembly ———

def build_glyphs(w, b, serif=False):
    """Return {name: (advance, contours)}. w = stem, b = round-band thickness."""
    G = {}
    sw = 46 if serif else 0        # slab half-extension beyond the stem
    st = 56 if serif else 0        # slab thickness

    def slab_v(cx, y0, y1, half=None):
        """vertical stem with slab feet when serif"""
        half = (w / 2) if half is None else half
        out = rect(cx - half, y0, cx + half, y1)
        if serif:
            out += rect(cx - half - sw, y0, cx + half + sw, y0 + st)
            out += rect(cx - half - sw, y1 - st, cx + half + sw, y1)
        return out

    def slab_h(x0, x1, y, half=None):
        """horizontal bar with slab ends when serif"""
        half = (b / 2) if half is None else half
        out = rect(x0, y - half, x1, y + half)
        if serif:
            out += rect(x0, y - half - sw, x0 + st, y + half + sw)
            out += rect(x1 - st, y - half - sw, x1, y + half + sw)
        return out

    sb = 58  # side bearing

    def finish(adv, contours):
        return (adv, contours)

    def cap_ring(adv):
        rxo, ryo = adv / 2 - sb, (CAP + 2 * OVER) / 2
        return rxo, ryo

    # ——— uppercase ———
    adv = 700
    apex = adv / 2
    t = w * 1.12 / 2  # diagonal half-thickness (visual parity)
    G['A'] = finish(adv,
        quad((26 - t, 0), (26 + t, 0), (apex + t, CAP), (apex - t, CAP)) +
        quad((adv - 26 - t, 0), (adv - 26 + t, 0), (apex + t, CAP), (apex - t, CAP)) +
        rect(135, 175, adv - 135, 175 + b))
    adv = 660
    G['B'] = finish(adv,
        slab_v(sb + w / 2, 0, CAP) +
        arc_band(adv - sb - 195, 505, 195, 195, 195 - b, 195 - b, -90, 90) +
        arc_band(adv - sb - 225, 215, 225, 215, 225 - b, 215 - b, -90, 90) +
        rect(sb + w / 2 - 2, 505 - b / 2, adv - sb - 195, 505 + b / 2) +
        rect(sb + w / 2 - 2, 215 - b / 2, adv - sb - 225, 215 + b / 2) +
        rect(sb + w / 2 - 2, CAP - b, adv - sb - 195, CAP) +
        rect(sb + w / 2 - 2, 0, adv - sb - 225, b))
    adv = 700
    cx, cy = adv / 2 - 10, CAP / 2
    G['C'] = finish(adv,
        arc_band(cx, cy, adv / 2 - sb, (CAP + 2 * OVER) / 2,
                 adv / 2 - sb - b, (CAP + 2 * OVER) / 2 - b, 48, 312))
    adv = 720
    G['D'] = finish(adv,
        slab_v(sb + w / 2, 0, CAP) +
        arc_band(adv - sb - 300, CAP / 2, 300, (CAP + 2 * OVER) / 2, 300 - b, (CAP + 2 * OVER) / 2 - b, -90, 90) +
        rect(sb + w / 2 - 2, CAP - b, adv - sb - 300, CAP) +
        rect(sb + w / 2 - 2, 0, adv - sb - 300, b))
    adv = 600
    G['E'] = finish(adv,
        slab_v(sb + w / 2, 0, CAP) +
        slab_h(sb + w / 2 - 2, adv - sb, CAP - b / 2, b / 2) +
        slab_h(sb + w / 2 - 2, adv - sb - 60, CAP / 2, b / 2) +
        slab_h(sb + w / 2 - 2, adv - sb, b / 2, b / 2))
    adv = 580
    G['F'] = finish(adv,
        slab_v(sb + w / 2, 0, CAP) +
        slab_h(sb + w / 2 - 2, adv - sb, CAP - b / 2, b / 2) +
        slab_h(sb + w / 2 - 2, adv - sb - 60, CAP / 2, b / 2))
    adv = 740
    cx = adv / 2 - 10
    G['G'] = finish(adv,
        arc_band(cx, CAP / 2, adv / 2 - sb, (CAP + 2 * OVER) / 2,
                 adv / 2 - sb - b, (CAP + 2 * OVER) / 2 - b, 48, 318) +
        rect(cx - 20, 245, adv - sb, 245 + b) +
        rect(adv - sb - b, 245, adv - sb, 430))
    adv = 720
    G['H'] = finish(adv,
        slab_v(sb + w / 2, 0, CAP) + slab_v(adv - sb - w / 2, 0, CAP) +
        slab_h(sb, adv - sb, CAP / 2, b / 2))
    adv = 320
    G['I'] = finish(adv, slab_v(adv / 2, 0, CAP))
    adv = 480
    G['J'] = finish(adv,
        rect(adv - sb - w, 175, adv - sb, CAP) +
        arc_band(sb + 150, 175, adv - sb - w / 2 - (sb + 150) + w / 2, 175,
                 adv - sb - w / 2 - (sb + 150) + w / 2 - w, 175 - w, 180, 360))
    adv = 660
    G['K'] = finish(adv,
        slab_v(sb + w / 2, 0, CAP) +
        quad((sb + w, 300), (sb + w + w * 1.12, 300), (adv - sb + 20, CAP), (adv - sb + 20 - w * 1.12, CAP)) +
        quad((sb + w, 300 - w * 1.12), (sb + w + w * 1.12, 300 - w * 1.12), (adv - sb + 26, 0), (adv - sb + 26 - w * 1.12, 0)))
    adv = 560
    G['L'] = finish(adv,
        slab_v(sb + w / 2, 0, CAP) +
        slab_h(sb + w / 2 - 2, adv - sb, b / 2, b / 2))
    adv = 860
    G['M'] = finish(adv,
        quad((sb, 0), (sb + w, 0), (sb + w + 60, CAP), (sb + 60, CAP)) +
        quad((adv - sb - w, 0), (adv - sb, 0), (adv - sb - 60, CAP), (adv - sb - 60 - w, CAP)) +
        quad((sb + 60 + 30, CAP), (sb + 60 + 30 + w * 1.05, CAP), (adv / 2 + w * 0.52, 110), (adv / 2 - w * 0.52, 110)) +
        quad((adv - sb - 60 - 30, CAP), (adv - sb - 60 - 30 - w * 1.05, CAP), (adv / 2 + w * 0.52, 110), (adv / 2 - w * 0.52, 110)))
    adv = 740
    G['N'] = finish(adv,
        slab_v(sb + w / 2, 0, CAP) + slab_v(adv - sb - w / 2, 0, CAP) +
        quad((sb + w / 2, CAP), (sb + w / 2 + w * 1.1, CAP), (adv - sb - w / 2, 0), (adv - sb - w / 2 - w * 1.1, 0)))
    adv = 740
    rxo, ryo = adv / 2 - sb, (CAP + 2 * OVER) / 2
    G['O'] = finish(adv, ring(adv / 2, CAP / 2, rxo, ryo, rxo - b, ryo - b))
    adv = 640
    G['P'] = finish(adv,
        slab_v(sb + w / 2, 0, CAP) +
        arc_band(adv - sb - 185, 495, 185, 205, 185 - b, 205 - b, -90, 90) +
        rect(sb + w / 2 - 2, 495 - b / 2, adv - sb - 185, 495 + b / 2) +
        rect(sb + w / 2 - 2, 700 - b, adv - sb - 185, 700))
    adv = 740
    rxo, ryo = adv / 2 - sb, (CAP + 2 * OVER) / 2
    G['Q'] = finish(adv,
        ring(adv / 2, CAP / 2, rxo, ryo, rxo - b, ryo - b) +
        quad((adv / 2 + 40, 190), (adv / 2 + 40 + w * 1.05, 130), (adv - sb + 10, -70), (adv - sb + 10 - w * 1.05, -10)))
    adv = 660
    G['R'] = finish(adv,
        slab_v(sb + w / 2, 0, CAP) +
        arc_band(adv - sb - 175, 495, 175, 205, 175 - b, 205 - b, -90, 90) +
        rect(sb + w / 2 - 2, 495 - b / 2, adv - sb - 175, 495 + b / 2) +
        rect(sb + w / 2 - 2, 700 - b, adv - sb - 175, 700) +
        quad((sb + w, 270), (sb + w + w * 1.15, 215), (adv - sb + 15, 0), (adv - sb + 15 - w * 1.15, 0)))
    adv = 620
    cx = adv / 2
    G['S'] = finish(adv,
        arc_band(cx, 520, 195, 185, 195 - b, 185 - b, 10, 235) +
        arc_band(cx, 185, 215, 205, 215 - b, 205 - b, 125, -163))
    adv = 620
    G['T'] = finish(adv,
        slab_h(sb - 20, adv - sb + 20, CAP - b / 2, b / 2) +
        slab_v(adv / 2, 0, CAP - b + 2))
    adv = 720
    G['U'] = finish(adv,
        rect(sb, 265, sb + w, CAP) + rect(adv - sb - w, 265, adv - sb, CAP) +
        arc_band(adv / 2, 265, adv / 2 - sb, 265 + OVER, adv / 2 - sb - w, 265 + OVER - w, 180, 360))
    adv = 680
    t2 = w * 1.12 / 2
    G['V'] = finish(adv,
        quad((sb - t2, CAP), (sb + t2, CAP), (adv / 2 + t2, 0), (adv / 2 - t2, 0)) +
        quad((adv - sb - t2, CAP), (adv - sb + t2, CAP), (adv / 2 + t2, 0), (adv / 2 - t2, 0)))
    adv = 960
    G['W'] = finish(adv,
        quad((sb - t2, CAP), (sb + t2, CAP), (adv * 0.31 + t2, 0), (adv * 0.31 - t2, 0)) +
        quad((adv * 0.31 - t2, 0), (adv * 0.31 + t2, 0), (adv / 2 + t2, CAP - 130), (adv / 2 - t2, CAP - 130)) +
        quad((adv / 2 - t2, CAP - 130), (adv / 2 + t2, CAP - 130), (adv * 0.69 + t2, 0), (adv * 0.69 - t2, 0)) +
        quad((adv * 0.69 - t2, 0), (adv * 0.69 + t2, 0), (adv - sb + t2, CAP), (adv - sb - t2, CAP)))
    adv = 660
    G['X'] = finish(adv,
        quad((sb - t2, CAP), (sb + t2, CAP), (adv - sb + t2, 0), (adv - sb - t2, 0)) +
        quad((adv - sb - t2, CAP), (adv - sb + t2, CAP), (sb + t2, 0), (sb - t2, 0)))
    adv = 660
    G['Y'] = finish(adv,
        quad((sb - t2, CAP), (sb + t2, CAP), (adv / 2 + t2, 360), (adv / 2 - t2, 360)) +
        quad((adv - sb - t2, CAP), (adv - sb + t2, CAP), (adv / 2 + t2, 360), (adv / 2 - t2, 360)) +
        slab_v(adv / 2, 0, 380))
    adv = 640
    G['Z'] = finish(adv,
        slab_h(sb - 10, adv - sb + 10, CAP - b / 2, b / 2) +
        slab_h(sb - 10, adv - sb + 10, b / 2, b / 2) +
        quad((adv - sb - 20, CAP - b), (adv - sb + 40, CAP - b), (sb + 60, b), (sb - 0, b)))

    # ——— lowercase ———
    # a: single-story — bowl + right stem
    adv = 600
    rx, ry = 232, XH / 2 + OVER
    G['a'] = finish(adv,
        ring(adv / 2 - 18, XH / 2, rx, ry, rx - b, ry - b) +
        rect(adv / 2 - 18 + rx - b * 0.6, 0, adv / 2 - 18 + rx + b * 0.4, XH))
    adv = 600
    G['b'] = finish(adv,
        slab_v(sb + w / 2, 0, ASC) +
        ring(sb + w / 2 + rx - b * 0.55, XH / 2, rx, ry, rx - b, ry - b))
    adv = 520
    G['c'] = finish(adv,
        arc_band(adv / 2, XH / 2, adv / 2 - sb, ry, adv / 2 - sb - b, ry - b, 55, 305))
    adv = 600
    G['d'] = finish(adv,
        slab_v(adv - sb - w / 2, 0, ASC) +
        ring(adv - sb - w / 2 - rx + b * 0.55, XH / 2, rx, ry, rx - b, ry - b))
    adv = 560
    G['e'] = finish(adv,
        arc_band(adv / 2, XH / 2, adv / 2 - sb, ry, adv / 2 - sb - b, ry - b, 0, 340) +
        rect(sb + 8, XH / 2 - b / 2, adv - sb - 8, XH / 2 + b / 2))
    adv = 380
    G['f'] = finish(adv,
        rect(adv / 2 - w / 2 - 15, 0, adv / 2 + w / 2 - 15, ASC) +
        arc_band(adv / 2 - 15, ASC - 75, 105, 105, 105 - w, 105 - w, -15, 90) +
        slab_h(adv / 2 - 15 - 130, adv / 2 - 15 + 165, XH - 40, b / 2))
    adv = 600
    stem_x = adv / 2 - 18 + rx + b * 0.4 - w / 2
    G['g'] = finish(adv,
        ring(adv / 2 - 18, XH / 2, rx, ry, rx - b, ry - b) +
        rect(stem_x - w / 2, -85, stem_x + w / 2, XH) +
        arc_band(stem_x - 130, -75, 135, 90, 135 - b, 90 - b, 0, -155))
    adv = 600
    G['h'] = finish(adv,
        slab_v(sb + w / 2, 0, ASC) +
        arc_band(adv / 2 - 15, XH - 130, 175, 135, 175 - b, 135 - b, 0, 180) +
        rect(adv - sb - w - 15, 0, adv - sb - 15, XH - 125))
    adv = 280
    G['i'] = finish(adv,
        slab_v(adv / 2, 0, XH) +
        disc(adv / 2, XH + 155, w * 0.62))
    adv = 280
    G['j'] = finish(adv,
        rect(adv / 2 - w / 2 - 8, -60, adv / 2 + w / 2 - 8, XH) +
        arc_band(adv / 2 - 8 - 48, -60, 48 + w / 2, 85, 48, 85 - w, 180, 358) +
        disc(adv / 2 - 8, XH + 155, w * 0.62))
    adv = 560
    G['k'] = finish(adv,
        slab_v(sb + w / 2, 0, ASC) +
        quad((sb + w, 245), (sb + w + w * 1.1, 245), (adv - sb + 10, XH), (adv - sb + 10 - w * 1.1, XH)) +
        quad((sb + w, 245 - w * 1.1), (sb + w + w * 1.1, 245 - w * 1.1), (adv - sb + 15, 0), (adv - sb + 15 - w * 1.1, 0)))
    adv = 280
    G['l'] = finish(adv, slab_v(adv / 2, 0, ASC))
    adv = 900
    x1, x2, x3 = sb + w / 2, adv / 2, adv - sb - w / 2
    r1 = (x2 - x1) / 2 + w / 2
    r2 = (x3 - x2) / 2 + w / 2
    G['m'] = finish(adv,
        rect(x1, 0, x1 + w, XH - 125) +
        arc_band((x1 + x2) / 2 + w / 4, XH - 125, r1, 135, r1 - b, 135 - b, 0, 180) +
        rect(x2 - w / 2, 0, x2 + w / 2, XH - 125) +
        arc_band((x2 + x3) / 2 - w / 4, XH - 125, r2, 135, r2 - b, 135 - b, 0, 180) +
        rect(x3 - w, 0, x3, XH - 125))
    adv = 600
    G['n'] = finish(adv,
        slab_v(sb + w / 2, 0, XH - 125) +
        arc_band(adv / 2 - 15, XH - 125, 175, 135, 175 - b, 135 - b, 0, 180) +
        rect(adv - sb - w - 15, 0, adv - sb - 15, XH - 125))
    adv = 600
    G['o'] = finish(adv, ring(adv / 2, XH / 2, rx, ry, rx - b, ry - b))
    adv = 600
    G['p'] = finish(adv,
        slab_v(sb + w / 2, DESC, XH) +
        ring(sb + w / 2 + rx - b * 0.55, XH / 2, rx, ry, rx - b, ry - b))
    adv = 600
    G['q'] = finish(adv,
        slab_v(adv - sb - w / 2, DESC, XH) +
        ring(adv - sb - w / 2 - rx + b * 0.55, XH / 2, rx, ry, rx - b, ry - b))
    adv = 420
    G['r'] = finish(adv,
        slab_v(sb + w / 2, 0, XH) +
        arc_band(sb + w / 2 + 95, XH - 115, 125, 115, 125 - b, 115 - b, 0, 125))
    adv = 520
    cx = adv / 2
    G['s'] = finish(adv,
        arc_band(cx, 375, 130, 118, 130 - b, 118 - b, 12, 235) +
        arc_band(cx, 135, 142, 130, 142 - b, 130 - b, 125, -160))
    adv = 400
    G['t'] = finish(adv,
        rect(adv / 2 - w / 2, 65, adv / 2 + w / 2, 640) +
        slab_h(adv / 2 - 135, adv / 2 + 150, XH - 40, b / 2) +
        arc_band(adv / 2 + 85, 65, 90, 75, 90 - w, 75 - w, 270, 360))
    adv = 600
    G['u'] = finish(adv,
        rect(sb + 15, 125, sb + w + 15, XH) +
        arc_band(adv / 2 + 15, 125, 175, 135, 175 - b, 135 - b, 180, 360) +
        slab_v(adv - sb - w / 2 + 15, 125, XH))
    adv = 560
    G['v'] = finish(adv,
        quad((sb - t2 + 20, XH), (sb + t2 + 20, XH), (adv / 2 + t2, 0), (adv / 2 - t2, 0)) +
        quad((adv - sb - t2 - 20, XH), (adv - sb + t2 - 20, XH), (adv / 2 + t2, 0), (adv / 2 - t2, 0)))
    adv = 820
    G['w'] = finish(adv,
        quad((sb - t2 + 10, XH), (sb + t2 + 10, XH), (adv * 0.31 + t2, 0), (adv * 0.31 - t2, 0)) +
        quad((adv * 0.31 - t2, 0), (adv * 0.31 + t2, 0), (adv / 2 + t2, XH - 110), (adv / 2 - t2, XH - 110)) +
        quad((adv / 2 - t2, XH - 110), (adv / 2 + t2, XH - 110), (adv * 0.69 + t2, 0), (adv * 0.69 - t2, 0)) +
        quad((adv * 0.69 - t2, 0), (adv * 0.69 + t2, 0), (adv - sb + t2 - 10, XH), (adv - sb - t2 - 10, XH)))
    adv = 560
    G['x'] = finish(adv,
        quad((sb + 10 - t2 + 30, XH), (sb + 10 + t2 + 30, XH), (adv - sb - 10 + t2 - 30, 0), (adv - sb - 10 - t2 - 30, 0)) +
        quad((adv - sb - 10 - t2 - 30, XH), (adv - sb - 10 + t2 - 30, XH), (sb + 10 + t2 + 30, 0), (sb + 10 - t2 + 30, 0)))
    adv = 560
    G['y'] = finish(adv,
        quad((sb + 10 - t2 + 30, XH), (sb + 10 + t2 + 30, XH), (adv / 2 + t2 + 60, 40), (adv / 2 - t2 + 60, 40)) +
        quad((adv - sb - 10 - t2 - 30, XH), (adv - sb - 10 + t2 - 30, XH), (adv * 0.42 + t2, DESC), (adv * 0.42 - t2, DESC)))
    adv = 540
    G['z'] = finish(adv,
        slab_h(sb + 5, adv - sb - 5, XH - b / 2, b / 2) +
        slab_h(sb + 5, adv - sb - 5, b / 2, b / 2) +
        quad((adv - sb - 15, XH - b), (adv - sb + 25, XH - b), (sb + 45, b), (sb + 5, b)))

    # ——— digits ———
    adv = 620
    rxo, ryo = adv / 2 - sb, (CAP + 2 * OVER) / 2
    G['zero'] = finish(adv, ring(adv / 2, CAP / 2, rxo, ryo, rxo - b, ryo - b))
    adv = 420
    G['one'] = finish(adv,
        slab_v(adv / 2 + 25, 0, CAP) +
        quad((adv / 2 + 25 - w / 2, CAP - 165), (adv / 2 + 25 - w / 2, CAP), (adv / 2 + 25 + w / 2, CAP), (adv / 2 + 25 + w / 2, CAP - 165)) +
        (rect(adv / 2 + 25 - w / 2 - sw, 0, adv / 2 + 25 + w / 2 + sw, st) if serif else []))
    adv = 600
    G['two'] = finish(adv,
        arc_band(adv / 2, 520, 195, 195, 195 - b, 195 - b, 185, -15) +
        quad((adv / 2 + 30, 520), (adv / 2 + 30 + w * 1.15, 520), (sb + 130, 95), (sb + 130 - w * 1.15, 95)) +
        slab_h(sb - 5, adv - sb + 5, b / 2, b / 2))
    adv = 600
    G['three'] = finish(adv,
        arc_band(adv / 2 + 30, 520, 180, 185, 180 - b, 185 - b, 170, -75) +
        arc_band(adv / 2 + 25, 215, 215, 215, 215 - b, 215 - b, 95, -200))
    adv = 620
    G['four'] = finish(adv,
        quad((adv * 0.62 - t, CAP), (adv * 0.62 + t, CAP), (sb + 30 + t, 165), (sb + 30 - t, 165)) +
        slab_v(adv * 0.62, 0, CAP) +
        slab_h(sb - 10, adv - sb + 10, 165, b / 2))
    adv = 600
    G['five'] = finish(adv,
        slab_h(sb + 5, adv - sb + 5, CAP - b / 2, b / 2) +
        rect(sb + 5, 295, sb + 5 + w, CAP - b) +
        arc_band(adv / 2 - 5, 225, 215, 215, 215 - b, 215 - b, 150, 390))
    adv = 600
    G['six'] = finish(adv,
        ring(adv / 2 - 5, 215, 215, 215 + OVER, 215 - b, 215 + OVER - b) +
        arc_band(adv / 2 - 5, 215, 215, 215 + OVER, 215 - b, 215 + OVER - b, 60, 132) +
        quad((adv / 2 - 5 + 215 * math.cos(math.radians(132)) - w, 215 + 215 * math.sin(math.radians(132))),
             (adv / 2 - 5 + 215 * math.cos(math.radians(132)), 215 + 215 * math.sin(math.radians(132))),
             (adv / 2 - 5 + 30, CAP), (adv / 2 - 5 + 30 - w, CAP)))
    adv = 580
    G['seven'] = finish(adv,
        slab_h(sb - 5, adv - sb + 5, CAP - b / 2, b / 2) +
        quad((adv - sb - 40, CAP - b), (adv - sb + 60, CAP - b), (sb + 90, 0), (sb - 10, 0)))
    adv = 600
    G['eight'] = finish(adv,
        ring(adv / 2, 525, 165, 172, 165 - b, 172 - b) +
        ring(adv / 2, 210, 210, 215, 210 - b, 215 - b))
    adv = 600
    G['nine'] = finish(adv,
        ring(adv / 2 + 5, 485, 215, 215 + OVER, 215 - b, 215 + OVER - b) +
        arc_band(adv / 2 + 5, 485, 215, 215 + OVER, 215 - b, 215 + OVER - b, 240, 312) +
        quad((adv / 2 + 5 + 215 * math.cos(math.radians(240)), 485 + 215 * math.sin(math.radians(240))),
             (adv / 2 + 5 + 215 * math.cos(math.radians(240)) + w, 485 + 215 * math.sin(math.radians(240))),
             (adv / 2 + 5 + 30 + w, 0), (adv / 2 + 5 + 30, 0)))

    # ——— punctuation ———
    pr = w * 0.56
    G['space'] = finish(260, [])
    G['period'] = finish(300, disc(150, 65, pr))
    G['comma'] = finish(300,
        disc(150, 65, pr) +
        quad((150 - pr, 65), (150 + pr * 0.7, 30), (120, -110), (95, -105)))
    G['colon'] = finish(300, disc(150, 65, pr) + disc(150, XH - 65, pr))
    G['semicolon'] = finish(300,
        disc(150, XH - 65, pr) +
        disc(150, 65, pr) +
        quad((150 - pr, 65), (150 + pr * 0.7, 30), (120, -110), (95, -105)))
    G['exclam'] = finish(340,
        rect(170 - w * 0.55, 205, 170 + w * 0.55, CAP) + disc(170, 65, pr))
    G['question'] = finish(520,
        arc_band(260, 520, 175, 185, 175 - w * 1.1, 185 - w * 1.1, 250, 360 + 40) +
        rect(260 - w * 0.55, 225, 260 + w * 0.55, 385) +
        disc(260, 65, pr))
    G['quotesingle'] = finish(260, rect(130 - w * 0.5, CAP - 220, 130 + w * 0.5, CAP))
    G['quotedbl'] = finish(400,
        rect(115 - w * 0.5, CAP - 220, 115 + w * 0.5, CAP) +
        rect(285 - w * 0.5, CAP - 220, 285 + w * 0.5, CAP))
    G['parenleft'] = finish(400,
        arc_band(330, 250, 320, 560, 320 - w, 560 - w, 118, 242))
    G['parenright'] = finish(400,
        arc_band(70, 250, 320, 560, 320 - w, 560 - w, -62, 62))
    G['bracketleft'] = finish(380, rect(140 - w, -90, 140, 790) + rect(140 - w, 790 - w, 320, 790) + rect(140 - w, -90, 320, -90 + w))
    G['bracketright'] = finish(380, rect(240, -90, 240 + w, 790) + rect(60, 790 - w, 240 + w, 790) + rect(60, -90, 240 + w, -90 + w))
    G['braceleft'] = finish(400,
        arc_band(310, 520, 140, 175, 140 - w, 175 - w, 90, 235) +
        arc_band(310, -20, 140, 175, 140 - w, 175 - w, -55, 90) +
        rect(120 - w / 2, 250 - w / 2, 220, 250 + w / 2))
    G['braceright'] = finish(400,
        arc_band(90, 520, 140, 175, 140 - w, 175 - w, -55, 90) +
        arc_band(90, -20, 140, 175, 140 - w, 175 - w, 90, 235) +
        rect(180, 250 - w / 2, 280 + w / 2, 250 + w / 2))
    G['hyphen'] = finish(380, rect(70, 285, 310, 285 + b * 0.8))
    G['endash'] = finish(560, rect(60, 285, 500, 285 + b * 0.8))
    G['emdash'] = finish(900, rect(60, 285, 840, 285 + b * 0.8))
    G['slash'] = finish(460,
        quad((60, -60), (160, -60), (400, 760), (300, 760)))
    G['backslash'] = finish(460,
        quad((300, -60), (400, -60), (160, 760), (60, 760)))
    G['underscore'] = finish(560, rect(40, -95, 520, -95 + b * 0.8))
    G['equal'] = finish(600,
        rect(70, 330, 530, 330 + b * 0.85) + rect(70, 145, 530, 145 + b * 0.85))
    G['plus'] = finish(600,
        rect(70, 285, 530, 285 + b * 0.85) + rect(258, 100, 258 + b * 0.85, 470))
    G['less'] = finish(560,
        quad((450, 610), (450 - w * 1.1, 610 - 105), (120, 285 + b * 0.4), (120, 285 - b * 0.4)) +
        quad((120, 285 - b * 0.4), (120, 285 + b * 0.4), (450 - w * 1.1, -40 + 105), (450, -40)))
    G['greater'] = finish(560,
        quad((110, 610), (110 + w * 1.1, 610 - 105), (440, 285 + b * 0.4), (440, 285 - b * 0.4)) +
        quad((440, 285 - b * 0.4), (440, 285 + b * 0.4), (110 + w * 1.1, -40 + 105), (110, -40)))
    G['asterisk'] = finish(520,
        quad((260 - w * 0.32, 720), (260 + w * 0.32, 720), (260 + w * 0.32, 340), (260 - w * 0.32, 340)) +
        quad((260 - w * 0.32 - 165, 530 + 95), (260 + w * 0.32 - 165, 530 + 95), (260 + w * 0.32 + 165, 530 - 95), (260 - w * 0.32 + 165, 530 - 95)) +
        quad((260 - w * 0.32 + 165, 530 + 95), (260 + w * 0.32 + 165, 530 + 95), (260 + w * 0.32 - 165, 530 - 95), (260 - w * 0.32 - 165, 530 - 95)))
    G['numbersign'] = finish(640,
        quad((210 - t, 760), (210 + t, 760), (165 + t, -60), (165 - t, -60)) +
        quad((430 - t, 760), (430 + t, 760), (385 + t, -60), (385 - t, -60)) +
        rect(60, 420, 580, 420 + b * 0.75) + rect(60, 175, 580, 175 + b * 0.75))
    G['percent'] = finish(720,
        ring(185, 565, 150, 150, 150 - w, 150 - w) +
        ring(535, 135, 150, 150, 150 - w, 150 - w) +
        quad((560, 730), (655, 730), (160, -30), (65, -30)))
    G['ampersand'] = finish(700,
        arc_band(250, 520, 150, 150, 150 - b, 150 - b, 30, 280) +
        arc_band(320, 210, 210, 210, 210 - b, 210 - b, 100, 425) +
        quad((458, 240), (502, 320), (702, 200), (658, 120)))
    G['at'] = finish(860,
        ring(430, 340, 380, 355, 380 - w * 0.9, 355 - w * 0.9) +
        ring(430, 340, 215, 205, 215 - w, 205 - w) +
        rect(430 + 215 - w, 145, 430 + 215, 545))
    G['dollar'] = finish(620,
        arc_band(310, 520, 185, 175, 185 - b, 175 - b, 10, 235) +
        arc_band(310, 185, 200, 190, 200 - b, 190 - b, 125, -163) +
        rect(310 - w * 0.38, -65, 310 + w * 0.38, 765))
    G['bar'] = finish(300, rect(150 - w * 0.35, -130, 150 + w * 0.35, 830))
    G['asciitilde'] = finish(620,
        arc_band(195, 335, 105, 85, 105 - w * 0.75, 85 - w * 0.75, 20, 160) +
        arc_band(425, 335, 105, 85, 105 - w * 0.75, 85 - w * 0.75, 200, 340))
    G['grave'] = finish(340,
        quad((115, 830), (225, 830), (155, 620), (115, 635)))
    G['degree'] = finish(340, ring(170, 600, 105, 105, 105 - w * 0.8, 105 - w * 0.8))
    G['sterling'] = finish(600,
        arc_band(320, 475, 165, 175, 165 - b, 175 - b, -85, 200) +
        rect(185, 105, 185 + w * 0.9, 620) +
        slab_h(60, 520, 105 + b * 0.4, b * 0.5))

    # ——— symbols the interface ships ———
    G['ellipsis'] = finish(900, disc(150, 65, pr) + disc(450, 65, pr) + disc(750, 65, pr))
    G['periodcentered'] = finish(340, disc(170, 285, pr * 1.05))
    G['bullet'] = finish(460, disc(230, 285, pr * 1.45))
    G['minus'] = finish(620, rect(60, 285, 560, 285 + b * 0.8))
    G['multiply'] = finish(560,
        bar2(130, 130, 430, 430, b * 0.85) +
        bar2(430, 130, 130, 430, b * 0.85))
    G['divide'] = finish(600,
        rect(70, 285, 530, 285 + b * 0.8) +
        disc(300, 470, pr) + disc(300, 100, pr))
    G['plusminus'] = finish(600,
        rect(70, 355, 530, 355 + b * 0.85) +
        rect(278, 170, 278 + b * 0.85, 540) +
        rect(70, 60, 530, 60 + b * 0.85))
    G['greaterequal'] = finish(560, G['greater'][1] + rect(110, 55, 460, 55 + b * 0.8))
    G['lessequal'] = finish(560, G['less'][1] + rect(110, 55, 460, 55 + b * 0.8))
    G['notequal'] = finish(600, G['equal'][1] + bar2(215, 75, 385, 505, b * 0.8))
    G['arrowright'] = finish(760,
        rect(60, 285 - b * 0.45, 500, 285 + b * 0.45) +
        tri((480, 460), (480, 110), (720, 285)))
    G['arrowleft'] = finish(760,
        rect(260, 285 - b * 0.45, 700, 285 + b * 0.45) +
        tri((280, 460), (280, 110), (40, 285)))
    G['arrowup'] = finish(560,
        rect(252 - b * 0.45, 120, 252 + b * 0.45, 560) +
        tri((77, 540), (427, 540), (252, 820)))
    G['arrowdown'] = finish(560,
        rect(252 - b * 0.45, 120, 252 + b * 0.45, 560) +
        tri((77, 140), (427, 140), (252, -140)))
    G['checkmark'] = finish(660,
        bar2(90, 300, 250, 120, b * 0.95) +
        bar2(235, 135, 580, 570, b * 0.95))
    G['triangleright'] = finish(420, tri((130, 430), (130, 140), (360, 285)))
    G['diamond'] = finish(620,
        [_norm([(310, 585), (560, 285), (310, -15), (60, 285)]),
         _norm([(310, 445), (435, 285), (310, 125), (185, 285)])[::-1]])
    G['quoteleft'] = finish(280, bar2(145, 625, 235, 830, 95))
    G['quoteright'] = finish(280, bar2(235, 625, 145, 830, 95))
    G['quotedblleft'] = finish(440,
        bar2(95, 625, 185, 830, 95) + bar2(255, 625, 345, 830, 95))
    G['quotedblright'] = finish(440,
        bar2(185, 625, 95, 830, 95) + bar2(345, 625, 255, 830, 95))
    G['euro'] = finish(640,
        arc_band(350, 350, 245, 300, 245 - b, 300 - b, -55, 215) +
        rect(115, 385, 565, 385 + b * 0.7) +
        rect(115, 195, 565, 195 + b * 0.7))
    G['yen'] = finish(G['Y'][0], G['Y'][1] +
        rect(155, 355, 465, 355 + b * 0.75) +
        rect(155, 185, 465, 185 + b * 0.75))
    G['copyright'] = finish(760,
        ring(380, 350, 305, 305, 305 - b * 0.85, 305 - b * 0.85) +
        arc_band(380, 350, 168, 168, 168 - b * 0.9, 168 - b * 0.9, 45, 315))
    G['registered'] = finish(760,
        ring(380, 350, 305, 305, 305 - b * 0.85, 305 - b * 0.85) +
        rect(312, 205, 312 + b * 0.9, 500) +
        arc_band(398, 438, 108, 108, 108 - b * 0.9, 108 - b * 0.9, -90, 120))
    G['trademark'] = finish(920,
        rect(60, 430, 300, 430 + b * 0.55) +
        rect(158 - b * 0.28, 240, 158 + b * 0.28, 430) +
        rect(395, 240, 395 + b * 0.55, 620) +
        bar2(395, 620, 505, 330, b * 0.55) +
        bar2(505, 330, 615, 620, b * 0.55) +
        rect(615, 240, 615 + b * 0.55, 620))
    G['Oslash'] = finish(G['O'][0],
        G['O'][1] + bar2(55, -55, G['O'][0] - 55, CAP + 55, b * 0.72))
    G['oslash'] = finish(G['o'][0],
        G['o'][1] + bar2(45, -55, G['o'][0] - 45, XH + 55, b * 0.72))

    # ——— accents: one mark table composed over the base glyphs ———
    def mark(kind, cx, y0):
        if kind == 'acute':
            return quad((cx - 115, y0), (cx - 115 + w * 0.8, y0),
                        (cx + 115, y0 + 185), (cx + 115 - w * 0.8, y0 + 185))
        if kind == 'grave':
            return quad((cx - 115, y0 + 185), (cx - 115 + w * 0.8, y0 + 185),
                        (cx + 115, y0), (cx + 115 - w * 0.8, y0))
        if kind == 'circumflex':
            return (bar2(cx - 130, y0, cx - 5, y0 + 185, w * 0.62) +
                    bar2(cx - 5, y0 + 185, cx + 130, y0, w * 0.62))
        if kind == 'diaeresis':
            return disc(cx - 115, y0 + 85, w * 0.55) + disc(cx + 115, y0 + 85, w * 0.55)
        if kind == 'tilde':
            return (arc_band(cx - 105, y0 + 95, 105, 80, 105 - w * 0.75, 80 - w * 0.75, 20, 160) +
                    arc_band(cx + 105, y0 + 95, 105, 80, 105 - w * 0.75, 80 - w * 0.75, 200, 340))
        if kind == 'ring':
            return ring(cx, y0 + 95, 105, 105, 105 - w * 0.75, 105 - w * 0.75)
        if kind == 'cedilla':
            return quad((cx - 55, -55), (cx + 55, -55), (cx + 75, -170), (cx - 25, -155))
        raise ValueError(kind)

    CAPY, LOWY = 745, 560

    def with_mark(base, kind, upper):
        adv, cont = G[base]
        if base == 'i':
            cont = slab_v(adv / 2, 0, XH)   # accents replace the tittle
        y0 = CAPY if upper else LOWY
        return (adv, cont + mark(kind, adv / 2, y0))

    combos = COMBOS
    for base, marks in combos.items():
        upper = base.isupper()
        for kind, ch in marks:
            G[base + kind] = with_mark(base, kind, upper)

    return G


# accents composed over base glyphs: base -> [(mark, character)]
COMBOS = {
    'A': [('grave', 'À'), ('acute', 'Á'), ('circumflex', 'Â'), ('tilde', 'Ã'),
          ('diaeresis', 'Ä'), ('ring', 'Å')],
    'C': [('cedilla', 'Ç')],
    'E': [('grave', 'È'), ('acute', 'É'), ('circumflex', 'Ê'), ('diaeresis', 'Ë')],
    'I': [('grave', 'Ì'), ('acute', 'Í'), ('circumflex', 'Î'), ('diaeresis', 'Ï')],
    'N': [('tilde', 'Ñ')],
    'O': [('grave', 'Ò'), ('acute', 'Ó'), ('circumflex', 'Ô'), ('tilde', 'Õ'),
          ('diaeresis', 'Ö')],
    'U': [('grave', 'Ù'), ('acute', 'Ú'), ('circumflex', 'Û'), ('diaeresis', 'Ü')],
    'Y': [('acute', 'Ý')],
    'a': [('grave', 'à'), ('acute', 'á'), ('circumflex', 'â'), ('tilde', 'ã'),
          ('diaeresis', 'ä'), ('ring', 'å')],
    'c': [('cedilla', 'ç')],
    'e': [('grave', 'è'), ('acute', 'é'), ('circumflex', 'ê'), ('diaeresis', 'ë')],
    'i': [('grave', 'ì'), ('acute', 'í'), ('circumflex', 'î'), ('diaeresis', 'ï')],
    'n': [('tilde', 'ñ')],
    'o': [('grave', 'ò'), ('acute', 'ó'), ('circumflex', 'ô'), ('tilde', 'õ'),
          ('diaeresis', 'ö')],
    'u': [('grave', 'ù'), ('acute', 'ú'), ('circumflex', 'û'), ('diaeresis', 'ü')],
    'y': [('acute', 'ý'), ('diaeresis', 'ÿ')],
}

# unicode mapping: glyph name -> character
CMAP = {
    'space': ' ', 'period': '.', 'comma': ',', 'colon': ':', 'semicolon': ';',
    'exclam': '!', 'question': '?', 'quotesingle': "'", 'quotedbl': '"',
    'parenleft': '(', 'parenright': ')', 'bracketleft': '[', 'bracketright': ']',
    'braceleft': '{', 'braceright': '}', 'hyphen': '-', 'endash': '–',
    'emdash': '—', 'slash': '/', 'backslash': '\\', 'underscore': '_',
    'equal': '=', 'plus': '+', 'less': '<', 'greater': '>', 'asterisk': '*',
    'numbersign': '#', 'percent': '%', 'ampersand': '&', 'at': '@',
    'dollar': '$', 'bar': '|', 'asciitilde': '~', 'grave': '`', 'degree': '°',
    'sterling': '£', 'ellipsis': '…', 'periodcentered': '·', 'bullet': '•',
    'minus': '−', 'multiply': '×', 'divide': '÷', 'plusminus': '±',
    'greaterequal': '≥', 'lessequal': '≤', 'notequal': '≠',
    'arrowright': '→', 'arrowleft': '←', 'arrowup': '↑', 'arrowdown': '↓',
    'checkmark': '✓', 'triangleright': '▸', 'diamond': '◇',
    'quoteleft': '‘', 'quoteright': '’',
    'quotedblleft': '“', 'quotedblright': '”',
    'euro': '€', 'yen': '¥', 'copyright': '©', 'registered': '®',
    'trademark': '™', 'Oslash': 'Ø', 'oslash': 'ø',
    'zero': '0', 'one': '1', 'two': '2', 'three': '3', 'four': '4',
    'five': '5', 'six': '6', 'seven': '7', 'eight': '8', 'nine': '9',
}
for base, marks in COMBOS.items():
    for kind, ch in marks:
        CMAP[base + kind] = ch
for c in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ':
    CMAP[c] = c
for c in 'abcdefghijklmnopqrstuvwxyz':
    CMAP[c] = c


def draw_glyph(contours):
    pen = TTGlyphPen(None)
    for contour in contours:
        if not contour:
            continue
        pen.moveTo(contour[0])
        for pt in contour[1:]:
            pen.lineTo(pt)
        pen.closePath()
    return pen.glyph()


ITALIC_SLANT = math.tan(math.radians(10))

def make_font(family, style, weight, w, b, serif, outdir):
    glyphs = build_glyphs(w, b, serif)
    if style == 'Italic':
        # oblique of the shared skeleton; parallel shear keeps stem gaps intact
        glyphs = {name: (adv, [[(x + y * ITALIC_SLANT, y) for (x, y) in c] for c in cont])
                  for name, (adv, cont) in glyphs.items()}
    glyph_order = ['.notdef'] + sorted(glyphs.keys())
    glyf = {}
    hmtx = {}
    notdef_pen = TTGlyphPen(None)
    for contour in rect(60, -10, 640, 710) + rect(120, 50, 580, 650)[::-1]:
        notdef_pen.moveTo(contour[0])
        for pt in contour[1:]:
            notdef_pen.lineTo(pt)
        notdef_pen.closePath()
    glyf['.notdef'] = notdef_pen.glyph()
    hmtx['.notdef'] = (700, 60)
    for name, (adv, contours) in glyphs.items():
        glyf[name] = draw_glyph(contours)
        hmtx[name] = (adv, sb_of(name, adv))
    cmap = {}
    for name, ch in CMAP.items():
        if name in glyphs:
            cmap[ord(ch)] = name
    fb = FontBuilder(UPM, isTTF=True)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyf)
    fb.setupHorizontalMetrics(hmtx)
    fb.setupHorizontalHeader(ascent=950, descent=-300)
    ps = f"{family.replace(' ', '')}-{style}"
    fb.setupNameTable({
        'familyName': family,
        'styleName': style,
        'uniqueFontIdentifier': f"1.000;SELFIMPULSE;{ps}",
        'fullName': f"{family} {style}",
        'psName': ps,
        'version': "Version 1.000",
        'copyright': "Copyright 2026 SelfImpulse. Pulsidian is drawn from scratch for this product.",
        'licenseDescription': "Licensed under the SIL Open Font License 1.1. No Reserved Font Name.",
    })
    fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, sTypoLineGap=0,
                usWinAscent=950, usWinDescent=300, usWeightClass=weight,
                usWidthClass=5, achVendID='SLFP', fsType=0)
    fb.setupPost()
    ttf_path = os.path.join(outdir, f"{ps}.ttf")
    fb.save(ttf_path)
    font = TTFont(ttf_path)
    font.flavor = 'woff2'
    font.save(os.path.join(outdir, f"{ps}.woff2"))
    return ttf_path


def sb_of(name, adv):
    if name == 'space':
        return 0
    return 50


# ——— specimen rendering ———

def render_specimen(outdir, paths):
    from PIL import Image, ImageDraw, ImageFont
    W = 1400
    img = Image.new('RGB', (W, 2600), (12, 9, 10))
    d = ImageDraw.Draw(img)

    def line(font_path, text, size, xy, fill=(242, 241, 238)):
        f = ImageFont.truetype(font_path, size)
        d.text(xy, text, font=f, fill=fill)
        return xy[1] + int(size * 1.35)

    y = 40
    y = line(paths['sans-r'], 'Pulsidian Sans', 44, (50, y))
    for key, label in [('sans-r', 'Regular 400'), ('sans-m', 'Medium 500'),
                       ('sans-sb', 'SemiBold 600'), ('sans-b', 'Bold 700')]:
        y = line(paths[key], f'{label} — Sessions, routines, workforce — done in 48h', 28, (50, y))
    y += 20
    y = line(paths['serif-r'], 'Pulsidian Serif', 44, (50, y))
    for key, label in [('serif-r', 'Regular 400'), ('serif-m', 'Medium 500'),
                       ('serif-sb', 'SemiBold 600'), ('serif-i', 'Italic 400')]:
        y = line(paths[key], f'{label} — The impulse that starts the work; the spark that keeps it.', 28, (50, y))
    y = line(paths['display-sb'], 'Pulsidian Serif Display — SemiBold', 44, (50, y))
    y += 20
    y = line(paths['sans-r'], 'ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz', 32, (50, y))
    y = line(paths['sans-r'], '0123456789 € £ $ % & @ # + = < > ~ * ( ) [ ] { }', 32, (50, y))
    y = line(paths['serif-r'], 'ÀÁÂÃÄÅ Ç ÈÉÊË ÌÍÎÏ Ñ ÒÓÔÕÖ Ø ÙÚÛÜ Ý — àáâãäå ç èéêë ìíîï ñ òóôõö ø ùúûü ýÿ', 30, (50, y))
    y = line(paths['sans-r'], '… · • × ÷ ± ≥ ≤ ≠ → ← ↑ ↓ ✓ ▸ ◇ ‘single’ “double” © ® ™', 30, (50, y))
    y = line(paths['serif-i'], 'Italic asides — “Müller & Sørensen, #5 — 100% done.”', 30, (50, y))
    y += 16
    y = line(paths['sans-r'], '12px UI: Sessions Home Workforce Needs you — done 48h', 20, (50, y))
    y = line(paths['sans-r'], '16px UI: Sessions Home Workforce Needs you — done 48h', 24, (50, y))
    y = line(paths['sans-sb'], '24px UI: Sessions Home Workforce Needs you — done 48h', 32, (50, y))
    y = line(paths['serif-r'], '24px answer: the ledger records what fell, and what can be rewound.', 32, (50, y))
    y += 36
    img = img.crop((0, 0, W, min(2600, y + 40)))
    img.save(os.path.join(outdir, 'specimen.png'))

    # zoomed glyph sheet for QA
    for label, key in [('sans', 'sans-r'), ('sans-bold', 'sans-b'),
                       ('serif', 'serif-r'), ('serif-italic', 'serif-i')]:
        fp = paths[key]
        chars = list('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
                     '.,:;!?()[]-–—/&@#$%*+=<>~_|…·•×÷±≥≤≠→←↑↓✓▸◇“”‘’©®™ÀÉÎÕÜñçø')
        cell, cols = 110, 13
        rowsn = (len(chars) + cols - 1) // cols
        sheet = Image.new('RGB', (cols * cell, rowsn * cell), (12, 9, 10))
        sd = ImageDraw.Draw(sheet)
        f = ImageFont.truetype(fp, 72)
        for i, ch in enumerate(chars):
            x0 = (i % cols) * cell
            y0 = (i // cols) * cell
            sd.text((x0 + 18, y0 + 12), ch, font=f, fill=(242, 241, 238))
        sheet.save(os.path.join(outdir, f'sheet-{label}.png'))


def main():
    out = HERE
    jobs = [
        ('Pulsidian Sans', 'Regular', 400, 82, 82, False),
        ('Pulsidian Sans', 'Medium', 500, 97, 95, False),
        ('Pulsidian Sans', 'SemiBold', 600, 110, 106, False),
        ('Pulsidian Sans', 'Bold', 700, 122, 118, False),
        ('Pulsidian Serif', 'Regular', 400, 82, 82, True),
        ('Pulsidian Serif', 'Medium', 500, 97, 95, True),
        ('Pulsidian Serif', 'SemiBold', 600, 110, 106, True),
        ('Pulsidian Serif', 'Italic', 400, 82, 82, True),
        ('Pulsidian Serif Display', 'SemiBold', 600, 110, 106, True),
    ]
    keys = ['sans-r', 'sans-m', 'sans-sb', 'sans-b',
            'serif-r', 'serif-m', 'serif-sb', 'serif-i', 'display-sb']
    paths = {}
    for key, (family, style, weight, w, b, serif) in zip(keys, jobs):
        paths[key] = make_font(family, style, weight, w, b, serif, out)
    render_specimen(out, paths)
    print('built:', ', '.join(os.path.basename(p) for p in paths.values()),
          '+ specimen.png + sheets')


if __name__ == '__main__':
    main()
