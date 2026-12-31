#!/usr/bin/env python3
"""Draws the pictures the visualization library's materials are laid with (docs/architecture/presentation-visuals.md).

  textures.py <spec.json> <folder> [only,these]     spec: { "<name>": { "draw": "shingles", ...options } }

Each picture is one repeat, exactly `w` x `h` feet, and meets itself on all four sides. The top of a picture is up the
slope. `<name>.avif` is the color; with "relief": true, `<name>.normal.avif` beside it is how it catches the light. A drawing
with a `blend` (from palette.py: [[hex, share], ...]) has its own colors; one without is gray and takes the color chosen
(`tint`). Prints one JSON line per picture: name, w, h, tint, bytes, average color.

Needs numpy and pillow. Same spec, same picture: every random choice comes from the name (or `seed`).
"""
import json, os, sys, zlib
import numpy as np
from multiprocessing import Pool
from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
rgb = lambda value: np.array([int(value[i:i + 2], 16) for i in (1, 3, 5)], float) / 255
mix = lambda a, b, t: a + (b - a) * t
def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)

class Sheet:
    """One repeat: pixels, feet, and noise that wraps around."""
    def __init__(self, name, o, w, h, px=None):
        self.w, self.h, self.o = float(w), float(h), o
        scale = px or o.get("px") or min(1024 / self.w, 1024 / self.h)
        self.W, self.H = max(16, round(self.w * scale)), max(16, round(self.h * scale))
        self.sx, self.sy = self.W / self.w, self.H / self.h
        self.rnd = np.random.default_rng(o.get("seed", zlib.crc32(name.encode())))
        self.y, self.x = np.mgrid[0:self.H, 0:self.W].astype(float)
        self.fx, self.fy = (self.x + .5) / self.sx, (self.y + .5) / self.sy   # feet from the left, feet from the top
        self.height = np.zeros((self.H, self.W))
    def noise(self, size_x, size_y=None, octaves=1):
        """Even noise about 0, 1 wide; features about size_x by size_y feet."""
        out = np.zeros((self.H, self.W)); fx, fy = np.fft.fftfreq(self.W, 1 / self.W)[None] / self.w, np.fft.fftfreq(self.H, 1 / self.H)[:, None] / self.h   # cycles per foot
        for i in range(octaves):
            sx, sy = size_x / 2 ** i, (size_y or size_x) / 2 ** i
            field = np.fft.ifft2(np.fft.fft2(self.rnd.standard_normal((self.H, self.W))) * np.exp(-((fx * sx) ** 2 + (fy * sy) ** 2) * 2.2)).real
            out += field / (field.std() + 1e-9) / 1.7 ** i
        return out / (out.std() + 1e-9)
    def grain(self): return self.rnd.standard_normal((self.H, self.W))
    def rank(self, field):
        """0..1 by order, so shares come out as asked."""
        flat = field.ravel(); out = np.empty(flat.size); out[np.argsort(flat, kind="stable")] = np.linspace(0, 1, flat.size, endpoint=False); return out.reshape(field.shape)
    def pick(self, where):
        """The blend's color at a place 0..1, dark to light, without hard edges."""
        chips = sorted(((rgb(c), s) for c, s in self.o["blend"]), key=lambda item: item[0] @ [.3, .59, .11])
        shares = np.array([s for _, s in chips], float); shares /= shares.sum()
        at = np.cumsum(shares) - shares / 2; colors = np.array([c for c, _ in chips])
        return np.stack([np.interp(where, at, colors[:, i]) for i in range(3)], -1)
    def base(self, where, gray=.86, wide=.10):
        """The blend, or a gray to be tinted that varies about as much."""
        if self.o.get("blend"): return self.pick(np.clip(where, 0, 1))
        return np.repeat((gray + (where - .5) * wide * 2)[..., None], 3, 2)
    def cuts(self, low, high, total=None):
        """Widths between low and high feet that add up to one repeat: their left sides."""
        total = total or self.w; widths = []
        while sum(widths) < total: widths.append(self.rnd.uniform(low, high))
        widths = np.array(widths) * total / sum(widths); return np.concatenate([[0], np.cumsum(widths)[:-1]]), widths
    def rows(self, courses): return self.fy * courses / self.h, self.h / courses

def lit(color, amount): return np.clip(color * amount[..., None], 0, 1)
def columns(s, starts, widths, shift):
    """Which piece each column of pixels is in, how far across it, and feet to its nearer side."""
    x = (s.fx[0] - shift) % s.w; at = np.searchsorted(starts, x, side="right") - 1
    return at, (x - starts[at]) / widths[at], np.minimum(x - starts[at], starts[at] + widths[at] - x)

