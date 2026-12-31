#!/usr/bin/env python3
"""The colors a product's own swatch is made of: what tools/visuals/textures.py draws a shingle or a stone from.

  palette.py <picture or https address> [...] [--colors 5] [--crop left,top,right,bottom]   # crop in 0..1

Prints one JSON line per picture: the average color, and the blend as [hex, share] from the most to the least.
Granules are averaged a little first, so a color is a chip of the blend and not one grain.
"""
import argparse, io, json, sys, urllib.request
import numpy as np
from PIL import Image

def read(where):
    if where.startswith("http"):
        asked = urllib.request.Request(where, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64)"})
        with urllib.request.urlopen(asked, timeout=25) as answer:
            return Image.open(io.BytesIO(answer.read()))
    return Image.open(where)

def to_lab(rgb):
    c = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4)
    xyz = c @ np.array([[.4124, .2126, .0193], [.3576, .7152, .1192], [.1805, .0722, .9505]]) / np.array([.95047, 1, 1.08883])
    f = np.where(xyz > .008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[:, 1] - 16, 500 * (f[:, 0] - f[:, 1]), 200 * (f[:, 1] - f[:, 2])], 1)

def blend(image, count, crop):
    image = image.convert("RGBA")
    if crop:
        w, h = image.size
        image = image.crop((int(crop[0] * w), int(crop[1] * h), int(crop[2] * w), int(crop[3] * h)))
    image.thumbnail((120, 120), Image.LANCZOS)
    px = np.asarray(image, float).reshape(-1, 4)
    px = px[px[:, 3] > 200][:, :3] / 255
    lab = to_lab(px)
    order = np.argsort(lab[:, 0])
    centers = lab[order[np.linspace(0, len(order) - 1, count + 2).astype(int)[1:-1]]]
    for _ in range(25):
        near = ((lab[:, None] - centers[None]) ** 2).sum(2).argmin(1)
        centers = np.array([lab[near == i].mean(0) if (near == i).any() else centers[i] for i in range(count)])
    hexed = lambda rgb: "#%02x%02x%02x" % tuple(int(round(v * 255)) for v in rgb)
    found = sorted(((px[near == i].mean(0), float((near == i).mean())) for i in range(count) if (near == i).any()), key=lambda item: -item[1])
    return {"average": hexed(px.mean(0)), "blend": [[hexed(rgb), round(share, 2)] for rgb, share in found]}

if __name__ == "__main__":
    ask = argparse.ArgumentParser()
    ask.add_argument("pictures", nargs="+"); ask.add_argument("--colors", type=int, default=5); ask.add_argument("--crop")
    given = ask.parse_args()
    crop = [float(v) for v in given.crop.split(",")] if given.crop else None
    for where in given.pictures:
        try: print(json.dumps({"picture": where, **blend(read(where), given.colors, crop)}))
        except Exception as error: print(json.dumps({"picture": where, "error": str(error)[:200]}))