# ------------------------------------------------------------------------------------------------ roofs
def shingles(s):
    """Laminated asphalt: teeth of random width over a darker layer. style: laminate, shake, tab (three-tab), old."""
    o = s.o; courses = o.get("courses", 8); row, each = s.rows(courses); r = np.floor(row).astype(int); down = row - r
    style = o.get("style", "laminate"); old = o.get("old", False)
    chips = s.noise(o.get("chip", .17), o.get("chip", .17) * .42, 2); piece = np.zeros_like(chips); tooth = np.ones_like(chips); side = np.full_like(chips, 9.)
    for k in range(courses):
        here = r[:, 0] == k
        if style == "tab":
            n = round(s.w); starts = np.arange(n) * s.w / n; widths = np.full(n, s.w / n); at, _, near = columns(s, starts, widths, (k % 2) * .5 + (k % 3) * .02); up = np.ones(n)
        else:
            low, high = (.5, 1.05) if style == "shake" else (.3, .82)
            starts, widths = s.cuts(low, high); n = len(starts); at, _, near = columns(s, starts, widths, s.rnd.uniform(0, s.w)); up = (np.arange(n) % 2 == 0).astype(float)
            if style == "shake": up = s.rnd.choice([1., .8, .45], n, p=[.45, .3, .25])
        piece[here] = (s.rnd.uniform(-1, 1, n))[at]; tooth[here] = up[at]; side[here] = near
    where = s.rank(chips * .62 + piece * o.get("pieces", .42) + s.grain() * .7)
    color = s.base(where, .82, .16)
    light = 1 + s.grain() * o.get("grain", .075)
    light *= mix(o.get("under", .74), 1, tooth)                                                  # the layer under the teeth is darker
    deep = np.where(tooth > .5, .035, .06) * (1.6 if style == "shake" else 1)
    light *= mix(.42, 1, smooth(0, deep, down * each))                                           # shade under the course above
    light *= mix(1, .72, smooth(each - .03, each - .004, down * each))                           # the cut edge
    if style != "tab": light *= mix(1 - .32 * (tooth > .5), 1, smooth(0, .018, side))
    else: light *= np.where((side < .013) & (down < .98), .35, 1)
    if old:
        streak = smooth(.2, 1.6, s.noise(.35, 5)); light *= 1 - .38 * streak
        bare = smooth(1.35, 1.75, s.noise(.22, .1) + (down > .72) * .6); color = mix(color, rgb("#2e2a27"), bare[..., None] * .85)
    s.height = down * .02 + tooth * .012 + s.grain() * .0012
    return lit(color, light)

def slabs(s):
    """Slate, flat tile, wood shake, stone-coated shake: separate pieces in courses. grain: cleft, wood, granule, none."""
    o = s.o; courses = o.get("courses", 6); row, each = s.rows(courses); r = np.floor(row).astype(int); down = row - r
    low, high = o.get("widths", [.8, 1.05]); gap = o.get("gap", .02); grain = o.get("grain", "cleft"); piece = np.zeros_like(row); near = np.zeros_like(row); drop = np.zeros_like(row)
    for k in range(courses):
        here = r[:, 0] == k
        if low == high: n = round(s.w / low); starts = np.arange(n) * s.w / n; widths = np.full(n, s.w / n); at, _, side = columns(s, starts, widths, (k % 2) * s.w / n * o.get("offset", .5))
        else: starts, widths = s.cuts(low, high); n = len(starts); at, _, side = columns(s, starts, widths, s.rnd.uniform(0, s.w))
        piece[here] = s.rnd.uniform(-1, 1, n)[at]; near[here] = side; drop[here] = (s.rnd.uniform(0, o.get("uneven", 0), n))[at]
    down_ft = down * each; butt = each - drop                                                     # a short piece shows the one below
    if grain == "wood": fine = s.noise(.035, 1.4, 2) * .8 + s.noise(.5, .5) * .3
    elif grain == "granule": fine = s.noise(.12, .3) * .5 + s.grain() * .7
    elif grain == "cleft": fine = s.noise(.5, .25, 4)
    else: fine = s.noise(.8, .8, 2) * .4
    where = s.rank(piece * o.get("pieces", 1.6) + fine * o.get("fine", .5) + s.grain() * .12)
    color = s.base(where, .84, o.get("wide", .13)); light = 1 + fine * o.get("mark", .045) + s.grain() * (.07 if grain == "granule" else .02)
    light *= mix(o.get("shade", .4), 1, smooth(0, o.get("deep", .07), down_ft)) * np.where(down_ft > butt, .5, 1) * mix(1, .78, smooth(-.05, -.005, down_ft - butt))
    light *= mix(o.get("joint", .28), 1, smooth(gap * .4, gap * .4 + .012, near))
    s.height = np.where(down_ft > butt, 0, down * .045) * smooth(0, gap, near) + fine * .0022
    return lit(color, light)

def barrel(s):
    """S and barrel tile: round across, lapped down the slope."""
    o = s.o; across, courses = o.get("across", 4), o.get("courses", 3); row, each = s.rows(courses); r = np.floor(row).astype(int); down = row - r
    k = s.fx * across / s.w; tile = np.floor(k).astype(int); t = k - tile; crown = o.get("crown", .62); one = s.w / across
    arch = np.where(t < crown, np.sqrt(np.clip(1 - (2 * t / crown - 1) ** 2, 0, 1)), -.42 * np.sin(np.pi * (t - crown) / (1 - crown)))
    slope = np.gradient(arch * one * crown / 2 * .9, 1 / s.sx, axis=1)
    piece = s.rnd.uniform(-1, 1, (courses, across))[r, tile % across]
    where = s.rank(piece * o.get("pieces", 1.1) + s.noise(.25, .5, 3) * .3 + s.grain() * .15); color = s.base(where, .82, .14)
    light = np.clip((.6 + slope * -.26 + .38 * np.sqrt(1 / (1 + slope ** 2))), .25, 1.15) * (1 + s.grain() * .03)
    light *= np.where(arch < 0, .62, 1) * mix(.38, 1, smooth(0, .11 + .05 * np.clip(arch, 0, 1), down * each)) * mix(1, .8, smooth(each - .05, each - .01, down * each))
    s.height = arch * .12 + down * .04; return lit(color, light)

def sheet(s):
    """A plain membrane with a seam every repeat: TPO, PVC, EPDM; laps for granule cap sheet."""
    o = s.o; laps = o.get("laps", 1); row, each = s.rows(laps); down = (row - np.floor(row)) * each
    soft = s.noise(1.6, 1.6, 3); fine = s.grain()
    color = s.base(s.rank(s.noise(.1, .1, 2) + fine), .93, o.get("wide", .03)) if o.get("granules") else np.repeat((np.full_like(row, .93) + soft * .008)[..., None], 3, 2)
    if o.get("base") : color = color / .93 * rgb(o["base"])
    light = 1 + fine * (.08 if o.get("granules") else .008); seam = o.get("seam", .17)
    light *= np.where(down < seam, .965, 1) * mix(.62, 1, smooth(0, .035, down)) * mix(1, .93, np.exp(-((down - seam) / .012) ** 2))
    s.height = (down < seam) * .006 + soft * .0006; return lit(color, light)

def boards(s):
    """4 ft boards in staggered rows: insulation, cover board, cement board. print, ink, base."""
    o = s.o; rows = o.get("rows", 2); row, each = s.rows(rows); r = np.floor(row).astype(int); long = o.get("long", 8.); x = (s.fx + (r % 2) * long / 2) % long
    near = np.minimum(np.minimum((row - r) * each, each - (row - r) * each), np.minimum(x, long - x)); base = rgb(o.get("base", "#d9d4c4"))
    color = np.ones((s.H, s.W, 3)) * base * (1 + (s.noise(.06, .06) * .015 + s.noise(1.2, .8) * .012 + s.grain() * o.get("grain", .02))[..., None])
    color = printed(s, color, each)
    if o.get("fasteners"):
        fx, fy = (x + 1) % 2 - 1, ((row - r) * each + .67) % 1.333 - .667; d = np.hypot(fx, fy); plate = smooth(.128, .12, d); color = mix(color, np.array([.72, .74, .77]) * (1 - .3 * smooth(.05, .03, d))[..., None], plate[..., None])
    if o.get("nails"):                                                                              # rows of nails: [feet between rows, feet between nails]
        a, b = o["nails"]; fx, fy = (x + a / 2) % a - a / 2, ((row - r) * each + b / 2) % b - b / 2; d = np.hypot(fx, fy); color = mix(color, np.array([.56, .58, .6]), (smooth(.026, .018, d) * .95)[..., None]); color *= (1 - .3 * smooth(.05, .02, np.hypot(fx - .006, fy - .014)) * (d > .02))[..., None]
    s.height = (near < .015) * -.02; return lit(color, mix(.35, 1, smooth(.004, .02, near)))

def printed(s, color, each):
    """The maker's name along the sheet, as it is printed on the real one, straight through the repeat."""
    o = s.o; words = o.get("print")
    if not words: return color
    tall = max(8, round(o.get("letters", .3) * s.sy)); font = ImageFont.truetype(o.get("font", FONT), tall); lay = Image.new("L", (s.W, s.H), 0); draw = ImageDraw.Draw(lay)
    lines = o.get("lines", 1); wide = draw.textlength(words, font=font); times = max(1, round(s.W / (wide * o.get("spacing", 1.6)))); gap = s.W / times
    if wide > gap: font = ImageFont.truetype(o.get("font", FONT), max(6, int(tall * gap / wide * .94))); wide = draw.textlength(words, font=font)
    n = round(s.h / each) * lines
    for i in range(n):
        y = (i + .5) * s.H / n
        for k in range(-1, times + 1): draw.text((k * gap + (i % 2) * gap / 2 + (gap - wide) / 2, y), words, font=font, fill=255, anchor="lm")
    lay = np.asarray(lay.filter(ImageFilter.GaussianBlur(.5)), float) / 255 * o.get("ink_strength", .82)
    return mix(color, rgb(o.get("ink", "#22262b")), lay[..., None])

def roll(s):
    """Underlayment, leak barrier, house wrap: a lapped sheet with its print. weave, wrinkles, granules, nail lines."""
    o = s.o; laps = o.get("laps", 1); row, each = s.rows(laps); down = (row - np.floor(row)) * each; base = rgb(o.get("base", "#8f979f")); fine = s.grain()
    color = np.ones((s.H, s.W, 3)) * base
    if o.get("blend"): color = s.pick(s.rank(s.noise(.06, .06) + fine))
    color *= (1 + s.noise(2.2, .7, 3) * o.get("wrinkle", .018) + fine * (.09 if o.get("granules") else .014))[..., None]
    if o.get("weave", not o.get("granules")): color *= (1 + .018 * np.sign(np.sin(s.x * 1.57)) * np.sign(np.sin(s.y * 1.57)))[..., None]
    color = printed(s, color, each)
    for at in o.get("guides", []): color = mix(color, rgb(o.get("ink", "#22262b")), (np.abs(down - at) < .008)[..., None] * .5)
    if o.get("edge"): color = mix(color, rgb(o["edge"]), (down > each - o.get("edge_ft", .25))[..., None] * .9)
    s.height = smooth(.02, 0, down) * -.01 + s.noise(1.4, .5) * .0012
    return lit(color, mix(.55, 1, smooth(0, .045, down)))

# ------------------------------------------------------------------------------------------------ walls
def lap(s):
    """Lap siding. profile: lap, vinyl (rounded), dutch. grain: smooth, cedar."""
    o = s.o; row, each = s.rows(o.get("courses", 4)); r = np.floor(row).astype(int); down = (row - r) * each; profile = o.get("profile", "lap"); light = np.full_like(row, .955)
    if o.get("grain") == "cedar":
        g = s.noise(1.8, .016, 2) * .7 + s.noise(2.6, .05) * .6; light += np.where(g > 1.1, -.07, 0) + g * .013; s.height = g * .0012
    light += s.grain() * .006; light *= mix(.44, 1, smooth(0, .055, down)) * mix(1, 1.05, smooth(each * .25, each * .97, down)) * mix(1, .74, smooth(each - .022, each - .004, down))
    if profile == "dutch": light *= np.where(down < each * .27, mix(.74, .93, down / (each * .27)), 1) * mix(1, 1.05, np.exp(-((down - each * .29) / .012) ** 2))
    s.height += (down / each) * .035; return np.clip(np.repeat(light[..., None], 3, 2), 0, 1)

def battens(s):
    """Board and batten, and plain vertical seams (batten 0)."""
    o = s.o; every, wide = o.get("every", 1.333), o.get("batten", .208); n = round(s.w / every); x = (s.fx * n / s.w % 1) * s.w / n; mid = np.abs(x - every / 2)
    light = .95 + s.grain() * .006 + (np.where(s.noise(.016, 1.8, 2) > 1.15, -.06, 0) if o.get("grain") == "cedar" else 0)
    if wide: edge = x - (every / 2 + wide / 2); light = light * np.where((edge > 0) & (edge < .05), mix(.52, 1, np.clip(edge / .05, 0, 1)), 1) * np.where(mid < wide / 2, 1.04, 1) * np.where((x > every / 2 - wide / 2) & (x < every / 2 - wide / 2 + .012), 1.08, 1)
    else: light = light * mix(.45, 1, smooth(.004, .02, np.minimum(x, every - x)))
    s.height = (mid < wide / 2) * .06; return np.clip(np.repeat(light[..., None], 3, 2), 0, 1)

def brick(s):
    """Bricks, running bond. mortar, blend."""
    o = s.o; bw, bh, joint = o.get("brick", [.6667, .2222, .031]); across, rows = round(s.w / bw), round(s.h / bh); row = s.fy * rows / s.h; r = np.floor(row).astype(int); k = s.fx * across / s.w + (r % 2) * o.get("offset", .5); c = np.floor(k).astype(int) % across
    near = np.minimum(np.minimum(k % 1, 1 - k % 1) * s.w / across, np.minimum(row - r, 1 - row + r) * s.h / rows) + s.noise(.05, .05) * .0022
    clay = smooth(joint / 2 - .004, joint / 2 + .006, near); piece = s.rnd.uniform(-1, 1, (rows, across))[r, c]; body = s.noise(.12, .06, 3)
    color = s.base(s.rank(piece * o.get("pieces", 1.3) + body * .55 + s.grain() * .25), .8, .14) * (1 + body * .05 + s.grain() * .04)[..., None]
    grout = rgb(o.get("mortar", "#c9c3b8")) * (1 + s.grain() * .05)[..., None] * mix(.72, 1, smooth(0, .02, (row - r) * s.h / rows))[..., None]
    s.height = clay * .03 + body * .0015; return np.clip(mix(grout, color, clay[..., None]), 0, 1)

def stone(s):
    """Stone veneer packed on a grid that wraps. unit: [across, up] feet; shapes: [[units across, units up, weight]]."""
    o = s.o; uw, uh = o.get("unit", [.25, .1667]); W, H = round(s.w / uw), round(s.h / uh); taken = -np.ones((H, W), int); shapes = o.get("shapes", [[4, 1, 3], [6, 1, 3], [3, 1, 2], [5, 2, 2], [3, 2, 2], [8, 1, 1]]); stones = []
    weights = np.array([m for *_, m in shapes], float); order = [(i, j) for i in range(H) for j in range(W)]
    for i, j in order:
        if taken[i, j] >= 0: continue
        for pickd in list(s.rnd.choice(len(shapes), 10, p=weights / weights.sum())) + [None]:
            a, b = (shapes[pickd][0], shapes[pickd][1]) if pickd is not None else (1, 1)
            spot = np.ix_([(i + q) % H for q in range(b)], [(j + q) % W for q in range(a)])
            if (taken[spot] < 0).all(): taken[spot] = len(stones); stones.append((i, j, a, b)); break
    gy, gx = np.floor(s.fy / uh).astype(int) % H, np.floor(s.fx / uw).astype(int) % W; which = taken[gy, gx]; box = np.array(stones, float)[which]
    dx = (s.fx - box[..., 1] * uw) % s.w; dy = (s.fy - box[..., 0] * uh) % s.h; wob = s.noise(.14, .14, 2) * o.get("rough", .012)
    near = np.minimum(np.minimum(dx, box[..., 2] * uw - dx), np.minimum(dy, box[..., 3] * uh - dy)) + wob; joint = o.get("joint", .012)
    face = smooth(joint, joint + .02, near); piece = s.rnd.uniform(-1, 1, len(stones))[which]; body = s.noise(.3, .09, 4); lean = s.rnd.uniform(-1, 1, len(stones))[which]
    color = s.base(s.rank(piece * 1.7 + body * .35 + s.grain() * .15), .8, .16)
    light = (1 + body * .06 + s.grain() * .03 + lean * .05) * mix(.55, 1, smooth(0, .05, dy + wob)) * mix(1, .75, smooth(-.04, 0, dy - box[..., 3] * uh + wob))
    back = rgb(o.get("mortar", "#4a453f")); s.height = face * (.06 + piece * .025) + body * .006
    return np.clip(mix(np.ones_like(color) * back * (1 + s.grain() * .06)[..., None], lit(color, light), face[..., None]), 0, 1)

def stucco(s):
    a = s.noise(.07, .07, 3); s.height = a * .004; return np.clip(np.repeat((.94 + a * .022 + s.grain() * .012)[..., None], 3, 2), 0, 1)

# ------------------------------------------------------------------------------------------------ rooms
def veined(s):
    """Quartz and marble. base, veins: [[hex, bold 0..1, how many across]], speckle 0..1, turn: [across, down] whole turns."""
    o = s.o; color = np.ones((s.H, s.W, 3)) * rgb(o["base"]) * (1 + s.noise(2.2, 1.6, 3) * o.get("cloud", .008))[..., None]; a, b = o.get("turn", [1, 1])
    for tone, bold, many in o.get("veins", []):
        way = (a * s.fx / s.w + b * s.fy / s.h) * many + s.rnd.uniform(0, 1); loose = o.get("loose", 1)
        field = way + (s.noise(s.w * .45, s.w * .3) * .34 + s.noise(.55, .4) * .075 + s.noise(.12) * .018) * loose * max(1, many * .5)
        feet = np.abs(field - np.round(field)) / (np.hypot(np.gradient(field, axis=1) * s.sx, np.gradient(field, axis=0) * s.sy) + .02)
        swell = np.clip(.55 + s.noise(1.1) * .45, .12, 1.7); fade = smooth(-.9, .7, s.noise(2.2, 1.6) + s.noise(.5) * .25)
        core = np.exp(-(feet / (mix(.006, .05, bold) * swell)) ** 2); haze = np.exp(-feet / (mix(.03, .32, bold) * swell)) * mix(.12, .42, bold)
        color = mix(color, rgb(tone), (np.clip(core * .7 + haze, 0, 1) * fade * mix(.55, .95, bold))[..., None])
    if o.get("speckle"): color *= (1 + s.noise(.012, .012) * .045 * o["speckle"] + np.where(s.noise(.02, .02) > 2.1, -.22, 0) * o["speckle"])[..., None]
    return np.clip(color, 0, 1)
def granite(s):
    """Crystals of the blend at two sizes, with drifts."""
    o = s.o; k = o.get("crystal", .035); a = s.noise(k, k) + s.noise(k * 2.6, k * 2.2) * .7 + s.noise(.9, .5, 2) * o.get("drift", .35); return np.clip(s.pick(s.rank(a + s.grain() * .2)) * (1 + s.noise(.01, .01) * .05)[..., None], 0, 1)
def _rings(s, shift):
    """Boards cut from different places in one wide log: long soft noise read at each board's own height."""
    n = s.noise(5.5, .16, 2) * .9 + s.noise(3.2, .035, 2) * .5; fine = s.noise(.5, .006) * .5 + s.noise(1.2, .012) * .5; wave = s.noise(3.4, .3)
    y, x = ((s.y + (shift * 997).astype(int)) % s.H).astype(int), ((s.x + (shift * 613).astype(int)) % s.W).astype(int)
    return n[y, x], fine[y, x], np.sin((wave[y, x] * 1.5 + shift * 9) * 2 * np.pi) * .5
def planks(s):
    """Floor boards, or butcher block staves. rows, lengths, bevel."""
    o = s.o; rows = o.get("rows", 8); row, each = s.rows(rows); r = np.floor(row).astype(int); low, high = o.get("lengths", [2.5, 4]); shift = np.zeros_like(row); piece = np.zeros_like(row); near = np.zeros_like(row)
    for k in range(rows):
        here = r[:, 0] == k; starts, widths = s.cuts(low, high); at, _, side = columns(s, starts, widths, s.rnd.uniform(0, s.w)); n = len(starts)
        shift[here] = s.rnd.uniform(0, 1, n)[at]; piece[here] = s.rnd.uniform(-1, 1, n)[at]; near[here] = side
    soft, fine, wave = _rings(s, shift); where = s.rank(piece * o.get("pieces", .9) + soft * o.get("figure", .55) + fine * .45 + wave * .35)
    color = s.base(where, .82, .12) * (1 + fine * .035 + np.where(fine > 1.7, -.10, 0))[..., None]; edge = np.minimum(near, np.minimum(row - r, 1 - row + r) * each); gap = o.get("bevel", .008)
    s.height = smooth(0, gap * 2, edge) * .01 + fine * .0004; return lit(color, mix(o.get("joint", .45), 1, smooth(gap * .3, gap * 1.4, edge)))
def wood(s):
    """One wide piece of grain, up and down: doors and panels."""
    o = s.o; t = Sheet("wood", {**s.o, "seed": int(s.rnd.integers(1 << 30)), "px": s.sy}, s.h, s.w); soft, fine, wave = _rings(t, np.zeros((t.H, t.W)))
    color = t.base(t.rank(soft * .7 + fine * .5 + wave * .55), .88, o.get("wide", .06)) * (1 + fine * .03 + np.where(fine > 1.8, -.09, 0))[..., None]
    s.height = np.transpose(fine) * .0004; return np.clip(np.transpose(color, (1, 0, 2)), 0, 1)

def _tiles(s, which, near, count):
    """Colors, joints and gloss for tiles, whatever their shape."""
    o = s.o; grout = o.get("grout_ft", .0104); piece = s.rnd.uniform(-1, 1, count)[which]; lean = s.rnd.uniform(-1, 1, count)[which]; hand = o.get("hand", 0)   # hand: 0 machine made .. 1 zellige
    near = near + s.noise(.05, .05) * .004 * hand; face = smooth(grout / 2, grout / 2 + .008, near); wave = s.noise(.16, .12, 2)
    if o.get("vein"):
        base = veined(s)
        color = base[(s.y + (piece * 400).astype(int)).astype(int) % s.H, (s.x + (lean * 400).astype(int)).astype(int) % s.W] * (1 + piece * .02)[..., None]
    else: color = s.base(s.rank(piece * o.get("pieces", 1) + wave * (.3 - hand * .15) + s.noise(.5, .5, 2) * .3 * (1 - hand)), .93, o.get("wide", .02 + hand * .09))
    light = 1 + lean * .05 * hand + wave * .02 * hand + mix(.10, 0, smooth(grout, grout + .02, near)) * o.get("gloss", 1) * .4
    joint = rgb(o.get("grout", "#d5d2cb")) * (1 + s.grain() * .03)[..., None]; s.height = face * .012 + wave * .0025 * hand + lean * .002 * hand
    return np.clip(mix(joint, lit(color, light), face[..., None]), 0, 1)
def tiles(s):
    """Rectangles. tile: [w, h] feet, offset: how much each row moves over, stacked upright with offset 0."""
    o = s.o; tw, th = o["tile"]; across, rows = round(s.w / tw), round(s.h / th); row = s.fy * rows / s.h; r = np.floor(row).astype(int); k = s.fx * across / s.w + (r * o.get("offset", .5)) % 1; c = np.floor(k).astype(int) % across
    return _tiles(s, r * across + c, np.minimum(np.minimum(k % 1, 1 - k % 1) * tw, np.minimum(row - r, 1 - row + r) * th), rows * across)
def hexes(s):
    """Hexagons, or penny rounds with round: true. across: tiles in one repeat; h must be rows * across width * .866."""
    o = s.o; across, rows = o["across"], o["rows"]; a = s.w / across; b = s.h / rows; best = np.full_like(s.fx, 9e9); second = best.copy(); which = np.zeros_like(best, int)
    row = np.floor(s.fy / b - .5).astype(int)
    for dr in (-1, 0, 1, 2):
        rr = row + dr; off = (rr % 2) * .5; col = np.round(s.fx / a - .5 - off)
        for dc in (-1, 0, 1):
            cc = col + dc; d = np.hypot(s.fx - (cc + .5 + off) * a, s.fy - (rr + .5) * b); new = d < best; second = np.where(new, best, np.minimum(second, d)); which = np.where(new, (rr % rows) * across + (cc % across).astype(int), which); best = np.minimum(best, d)
    return _tiles(s, which, (a / 2 - best) if o.get("round") else (second - best) / 2, rows * across)
def herringbone(s):
    """Tiles 1 by n: unit is the short side in feet; the repeat is 2n units each way."""
    o = s.o; u, n = o["unit"], o["long"]; m = round(s.w / u); gx, gy = s.fx / u, s.fy / u; i, j = np.floor(gx).astype(int), np.floor(gy).astype(int); k = (i - j) % (2 * n); flat = k < n
    x0 = np.where(flat, i - k, i); y0 = np.where(flat, j, j - (2 * n - 1 - k)); wide, tall = np.where(flat, n, 1), np.where(flat, 1, n)
    near = np.minimum(np.minimum(gx - x0, x0 + wide - gx), np.minimum(gy - y0, y0 + tall - gy)) * u
    return _tiles(s, (y0 % m) * m * 2 + (x0 % m) * 2 + flat, near, m * m * 2 + 2)
def brushed(s):
    a = s.noise(3, .006) * .6 + s.noise(1.4, .02) * .4; s.height = a * .0003; return np.clip(np.repeat((.88 + a * .045)[..., None], 3, 2), 0, 1)
def terrazzo(s):
    """Chips of the blend in a plain ground."""
    o = s.o; color = np.ones((s.H, s.W, 3)) * rgb(o["base"]) * (1 + s.grain() * .012)[..., None]; chips = [rgb(c) for c, _ in o["blend"]]
    for i, c in enumerate(chips): f = s.noise(.055 + .02 * (i % 3), .045, 1); color = mix(color, c, smooth(1.35, 1.42, f)[..., None])
    return np.clip(color, 0, 1)

def leaf(s):
    """One door leaf, to fill an opening: panels, glass and boards. base; panels, glass, boards: [[x, y, w, h], ...] in feet from the top left; sections: joints across; grain: wood; raised."""
    o = s.o; base = rgb(o.get("base", "#d9d9d6")); color = np.ones((s.H, s.W, 3)) * base; light = 1 + s.grain() * .006; s.height = np.zeros_like(light)
    if o.get("grain") == "wood":
        g = s.noise(.03, 2.2, 3) if not o.get("across") else s.noise(2.2, .03, 3); light += g * .07; plank = o.get("plank")
        if plank: k = s.fx / plank; tone = s.rnd.uniform(-1, 1, int(s.w / plank) + 2)[np.floor(k).astype(int)]; light *= 1 + tone * .07; light *= mix(.5, 1, smooth(.0, .02, np.minimum(k % 1, 1 - k % 1) * plank))
    def ins(box): x, y, w, h = box; return np.minimum(np.minimum(s.fx - x, x + w - s.fx), np.minimum(s.fy - y, y + h - s.fy))
    def sides(box, d, wide):                                                                        # light from the upper left on a chamfer `wide` feet
        x, y, w, h = box; top, left = s.fy - y, s.fx - x; on = (d >= 0) & (d < wide); up = on & (top <= d + 1e-9); lf = on & (left <= d + 1e-9); dn = on & (y + h - s.fy <= d + 1e-9); rt = on & ~up & ~lf & ~dn
        return up, lf, dn, rt
    for y in o.get("sections", []): light *= np.where(np.abs(s.fy - y) < .012, .5, np.where((s.fy > y) & (s.fy < y + .035), 1.07, 1))
    for box in o.get("boards", []):                                                                 # laid on top: rails, stiles, braces
        d = ins(box[:4]); on = d >= 0; tint = rgb(box[4]) if len(box) > 4 else base; color = mix(color, tint, on[..., None] * 1.); light = np.where(on, 1 + (light - 1) * .8, light)
        up, lf, dn, rt = sides(box[:4], d, .02); light *= np.where(up | lf, 1.1, 1) * np.where(dn | rt, .74, 1); x, y, w, h = box[:4]; under = (s.fx > x) & (s.fx < x + w + .04) & (s.fy > y + h) & (s.fy < y + h + .05); light *= np.where(under, .72, 1); s.height += on * .03
    for box in o.get("panels", []):
        d = ins(box); wide = o.get("chamfer", .09); up, lf, dn, rt = sides(box, d, wide); field = d >= wide
        light *= np.where(up, .72, 1) * np.where(lf, .82, 1) * np.where(dn, 1.12, 1) * np.where(rt, 1.06, 1)
        if o.get("raised"): inner = [box[0] + wide, box[1] + wide, box[2] - wide * 2, box[3] - wide * 2]; e = ins(inner); a, b, c, f = sides(inner, e, wide * .9); light *= np.where(a, 1.12, 1) * np.where(b, 1.06, 1) * np.where(c, .76, 1) * np.where(f, .84, 1)
        else: light *= np.where(field, .97, 1)
    for box in o.get("glass", []):
        d = ins(box); on = d >= 0; sky = mix(rgb("#8fa3b0"), rgb("#4c5a64"), ((s.fy - box[1]) / box[3])[..., None]); sky = sky * (1 + .16 * smooth(.1, 0, np.abs((s.fx - box[0]) / box[2] - .75 + (s.fy - box[1]) / box[3] * .5) - .06))[..., None]
        color = mix(color, sky, on[..., None] * 1.); light = np.where(on, 1 - .35 * smooth(.06, 0, d), light)
        rim = (d < 0) & (d > -.05); light *= np.where(rim, .84, 1)
    for x, y, r in o.get("hardware", []): color = mix(color, rgb(o.get("metal", "#2b2d2f")), smooth(r, r - .012, np.hypot(s.fx - x, s.fy - y))[..., None])
    for x, y, w, h in o.get("handles", []): color = mix(color, rgb(o.get("metal", "#2b2d2f")), (ins([x, y, w, h]) >= 0)[..., None] * 1.)
    return lit(color, light)

def normal(s, strength):
    h = s.height * strength; dx, dy = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * s.sx / 2, (np.roll(h, 1, 0) - np.roll(h, -1, 0)) * s.sy / 2
    n = np.stack([-dx, -dy, np.ones_like(h)], -1); n /= np.linalg.norm(n, axis=-1, keepdims=True); return n * .5 + .5

DRAW = {f.__name__: f for f in (shingles, slabs, barrel, sheet, boards, roll, lap, battens, brick, stone, stucco, veined, granite, planks, wood, tiles, hexes, herringbone, brushed, terrazzo, leaf)}

def render(name, o):
    s = Sheet(name, o, o["w"], o["h"]); color = DRAW[o["draw"]](s)
    if o.get("stain"):                                                                              # years of water: dark soft patches with a tide line, and rust under the nails
        wet = s.noise(1.6, 2.4, 3); pool = smooth(.35, 1.5, wet); ring = np.exp(-((wet - .5) / .09) ** 2); rot = smooth(1.5, 1.9, wet + s.noise(.12, .12, 2) * .3)
        color = mix(color, color * rgb("#8f7f70"), pool[..., None]) * (1 - ring * .22)[..., None]; color = mix(color, rgb("#2a231e"), rot[..., None] * .8)
    if o.get("blend"):                                                                              # shade and joints must not darken the product
        want = sum(rgb(c) * share for c, share in o["blend"]) / sum(share for _, share in o["blend"]); is_ = color.reshape(-1, 3).mean(0)
        color = np.clip(color * (want / is_ * o.get("tone", .97)), 0, 1)
    return s, color

def save(pixels, path, quality):
    """Whole or not at all, so a run that was stopped can be picked up again."""
    Image.fromarray((pixels * 255 + .5).astype("uint8")).save(path + ".part", format="AVIF", quality=quality, speed=6); os.replace(path + ".part", path); return os.path.getsize(path)

def make(job):
    name, o, folder = job; s, color = render(name, o); out = {"name": name, "w": s.w, "h": s.h, "tint": not o.get("blend") and not o.get("base")}
    if o.get("relief"): out["normal_bytes"] = save(normal(s, o.get("strength", 1)), f"{folder}/{name}.normal.avif", 60)
    out["bytes"] = save(color, f"{folder}/{name}.avif", o.get("quality", 52)); out["average"] = "#%02x%02x%02x" % tuple(int(v * 255) for v in color.reshape(-1, 3).mean(0))
    return out
def main():
    spec, folder, only = json.load(open(sys.argv[1])), sys.argv[2], set(sys.argv[3].split(",")) if len(sys.argv) > 3 else None; os.makedirs(folder, exist_ok=True)
    with Pool(int(os.environ.get("JOBS", 3))) as pool:
        for out in pool.imap(make, [(name, o, folder) for name, o in spec.items() if not only or name in only]): print(json.dumps(out), flush=True)
if __name__ == "__main__": main()
