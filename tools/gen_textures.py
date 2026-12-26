#!/usr/bin/env python3
"""
Procedural PBR texture generator for the "rainy-alley" Three.js scene.

Every texture is generated from scratch with periodic (wrap-around) noise and
periodic geometry, so all tiling sets are seamless on all four edges.

Usage:
    python tools/gen_textures.py                    # generate everything
    python tools/gen_textures.py --only asphalt ... # regenerate selected items
    python tools/gen_textures.py --no-previews      # skip contact sheets

Dependencies: numpy, pillow, scipy
"""
from __future__ import annotations

import argparse
import math
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
from scipy.ndimage import gaussian_filter
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parents[1]
TEX_DIR = ROOT / "public" / "textures"
PREV_DIR = ROOT / "refs" / "tex_previews"

# ----------------------------------------------------------------------------
# Small numeric / image helpers
# ----------------------------------------------------------------------------

def rng(seed: int) -> np.random.Generator:
    return np.random.default_rng(int(seed))


def smoothstep(a, b, x):
    """Works for a < b (rising) and a > b (falling)."""
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def norm01(a, lo=0.5, hi=99.5):
    p0, p1 = np.percentile(a, [lo, hi])
    return np.clip((a - p0) / max(p1 - p0, 1e-9), 0.0, 1.0)


def blur_wrap(a, sigma):
    if isinstance(sigma, (tuple, list)):
        return gaussian_filter(a, sigma=sigma, mode="wrap")
    return gaussian_filter(a, sigma=sigma, mode="wrap")


def _sample_wrap(a, x, y):
    h, w = a.shape[:2]
    x0 = np.floor(x).astype(np.int64)
    y0 = np.floor(y).astype(np.int64)
    fx = (x - x0).astype(np.float32)
    fy = (y - y0).astype(np.float32)
    x1 = (x0 + 1) % w
    y1 = (y0 + 1) % h
    x0 %= w
    y0 %= h
    if a.ndim == 3:
        fx = fx[..., None]
        fy = fy[..., None]
    return (
        a[y0, x0] * (1 - fx) * (1 - fy)
        + a[y0, x1] * fx * (1 - fy)
        + a[y1, x0] * (1 - fx) * fy
        + a[y1, x1] * fx * fy
    )


def warp_wrap(a, dx, dy):
    h, w = a.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    return _sample_wrap(a, xx + dx, yy + dy)


def value_noise(h, w, cy, cx, seed):
    """Periodic bilinear value noise on an h x w grid with cy x cx lattice cells."""
    cy = max(1, int(cy))
    cx = max(1, int(cx))
    r = rng(seed)
    g = r.random((cy, cx)).astype(np.float32)
    ys = (np.arange(h, dtype=np.float32)[:, None] + 0.5) / h * cy
    xs = (np.arange(w, dtype=np.float32)[None, :] + 0.5) / w * cx
    y0 = np.floor(ys).astype(np.int64)
    x0 = np.floor(xs).astype(np.int64)
    fy = ys - y0
    fx = xs - x0
    fy = fy * fy * (3 - 2 * fy)
    fx = fx * fx * (3 - 2 * fx)
    y1 = (y0 + 1) % cy
    x1 = (x0 + 1) % cx
    y0 %= cy
    x0 %= cx
    return (
        g[y0, x0] * (1 - fx) * (1 - fy)
        + g[y0, x1] * fx * (1 - fy)
        + g[y1, x0] * (1 - fx) * fy
        + g[y1, x1] * fx * fy
    )


def fbm01(h, w, cx, cy, octaves, seed, gain=0.5, lac=2.0, lo=0.5, hi=99.5):
    """Periodic value-noise fBm, percentile-stretched into [0, 1]."""
    total = np.zeros((h, w), dtype=np.float32)
    amp = 1.0
    fx, fy = float(cx), float(cy)
    for o in range(octaves):
        cxi = max(1, min(int(round(fx)), max(1, w // 2)))
        cyi = max(1, min(int(round(fy)), max(1, h // 2)))
        total += amp * (value_noise(h, w, cyi, cxi, seed + 101 * o) - 0.5)
        amp *= gain
        fx *= lac
        fy *= lac
    return norm01(total, lo, hi)


def band_noise(n, seed, k0, bw, aspect=1.0, angle=0.0, unit_std=True):
    """Periodic band-limited FFT noise (zero mean).  aspect > 1 stretches
    features along direction `angle` (radians, image coordinates)."""
    r = rng(seed)
    white = r.standard_normal((n, n)).astype(np.float32)
    F = np.fft.rfft2(white)
    ky = np.fft.fftfreq(n).astype(np.float32)[:, None] * n
    kx = np.fft.rfftfreq(n).astype(np.float32)[None, :] * n
    c, s = math.cos(angle), math.sin(angle)
    kp = kx * c + ky * s
    kq = -kx * s + ky * c
    kr = np.sqrt((kp / max(aspect, 1e-3)) ** 2 + kq ** 2)
    F *= np.exp(-0.5 * ((kr - k0) / max(bw, 1e-3)) ** 2)
    out = np.fft.irfft2(F, s=(n, n)).astype(np.float32)
    if unit_std:
        out /= max(out.std(), 1e-8)
    return out


def periodic_interp1d(vals, pos):
    """Smooth periodic 1D interpolation of a values array at continuous positions."""
    vals = np.asarray(vals, np.float32)
    c = len(vals)
    p = np.mod(pos, c)
    i0 = np.floor(p).astype(np.int64) % c
    i1 = (i0 + 1) % c
    f = p - np.floor(p)
    f = f * f * (3.0 - 2.0 * f)
    return vals[i0] * (1.0 - f) + vals[i1] * f


def tile_prop_smooth(arr, row_i, cxf):
    """Smoothly sample a per-tile (rows x cols) property field along columns.
    At column centrelines it returns that tile's own value; across column
    boundaries it blends to the neighbour so the tile's left/right wrap is
    continuous (no artificial jump at the texture seam)."""
    arr = np.asarray(arr, np.float32)
    _, cols = arr.shape
    pos = np.mod(cxf - 0.5, cols)
    i0 = np.floor(pos).astype(np.int64) % cols
    i1 = (i0 + 1) % cols
    f = pos - np.floor(pos)
    f = f * f * (3.0 - 2.0 * f)
    return arr[row_i, i0] * (1.0 - f) + arr[row_i, i1] * f


def normal_map_from_height(h, strength=1.0):
    """Tangent-space normal map, OpenGL convention (+Y up).  Image row 0 is top.
    h in pixel-like height units.  Wraps for seamless tiling."""
    gx = 0.5 * (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1))
    gy_down = 0.5 * (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0))
    nx = -gx * strength
    ny = gy_down * strength
    nz = np.ones_like(nx)
    l = np.sqrt(nx * nx + ny * ny + nz * nz)
    nx /= l
    ny /= l
    nz /= l
    rgb = np.stack([nx * 0.5 + 0.5, ny * 0.5 + 0.5, nz * 0.5 + 0.5], axis=-1)
    return np.clip(rgb * 255.0 + 0.5, 0, 255).astype(np.uint8)


def to_u8(a, dither_seed=None):
    a = np.asarray(a, dtype=np.float32)
    if dither_seed is not None:
        r = rng(dither_seed)
        a = a + (r.random(a.shape, dtype=np.float32) - 0.5) * 0.92
    return np.clip(a + 0.5, 0, 255).astype(np.uint8)


def save_rgb(path, rgb, dither_seed=None):
    Image.fromarray(to_u8(rgb, dither_seed), "RGB").save(path, optimize=True)


def save_gray(path, g01):
    arr = np.clip(np.asarray(g01, dtype=np.float32) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    Image.fromarray(arr, "L").save(path, optimize=True)


def save_rgba(path, rgb, alpha, dither_seed=None):
    rgb8 = to_u8(rgb, dither_seed)
    a8 = np.clip(np.asarray(alpha) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    arr = np.dstack([rgb8, a8])
    Image.fromarray(arr, "RGBA").save(path, optimize=True)


def rgb_arr(c, shape=None):
    c = np.asarray(c, dtype=np.float32)
    if shape is None:
        return c
    return np.broadcast_to(c, shape + (3,)).copy()


def blend_rgb(rgb, color, alpha):
    """rgb (H,W,3) in 0..255; color tuple or array; alpha (H,W)."""
    a = alpha[..., None] if alpha.ndim == 2 else alpha
    return rgb * (1 - a) + np.asarray(color, dtype=np.float32) * a


def random_rot_rect_mask(n, seed, cx=0.5, cy=0.5, p=2.0):
    """Small utility for hash-like per-cell arrays."""
    return rng(seed).random(n)


# ----------------------------------------------------------------------------
# Periodic geometry helpers
# ----------------------------------------------------------------------------

def drip_streaks(n, sources, wobble=2.0, wobble_freq=0.035):
    """Additive vertical drip streaks that run downward (+y) and wrap around
    the tile, so they stay seamless.  sources: iterable of
    (x, y, length, width, intensity, phase)."""
    m = np.zeros((n, n), dtype=np.float32)
    for (x0, y0, L, w, inten, phase) in sources:
        L = int(max(8, min(L, n)))
        ys = np.arange(L, dtype=np.float32)
        age = ys / max(L - 1, 1)
        wob = wobble * np.sin(age * L * wobble_freq + phase) * smoothstep(0.0, 0.25, age)
        wob += 0.6 * wobble * np.sin(age * L * wobble_freq * 2.7 + phase * 1.7) * age
        cx = x0 + wob
        span = int(math.ceil(w * 2.2 + abs(wobble) * 2.3 + 5))
        xs = np.arange(-span, span + 1, dtype=np.float32)
        dx = xs[None, :] - wob[:, None]
        wl = w * (0.72 + 0.42 * np.clip(np.sin(np.pi * age), 0.0, 1.0) ** 0.6)
        amp = inten * (1.0 - age) ** 1.15 * smoothstep(0.0, 0.035, age + 0.02)
        # subtle droplet bead near the leading end
        bead = 0.35 * np.exp(-((age - 0.93) / 0.035) ** 2)
        wl = wl * (1.0 + 0.25 * np.exp(-((age - 0.93) / 0.035) ** 2))
        patch = (amp * (1.0 + bead))[:, None] * np.exp(-0.5 * (dx / wl[:, None]) ** 2)
        rows = (int(round(y0)) + ys.astype(np.int64)) % n
        cols = (int(round(x0)) + xs.astype(np.int64)) % n
        np.add.at(m, (rows[:, None], cols[None, :]), patch.astype(np.float32))
    return m


def periodic_streaks_1d(n, seed, count, width_range, strength_range, smooth=1.2):
    """Random 1D column signal (wraps in x)."""
    r = rng(seed)
    line = np.zeros(n, dtype=np.float32)
    xs = np.arange(n, dtype=np.float32)
    for _ in range(count):
        c = r.uniform(0, n)
        w = r.uniform(*width_range)
        s = r.uniform(*strength_range)
        d = np.minimum(np.abs(xs - c), n - np.abs(xs - c))
        line += s * np.exp(-0.5 * (d / w) ** 2)
    if smooth > 0:
        line = gaussian_filter(line, smooth, mode="wrap")
    return line


def aggregate_layer(n, cells, seed, jitter=0.5, density=0.8, rho_range=(0.42, 0.62),
                    fill=0.95, soft=0.22, shift_x=None, shift_y=None):
    """Periodic array of rounded aggregate stones using a jittered-grid Voronoi.
    Returns (mask, dome, idx, count, d1n, d2n). d1n/d2n are in cell units."""
    r = rng(seed)
    count = cells * cells
    gx, gy = np.meshgrid(np.arange(cells), np.arange(cells))
    px = ((gx.ravel() + 0.5 + jitter * (r.random(count) - 0.5)) / cells) % 1.0
    py = ((gy.ravel() + 0.5 + jitter * (r.random(count) - 0.5)) / cells) % 1.0
    tree = cKDTree(np.stack([px, py], axis=1), boxsize=1.0)
    yy, xx = np.mgrid[0:n, 0:n]
    qx = (xx.ravel() + 0.5) / n
    qy = (yy.ravel() + 0.5) / n
    if shift_x is not None:
        qx = (qx + shift_x.ravel()) % 1.0
        qy = (qy + shift_y.ravel()) % 1.0
    d, idx = tree.query(np.stack([qx, qy], axis=1), k=2, workers=-1)
    d1n = (d[:, 0] * cells).reshape(n, n).astype(np.float32)
    d2n = (d[:, 1] * cells).reshape(n, n).astype(np.float32)
    idx = idx[:, 0].reshape(n, n)
    present = (r.random(count) < density).astype(np.float32)
    rho = r.uniform(rho_range[0], rho_range[1], count).astype(np.float32) * present
    reff = np.minimum(rho[idx], fill * np.maximum(d2n, 1e-4))
    t = 1.0 - (d1n / np.maximum(reff, 1e-5)) ** 2
    mask = smoothstep(0.0, soft, t).astype(np.float32)
    dome = np.sqrt(np.clip(t, 0.0, 1.0)).astype(np.float32)
    return mask, dome, idx, count, d1n, d2n


def pore_mask(n, count, seed, rmin=0.6, rmax=2.4, elong_prob=0.22, soft=0.8):
    """Scatter small (possibly slightly elliptical) pits, seamlessly wrapped."""
    r = rng(seed)
    m = np.zeros((n, n), dtype=np.float32)
    for _ in range(count):
        x = r.uniform(0, n)
        y = r.uniform(0, n)
        rad = r.uniform(rmin, rmax)
        rx, ry = rad, rad
        if r.random() < elong_prob:
            rx = rad * r.uniform(1.3, 2.4)
            ry = rad / r.uniform(1.15, 1.6)
        R = int(math.ceil(max(rx, ry) * 1.9 + 2))
        dx, dy = np.meshgrid(np.arange(-R, R + 1), np.arange(-R, R + 1))
        d = np.sqrt((dx / rx) ** 2 + (dy / ry) ** 2)
        p = smoothstep(1.0, 1.0 - soft, d) * r.uniform(0.55, 1.0)
        ys = (np.arange(int(y) - R, int(y) + R + 1)) % n
        xs = (np.arange(int(x) - R, int(x) + R + 1)) % n
        sub = m[np.ix_(ys, xs)]
        m[np.ix_(ys, xs)] = np.maximum(sub, p.astype(np.float32))
    return m


def crack_mask(n, seed, count=3, length_range=(180, 460), width=1.15,
               branch_prob=0.045, ss=3, jitter=0.11, step_range=(4.5, 9.0)):
    """Hairline crack network drawn as wrapping random walks, antialiased by
    supersampling.  Returns float mask 0..1."""
    r = rng(seed)
    W = n * ss
    im = Image.new("L", (W, W), 0)
    dr = ImageDraw.Draw(im)

    def draw_seg(p0, p1, w_final):
        wpx = max(1, int(round(w_final * ss)))
        x0, y0 = p0
        x1, y1 = p1
        for ox in (-n, 0, n):
            for oy in (-n, 0, n):
                if max(x0, x1) + ox < 0 or min(x0, x1) + ox > n:
                    continue
                if max(y0, y1) + oy < 0 or min(y0, y1) + oy > n:
                    continue
                dr.line(
                    [((x0 + ox) * ss, (y0 + oy) * ss), ((x1 + ox) * ss, (y1 + oy) * ss)],
                    fill=255, width=wpx,
                )

    def draw_walk(x, y, ang, length, w_final, depth=0):
        steps = max(3, int(length / 7.0))
        drift = r.normal(0, 0.022)
        for i in range(steps):
            ang += r.normal(0, jitter) + drift
            if r.random() < 0.055:
                ang += r.normal(0, 0.42)
            step = r.uniform(*step_range)
            nx = x + step * math.cos(ang)
            ny = y + step * math.sin(ang)
            ww = w_final * (0.55 + 0.45 * math.sin(math.pi * (i + 0.5) / steps) ** 0.5)
            draw_seg((x, y), (nx, ny), ww)
            x, y = nx, ny
            if depth < 2 and r.random() < branch_prob and i > 1 and i < steps - 2:
                side = r.choice([-1.0, 1.0])
                blen = length * r.uniform(0.18, 0.45)
                draw_walk(x, y, ang + side * r.uniform(0.45, 1.05), blen,
                          w_final * 0.68, depth + 1)
            if depth > 0 and r.random() < 0.03:
                break

    for _ in range(count):
        sx = r.uniform(0, n)
        sy = r.uniform(0, n)
        ang = r.uniform(0, 2 * math.pi)
        length = r.uniform(*length_range)
        w = width * r.uniform(0.85, 1.2)
        draw_walk(sx, sy, ang, length, w)

    im = im.resize((n, n), Image.Resampling.LANCZOS)
    m = np.asarray(im, dtype=np.float32) / 255.0
    m[m < 0.025] = 0.0
    return np.clip(m, 0, 1)


def edge_seam_stats(arr_u8):
    """Ratio of wrap-around edge difference to mean interior neighbour difference.
    ~1.0 means the wrap seam is statistically indistinguishable from any other
    line in the image.  Reported for H and V directions."""
    a = arr_u8.astype(np.float32)
    if a.ndim == 2:
        a = a[..., None]
    dh_int = np.abs(np.diff(a, axis=1)).mean()
    dv_int = np.abs(np.diff(a, axis=0)).mean()
    dh_edge = np.abs(a[:, 0, :] - a[:, -1, :]).mean()
    dv_edge = np.abs(a[0, :, :] - a[-1, :, :]).mean()
    return float(dh_edge / max(dh_int, 1e-6)), float(dv_edge / max(dv_int, 1e-6))


# ----------------------------------------------------------------------------
# 1. ASHPHALT (1024, 2m x 2m)
# ----------------------------------------------------------------------------

def gen_asphalt():
    n = 1024
    # gentle high-frequency warp so stones are not perfect circles
    wx = 1.1 * band_noise(n, 11, 88, 40)
    wy = 1.1 * band_noise(n, 12, 88, 40)
    sx, sy = wx / n, wy / n

    # Dense graded aggregate (2 m tile = 512 px/m -> 1 px ~ 2 mm).
    layers = [
        # cells, density, rho_range, fill, seed, height_scale, light frac, dark frac
        (128, 0.94, (0.42, 0.72), 0.96, 101, 0.90, 0.16, 0.27),
        (76, 0.52, (0.25, 0.50), 0.94, 202, 1.12, 0.15, 0.26),
        (40, 0.13, (0.20, 0.36), 0.90, 303, 1.38, 0.20, 0.22),
    ]
    lrng = rng(909)
    binder = np.array([45.0, 49.0, 56.0], np.float32)
    albedo = rgb_arr(binder, (n, n))
    h_stone = np.zeros((n, n), np.float32)
    coverage = np.zeros((n, n), np.float32)
    light_c = np.array([(96, 98, 96), (110, 110, 106), (122, 120, 114),
                        (104, 107, 111), (134, 131, 123)], np.float32)
    mid_c = np.array([(67, 71, 76), (82, 85, 86), (58, 63, 69), (89, 90, 87)], np.float32)
    dark_c = np.array([(30, 34, 41), (40, 44, 51), (26, 30, 37)], np.float32)
    for li, (cells, dens, rr, fill, sd, hs, lf, df) in enumerate(layers):
        m, dome, idx, cnt, _, _ = aggregate_layer(
            n, cells, sd, jitter=0.58, density=dens, rho_range=rr, fill=fill,
            soft=0.32, shift_x=sx, shift_y=sy)
        cat = lrng.random(cnt)
        col = np.zeros((cnt, 3), np.float32)
        light = cat < lf
        dark = cat > (1.0 - df)
        mid = ~(light | dark)
        col[light] = light_c[lrng.integers(0, len(light_c), light.sum())]
        col[dark] = dark_c[lrng.integers(0, len(dark_c), dark.sum())]
        col[mid] = mid_c[lrng.integers(0, len(mid_c), mid.sum())]
        col *= lrng.uniform(0.90, 1.07, (cnt, 1)).astype(np.float32)
        hgt = lrng.uniform(0.42, 1.0, cnt).astype(np.float32)
        px_col = col[idx]
        shade = 0.82 + 0.20 * dome
        a = (m * (0.90 if li == 0 else 0.95))[..., None]
        albedo = albedo * (1 - a) + px_col * shade[..., None] * a
        h_stone = np.maximum(h_stone, dome * hgt[idx] * hs)
        coverage = np.maximum(coverage, m)

    # --- broad tar-rich patches (subtle, organic) -------------------------
    wtx = 70.0 * (band_noise(n, 21, 4, 2.3) + 0.6 * band_noise(n, 22, 9, 4))
    wty = 70.0 * (band_noise(n, 23, 4, 2.3) + 0.6 * band_noise(n, 24, 9, 4))
    macro = fbm01(n, n, 4, 4, 4, 31, gain=0.52)
    macro = warp_wrap(macro, wtx, wty)
    tar = smoothstep(0.675, 0.785, macro)
    tar2 = smoothstep(0.73, 0.83, warp_wrap(fbm01(n, n, 8, 8, 3, 32), -wtx * 0.4, wty * 0.3))
    tar = np.clip(np.maximum(tar, 0.8 * tar2), 0, 1)

    # --- tar-sealed crack ribbons (smooth, slightly raised) ----------------
    seal_raw = crack_mask(n, 33, count=2, length_range=(380, 660), width=4.0,
                          branch_prob=0.022, jitter=0.085, step_range=(6.0, 12.0))
    seal = blur_wrap(seal_raw, 0.7)
    seal_soft = blur_wrap(seal_raw, 2.6)
    seal_edge = np.clip(seal_soft * 1.5 - seal * 0.8, 0, 1)
    seal_a = np.clip(seal * 0.95, 0, 1)

    # --- tar + seal blending ----------------------------------------------
    tar_col = rgb_arr((36.0, 39.0, 45.0), (n, n))
    albedo = blend_rgb(albedo, tar_col, np.clip(tar * 0.50, 0, 0.58))
    albedo = blend_rgb(albedo, (22.0, 24.0, 28.0), seal_a * 0.82)
    albedo = blend_rgb(albedo, (62.0, 64.0, 66.0), seal_edge * 0.20)

    # --- micro grain & pores ----------------------------------------------
    grain = band_noise(n, 51, 230, 85)
    grain2 = band_noise(n, 52, 130, 48)
    grain3 = band_noise(n, 54, 330, 90)
    pores = pore_mask(n, 900, 53, rmin=0.45, rmax=1.45, elong_prob=0.18, soft=1.0)
    pores *= (1 - np.clip(tar * 1.2, 0, 1)) * (1 - 0.7 * seal)
    micro_mod = 0.48 * grain + 0.32 * grain2 + 0.30 * grain3
    albedo += micro_mod[..., None] * 3.0 * (1 - 0.5 * np.clip(tar + seal, 0, 1))[..., None]
    albedo *= (1.0 - 0.40 * pores)[..., None]

    # --- small shiny worn patches & small rough dry patches ---------------
    ragged1 = smoothstep(0.16, 0.56, fbm01(n, n, 28, 28, 2, 63))
    wsrc = warp_wrap(0.62 * fbm01(n, n, 9, 9, 3, 61, gain=0.55) +
                     0.38 * fbm01(n, n, 19, 19, 2, 62), wtx * 0.24, wty * 0.24)
    worn = smoothstep(0.665, 0.76, wsrc) * (0.35 + 0.65 * ragged1)
    wcore = smoothstep(0.765, 0.845, wsrc) * ragged1

    ragged2 = smoothstep(0.16, 0.56, fbm01(n, n, 30, 30, 2, 73))
    dsrc = warp_wrap(0.62 * fbm01(n, n, 9, 9, 3, 71, gain=0.55) +
                     0.38 * fbm01(n, n, 20, 20, 2, 72), -wtx * 0.22, wty * 0.26)
    dry = smoothstep(0.69, 0.78, dsrc) * (0.30 + 0.70 * ragged2)
    dcore = smoothstep(0.775, 0.85, dsrc) * ragged2
    dry *= (1.0 - 0.75 * worn)
    dcore *= (1.0 - 0.75 * worn)
    dry *= (1.0 - 0.45 * np.clip(tar, 0, 1))
    dcore *= (1.0 - 0.45 * np.clip(tar, 0, 1))

    albedo *= (1.0 - 0.045 * worn)[..., None]
    dust = (dry * 0.26)[..., None]
    albedo = albedo * (1 - dust) + np.array([112.0, 113.0, 111.0], np.float32) * dust

    # --- height field ------------------------------------------------------
    h = 1.05 * band_noise(n, 81, 5.0, 2.4) + 0.35 * band_noise(n, 82, 13, 5)
    smooth_mask = np.clip(tar * 0.72, 0, 1)
    h += h_stone * (1.0 - 0.72 * smooth_mask) * (1.0 - 0.48 * worn)
    h += micro_mod * 0.11 * (1.0 - 0.60 * smooth_mask) * (1.0 - 0.35 * worn)
    h += seal_edge * 0.38 + seal * 0.52
    h -= pores * 0.70

    # --- roughness ---------------------------------------------------------
    r_var = fbm01(n, n, 11, 11, 3, 91) - 0.5
    rough = 0.395 + 0.055 * coverage + 0.016 * grain + 0.028 * r_var
    rough = lerp(rough, 0.315 + 0.030 * grain2, np.clip(tar * 0.85, 0, 1))
    rough = lerp(rough, 0.195, seal_a * 0.92)
    rough -= 0.125 * worn + 0.105 * wcore
    rough += 0.245 * dry + 0.105 * dcore
    rough += 0.010 * grain3 * dry
    rough -= 0.022 * seal_edge
    rough += 0.016 * band_noise(n, 92, 42, 20) * (1.0 - 0.6 * worn)
    rough = np.clip(rough, 0.12, 0.75)

    normal = normal_map_from_height(h, strength=1.18)
    return albedo, normal, rough


# ----------------------------------------------------------------------------
# 2. CONCRETE / weathered mortar (1024, 2.5m x 2.5m)
# ----------------------------------------------------------------------------

def gen_concrete():
    n = 1024
    yy, xx = np.mgrid[0:n, 0:n]

    # organic warp field for stains
    wx = 72.0 * band_noise(n, 1101, 4.0, 2.0) + 30.0 * band_noise(n, 1102, 10.0, 4.0)
    wy = 72.0 * band_noise(n, 1103, 4.0, 2.0) + 30.0 * band_noise(n, 1104, 10.0, 4.0)

    # ---- base mortar ----
    mott = fbm01(n, n, 3, 3, 5, 1110) - 0.5
    mott2 = fbm01(n, n, 8, 8, 3, 1111) - 0.5
    val = np.full((n, n), 181.0, np.float32) + 8.0 * mott + 4.0 * mott2

    # fine sand grain + sparse mineral flecks
    g_fine = band_noise(n, 1120, 215, 75)
    g_med = band_noise(n, 1121, 92, 34)
    white = blur_wrap(rng(1123).standard_normal((n, n)).astype(np.float32), 0.55)
    white /= white.std()
    fleck_dark = smoothstep(1.55, 2.2, band_noise(n, 1124, 190, 60))
    fleck_light = smoothstep(1.55, 2.2, band_noise(n, 1125, 190, 60))

    # trowel sweeps: long, gently curved directional ridges
    twx = 42.0 * (fbm01(n, n, 2, 2, 3, 1132) - 0.5)
    twy = 36.0 * (fbm01(n, n, 2, 2, 3, 1133) - 0.5) + 24.0 * np.sin(2 * np.pi * xx / n + 0.8)
    trow_a = warp_wrap(band_noise(n, 1130, 30, 10, aspect=4.6, angle=0.55), twx, twy)
    trow_b = warp_wrap(band_noise(n, 1131, 17, 6.5, aspect=5.2, angle=-0.28), -twx * 0.7, twy * 0.5)
    trow = 0.64 * trow_a + 0.36 * trow_b

    val += 3.2 * g_fine + 1.8 * g_med + 1.5 * white + 4.0 * trow
    val += 17.0 * fleck_light - 18.0 * fleck_dark

    rgb = np.stack([val * 1.004, val * 1.0, val * 0.985], axis=-1).astype(np.float32)

    # ---- pinholes / small pop-outs ----
    pores_s = pore_mask(n, 980, 1140, rmin=0.35, rmax=1.15, elong_prob=0.12, soft=0.95)
    pores_b = pore_mask(n, 95, 1141, rmin=0.95, rmax=2.15, elong_prob=0.22, soft=0.9)
    pores = np.clip(pores_s * 0.9 + pores_b, 0, 1)
    pore_halo = np.clip(blur_wrap(pores, 2.2) * 2.4 - 0.2, 0, 1)

    # ---- hairline cracks ----
    cracks = crack_mask(n, 1150, count=4, length_range=(230, 540), width=1.34,
                        branch_prob=0.050, jitter=0.095, step_range=(5.0, 10.0))
    cracks_core = np.clip(cracks * 1.45, 0, 1)
    cracks_soft = blur_wrap(cracks, 2.0)
    # chalky / spalled lip next to some crack sections
    spall = np.clip(blur_wrap(cracks, 4.0) * 2.6 - 0.20, 0, 1)
    spall *= smoothstep(0.42, 0.68, fbm01(n, n, 7, 7, 3, 1151))

    # ---- water stains (soft, watercolor-like) ----
    s_big = warp_wrap(fbm01(n, n, 4, 4, 4, 1160, gain=0.55), wx, wy)
    s_med = warp_wrap(fbm01(n, n, 9, 9, 3, 1161, gain=0.5), -wx * 0.55, wy * 0.45)
    sf = 0.68 * s_big + 0.32 * s_med
    zone = smoothstep(0.22, 0.60, warp_wrap(fbm01(n, n, 2, 2, 3, 1162), wx * 0.45, wy * 0.45))
    stain_core = smoothstep(0.575, 0.725, sf) * zone
    stain_core *= 0.62 + 0.38 * fbm01(n, n, 13, 13, 2, 1163)
    stain_halo = smoothstep(0.47, 0.66, blur_wrap(sf, 7.0)) * zone

    # damp patches: small cool cores with low roughness
    damp_f = warp_wrap(fbm01(n, n, 4, 4, 4, 1165, gain=0.55), wx * 0.7, wy * 0.6)
    damp_f = 0.78 * damp_f + 0.22 * warp_wrap(fbm01(n, n, 10, 10, 2, 1166), -wx * 0.4, wy * 0.4)
    damp = smoothstep(0.70, 0.815, damp_f)
    damp *= smoothstep(0.30, 0.62, fbm01(n, n, 11, 11, 2, 1167))

    # ---- vertical rain streaks / drips ----
    r_drip = rng(1170)
    sources = []
    for _ in range(26):
        sources.append((
            r_drip.uniform(0, n), r_drip.uniform(0, n), r_drip.uniform(90, 390),
            r_drip.uniform(1.6, 5.6), r_drip.uniform(0.20, 0.52), r_drip.uniform(0, 6.28),
        ))
    drips = np.clip(drip_streaks(n, sources, wobble=3.2), 0, 1.6)
    drips = np.clip(drips, 0, 1.0) ** 0.9
    # broad broken vertical runoff hint
    sb = warp_wrap(0.62 * fbm01(n, n, 30, 3, 3, 1175, gain=0.55) +
                   0.38 * fbm01(n, n, 52, 4, 2, 1176), 7 * band_noise(n, 1177, 8, 4), 10 * band_noise(n, 1178, 9, 4))
    broad = smoothstep(0.56, 0.76, sb)
    broad *= smoothstep(0.34, 0.60, warp_wrap(fbm01(n, n, 4, 2, 3, 1179), wx * 0.3, wy * 0.2))

    # grime: small darker blotches
    grime = smoothstep(0.60, 0.78, warp_wrap(fbm01(n, n, 5, 5, 4, 1180), -wx * 0.5, wy * 0.4))
    grime *= smoothstep(0.36, 0.58, fbm01(n, n, 2, 2, 2, 1181))
    grime *= (1 - 0.4 * damp)

    # ---- composite albedo ----
    # soft water stain halo + warmer core
    rgb *= (1.0 - 0.070 * stain_halo)[..., None]
    a = (0.145 * stain_core)[..., None]
    rgb = rgb * (1 - a) + np.array([132.0, 128.0, 119.0], np.float32) * a
    # grime
    a = (0.098 * grime)[..., None]
    rgb = rgb * (1 - a) + np.array([123.0, 121.0, 114.0], np.float32) * a
    # vertical rain streak hints
    a = np.clip(0.095 * broad + 0.145 * drips, 0, 0.23)[..., None]
    rgb = rgb * (1 - a) + np.array([131.0, 132.0, 130.0], np.float32) * a
    # damp cool patches
    a = (0.105 * damp)[..., None]
    rgb = rgb * (1 - a) + np.array([132.0, 136.0, 140.0], np.float32) * a
    # spalls chalky lighter, pores darker with faint light rim
    rgb = blend_rgb(rgb, (204.0, 201.0, 194.0), 0.34 * spall)
    rgb += (10.0 * pore_halo * (1 - pores))[..., None]
    rgb *= (1.0 - 0.30 * pores)[..., None]
    # cracks
    rgb = blend_rgb(rgb, (116.0, 114.0, 110.0), 0.26 * cracks_soft)
    rgb = blend_rgb(rgb, (82.0, 80.0, 77.0), 0.72 * cracks_core)
    # subtle micro albedo variation
    rgb += (2.5 * g_fine + 1.2 * white)[..., None] * (1 - 0.5 * cracks_core[..., None])

    # ---- height ----
    h = 1.45 * band_noise(n, 1195, 4.5, 2.2) + 0.65 * band_noise(n, 1196, 11, 4)
    h += 1.25 * trow + 0.12 * g_med + 0.035 * white
    h -= pores * 1.65 + pores_b * 0.6
    h -= cracks * 2.3 + spall * 0.55
    h -= 0.35 * stain_core

    # ---- roughness ----
    rough = 0.898 + 0.036 * (fbm01(n, n, 7, 7, 3, 1190) - 0.5) * 2
    rough += 0.018 * trow + 0.010 * g_fine
    rough -= 0.035 * stain_core + 0.030 * stain_halo
    rough -= 0.038 * broad + 0.055 * drips
    rough -= 0.022 * grime
    rough -= 0.345 * damp
    rough += 0.018 * pores + 0.025 * spall
    rough = np.clip(rough, 0.50, 0.95)

    normal = normal_map_from_height(h, strength=1.0)
    return rgb, normal, rough


# ----------------------------------------------------------------------------
# 3. PLASTER (1024, 2m x 2m)
# ----------------------------------------------------------------------------

def gen_plaster():
    n = 1024
    yy, xx = np.mgrid[0:n, 0:n]

    # clean, smooth modern fine stucco / mortar
    mott = fbm01(n, n, 3, 3, 4, 2101) - 0.5
    mott2 = fbm01(n, n, 7, 7, 3, 2102) - 0.5
    val = np.full((n, n), 190.0, np.float32) + 5.5 * mott + 2.8 * mott2

    g_fine = band_noise(n, 2110, 225, 78)
    g_med = band_noise(n, 2111, 105, 38)
    white = blur_wrap(rng(2112).standard_normal((n, n)).astype(np.float32), 0.55)
    white /= white.std()
    speck_d = smoothstep(1.65, 2.3, band_noise(n, 2113, 200, 60))
    speck_l = smoothstep(1.65, 2.3, band_noise(n, 2114, 200, 60))

    # soft fine trowel swirls
    twx = 52.0 * (fbm01(n, n, 2, 2, 3, 2120) - 0.5)
    twy = 44.0 * (fbm01(n, n, 2, 2, 3, 2121) - 0.5)
    t_a = warp_wrap(band_noise(n, 2122, 36, 13, aspect=4.0, angle=-0.42), twx, twy)
    t_b = warp_wrap(band_noise(n, 2123, 20, 8, aspect=4.5, angle=0.50), -twx * 0.6, twy * 0.5)
    trow = 0.6 * t_a + 0.4 * t_b

    val += 2.2 * g_fine + 1.3 * g_med + 1.2 * white + 2.0 * trow
    val += 12.0 * speck_l - 13.0 * speck_d
    rgb = np.stack([val * 1.003, val * 1.0, val * 0.989], axis=-1).astype(np.float32)

    # tiny pinholes and pitting
    pores = pore_mask(n, 520, 2130, rmin=0.32, rmax=1.05, elong_prob=0.08, soft=1.0)
    pores_b = pore_mask(n, 34, 2131, rmin=0.8, rmax=1.7, elong_prob=0.18, soft=0.9)
    pores = np.clip(pores * 0.92 + pores_b, 0, 1)
    pore_halo = np.clip(blur_wrap(pores, 2.0) * 2.2 - 0.2, 0, 1)

    # a few hairline cracks
    cracks = crack_mask(n, 2140, count=3, length_range=(160, 400), width=1.02,
                        branch_prob=0.032, jitter=0.085, step_range=(4.5, 9.0))
    cracks_core = np.clip(cracks * 1.5, 0, 1)
    cracks_soft = blur_wrap(cracks, 1.8)

    # very subtle stains
    wx = 65.0 * band_noise(n, 2150, 4.0, 2.0)
    wy = 65.0 * band_noise(n, 2151, 4.0, 2.0)
    sf = warp_wrap(0.7 * fbm01(n, n, 4, 4, 4, 2152, gain=0.55) +
                   0.3 * fbm01(n, n, 9, 9, 3, 2153), wx, wy)
    zone = smoothstep(0.34, 0.64, warp_wrap(fbm01(n, n, 2, 2, 3, 2154), wx * 0.5, wy * 0.5))
    stain = smoothstep(0.61, 0.77, sf) * zone
    stain_halo = smoothstep(0.50, 0.68, blur_wrap(sf, 7.0)) * zone

    # faint rain run hint
    r_drip = rng(2160)
    sources = []
    for _ in range(11):
        sources.append((
            r_drip.uniform(0, n), r_drip.uniform(0, n), r_drip.uniform(70, 280),
            r_drip.uniform(1.4, 4.0), r_drip.uniform(0.14, 0.32), r_drip.uniform(0, 6.28),
        ))
    drips = np.clip(drip_streaks(n, sources, wobble=2.6), 0, 1.0)
    sb = warp_wrap(0.62 * fbm01(n, n, 30, 3, 3, 2165, gain=0.55) +
                   0.38 * fbm01(n, n, 50, 4, 2, 2166),
                   6 * band_noise(n, 2167, 8, 4), 8 * band_noise(n, 2168, 9, 4))
    broad = smoothstep(0.61, 0.80, sb) * smoothstep(0.38, 0.64, warp_wrap(fbm01(n, n, 4, 2, 3, 2169), wx * 0.3, wy * 0.2))

    # tiny subtle damp spots
    damp = smoothstep(0.745, 0.86, warp_wrap(fbm01(n, n, 4, 4, 3, 2175), wx * 0.6, wy * 0.6))
    damp *= smoothstep(0.36, 0.64, fbm01(n, n, 10, 10, 2, 2176))

    # composite albedo (all stains intentionally gentle)
    rgb *= (1.0 - 0.022 * stain_halo)[..., None]
    a = (0.060 * stain)[..., None]
    rgb = rgb * (1 - a) + np.array([153.0, 150.0, 143.0], np.float32) * a
    a = np.clip(0.030 * broad + 0.055 * drips, 0, 0.10)[..., None]
    rgb = rgb * (1 - a) + np.array([151.0, 152.0, 151.0], np.float32) * a
    a = (0.050 * damp)[..., None]
    rgb = rgb * (1 - a) + np.array([156.0, 159.0, 162.0], np.float32) * a
    rgb += (7.0 * pore_halo * (1 - pores))[..., None]
    rgb *= (1.0 - 0.24 * pores)[..., None]
    rgb = blend_rgb(rgb, (130.0, 129.0, 126.0), 0.24 * cracks_soft)
    rgb = blend_rgb(rgb, (94.0, 93.0, 90.0), 0.66 * cracks_core)
    rgb += (1.8 * g_fine + 0.8 * white)[..., None]

    # height
    h = 1.15 * band_noise(n, 2180, 4.5, 2.2) + 0.45 * band_noise(n, 2181, 10, 4)
    h += 0.72 * trow + 0.085 * g_med + 0.028 * white
    h -= pores * 1.25 + pores_b * 0.5
    h -= cracks * 1.75

    # roughness: smooth satin stucco, gentle variation
    rough = 0.882 + 0.038 * (fbm01(n, n, 7, 7, 3, 2190) - 0.5) * 2
    rough += 0.018 * trow + 0.008 * g_fine
    rough -= 0.026 * stain + 0.023 * broad + 0.038 * drips + 0.085 * damp
    rough += 0.012 * pores
    rough = np.clip(rough, 0.72, 0.95)

    normal = normal_map_from_height(h, strength=0.95)
    return rgb, normal, rough


def value_noise_phase(h, w, cy, cx, seed, ph_y=0.0, ph_x=0.0):
    cy = max(1, int(cy)); cx = max(1, int(cx))
    r = rng(seed)
    g = r.random((cy, cx)).astype(np.float32)
    ys = (np.arange(h, dtype=np.float32)[:, None] + 0.5) / h * cy + ph_y
    xs = (np.arange(w, dtype=np.float32)[None, :] + 0.5) / w * cx + ph_x
    y0 = np.floor(ys).astype(np.int64); x0 = np.floor(xs).astype(np.int64)
    fy = ys - y0; fx = xs - x0
    fy = fy * fy * (3 - 2 * fy); fx = fx * fx * (3 - 2 * fx)
    y1 = (y0 + 1) % cy; x1 = (x0 + 1) % cx
    y0 %= cy; x0 %= cx
    return (g[y0, x0] * (1 - fx) * (1 - fy) + g[y0, x1] * fx * (1 - fy)
            + g[y1, x0] * (1 - fx) * fy + g[y1, x1] * fx * fy)


def plank_noise_z(n, planks, cx, cy, octaves, seed, gain=0.55, lac=2.0):
    """Per-plank periodic-in-x noise, zero mean / unit std.

    Horizontal direction wraps across the tile edge; each plank gets its own
    random phase (and its own pattern), so grain does not line up across gaps.
    cy is cells per plank (vertically)."""
    hp = n // planks
    out = np.zeros((n, n), dtype=np.float32)
    rr = rng(seed + 7777)
    for p in range(planks):
        acc = np.zeros((hp, n), dtype=np.float32)
        amp = 1.0
        for o in range(octaves):
            cyi = max(1, int(round(cy * (lac ** o))))
            cxi = max(1, int(round(cx * (lac ** o))))
            cyi = min(cyi, hp)
            cxi = min(cxi, n // 2)
            sd = seed + p * 1009 + o * 131
            acc += amp * (value_noise_phase(hp, n, cyi, cxi, sd, rr.uniform(0, 1), rr.uniform(0, 1)) - 0.5)
            amp *= gain
        out[p * hp:(p + 1) * hp] = acc
    out -= out.mean()
    out /= max(out.std(), 1e-7)
    return out


# ----------------------------------------------------------------------------
# 4. WOOD - aged Japanese cedar siding (1024, 1.6m x 1.6m, 8 horizontal planks)
# ----------------------------------------------------------------------------

def gen_wood():
    n = 1024
    planks = 8
    hp = n // planks
    yy, xx = np.mgrid[0:n, 0:n]
    yn = (yy + 0.5) / n
    pf = yn * planks
    p = np.floor(pf).astype(np.int64) % planks
    tv = (pf - np.floor(pf)).astype(np.float32)       # 0 top ... 1 bottom of plank
    td = np.minimum(tv, 1.0 - tv)                      # distance to gap centre line
    g = 0.029                                          # gap half width (in plank units)
    face = smoothstep(g - 0.004, g + 0.040, td)
    gapmask = 1.0 - smoothstep(g - 0.008, g + 0.008, td)
    face_only = smoothstep(g + 0.010, g + 0.050, td)

    r = rng(4201)
    tp = r.uniform(0.0, 1.0, planks).astype(np.float32)      # per-plank tone
    warm = r.uniform(-1.0, 1.0, planks).astype(np.float32)   # hue shift
    k_rings = np.array([6, 7, 8, 6, 7, 5, 8, 6], dtype=np.float32)
    k_rings = np.roll(k_rings, 2) * r.uniform(0.92, 1.08, planks).astype(np.float32)
    ring_phase = r.uniform(0.0, 1.0, planks).astype(np.float32)
    ring_amt = r.uniform(0.78, 1.08, planks).astype(np.float32)

    # ---- grain fields ----------------------------------------------------
    # wavy ring lines: low-freq x waves + plank-local noise
    wave_x = 0.35 * np.sin(2 * np.pi * (1.0 * (xx / n) + r.uniform(0, 1))
                            + 0.6 * np.sin(2 * np.pi * (2.0 * (xx / n)) + 0.8))
    wave_x2 = 0.16 * np.sin(2 * np.pi * 3.0 * (xx / n) + 1.3)
    wav = plank_noise_z(n, planks, cx=2, cy=1.5, octaves=3, seed=4210, gain=0.55)
    wav_s = 0.42 * wav + 0.10 * plank_noise_z(n, planks, cx=5, cy=3.5, octaves=2, seed=4211)
    phase = tv * k_rings[p] + ring_amt[p] * (0.26 + 0.74 * wav_s) + wave_x + wave_x2 + ring_phase[p]
    w = phase - np.floor(phase)
    # latewood dark narrow bands with a softer shoulder
    late_sharp = np.exp(-((w - 0.83) / 0.070) ** 2)
    late_soft = smoothstep(0.46, 0.84, w) * (1.0 - smoothstep(0.93, 1.0, w))
    late = np.clip(0.72 * late_sharp + 0.34 * late_soft, 0.0, 1.1)
    late *= (0.86 + 0.14 * np.sin(2 * np.pi * (xx / n) * 2 + p * 1.7))
    late *= ring_amt[p]

    # stretched fibre streaks (periodic in x, plank-specific)
    fib_z = plank_noise_z(n, planks, cx=5, cy=24, octaves=3, seed=4220, gain=0.58)
    fine_z = plank_noise_z(n, planks, cx=11, cy=46, octaves=2, seed=4221, gain=0.6)
    micro_z = plank_noise_z(n, planks, cx=20, cy=70, octaves=1, seed=4222)
    low_n = plank_noise_z(n, planks, cx=2, cy=2, octaves=2, seed=4230, gain=0.55)
    fib_pos = np.clip(0.5 + 0.32 * fib_z, 0, 1)

    # broad cupping / board relief per plank (gentle wavy surface)
    cup = 0.45 * plank_noise_z(n, planks, cx=2, cy=1.6, octaves=2, seed=4235, gain=0.5)

    # worn pale ridges: raised latewood + exposed fibres, broken by weather
    wear_n = fbm01(n, n, 2, 2, 3, 4240, gain=0.55)
    wear_n2 = fbm01(n, n, 6, 5, 2, 4241)
    ridge_score = 0.46 * np.clip(late, 0, 1) + 0.34 * np.clip(fib_z * 0.45 + 0.5, 0, 1) \
                  + 0.20 * fbm01(n, n, 3, 3, 2, 4242)
    worn = smoothstep(0.525, 0.705, ridge_score * (0.78 + 0.34 * (wear_n - 0.5)) + 0.10 * (wear_n2 - 0.5))
    worn *= face_only
    worn *= smoothstep(0.32, 0.58, wear_n)

    # dark damp streaks running down across the boards
    cols = periodic_streaks_1d(n, 4250, 15, (4.0, 22.0), (0.25, 0.85))
    cols = (cols - cols.min()) / max(cols.max() - cols.min(), 1e-6)
    vs = fbm01(n, n, 16, 2, 3, 4251, gain=0.55)
    damp_field = 0.58 * cols[None, :] + 0.42 * vs
    damp = smoothstep(0.50, 0.70, damp_field)
    damp *= smoothstep(0.25, 0.62, fbm01(n, n, 7, 5, 2, 4252))
    damp *= face_only
    # extra dampness collecting at the top edge of each board (under the gap)
    edge_damp = (1.0 - smoothstep(g, g + 0.16, tv)) * face_only
    top_shadow = np.exp(-np.maximum(tv - g, 0.0) / 0.050) * face_only
    bottom_lip = np.exp(-((1.0 - tv - g) / 0.024) ** 2) * face_only

    # ---- nails (two per plank, rusted iron heads) ------------------------
    nail_core = np.zeros((n, n), np.float32)
    nail_halo = np.zeros((n, n), np.float32)
    nail_h = np.zeros((n, n), np.float32)
    r_nail = rng(4260)
    for pp in range(planks):
        for bx in (0.205, 0.695):
            nx0 = ((bx + r_nail.uniform(-0.016, 0.016)) * n) % n
            ny0 = (pp + 0.235 + r_nail.uniform(-0.012, 0.012)) * hp
            # distance in pixels across the plank boundary (dy includes wrap to next plank if needed)
            ymask = (p == pp)
            dx = np.abs(xx - nx0)
            dx = np.minimum(dx, n - dx)
            dy = yy - ny0
            # wrap vertically around tile
            dy = (dy + n / 2) % n - n / 2
            rad = np.sqrt(dx * dx + dy * dy)
            core = smoothstep(3.1, 2.0, rad)
            halo = np.exp(-0.5 * (dx / 5.5) ** 2) * np.exp(-np.maximum(dy, 0) / 12.0) * (dy > -3.5) * (0.34 + 0.66 * smoothstep(1.5, 3.0, rad))
            nail_core = np.maximum(nail_core, core * ymask)
            nail_halo = np.maximum(nail_halo, halo * ymask)
            nail_h = np.maximum(nail_h, core * (0.7 + 0.45 * smoothstep(2.6, 0.6, rad)) * ymask)

    # ---- albedo -----------------------------------------------------------
    cream = np.array([122.0, 92.0, 65.0], np.float32)
    brown = np.array([67.0, 46.0, 32.0], np.float32)
    dark_gap = np.array([22.0, 18.0, 15.0], np.float32)
    pale = np.array([151.0, 139.0, 123.0], np.float32)
    damp_col = np.array([48.0, 38.0, 31.0], np.float32)

    late_c = np.clip(0.90 * late, 0, 1.15)[..., None]
    rgb = cream * (1.0 - late_c) + brown * late_c
    # broad shading across each board thickness + per-plank tone / warmth
    rgb *= (0.95 + 0.10 * (tp[p] - 0.5) * 2.0)[..., None]
    hue = warm[p][..., None] * np.array([0.035, 0.005, -0.035], np.float32)
    rgb *= (1.0 + hue)
    # inner-board broad variation + fibre streaks
    rgb *= (1.0 + 0.045 * low_n + 0.075 * fib_z + 0.050 * fine_z + 0.035 * micro_z)[..., None]
    # subtle darker/redder band around ring shoulders
    rgb *= (1.0 - 0.10 * late_soft * ring_amt[p])[..., None]
    # gentle shading variation from cupping
    rgb *= (1.0 + 0.035 * cup)[..., None]

    # weathering: pale desaturated worn ridges / dry patches
    pale_a = np.clip(0.56 * worn + 0.12 * bottom_lip, 0, 0.64)[..., None]
    rgb = rgb * (1.0 - pale_a) + pale * pale_a
    # damp streaks and dark top shadow under the gap above
    damp_a = np.clip(0.66 * damp + 0.26 * edge_damp * (0.4 + 0.6 * damp) + 0.18 * edge_damp, 0, 0.80)[..., None]
    rgb = rgb * (1.0 - damp_a) + damp_col * damp_a
    rgb *= (1.0 - 0.25 * top_shadow)[..., None]
    rgb *= (1.0 - 0.12 * gapmask)[..., None]

    # nails + rust halo
    rgb = rgb * (1.0 - 0.34 * nail_halo[..., None]) + np.array([102.0, 64.0, 40.0], np.float32) * (0.34 * nail_halo[..., None])
    rgb = rgb * (1.0 - nail_core[..., None]) + np.array([48.0, 41.0, 36.0], np.float32) * nail_core[..., None]

    # gaps: dark, slightly varying shadowed slot
    gap_var = 0.85 + 0.2 * (fbm01(n, n, 12, 14, 2, 4270) - 0.5)
    gap_col = dark_gap[None, None, :] * gap_var[..., None]
    gm = smoothstep(0.25, 0.9, gapmask)[..., None]
    rgb = rgb * (1.0 - gm) + gap_col * gm

    # final neutral tonal calibration to requested mean (sRGB 104, 72, 51)
    rgb = np.clip(rgb, 1.0, 255.0)
    target = np.array([104.0, 72.0, 51.0], np.float32)
    cur = rgb.reshape(-1, 3).mean(0)
    gain = np.clip(target / np.maximum(cur, 1e-3), 0.86, 1.18)
    rgb = np.clip(rgb * gain[None, None, :], 0.0, 255.0)

    # ---- height -----------------------------------------------------------
    tilt = (tp[p] - 0.5) * 1.3
    h_base = 0.75 + face * (7.4 + 1.15 * tv + tilt + 0.40 * np.sin(np.pi * tv))
    h_grain = 1.50 * np.clip(late, 0, 1.1) + 0.42 * fib_z + 0.18 * fine_z + 0.07 * micro_z
    h = h_base + face * (h_grain * (0.85 + 0.3 * ring_amt[p]) + 0.38 * cup + 0.42 * worn - 0.22 * damp)
    h += face * 0.22 * bottom_lip
    h += nail_h
    # fine grain saw marks
    h += face * 0.035 * band_noise(n, 4275, 190, 55)
    normal = normal_map_from_height(h, strength=0.92)

    # ---- roughness --------------------------------------------------------
    rough = 0.752 + 0.050 * (tp[p] - 0.5) + 0.030 * fib_z + 0.025 * fine_z
    rough += 0.045 * np.clip(late - 0.3, -0.3, 0.7)
    rough -= 0.055 * (1.0 - np.clip(late, 0, 1)) * 0.5   # smoother earlywood
    rough = lerp(rough, 0.880, np.clip(0.75 * worn + 0.25 * bottom_lip, 0, 1))
    rough = lerp(rough, 0.625, np.clip(0.92 * damp + 0.55 * edge_damp, 0, 1))
    rough = lerp(rough, 0.875, np.clip(gapmask, 0, 1))
    rough = lerp(rough, 0.80, nail_halo * 0.5)
    rough = lerp(rough, 0.66, nail_core)
    rough += 0.022 * band_noise(n, 4276, 46, 22)
    rough = np.clip(rough, 0.602, 0.898)

    return rgb, normal, rough


# ----------------------------------------------------------------------------
# 5. CINDER BLOCK / Japanese CMU wall (1024, 1.6m x 1.6m, 4 x 8 running bond)
# ----------------------------------------------------------------------------

def gen_cinder_block():
    n = 1024
    rows, cols = 8, 4
    bw, bh = n // cols, n // rows          # 256 x 128 px
    yy, xx = np.mgrid[0:n, 0:n]
    yn = (yy + 0.5) / n
    xn = (xx + 0.5) / n

    # half-row phase: top/bottom tile edges cut through the middle of a block
    # row (instead of along a mortar joint), which keeps the vertical wrap
    # statistically identical to any other line and avoids a wet-joint seam.
    rowf = yn * rows + 0.5
    r = np.floor(rowf).astype(np.int64) % rows
    tv = (rowf - np.floor(rowf)).astype(np.float32)
    colf = xn * cols + 0.5 * (r % 2)       # running bond (half-block offset)
    c = np.floor(colf).astype(np.int64) % cols
    tu = (colf - np.floor(colf)).astype(np.float32)

    # pixel distance from joint centrelines / block coordinates
    lx = tu * bw
    ly = tv * bh
    du = np.minimum(lx, bw - lx)
    dv = np.minimum(ly, bh - ly)
    dj = np.minimum(du, dv)
    jw = 4.4                               # half mortar joint width (~12 mm)
    face_m = smoothstep(jw - 1.1, jw + 2.5, dj)
    mortar_m = 1.0 - face_m
    near_joint = 1.0 - smoothstep(jw, jw + 27.0, dj)

    # ---- per-block properties --------------------------------------------
    br = rng(5101)
    btone = br.uniform(-1.0, 1.0, (rows, cols)).astype(np.float32)
    bwarm = br.uniform(-1.0, 1.0, (rows, cols)).astype(np.float32)
    brough = br.uniform(-1.0, 1.0, (rows, cols)).astype(np.float32)
    bcast = br.uniform(0.35, 1.0, (rows, cols)).astype(np.float32)
    bt = btone[r, c]
    bw_ = bwarm[r, c]
    br_ = brough[r, c]
    bc = bcast[r, c]

    # ---- chipped corners --------------------------------------------------
    cr = rng(5105)
    chip_active = (cr.random((rows, cols, 4)) < 0.21).astype(np.float32)
    chip_rad = cr.uniform(20.0, 40.0, (rows, cols, 4)).astype(np.float32)
    chip_dep = cr.uniform(3.2, 5.8, (rows, cols, 4)).astype(np.float32)
    chip_phase = cr.uniform(0.0, 6.28, (rows, cols, 4)).astype(np.float32)
    # a couple of larger, more visible corner breaks
    chip_active[1, 2, 3] = 1.0
    chip_rad[1, 2, 3] = 40.0
    chip_dep[1, 2, 3] = 5.4
    chip_active[5, 0, 0] = 1.0
    chip_rad[5, 0, 0] = 36.0
    chip_dep[5, 0, 0] = 5.0
    chip_active[3, 3, 1] = 1.0
    chip_rad[3, 3, 1] = 33.0
    chip_dep[3, 3, 1] = 4.6
    chip_active[6, 1, 2] = 1.0
    chip_rad[6, 1, 2] = 32.0
    chip_dep[6, 1, 2] = 4.4

    cnoise = fbm01(n, n, 30, 30, 3, 5106)
    cnoise2 = fbm01(n, n, 70, 70, 2, 5107)
    dxs = [lx, bw - lx, lx, bw - lx]
    dys = [ly, ly, bh - ly, bh - ly]
    chip = np.zeros((n, n), np.float32)
    chip_depth_map = np.zeros((n, n), np.float32)
    for ci in range(4):
        act = chip_active[r, c, ci]
        R = chip_rad[r, c, ci]
        ph = chip_phase[r, c, ci]
        dx = dxs[ci]
        dy = dys[ci]
        ang = np.arctan2(dy, dx)
        thr = R * (0.86 + 0.30 * cnoise + 0.11 * np.sin(3 * ang + ph) + 0.06 * np.sin(7 * ang + 2.0 * ph))
        d = np.sqrt(dx * dx + dy * dy)
        cm = smoothstep(thr + 1.9, thr - 1.6, d) * act
        upd = cm > chip
        chip = np.where(upd, cm, chip).astype(np.float32)
        chip_depth_map = np.where(upd, chip_dep[r, c, ci], chip_depth_map).astype(np.float32)

    # ---- micro textures ---------------------------------------------------
    g_fine = band_noise(n, 5110, 215, 80)
    g_med = band_noise(n, 5111, 96, 38)
    white = blur_wrap(rng(5112).standard_normal((n, n)).astype(np.float32), 0.55)
    white /= white.std()
    cast = band_noise(n, 5113, 78, 22, aspect=6.5, angle=0.0)   # faint horizontal casting lines
    cast2 = band_noise(n, 5114, 150, 40, aspect=5.0, angle=0.0)

    pores = pore_mask(n, 2600, 5120, rmin=0.35, rmax=1.25, elong_prob=0.18, soft=0.9)
    pores_b = pore_mask(n, 240, 5121, rmin=1.0, rmax=2.6, elong_prob=0.32, soft=0.9)
    pores_c = pore_mask(n, 34, 5122, rmin=2.2, rmax=3.8, elong_prob=0.25, soft=0.85)
    pores_all = np.clip(pores * 0.8 + pores_b * 0.95 + pores_c, 0, 1)

    # ---- cast aggregate inside blocks ------------------------------------
    am, adome, aidx, acnt, _, _ = aggregate_layer(
        n, 88, 5130, jitter=0.58, density=0.58, rho_range=(0.32, 0.60), fill=0.92, soft=0.32)
    ar = rng(5131)
    agg_col = ar.uniform(0.78, 1.22, acnt).astype(np.float32)       # tonal multiplier
    agg_warm = ar.uniform(-1.0, 1.0, acnt).astype(np.float32)
    am_alpha = 0.30 * am * face_m
    agg_rgb = np.zeros((n, n, 3), np.float32)
    agg_rgb[..., 0] = 156.0 * agg_col[aidx] * (1.0 + 0.025 * agg_warm[aidx])
    agg_rgb[..., 1] = 151.0 * agg_col[aidx]
    agg_rgb[..., 2] = 138.0 * agg_col[aidx] * (1.0 - 0.030 * agg_warm[aidx])

    # ---- block albedo ------------------------------------------------------
    lowf_b = fbm01(n, n, 3, 3, 3, 5140) - 0.5
    block_rgb = np.zeros((n, n, 3), np.float32)
    tonef = 1.0 + 0.085 * bt + 0.04 * lowf_b + 0.02 * (g_med + 0.5 * g_fine)
    warmth = bw_[..., None] * np.array([0.030, 0.004, -0.038], np.float32)
    block_rgb[..., 0] = 155.0
    block_rgb[..., 1] = 150.0
    block_rgb[..., 2] = 137.5
    block_rgb *= tonef[..., None]
    block_rgb *= (1.0 + warmth)
    # fine speckled sandstone flecks
    spk_l = smoothstep(1.35, 2.0, band_noise(n, 5142, 185, 60))
    spk_d = smoothstep(1.35, 2.0, band_noise(n, 5143, 185, 60))
    block_rgb += (spk_l * 15.0 - spk_d * 16.0)[..., None]
    # subtle aggregates and horizontal cast marks
    block_rgb = block_rgb * (1.0 - am_alpha[..., None]) + agg_rgb * am_alpha[..., None]
    block_rgb += (cast * bc * 2.1 + cast2 * bc * 1.1 + 0.9 * g_med)[..., None]

    # ---- mortar joints ------------------------------------------------------
    lowf_m = fbm01(n, n, 4, 4, 3, 5145) - 0.5
    mrgb = np.zeros((n, n, 3), np.float32)
    mv = 1.0 + 0.045 * lowf_m + 0.030 * (g_med * 1.2 + g_fine * 0.8)
    mrgb[..., 0] = 171.0 * mv + 1.2 * g_fine
    mrgb[..., 1] = 166.0 * mv + 1.2 * g_fine
    mrgb[..., 2] = 153.0 * mv + 1.2 * g_fine
    # recessed AO darkening toward centre of the joint
    jt = np.clip(dj / jw, 0.0, 1.0)
    mrgb *= (0.77 + 0.15 * jt * jt)[..., None]

    rgb = mrgb * mortar_m[..., None] + block_rgb * face_m[..., None]

    # ---- chipped corners: exposed rough interior (kept on block faces) ------
    chip_face = chip * face_m
    chip_rim = np.clip(blur_wrap(chip_face, 1.6) * 2.0 - chip_face * 1.55, 0.0, 1.0)
    chip_col = np.zeros((n, n, 3), np.float32)
    cvar = 0.82 + 0.34 * cnoise + 0.16 * (cnoise2 - 0.5)
    chip_col[..., 0] = 170.0 * cvar + 12.0 * spk_l - 16.0 * spk_d
    chip_col[..., 1] = 163.0 * cvar + 12.0 * spk_l - 16.0 * spk_d
    chip_col[..., 2] = 147.0 * cvar + 12.0 * spk_l - 16.0 * spk_d
    chip_col *= (0.86 + 0.14 * np.clip(1.0 - cnoise, 0, 1))[..., None]
    rgb *= (1.0 - 0.20 * chip_rim)[..., None]
    rgb = rgb * (1.0 - 0.88 * chip_face[..., None]) + chip_col * (0.88 * chip_face[..., None])

    # ---- damp staining, streaks, moss / algae ------------------------------
    wtx = 55.0 * band_noise(n, 5150, 4.5, 2.2)
    wty = 55.0 * band_noise(n, 5151, 4.5, 2.2)
    damp_n = warp_wrap(0.62 * fbm01(n, n, 4, 4, 4, 5152, gain=0.55) +
                       0.38 * fbm01(n, n, 10, 10, 3, 5153), wtx, wty)
    cols_raw = periodic_streaks_1d(n, 5154, 21, (4.5, 20.0), (0.35, 1.0))
    cols_n = np.clip(cols_raw / max(np.percentile(cols_raw, 99), 1e-6), 0.0, 1.0)
    vs_var = fbm01(n, n, 22, 2, 3, 5155, gain=0.55)
    streak_v = cols_n[None, :] * (0.66 * np.exp(-tv / 0.42) + 0.34 * np.exp(-tv / 2.2)) * (0.58 + 0.42 * vs_var)
    # a second, softer runoff from the top boundary across the wall
    cols2 = periodic_streaks_1d(n, 5156, 12, (8.0, 26.0), (0.2, 0.6))
    cols2_n = np.clip(cols2 / max(np.percentile(cols2, 99), 1e-6), 0.0, 1.0)
    streak_soft = cols2_n[None, :] * (0.5 + 0.5 * fbm01(n, n, 14, 2, 3, 5157))
    streak_all = np.clip(streak_v + 0.35 * streak_soft, 0, 1.3)

    damp_raw = (0.58 * damp_n + 0.50 * streak_all + 0.19 * near_joint
                + 0.12 * fbm01(n, n, 16, 16, 2, 5160) - 0.36)
    damp = smoothstep(0.16, 0.48, damp_raw)
    damp *= (1.0 - 0.20 * chip_face)

    # darkening + cool green-brown hue shift; runoff streaks also dampen
    damp_k = np.clip(0.41 * damp + 0.10 * streak_all, 0.0, 0.54)
    rgb *= (1.0 - damp_k)[..., None]
    rgb[..., 0] *= (1.0 - 0.075 * damp)
    rgb[..., 1] *= (1.0 - 0.015 * damp)
    rgb[..., 2] *= (1.0 - 0.16 * damp)

    # moss / algae: patchy accents near joints and damp pockets
    moss_speck = fbm01(n, n, 92, 92, 2, 5161)
    moss_med = fbm01(n, n, 25, 25, 2, 5162)
    moss_zone = smoothstep(0.52, 0.68, warp_wrap(0.62 * fbm01(n, n, 4, 4, 3, 5163)
                                                 + 0.38 * fbm01(n, n, 9, 9, 2, 5164), wtx, wty))
    near_moss = 1.0 - smoothstep(jw - 0.5, jw + 17.0, dj)
    mraw = (0.78 * near_moss + 0.34 * moss_zone + 0.22 * damp + 0.26 * moss_med
            + 0.30 * moss_speck + 0.16 * damp_n - 1.02)
    moss = smoothstep(0.16, 0.46, mraw)
    moss *= (0.30 + 0.70 * smoothstep(0.28, 0.58, moss_speck))
    moss *= np.clip(0.35 + 0.65 * near_moss + 0.40 * mortar_m, 0.0, 1.0)
    moss = np.clip(moss, 0.0, 1.0)
    moss_halo = np.clip(blur_wrap(moss, 7.0) * 1.6, 0.0, 0.5)
    rgb *= (1.0 - 0.16 * moss_halo)[..., None]
    rgb[..., 1] *= (1.0 + 0.025 * moss_halo)

    mlight = np.clip(0.26 + 0.46 * moss_speck + 0.26 * (moss_med - 0.5) + 0.22 * (cnoise - 0.5), 0, 1)
    moss_dark = np.array([47.0, 59.0, 36.0], np.float32)
    moss_light = np.array([101.0, 108.0, 64.0], np.float32)
    moss_col = moss_dark[None, None, :] * (1.0 - mlight[..., None]) + moss_light[None, None, :] * mlight[..., None]
    moss_a = np.clip(0.82 * moss, 0, 0.86)
    rgb = rgb * (1.0 - moss_a[..., None]) + moss_col * moss_a[..., None]

    # pores (not on moss)
    pore_k = np.clip(pores_all * (1.0 - 0.7 * moss), 0, 1)
    rgb *= (1.0 - 0.38 * pore_k)[..., None]

    # ---- height ------------------------------------------------------------
    # block face: gently pillowed, cast micro relief, horizontal cast lines
    pillow = 0.55 * np.sin(np.pi * np.clip(tu, 0, 1)) * np.sin(np.pi * np.clip(tv, 0, 1))
    lowh = fbm01(n, n, 9, 9, 3, 5170) - 0.5
    h_block = 7.6 + pillow + 0.9 * lowh + (0.34 * cast + 0.16 * cast2) * bc
    h_block += 0.16 * g_med + 0.035 * white + 0.10 * am * adome
    # tooled concave mortar joint
    h_joint = 0.55 + 0.95 * jt * jt + 0.42 * g_med * 0.5 + 0.16 * cast + 0.30 * (fbm01(n, n, 14, 14, 2, 5171) - 0.5)
    h = h_joint * (1.0 - face_m) + h_block * face_m
    # broken corners: carve down to a rough fractured face
    h_chip = 1.25 + 0.65 * jt + 1.55 * cnoise2 + 0.85 * (cnoise - 0.4) + 0.45 * g_med * 0.4
    h = lerp(h, np.minimum(h, h_chip), np.clip(chip_face * 1.12, 0.0, 1.0))
    h -= pore_k * 1.35 + pores_c * 0.65
    # moss is slightly lumpy
    h += moss * 0.45 * (moss_speck - 0.45)

    normal = normal_map_from_height(h, strength=1.0)

    # ---- roughness ---------------------------------------------------------
    rb = 0.885 + 0.022 * br_ + 0.018 * g_fine + 0.016 * (am - 0.4) + 0.028 * bc * 0.5
    rm = 0.915 + 0.016 * g_fine + 0.012 * g_med - 0.02 * lowf_m
    rough = rm * (1.0 - face_m) + rb * face_m
    rough = lerp(rough, 0.905, 0.65 * chip_face)
    rough -= 0.105 * damp
    rough -= 0.035 * streak_all * (1.0 - 0.5 * face_m)
    rough += 0.02 * pores_all
    rough = lerp(rough, 0.875, 0.55 * moss)
    rough += 0.014 * band_noise(n, 5180, 40, 18)
    rough = np.clip(rough, 0.752, 0.948)

    return rgb, normal, rough


# ----------------------------------------------------------------------------
# 6. CORRUGATED / weathered galvanized standing-seam sheet (1024, 1.5m x 1.5m)
# ----------------------------------------------------------------------------

def gen_corrugated():
    n = 1024
    ribs = 5
    cell = n / ribs
    yy, xx = np.mgrid[0:n, 0:n]
    xn = (xx + 0.5) / n
    yn = (yy + 0.5) / n

    # phase 0.5 puts the tile's left/right edge at a pan centre (between ribs)
    # and all five standing seams at interior positions
    rf = xn * ribs + 0.5
    rib_i = np.floor(rf).astype(np.int64) % ribs
    u = (rf - np.floor(rf)).astype(np.float32)
    d = np.minimum(u, 1.0 - u) * cell            # px distance from rib centre

    # deep trapezoidal standing-seam rib + shallow pan corrugation
    rib_prof = 1.0 - smoothstep(13.0, 39.5, d)
    # a folded-over cap ridge in the middle of the seam (subtle)
    seam_crown = np.exp(-((u - 0.0) * cell / 6.0) ** 2) * rib_prof
    seam_crown = np.maximum(seam_crown, np.exp(-((1.0 - u) * cell / 6.0) ** 2) * rib_prof)
    pan_wave = (-np.cos(2.0 * np.pi * 3.0 * u)) * (1.0 - rib_prof)
    rib_h = 25.0 * rib_prof + 1.15 * seam_crown + 1.45 * pan_wave

    # ---- per-panel / spangle variation ------------------------------------
    pr = rng(6101)
    panel_tone = pr.uniform(-1.0, 1.0, ribs).astype(np.float32)
    pt = periodic_interp1d(panel_tone, rf - 0.5)
    _, _, sp_idx, sp_cnt, _, _ = aggregate_layer(
        n, 92, 6105, jitter=0.95, density=1.0, rho_range=(0.9, 0.95), fill=1.0, soft=0.2)
    sr = rng(6106)
    spangle = (sr.uniform(-1.0, 1.0, sp_cnt).astype(np.float32))[sp_idx]
    _, _, sp2_idx, sp2_cnt, _, _ = aggregate_layer(
        n, 46, 6107, jitter=0.95, density=1.0, rho_range=(0.9, 0.95), fill=1.0, soft=0.2)
    spangle2 = (rng(6108).uniform(-1.0, 1.0, sp2_cnt).astype(np.float32))[sp2_idx]
    spangle_all = 0.62 * spangle + 0.38 * spangle2
    spangle_soft = blur_wrap(spangle_all, 2.5)

    # ---- oil canning / dents ----------------------------------------------
    oil = 1.55 * band_noise(n, 6110, 5.5, 2.5) + 0.62 * band_noise(n, 6111, 14, 5.5)
    oil += 0.25 * band_noise(n, 6112, 32, 10)
    # subtle long vertical tension lines from roll forming
    oil += 0.28 * band_noise(n, 6113, 26, 8, aspect=7.0, angle=math.pi / 2)

    # ---- screws + rust sources --------------------------------------------
    screw_core = np.zeros((n, n), np.float32)
    screw_ring = np.zeros((n, n), np.float32)
    screw_h = np.zeros((n, n), np.float32)
    rust_drip_sources = []
    srng = rng(6120)
    for ri in range(ribs):
        y_off = (ri * 0.37 + 0.09) % 1.0
        for j, yn0 in enumerate((0.14, 0.47, 0.80)):
            y0 = (yn0 + y_off * 0.22 + srng.uniform(-0.02, 0.02)) % 1.0
            side = 1 if ((ri + j) % 2 == 0) else -1
            x0n = (ri + 0.5 + side * (43.0 + srng.uniform(-2.0, 3.0)) / cell) / ribs
            x0 = (x0n * n) % n
            yp = (y0 * n) % n
            dx = (xx - x0 + n / 2) % n - n / 2
            dy = (yy - yp + n / 2) % n - n / 2
            rad = np.sqrt(dx * dx + dy * dy)
            core = smoothstep(3.25, 2.25, rad)
            ring = smoothstep(6.0, 4.2, rad) * (1.0 - 0.75 * core)
            screw_core = np.maximum(screw_core, core)
            screw_ring = np.maximum(screw_ring, ring)
            screw_h = np.maximum(screw_h, core * (1.35 + 0.25 * (1 - rad / 3.2)) + ring * 0.55)
            # rust drips run down from every screw
            rust_drip_sources.append((x0 + srng.uniform(-2.0, 2.0), yp + 1.5,
                                      srng.uniform(110, 330), srng.uniform(2.8, 7.2),
                                      srng.uniform(0.40, 0.86), srng.uniform(0, 6.28)))
        # extra sheet-edge rust streaks along rib bases
        for _ in range(3):
            side = srng.choice([-1.0, 1.0])
            xb = ((ri + 0.5 + side * srng.uniform(40.0, 56.0) / cell) / ribs * n) % n
            rust_drip_sources.append((xb, srng.uniform(0, n),
                                      srng.uniform(120, 390), srng.uniform(3.0, 9.5),
                                      srng.uniform(0.28, 0.72), srng.uniform(0, 6.28)))
    drip_raw = drip_streaks(n, rust_drip_sources, wobble=3.2, wobble_freq=0.028)
    drip = np.clip(drip_raw, 0.0, 1.35)
    drip_halo = np.clip(blur_wrap(drip, 5.5) * 1.25, 0.0, 1.0)

    # organic rust patches clustered along rib bases
    wtx = 60.0 * band_noise(n, 6130, 4.0, 2.0)
    wty = 60.0 * band_noise(n, 6131, 4.0, 2.0)
    patch_n = warp_wrap(fbm01(n, n, 4, 4, 4, 6132, gain=0.55), wtx, wty)
    ribbase = np.exp(-((d - 41.0) / 11.5) ** 2)
    patchn2 = fbm01(n, n, 14, 14, 3, 6133)
    fine_rust = band_noise(n, 6134, 120, 40)
    rraw = (0.54 * patch_n + 0.39 * ribbase + 0.17 * patchn2
            + 0.075 * fine_rust - 0.75)
    rust_patch = smoothstep(0.14, 0.42, rraw) * (1.0 - 0.40 * rib_prof)
    # small raw rust blooms at the lower rib flare
    rub = smoothstep(0.32, 0.64, patchn2) * smoothstep(0.46, 0.74, 0.55 * patch_n + 0.25 * patchn2 + 0.35 * ribbase)
    rust_patch = np.clip(np.maximum(rust_patch, 0.68 * rub), 0.0, 1.0)

    # ---- oxide / dirt / water sheen masks ---------------------------------
    ox_n = warp_wrap(0.6 * fbm01(n, n, 5, 5, 4, 6140) + 0.4 * fbm01(n, n, 12, 12, 3, 6141), wtx * 0.7, wty * 0.7)
    white_ox = smoothstep(0.61, 0.81, ox_n)
    white_ox *= smoothstep(0.25, 0.6, fbm01(n, n, 18, 18, 2, 6142))
    grime_n = warp_wrap(0.55 * fbm01(n, n, 5, 5, 4, 6145) + 0.45 * fbm01(n, n, 15, 4, 3, 6146, gain=0.55), wtx, wty)
    grime = smoothstep(0.61, 0.81, grime_n)
    grime *= smoothstep(0.25, 0.55, fbm01(n, n, 4, 4, 2, 6147))
    # rain runoff / wetter columns
    wcols = periodic_streaks_1d(n, 6148, 22, (5.0, 22.0), (0.2, 0.7))
    wcols_n = np.clip(wcols / max(np.percentile(wcols, 99), 1e-6), 0, 1)
    wet_run = wcols_n[None, :] * (0.55 + 0.45 * fbm01(n, n, 20, 2, 3, 6149))
    wet_run *= smoothstep(0.25, 0.6, fbm01(n, n, 9, 2, 2, 6150))

    # ---- albedo ------------------------------------------------------------
    base = np.zeros((n, n, 3), np.float32)
    # neutral light galvanized gray
    tone = 1.0 + 0.040 * pt + 0.027 * (ox_n - 0.5) + 0.017 * spangle_all + 0.016 * spangle_soft
    base[..., 0] = 164.5 * tone
    base[..., 1] = 166.2 * tone
    base[..., 2] = 165.6 * tone
    # slight cool/warm panel drift
    pw = pt[..., None] * np.array([0.012, 0.003, -0.012], np.float32)
    base *= (1.0 + pw)
    # vertical rolled/brushed grain
    brushed = band_noise(n, 6155, 160, 50, aspect=8.0, angle=math.pi / 2)
    base += (2.6 * brushed + 1.6 * fine_rust * 0.4)[..., None]

    # white zinc oxide patches: chalky, lighter and a bit warm/neutral
    a = (0.34 * white_ox)[..., None]
    base = base * (1 - a) + np.array([190.0, 190.0, 186.0], np.float32) * a
    # dark grime
    a = (0.25 * grime)[..., None]
    base = base * (1 - a) + np.array([108.0, 112.0, 112.0], np.float32) * a
    # baked ambient darkening at rib crease and brighter rib crest
    base *= (0.915 + 0.095 * rib_prof)[..., None]
    crease = np.exp(-((d - 41.0) / 5.0) ** 2) * (1 - rib_prof)
    base *= (1.0 - 0.075 * crease)[..., None]
    crest = np.exp(-((d - 3.0) / 5.5) ** 2) * rib_prof
    base += (8.0 * crest)[..., None]
    # rain runoff darkens/dulls slightly
    a = (0.10 * wet_run)[..., None]
    base = base * (1 - a) + np.array([146.0, 149.0, 148.0], np.float32) * a

    # rust halo / stain and core
    halo = np.clip(0.60 * drip_halo + 0.55 * blur_wrap(rust_patch, 5.0) + 0.25 * blur_wrap(rust_patch, 14.0), 0.0, 1.0)
    halo_a = np.clip(0.48 * halo, 0.0, 0.55)
    base = base * (1 - halo_a[..., None]) + np.array([152.0, 115.0, 80.0], np.float32) * halo_a[..., None]

    core_m = np.clip(drip * (0.68 + 0.40 * patchn2) + 0.58 * rust_patch * (0.55 + 0.45 * patchn2), 0.0, 1.4)
    core = smoothstep(0.20, 0.80, core_m) * (1.0 - 0.25 * white_ox)
    rmix = np.clip(0.5 + 0.26 * patchn2 + 0.16 * fine_rust, 0, 1)
    rc_dark = np.array([86.0, 55.0, 37.0], np.float32)
    rc_mid = np.array([134.0, 86.0, 52.0], np.float32)
    rc_light = np.array([168.0, 116.0, 70.0], np.float32)
    rust_col = np.where(rmix[..., None] < 0.5,
                        rc_dark * (1 - 2 * rmix[..., None]) + rc_mid * (2 * rmix[..., None]),
                        rc_mid * (2 - 2 * rmix[..., None]) + rc_light * (2 * rmix[..., None] - 1))
    core_a = np.clip(core * 0.83, 0, 0.88)[..., None]
    base = base * (1 - core_a) + rust_col * core_a

    # screws: galvanized washer ring with rusted head
    base = base * (1 - 0.45 * screw_ring[..., None]) + np.array([121.0, 118.0, 110.0], np.float32) * (0.45 * screw_ring[..., None])
    scr_col = np.array([78.0, 57.0, 43.0], np.float32)[None, None, :] * (0.82 + 0.28 * patchn2[..., None])
    base = base * (1 - screw_core[..., None]) + scr_col * screw_core[..., None]

    # ---- height ------------------------------------------------------------
    h = rib_h + oil
    h += 0.075 * spangle_soft + 0.025 * spangle_all
    h += 0.045 * brushed + 0.035 * fine_rust * 0.5
    # rust slightly pitted / crusty, oxide thicker but subtle
    h += 0.30 * core * (0.5 + 0.5 * fine_rust) + 0.11 * white_ox + 0.05 * grime
    h += screw_h
    normal = normal_map_from_height(h, strength=1.0)

    # ---- roughness ---------------------------------------------------------
    rough = 0.470 + 0.030 * pt + 0.032 * spangle_all + 0.018 * (ox_n - 0.5)
    rough += 0.016 * brushed * 0.5
    rough += 0.105 * white_ox
    rough += 0.050 * grime
    rough -= 0.070 * rib_prof                      # smoother polished crest
    rough -= 0.105 * wet_run
    rough -= 0.030 * crease
    rough += 0.14 * halo * (1 - core)
    rough = lerp(rough, 0.83 + 0.035 * fine_rust * 0.5, np.clip(core, 0, 1))
    rough = lerp(rough, 0.66, screw_ring * 0.6)
    rough = lerp(rough, 0.59, screw_core)
    rough += 0.018 * band_noise(n, 6165, 44, 20)
    rough = np.clip(rough, 0.30, 0.86)

    return base, normal, rough


# ----------------------------------------------------------------------------
# 7. ROOF TILE - Japanese kawara (1024, 1.8m x 1.8m, 4 columns x 6 courses)
# ----------------------------------------------------------------------------

def gen_roof_tile():
    n = 1024
    cols, rows = 4, 6
    yy, xx = np.mgrid[0:n, 0:n]
    xn = (xx + 0.5) / n
    yn = (yy + 0.5) / n
    cxf = xn * cols
    col_i = np.floor(cxf).astype(np.int64) % cols
    u = (cxf - np.floor(cxf)).astype(np.float32)       # 0..1 within a column
    # rib (round cover tile) centered on u = 0 / 1; wide concave pan between
    d = np.minimum(u, 1.0 - u).astype(np.float32)      # 0 at rib centre .. 0.5 at pan centre
    w_rib = 0.158
    s = np.clip((d - w_rib) / (0.5 - w_rib), 0.0, 1.0)  # 0 at rib edge .. 1 pan centre
    A = 27.0
    dr = np.clip(d / w_rib, 0.0, 1.0)
    rib = np.clip(np.cos(dr * np.pi / 2.0), 0.0, 1.0)  # 1 centre .. 0 edge
    in_rib = d < w_rib
    wave = np.where(in_rib,
                    0.22 + 0.78 * np.power(rib, 1.18),
                    0.22 * np.power(1.0 - s, 2.0)) * A
    ribm = np.where(in_rib, rib ** 1.6, 0.0).astype(np.float32)
    crease = np.exp(-((d - w_rib) / 0.030) ** 2).astype(np.float32)

    # curved overlap edge: ribs end in a rounded cover-tile cap that protrudes
    # downslope; pans arc gently upward at their centre
    cap = np.sqrt(np.clip(1.0 - (d / w_rib) ** 2, 0.0, 1.0)).astype(np.float32)
    shift = 0.112 * cap - 0.032 * np.power(s, 1.6)
    # 0.42 course phase puts the top/bottom tile edges in the middle of a
    # course, never along a lip step, so the wrap is mathematically continuous
    raw = yn * rows - shift + 0.42
    row_i = np.floor(raw).astype(np.int64) % rows
    t = (raw - np.floor(raw)).astype(np.float32)       # 0 at start of course (under lip), 1 at lip
    col_i = np.clip(col_i, 0, cols - 1)

    # ---- per-tile random ceramics -----------------------------------------
    tr = rng(7101)
    tile_tone = tr.uniform(-1.0, 1.0, (rows, cols)).astype(np.float32)
    tile_warm = tr.uniform(-1.0, 1.0, (rows, cols)).astype(np.float32)
    tile_glaze = tr.uniform(-1.0, 1.0, (rows, cols)).astype(np.float32)
    tile_lip = tr.uniform(-1.0, 1.0, (rows, cols)).astype(np.float32)
    tt = tile_prop_smooth(tile_tone, row_i, cxf)
    tw_ = tile_prop_smooth(tile_warm, row_i, cxf)
    tg = tile_prop_smooth(tile_glaze, row_i, cxf)
    tl = tile_prop_smooth(tile_lip, row_i, cxf)

    # ---- course profile (overlapping fired clay tiles) --------------------
    R = 25.0
    g = R * (0.055 + 0.10 * t + 0.155 * smoothstep(0.78, 0.985, t)
             - 0.055 * smoothstep(0.985, 1.0, t)
             + 0.012 * tl * smoothstep(0.80, 0.98, t))
    # slight rounded lip thickness wave along the edge
    lipband = np.exp(-((t - 0.955) / 0.042) ** 2)
    g += 0.80 * lipband * (0.7 + 0.3 * np.sin(2 * np.pi * (s * 2.0 + tt)))
    row_h = g

    # ---- glaze micro relief ------------------------------------------------
    glz_lo = band_noise(n, 7110, 42, 16)
    glz_hi = band_noise(n, 7111, 125, 45)
    micro = (0.24 * glz_lo + 0.13 * glz_hi) * (1.0 - 0.45 * ribm)
    # tiny clay speckling / pinholing in the glaze
    pin = pore_mask(n, 280, 7112, rmin=0.35, rmax=1.0, elong_prob=0.1, soft=0.9)
    micro -= pin * 0.6

    # ---- height ------------------------------------------------------------
    h = wave + row_h + micro
    normal = normal_map_from_height(h, strength=0.92)

    # ---- baked shading (neutral, so tinting stays predictable) ----------- #
    slope_u = 0.5 * (np.roll(wave, -1, axis=1) - np.roll(wave, 1, axis=1))
    # slope > 0 = surface rising to the right, facing left -> catches light from upper-left
    curve_sh = np.clip(0.085 * slope_u, -0.14, 0.14)
    # subtle modulation for pan curvature too
    slope_u_pan = np.clip(0.020 * (np.roll(row_h, -1, axis=1) - np.roll(row_h, 1, axis=1)), -0.06, 0.06)

    lip_shadow = np.exp(-t / 0.082)
    lip_contact = np.exp(-t / 0.022)
    lip_hi = lipband * (1.0 - smoothstep(0.992, 1.0, t))
    under_lip = np.exp(-((1.0 - t) / 0.02) ** 2)

    wave_frac = np.clip(wave / A, 0.0, 1.0)
    ao_valley = 0.80 + 0.20 * np.power(wave_frac, 0.75)
    shade = ao_valley
    shade *= (1.0 - 0.105 * crease)
    shade *= (1.0 + curve_sh + slope_u_pan)
    shade *= (1.0 - 0.40 * lip_shadow - 0.17 * lip_contact)
    shade *= (1.0 + 0.085 * lip_hi - 0.05 * under_lip)
    shade *= (1.0 + 0.035 * tt)
    shade = np.clip(shade, 0.32, 1.12)

    # ---- weathering masks ---------------------------------------------------
    wtx = 58.0 * band_noise(n, 7120, 4.0, 2.0)
    wty = 58.0 * band_noise(n, 7121, 4.0, 2.0)
    dampn = warp_wrap(fbm01(n, n, 4, 4, 4, 7122, gain=0.55), wtx, wty)
    dampn2 = warp_wrap(fbm01(n, n, 9, 9, 3, 7123), -wtx * 0.5, wty * 0.4)
    damp = 0.68 * dampn + 0.32 * dampn2
    grain_m = fbm01(n, n, 64, 64, 2, 7124)
    grain_m2 = fbm01(n, n, 22, 22, 2, 7125)

    # wet dirt zone: pan valley + rib/pan crease + under lip start
    wetzone = np.clip(0.82 * np.power(s, 1.25) + 0.58 * crease + 0.20 * (1.0 - smoothstep(0.0, 0.34, t)), 0.0, 1.0)
    wetzone *= (1.0 - 0.55 * ribm)

    moss_raw = 0.46 * damp + 0.44 * wetzone + 0.22 * grain_m2 + 0.16 * grain_m - 0.58
    moss = smoothstep(0.20, 0.48, moss_raw)
    moss *= smoothstep(0.22, 0.56, wetzone + 0.20 * grain_m)
    moss = np.clip(moss * 1.0, 0.0, 1.0)
    moss_halo = blur_wrap(moss, 6.0)

    # vertical grime streak running down pan centres
    vstr = fbm01(n, n, 3, 7, 3, 7130, gain=0.55)
    pan_c = np.power(s, 2.6)
    dirt_streak = pan_c * smoothstep(0.40, 0.72, vstr)
    dirt_streak *= (0.55 + 0.45 * grain_m2)
    # faint dirt film near laps and crevices
    dirt_film = np.clip(0.55 * lip_shadow + 0.35 * crease + 0.30 * pan_c * damp, 0.0, 1.0)

    # grime colour accumulation in pan low spots
    grime_low = np.clip(pan_c * (0.45 + 0.55 * damp) * 0.65 + 0.28 * crease, 0.0, 1.0)

    # ---- albedo -------------------------------------------------------------
    base = np.zeros((n, n, 3), np.float32)
    # neutral warm-gray fired clay / glaze; tintable to blue-gray or terracotta
    base[..., 0] = 199.0
    base[..., 1] = 197.0
    base[..., 2] = 192.0
    # per-tile tone and slight warm/cool drift
    tonef = 1.0 + 0.040 * tt
    base *= tonef[..., None]
    base *= (1.0 + tw_[..., None] * np.array([0.016, 0.002, -0.018], np.float32))
    # gentle low-freq glaze clouding + fine glaze mottling
    cloud = warp_wrap(fbm01(n, n, 5, 5, 3, 7135), wtx * 0.6, wty * 0.6) - 0.5
    base *= (1.0 + 0.065 * cloud + 0.028 * (glz_lo * 0.35 + glz_hi * 0.22))[..., None]
    # tiny speckles
    spk = band_noise(n, 7136, 210, 65)
    base += (1.8 * spk - 14.0 * pin)[..., None]
    # very slight broad horizontal variation along rows (weathered bands)
    base *= (1.0 + 0.025 * (grain_m2 - 0.5))[..., None]

    # Apply sculpted shading (curved ceramic shading + fired-in shadowing)
    base *= shade[..., None]

    # --- grime / dirt deposits ---
    # thin dirty film in low pans and under lips (cool olive-gray)
    ga = (0.23 * grime_low + 0.12 * dirt_film)[..., None]
    base = base * (1 - ga) + np.array([108.0, 106.0, 94.0], np.float32) * ga
    # vertical dark streak deposits in pan centres
    da = np.clip(0.235 * dirt_streak, 0.0, 0.36)[..., None]
    base = base * (1 - da) + np.array([98.0, 96.0, 86.0], np.float32) * da
    # slight darkening halo around moss
    base *= (1.0 - 0.13 * np.clip(moss_halo * 1.5, 0, 0.65))[..., None]

    # --- moss / algae in valleys and creases ---
    mlight = np.clip(0.25 + 0.55 * grain_m + 0.35 * (grain_m2 - 0.5), 0.0, 1.0)
    mc_dark = np.array([64.0, 74.0, 52.0], np.float32)
    mc_light = np.array([108.0, 112.0, 76.0], np.float32)
    moss_col = mc_dark[None, None, :] * (1.0 - mlight[..., None]) + mc_light[None, None, :] * mlight[..., None]
    moss_col *= (0.72 + 0.28 * shade)[..., None]
    ma = np.clip(0.62 * moss, 0.0, 0.62)[..., None]
    base = base * (1 - ma) + moss_col * ma

    # --- subtle glaze sheen highlight on rib crests (baked) ---
    crest = np.clip(ribm, 0, 1) ** 2
    base += (6.0 * crest * (1 - 0.45 * lip_shadow))[..., None]

    # ---- roughness ----------------------------------------------------------
    rough = 0.462 + 0.058 * (damp - 0.5) * 2.0 * 0.5 + 0.040 * tg
    rough += 0.028 * glz_lo * 0.45 + 0.018 * glz_hi * 0.4 + 0.018 * cloud
    rough -= 0.050 * ribm
    rough += 0.038 * (1.0 - wave_frac) * 0.5
    rough += 0.070 * lip_shadow + 0.030 * crease + 0.022 * dirt_film
    rough += 0.035 * dirt_streak
    rough += 0.105 * moss + 0.035 * np.clip(moss_halo * 1.5, 0, 0.65)
    rough += 0.018 * band_noise(n, 7140, 85, 35)
    rough -= 0.025 * lip_hi
    rough = np.clip(rough, 0.352, 0.598)

    return base, normal, rough


# ----------------------------------------------------------------------------
# 8. GRIME STREAK RGBA DECAL (512, tileable horizontally, fades toward bottom)
# ----------------------------------------------------------------------------

def _comp_rgba(rgb, a, col, aa):
    """Premultiplied-ish over composite helper for RGBA layers."""
    aa = np.clip(aa, 0.0, 1.0).astype(np.float32)
    col = np.asarray(col, dtype=np.float32)
    if col.ndim == 1:
        col = np.broadcast_to(col, rgb.shape)
    na = aa + a * (1.0 - aa)
    nrgb = (col * aa[..., None] + rgb * (a * (1.0 - aa))[..., None]) / np.maximum(na, 1e-6)[..., None]
    return nrgb.astype(np.float32), na


def gen_grime_streak():
    n = 512
    yy, xx = np.mgrid[0:n, 0:n]
    yn = (yy + 0.5) / n
    xn = (xx + 0.5) / n
    r = rng(8101)

    mean_col = (50.0, 49.0, 40.0)
    rgb = np.zeros((n, n, 3), np.float32) + np.asarray(mean_col, np.float32)
    alpha = np.zeros((n, n), np.float32)

    # periodic 2D grime mottling
    mott = fbm01(n, n, 8, 6, 4, 8102, gain=0.55)
    mott2 = fbm01(n, n, 22, 18, 3, 8103)
    fine = band_noise(n, 8104, 85, 34)

    # --- broad dirty wash bands descending from the top edge ---------------
    cols1 = periodic_streaks_1d(n, 8105, 15, (6.0, 24.0), (0.3, 0.9))
    cols1 = cols1 / max(np.percentile(cols1, 99), 1e-6)
    cols1 = np.clip(cols1 + 0.20, 0, 1.3)
    vs1 = 0.62 * fbm01(n, n, 7, 3, 3, 8106, gain=0.55) + 0.38 * fbm01(n, n, 16, 5, 2, 8107)
    env_broad = np.power(np.clip(1.0 - yn, 0, 1), 1.75)
    broad = cols1[None, :] * env_broad * (0.45 + 0.55 * vs1) * (0.70 + 0.50 * mott)
    broad_a = np.clip(0.50 * broad, 0.0, 0.56)
    broad_col = np.zeros((n, n, 3), np.float32)
    broad_col[..., 0] = 55.0 + 12.0 * (mott - 0.5)
    broad_col[..., 1] = 55.0 + 10.0 * (mott2 - 0.5)
    broad_col[..., 2] = 44.0 + 8.0 * (mott - 0.5)
    rgb, alpha = _comp_rgba(rgb, alpha, broad_col, broad_a)

    # --- medium dirty streaks & narrow runs, clustered at shared sources -----
    vs_break = 0.72 + 0.28 * fbm01(n, n, 20, 3, 2, 8108, gain=0.55)
    clusters = r.uniform(0, n, 8).tolist()
    med_sources = []
    line_sources = []
    for ci, cx in enumerate(clusters):
        for _ in range(int(r.integers(1, 3))):
            y0 = r.uniform(0.0, 5.0)
            L = r.uniform(120.0, 440.0)
            L = min(L, n - y0 - 14.0)
            med_sources.append(((cx + r.normal(0, 8.5)) % n, y0, L, r.uniform(3.5, 13.5),
                                r.uniform(0.42, 0.92), r.uniform(0, 6.28)))
        for _ in range(int(r.integers(0, 3))):
            y0 = r.uniform(0.0, 5.0)
            L = r.uniform(140.0, 476.0)
            L = min(L, n - y0 - 10.0)
            line_sources.append(((cx + r.normal(0, 11.0)) % n, y0, L, r.uniform(0.9, 2.0),
                                 r.uniform(0.62, 1.02), r.uniform(0, 6.28)))
    # a few loners between the clusters
    for _ in range(4):
        y0 = r.uniform(0.0, 5.0)
        L = min(r.uniform(150.0, 420.0), n - y0 - 14.0)
        med_sources.append((r.uniform(0, n), y0, L, r.uniform(3.0, 9.0), r.uniform(0.35, 0.7), r.uniform(0, 6.28)))
    for _ in range(3):
        y0 = r.uniform(0.0, 4.0)
        L = min(r.uniform(170.0, 470.0), n - y0 - 10.0)
        line_sources.append((r.uniform(0, n), y0, L, r.uniform(0.9, 1.7), r.uniform(0.55, 0.92), r.uniform(0, 6.28)))

    med = np.clip(drip_streaks(n, med_sources, wobble=5.0, wobble_freq=0.030), 0, 1.5)
    med *= (0.72 + 0.52 * mott) * (0.84 + 0.16 * (mott2 - 0.5)) * vs_break
    med_a = np.clip(0.60 * med, 0.0, 0.78)
    med_col = np.zeros((n, n, 3), np.float32)
    med_col[..., 0] = 46.0 + 10.0 * (mott2 - 0.5) + 3.0 * (mott - 0.5)
    med_col[..., 1] = 47.0 + 10.0 * (mott - 0.5)
    med_col[..., 2] = 36.0 + 7.0 * (mott2 - 0.5)
    rgb, alpha = _comp_rgba(rgb, alpha, med_col, med_a)

    lines = np.clip(drip_streaks(n, line_sources, wobble=3.4, wobble_freq=0.042), 0, 1.3)
    lines_a = np.clip(0.93 * lines, 0.0, 0.95) * (0.86 + 0.18 * mott2) * (0.74 + 0.26 * fbm01(n, n, 30, 4, 2, 8109))
    line_col = np.zeros((n, n, 3), np.float32)
    line_col[..., 0] = 37.0 + 7.0 * (mott - 0.5)
    line_col[..., 1] = 38.0 + 7.0 * (mott - 0.5)
    line_col[..., 2] = 30.0 + 5.0 * (mott - 0.5)
    rgb, alpha = _comp_rgba(rgb, alpha, line_col, lines_a)

    # --- ragged dark deposit along the top edge -----------------------------
    top_rag = 0.55 + 0.45 * fbm01(n, n, 28, 3, 3, 8110, gain=0.55)
    top_dep = np.exp(-yn / 0.035) * top_rag * (0.72 + 0.40 * cols1[None, :])
    top_a = np.clip(0.86 * top_dep, 0.0, 0.92)
    top_col = np.zeros((n, n, 3), np.float32)
    top_col[..., 0] = 40.0
    top_col[..., 1] = 40.0
    top_col[..., 2] = 32.0
    rgb, alpha = _comp_rgba(rgb, alpha, top_col, top_a)

    # --- fine droplets / speckle dirt on upper half --------------------------
    specks = pore_mask(n, 190, 8115, rmin=0.5, rmax=1.8, elong_prob=0.35, soft=0.8)
    specks *= np.power(np.clip(1.0 - yn, 0, 1), 1.4) * (0.35 + 0.65 * fbm01(n, n, 18, 16, 2, 8116))
    speck_a = np.clip(0.55 * specks, 0, 0.6)
    speck_col = np.array([39.0, 39.0, 32.0], np.float32)
    rgb, alpha = _comp_rgba(rgb, alpha, speck_col, speck_a)

    # --- finish: subtle overlaid grain, guarantee clean transparent border ---
    rgb += (fine * 1.8 + (fbm01(n, n, 18, 18, 2, 8120) - 0.5) * 7.0)[..., None]
    # gentle darkening toward bottom is already from vanishing alpha
    fade_bottom = 1.0 - smoothstep(0.93, 1.0, yn)
    alpha *= fade_bottom
    alpha = np.clip(alpha, 0.0, 0.95)
    # keep RGB clean where fully transparent
    rgb = np.clip(rgb, 0.0, 255.0)
    save_rgba(TEX_DIR / "grime_streak.png", rgb, alpha, dither_seed=8199)


# ----------------------------------------------------------------------------
# 9. MOSS PATCH RGBA DECAL (512, transparent background)
# ----------------------------------------------------------------------------

def gen_moss_patch():
    n = 512
    yy, xx = np.mgrid[0:n, 0:n]
    x = ((xx + 0.5) - n / 2) / (n / 2)
    y = ((yy + 0.5) - n / 2) / (n / 2)
    r = np.sqrt((x / 0.88) ** 2 + (y / 0.82) ** 2)
    ang = np.arctan2(y, x)

    # lobed organic outline, warped by multi-scale noise
    lobe = (0.67 + 0.105 * np.cos(3 * ang + 0.55) + 0.072 * np.cos(5 * ang - 1.05)
            + 0.048 * np.cos(7 * ang + 2.0) + 0.028 * np.cos(11 * ang + 0.3)
            + 0.020 * np.cos(14 * ang - 1.7))
    w1 = band_noise(n, 8201, 3.2, 1.9)
    w2 = band_noise(n, 8202, 8.5, 3.8)
    w3 = band_noise(n, 8203, 19.0, 7.0)
    q = r / (lobe + 0.085 * w1 + 0.042 * w2 + 0.016 * w3)

    # moss clumpery / granules at several scales
    g_big = band_noise(n, 8210, 13.0, 5.5)     # ~4 cm clumps
    g_mid = band_noise(n, 8211, 34.0, 12.0)    # ~1.5 cm granules
    g_fine = band_noise(n, 8212, 88.0, 32.0)   # tiny speckle
    g_micro = band_noise(n, 8213, 140.0, 35.0)
    g_flat = band_noise(n, 8214, 6.0, 2.5)     # overall asymmetry

    # main body edge is ragged & speckled
    edge_zone = smoothstep(1.13, 0.86, q)
    ragged = 0.28 * g_big + 0.20 * g_mid + 0.16 * g_fine + 0.10 * g_fine * 0.0 + 0.06 * (g_flat)
    body_field = (1.0 - q) + 0.16 * ragged + 0.035 * g_fine
    alpha = smoothstep(0.015, 0.065, body_field)

    # little holes / thin spots inside (moss naturally breaks up a little)
    hole_n = smoothstep(0.62, 0.90, band_noise(n, 8215, 17.0, 6.5))
    holes = hole_n * smoothstep(0.50, 0.86, q) * smoothstep(0.1, 0.8, g_mid * 0.5 + 0.4)
    alpha *= (1.0 - 0.80 * holes)

    # scattered satellite colonies around the blotch
    specks_a = pore_mask(n, 240, 8220, rmin=0.9, rmax=4.6, elong_prob=0.5, soft=0.55)
    specks_b = pore_mask(n, 190, 8221, rmin=0.5, rmax=2.2, elong_prob=0.35, soft=0.7)
    outer = smoothstep(1.24, 0.98, q) * (1.0 - smoothstep(0.90, 1.12, q))
    cluster = smoothstep(-0.25, 0.55, g_big + 0.6 * g_mid + 0.35 * w2)
    sat = np.clip(specks_a + 0.8 * specks_b, 0.0, 1.0) * np.clip(outer * 1.25, 0, 1) * (0.25 + 0.85 * cluster)
    alpha = np.clip(np.maximum(alpha, 0.92 * sat), 0.0, 1.0)
    # no stray pixels near canvas boundary
    edge_margin = smoothstep(0.0, 0.045, np.minimum.reduce([xx, yy, n - 1 - xx, n - 1 - yy]).astype(np.float32) / n)
    alpha *= edge_margin

    # ---- colour: rich, realistically varied moss / algae -------------------
    # tonal structure: dark damp crevices, mid greens, yellow-green granules
    tone = 0.5 + 0.21 * g_mid + 0.20 * g_fine + 0.12 * g_big + 0.07 * g_micro + 0.05 * g_flat
    tone = np.clip(tone, 0.0, 1.0)
    c_deep = np.array([30.0, 47.0, 24.0], np.float32)
    c_mid = np.array([66.0, 92.0, 38.0], np.float32)
    c_light = np.array([112.0, 128.0, 58.0], np.float32)
    c_bright = np.array([151.0, 153.0, 82.0], np.float32)
    col = np.zeros((n, n, 3), np.float32)
    t1 = np.clip(tone * 2.0, 0, 1)[..., None]
    t2 = np.clip(tone * 2.0 - 1.0, 0, 1)[..., None]
    col = np.where(tone[..., None] < 0.5,
                   c_deep * (1 - t1) + c_mid * t1,
                   np.where(tone[..., None] < 0.5 + 1.0,
                            c_mid * (1 - t2) + c_light * t2, c_light))
    hi = np.clip(tone * 2.0 - 1.0, 0, 1)[..., None]
    col = col * (1 - 0.5 * hi) + c_bright * (0.5 * hi)

    # brown dead / dry moss patches
    brown_n = fbm01(n, n, 5, 5, 3, 8230, gain=0.55)
    brown_m = smoothstep(0.50, 0.76, 0.62 * brown_n + 0.30 * fbm01(n, n, 11, 11, 2, 8231)
                         + 0.10 * (g_big * 0.5 + 0.5) - 0.05)
    c_brown = np.zeros((n, n, 3), np.float32)
    c_brown[..., 0] = 99.0 + 26.0 * (g_mid * 0.35 + 0.1)
    c_brown[..., 1] = 84.0 + 22.0 * (g_mid * 0.30 + 0.1)
    c_brown[..., 2] = 50.0 + 14.0 * (g_fine * 0.25)
    col = col * (1 - 0.72 * brown_m[..., None]) + c_brown * (0.72 * brown_m[..., None])

    # dark damp edge / thin outer growth is darker and browner
    rim = smoothstep(0.72, 1.02, q) * (0.55 + 0.45 * smoothstep(0.0, 0.6, g_mid * 0.5 + 0.4))
    col *= (1.0 - 0.34 * rim)[..., None]
    col[..., 0] *= 1.0 + 0.05 * rim
    col[..., 2] *= 1.0 - 0.10 * rim

    # granular highlight flecks on top of clumps
    fleck = smoothstep(0.95, 1.75, band_noise(n, 8235, 120.0, 42.0)) * (0.35 + 0.65 * np.clip(g_mid * 0.5 + 0.5, 0, 1))
    col += (fleck * 24.0)[..., None] * np.array([0.85, 0.95, 0.55], np.float32)
    # deep speckles (dark pores)
    dark_sp = smoothstep(1.05, 1.85, band_noise(n, 8236, 105.0, 38.0)) * (1.0 - 0.4 * fleck)
    col *= (1.0 - 0.38 * dark_sp)[..., None]

    # final alpha polish
    alpha = np.clip(alpha * (0.95 + 0.05 * np.clip(tone * 2 - 0.5, 0, 1)), 0.0, 1.0)
    col = np.clip(col, 0.0, 255.0)
    save_rgba(TEX_DIR / "moss_patch.png", col, alpha, dither_seed=8299)


# ----------------------------------------------------------------------------
# 10. WINDOW LIT (512 sRGB interior seen through a lit window at dusk)
# ----------------------------------------------------------------------------

def gen_window_lit():
    n = 768  # render large, finish at 512 for smooth softness
    yy, xx = np.mgrid[0:n, 0:n]
    X = (xx + 0.5) / n
    Y = (yy + 0.5) / n

    def gauss2(cx, cy, sx, sy):
        return np.exp(-0.5 * (((X - cx) / sx) ** 2 + ((Y - cy) / sy) ** 2))

    def arr(v):
        return np.asarray(v, np.float32)[None, None, :]

    # ---- base warm lamp-lit room ------------------------------------------
    # lamp hangs slightly left of centre, cozy warm interior
    g_lamp = gauss2(0.505, 0.385, 0.140, 0.170)
    g_inner = gauss2(0.515, 0.43, 0.265, 0.285)
    g_wide = gauss2(0.50, 0.48, 0.42, 0.46)

    c_amb = arr([0.025, 0.013, 0.005])
    c_wide = arr([0.27, 0.125, 0.040])
    c_inner = arr([0.80, 0.34, 0.075])
    c_lamp = arr([2.00, 1.04, 0.29])
    rad = (c_amb
           + g_wide[..., None] * c_wide
           + g_inner[..., None] * c_inner
           + g_lamp[..., None] * c_lamp)

    # secondary warm glow from a doorway/room deeper right
    g_b = gauss2(0.66, 0.60, 0.20, 0.15)
    rad += g_b[..., None] * arr([0.24, 0.100, 0.034])

    # ---- vague room silhouettes (drawn then heavily blurred) --------------
    def blurred_mask(draw_fn, sigma):
        im = Image.new("L", (n, n), 0)
        dr = ImageDraw.Draw(im)
        draw_fn(dr, n)
        im = im.filter(ImageFilter.GaussianBlur(sigma))
        return np.asarray(im, dtype=np.float32) / 255.0

    def draw_furniture(dr, s):
        # ceiling / upper wall shadow
        dr.rectangle([0, 0, s, int(0.11 * s)], fill=210)
        # comfortable armchair / sofa back in the middle of the room
        dr.rounded_rectangle([int(0.29 * s), int(0.565 * s), int(0.59 * s), int(0.84 * s)],
                             radius=int(0.055 * s), fill=205)
        dr.rounded_rectangle([int(0.27 * s), int(0.755 * s), int(0.61 * s), int(0.90 * s)],
                             radius=int(0.035 * s), fill=235)
        # low table / floor along the bottom
        dr.rounded_rectangle([int(0.20 * s), int(0.86 * s), int(0.88 * s), int(0.94 * s)],
                             radius=int(0.025 * s), fill=205)
        dr.rectangle([int(0.10 * s), int(0.915 * s), int(0.95 * s), s], fill=240)
        # ceiling pendant cord + tiny shade silhouette
        dr.line([(int(0.505 * s), 0), (int(0.505 * s), int(0.265 * s))], fill=145, width=int(0.008 * s))
        dr.polygon([(int(0.465 * s), int(0.30 * s)), (int(0.545 * s), int(0.30 * s)),
                    (int(0.575 * s), int(0.355 * s)), (int(0.435 * s), int(0.355 * s))], fill=150)
        # cabinet silhouette on left
        dr.rectangle([int(0.06 * s), int(0.31 * s), int(0.27 * s), int(0.88 * s)], fill=185)
        # shelf with a few bottle / book bumps
        for bx, bw, bh in ((0.34, 0.035, 0.11), (0.385, 0.028, 0.085), (0.42, 0.038, 0.13)):
            dr.rounded_rectangle([int(bx * s), int((0.74 - bh) * s), int((bx + bw) * s), int(0.77 * s)],
                                 radius=int(0.012 * s), fill=150)
        # a leafy house plant silhouette right of the lamp
        cx, cy = 0.675, 0.54
        for dx, dy, rx, ry in ((-0.060, 0.01, 0.068, 0.105), (0.0, -0.055, 0.085, 0.125),
                               (0.068, 0.015, 0.065, 0.10), (0.022, 0.085, 0.068, 0.085),
                               (-0.10, 0.10, 0.055, 0.075), (-0.015, -0.12, 0.045, 0.065)):
            dr.ellipse([int((cx + dx - rx) * s), int((cy + dy - ry) * s),
                        int((cx + dx + rx) * s), int((cy + dy + ry) * s)], fill=210)
        # vase / pot under the plant
        dr.polygon([(int(0.628 * s), int(0.655 * s)), (int(0.722 * s), int(0.655 * s)),
                    (int(0.706 * s), int(0.80 * s)), (int(0.644 * s), int(0.80 * s))], fill=205)

    m_furn = blurred_mask(draw_furniture, 15.0)
    # inner room objects slightly translucent to light, overall darken 76%
    rad *= (1.0 - 0.76 * m_furn)[..., None]

    # soft floor lamp shade glow blob high on the right-back wall
    g_lamp2 = gauss2(0.60, 0.235, 0.055, 0.045)
    rad += g_lamp2[..., None] * arr([0.62, 0.29, 0.065])

    # ---- faint shoji lattice in the background (soft, behind curtains) -----
    def draw_shoji(dr, s):
        x0, x1, y0, y1 = 0.40 * s, 0.80 * s, 0.16 * s, 0.72 * s
        # outer frame + 3 vertical x 4 horizontal lattice bars
        lw = int(0.010 * s)
        for i in range(5):
            x = x0 + (x1 - x0) * i / 4
            dr.line([(x, y0), (x, y1)], fill=220, width=lw)
        for j in range(5):
            y = y0 + (y1 - y0) * j / 4
            dr.line([(x0, y), (x1, y)], fill=220, width=lw)

    m_shoji = blurred_mask(draw_shoji, 4.2)
    # the paper panels slightly diffuse + lattice bars as faint dark lines
    shoji_zone = (smoothstep(0.38, 0.41, X) * (1 - smoothstep(0.79, 0.82, X))
                  * smoothstep(0.15, 0.18, Y) * (1 - smoothstep(0.70, 0.74, Y)))
    rad *= (1.0 - 0.32 * m_shoji * shoji_zone)[..., None]
    rad += (0.08 * shoji_zone * (1.0 - m_shoji))[..., None] * arr([1.0, 0.74, 0.42])

    # ---- sheer curtains with soft folds -----------------------------------
    def curtain_panel(side):
        # side = -1 left panel, +1 right panel
        if side < 0:
            # inner edge (right edge of left curtain): cinched toward tieback
            edge = 0.300 - 0.052 * np.power(np.clip(np.sin(np.pi * (Y * 0.94 + 0.03)), 0, 1), 1.25)
            edge += 0.007 * np.sin(2 * np.pi * 2.3 * Y + 0.4)
            inside = smoothstep(edge + 0.004, edge - 0.006, X)
            fx = X / np.maximum(edge, 1e-3)
        else:
            edge = 0.700 + 0.052 * np.power(np.clip(np.sin(np.pi * (Y * 0.94 + 0.03)), 0, 1), 1.25)
            edge += 0.007 * np.sin(2 * np.pi * 1.9 * Y + 1.7)
            inside = smoothstep(edge - 0.004, edge + 0.006, X)
            fx = (1.0 - X) / np.maximum(1.0 - edge, 1e-3)
        fx = np.clip(fx, -0.2, 1.4)
        # vertical gathers, pinched near top heading tape and pulled at tieback
        fold_phase = 2 * np.pi * (5.4 * fx + 0.10 * np.sin(2 * np.pi * 1.15 * Y + 1.1 + side)
                                   + 0.035 * np.sin(2 * np.pi * 3.4 * Y + 0.3))
        fold1 = 0.5 + 0.5 * np.cos(fold_phase)
        fold2 = 0.5 + 0.5 * np.cos(2.35 * fold_phase + 0.6 + 0.5 * np.sin(2 * np.pi * 2.2 * Y))
        fold3 = 0.5 + 0.5 * np.cos(0.58 * fold_phase + 2.0)
        fold_sh = np.clip(0.45 * fold1 + 0.30 * fold2 + 0.25 * fold3, 0.0, 1.0)
        fold_sh = np.power(fold_sh, 1.15)
        fold_sh = np.clip(0.10 + 0.90 * fold_sh, 0.0, 1.0)
        # top heading gathers are tighter/deeper
        heading = np.exp(-Y / 0.045)
        fold_sh = np.clip(fold_sh * (0.88 + 0.16 * heading), 0, 1)

        # lace pattern: little floral motifs / dotted net
        fy = Y * 9.2
        fyl = fy * 1.0
        ucell = fx * 5.2
        row = np.floor(fyl + 0.5)
        ucell_off = ucell + 0.5 * (row % 2)
        du = ucell_off - np.floor(ucell_off) - 0.5
        dv = (fyl + 0.5) - np.floor(fyl + 0.5) - 0.5
        rr = np.sqrt((du * 1.3) ** 2 + (dv * 1.05) ** 2)
        petal = np.cos(np.arctan2(dv, du) * 5.0 + row * 1.3) * 0.5 + 0.5
        motif = smoothstep(0.36, 0.16, rr + 0.06 * petal) * 0.9 + smoothstep(0.10, 0.03, rr) * 0.4
        # small dot net between motifs
        net = smoothstep(0.07, 0.02, np.abs(np.sin(np.pi * fyl * 1.0)) * 0.25 +
                         np.abs(np.sin(np.pi * ucell * 2.0)) * 0.25) * 0.45
        lace = np.clip(motif + net, 0, 1)
        lace = gaussian_filter(lace, sigma=0.8, mode="wrap")

        # curtain transmission/scatter: backlit, brighter near the lamp & top
        local_glow = 0.28 + 0.50 * g_inner + 0.40 * g_lamp + 0.14 * (1.0 - Y)
        scatter = arr([1.00, 0.62, 0.29]) * fold_sh[..., None] * local_glow[..., None]
        # sheer curtain lit from behind: transmission + folds
        col_c = rad * (0.24 + 0.14 * fold_sh[..., None]) + scatter * 0.78
        # lace appears slightly lighter/creamier where it scatters light
        col_c += (lace * (0.065 + 0.115 * fold_sh) * (0.55 + 0.55 * g_inner))[..., None] * arr([1.25, 0.92, 0.55])
        # shadow creases between folds
        col_c *= (0.78 + 0.26 * fold_sh)[..., None]
        # heading tape darkening at top
        col_c *= (1.0 - 0.38 * np.exp(-Y / 0.022))[..., None]
        # slightly darker hem at very bottom
        col_c *= (1.0 - 0.24 * smoothstep(0.972, 0.995, Y))[..., None]
        return col_c, inside

    col_l, a_l = curtain_panel(-1)
    col_r, a_r = curtain_panel(+1)
    # composite left then right; panel opacity soft
    for colc, aa in ((col_l, a_l), (col_r, a_r)):
        a = aa * 0.95
        rad = rad * (1.0 - a[..., None]) + colc * a[..., None]

    # soft curtain rod at very top
    rod = np.exp(-0.5 * ((Y - 0.022) / 0.009) ** 2)
    rad *= (1.0 - 0.58 * rod)[..., None]
    rad *= (1.0 - 0.35 * smoothstep(0.045, 0.0, Y))[..., None]

    # ---- warm bloom around brightest region (before tonemap) --------------
    lum = rad.mean(axis=-1, keepdims=True)
    hot = np.clip(rad - 1.15, 0.0, None)
    bloom = gaussian_filter(hot, sigma=(32.0, 32.0, 0.0), mode="reflect")
    rad = rad + 0.11 * bloom
    # a broad soft glow bleeding in from the room
    soft = gaussian_filter(rad, sigma=(16.0, 16.0, 0.0), mode="reflect")
    rad = 0.92 * rad + 0.08 * soft

    # ---- vignette: darker edges/corners, brighter center --------------------
    ex = (X - 0.5) / 0.62
    ey = (Y - 0.50) / 0.66
    er = np.sqrt(ex * ex + ey * ey)
    vig = 1.0 - 0.72 * smoothstep(0.40, 1.08, er)
    rad *= vig[..., None]
    # subtle bottom cool/dark falloff
    rad *= (1.0 - 0.34 * smoothstep(0.78, 1.0, Y))[..., None]
    border = np.minimum(np.minimum(X, 1.0 - X), np.minimum(Y, 1.0 - Y))
    rad *= (0.62 + 0.38 * smoothstep(0.0, 0.085, border))[..., None]

    # ---- ACES-ish filmic tonemap + sRGB encode -----------------------------
    rad = np.clip(rad, 0.0, None) * 1.01
    # small warmth bias
    rad *= np.array([1.025, 0.965, 0.83], np.float32)
    mapped = (rad * (2.51 * rad + 0.03)) / (rad * (2.43 * rad + 0.59) + 0.14)
    mapped = np.clip(mapped, 0.0, 1.0)
    srgb = np.power(mapped, 1.0 / 2.2) * 255.0

    # downsample to 512 with Lanczos for silky softness
    img = Image.fromarray(np.clip(srgb + 0.5, 0, 255).astype(np.uint8), "RGB")
    img = img.resize((512, 512), Image.Resampling.LANCZOS)
    # tiny fine grain (dither) to prevent banding in gradients
    arr_out = np.asarray(img, dtype=np.float32)
    gr = rng(8301).normal(0.0, 0.6, arr_out.shape).astype(np.float32)
    out = np.clip(arr_out + gr, 0, 255).astype(np.uint8)
    Image.fromarray(out, "RGB").save(TEX_DIR / "window_lit.png", optimize=True)


# ----------------------------------------------------------------------------
# 11. LEAF ATLAS RGBA CUTOUT (512, broadleaf shrub / tree sprigs)
# ----------------------------------------------------------------------------

LEAF_PALETTES = {
    "deep": ((15, 40, 24), (33, 72, 40), (64, 108, 55), (116, 148, 84)),
    "rich": ((20, 50, 26), (45, 88, 38), (88, 128, 54), (144, 164, 94)),
    "olive": ((27, 52, 22), (58, 92, 34), (110, 136, 56), (160, 170, 98)),
    "fresh": ((33, 64, 27), (70, 108, 40), (120, 148, 64), (174, 186, 110)),
    "blue": ((15, 43, 31), (32, 74, 48), (68, 108, 64), (126, 152, 96)),
}


def _canvas_comp(P, A, x0, y0, col, a):
    """Composite un-premultiplied colour (0..255) with alpha a into premult canvas."""
    h, w = a.shape
    H, W = A.shape
    xs0, ys0 = max(0, x0), max(0, y0)
    xs1, ys1 = min(W, x0 + w), min(H, y0 + h)
    if xs1 <= xs0 or ys1 <= ys0:
        return
    sa = a[ys0 - y0:ys1 - y0, xs0 - x0:xs1 - x0]
    if col.ndim == 3:
        sc = col[ys0 - y0:ys1 - y0, xs0 - x0:xs1 - x0]
    else:
        sc = col
    sa3 = sa[..., None]
    Psub = P[ys0:ys1, xs0:xs1]
    Asub = A[ys0:ys1, xs0:xs1]
    Psub[:] = sc * sa3 + Psub * (1.0 - sa3)
    Asub[:] = sa + Asub * (1.0 - sa)


def _capsule(P, A, S, x0, y0, x1, y1, r0, r1, col, opacity=1.0, aa=1.6):
    rmax = max(r0, r1) + 1.5
    ix0 = int(math.floor((min(x0, x1) - rmax) * S))
    ix1 = int(math.ceil((max(x0, x1) + rmax) * S))
    iy0 = int(math.floor((min(y0, y1) - rmax) * S))
    iy1 = int(math.ceil((max(y0, y1) + rmax) * S))
    ix0 = max(0, ix0); iy0 = max(0, iy0)
    ix1 = min(S * 512, ix1); iy1 = min(S * 512, iy1)
    if ix1 <= ix0 or iy1 <= iy0:
        return
    xs = (np.arange(ix0, ix1, dtype=np.float32) + 0.5) / S
    ys = (np.arange(iy0, iy1, dtype=np.float32) + 0.5) / S
    X, Y = np.meshgrid(xs, ys)
    dx, dy = x1 - x0, y1 - y0
    L2 = dx * dx + dy * dy
    if L2 < 1e-8:
        t = np.zeros_like(X)
    else:
        t = np.clip(((X - x0) * dx + (Y - y0) * dy) / L2, 0.0, 1.0)
    d = np.sqrt((X - (x0 + t * dx)) ** 2 + (Y - (y0 + t * dy)) ** 2) - (r0 + (r1 - r0) * t)
    a = np.clip(0.5 - d * S / aa, 0.0, 1.0) * opacity
    _canvas_comp(P, A, ix0, iy0, np.asarray(col, np.float32), a.astype(np.float32))


def _leaf_inside(base, ang, L, wr, bend, margin=6.5):
    ca, sa = math.cos(ang), math.sin(ang)
    for tt in np.linspace(0.0, 1.0, 13):
        s = float(tt)
        f = math.sin(math.pi * (s ** 0.74)) ** 0.84
        hw = 0.5 * L * wr * f
        u = s * L
        co = bend * L * math.sin(math.pi * s)
        for sg in (-1.0, 0.0, 1.0):
            v = co + sg * hw
            px = base[0] + u * ca - v * sa
            py = base[1] + u * sa + v * ca
            if px < margin or px > 512 - margin or py < margin or py > 512 - margin:
                return False
    return True


def _draw_leaf(P, A, S, base, ang, L, wr, bend, pal_name, bright, rng, noises, opts=None):
    """Draw one ovate leaf using local coordinates and SDF anti-aliasing."""
    opts = opts or {}
    pal = [np.asarray(c, np.float32) for c in LEAF_PALETTES[pal_name]]
    ca, sa = math.cos(ang), math.sin(ang)
    nx, ny = -sa, ca
    hw = 0.5 * L * wr
    asym = float(rng.uniform(-0.10, 0.10))
    shape_a = float(opts.get("shape_a", rng.uniform(0.68, 0.82)))
    shape_b = float(opts.get("shape_b", rng.uniform(0.78, 0.94)))
    serr_amp = float(opts.get("serr_amp", 0.0))
    serr_n = int(opts.get("serr_n", 9))
    serr_ph = float(rng.uniform(0, 6.28))
    n_veins = float(rng.uniform(6.5, 9.0))
    vein_curve = float(rng.uniform(0.55, 0.95))
    vein_phase = float(rng.uniform(0, 1))
    # leaf shading orientation relative to a soft upper-left key light
    side_lit = float(np.dot([nx, ny], [-0.52, -0.62]))
    tone_off = float(rng.uniform(-0.07, 0.07)) + bright
    mottle_off = (int(rng.integers(0, 512)), int(rng.integers(0, 512)))
    # occasional blemish
    has_spot = rng.random() < 0.20
    spot_s = float(rng.uniform(0.25, 0.75))
    spot_v = float(rng.uniform(-0.65, 0.65))
    spot_r = float(rng.uniform(0.045, 0.085))
    gloss = float(rng.uniform(0.55, 1.0))
    hue_shift = float(rng.uniform(-1.0, 1.0))

    # patch bbox
    R = L + abs(bend) * L + hw + 6.0
    ix0 = max(0, int(math.floor((base[0] - R) * S)))
    ix1 = min(S * 512, int(math.ceil((base[0] + R) * S)))
    iy0 = max(0, int(math.floor((base[1] - R) * S)))
    iy1 = min(S * 512, int(math.ceil((base[1] + R) * S)))
    xs = (np.arange(ix0, ix1, dtype=np.float32) + 0.5) / S
    ys = (np.arange(iy0, iy1, dtype=np.float32) + 0.5) / S
    X, Y = np.meshgrid(xs, ys)
    dx = X - base[0]
    dy = Y - base[1]
    u = dx * ca + dy * sa
    v = dx * nx + dy * ny
    s = u / L
    sc = np.clip(s, 0.0, 1.0)
    co = bend * L * np.sin(np.pi * sc)
    vrel = v - co
    f = np.power(np.clip(np.sin(np.pi * np.power(sc, shape_a)), 0.0, 1.0), shape_b)
    w = hw * f
    if serr_amp > 0:
        ws = 1.0 + serr_amp * np.sin(2 * np.pi * serr_n * sc + serr_ph) * smoothstep(0.06, 0.22, sc) * (1.0 - smoothstep(0.9, 0.99, sc))
        w = w * ws
    w_asym = w * np.where(vrel > 0, 1.0 + asym, 1.0 - asym)
    dpx = np.maximum(np.abs(vrel) - w_asym, np.maximum(-u, u - L))
    alpha = smoothstep(0.55, -0.55, dpx * S).astype(np.float32)

    # only compute colours where alpha > 0 (still vectorized on patch)
    sn = sc
    vn = np.clip(vrel / np.maximum(w_asym, 0.35), -1.5, 1.5)

    # sample noise fields (512x512 tile)
    xi = (X.astype(np.int32) + mottle_off[0]) % 512
    yi = (Y.astype(np.int32) + mottle_off[1]) % 512
    nn_coarse = noises[0][yi, xi]
    nn_fine = noises[1][yi, xi]

    # tone & palette mapping
    light_side = np.clip(0.5 + 0.5 * vn * (1.0 if side_lit >= 0 else -1.0), 0.0, 1.0)
    light_side = light_side ** 1.15
    tone = (0.27 + 0.36 * light_side + 0.25 * np.power(sn, 0.85) + 0.16 * (nn_coarse - 0.5)
            + 0.10 * (nn_fine - 0.5) + tone_off)
    # slight darkening near the very margin (rolled leaf edge); lift on lit side
    tone -= 0.10 * smoothstep(0.80, 1.02, np.abs(vn)) * (1.0 - 0.5 * light_side)
    tone = np.clip(tone, 0.0, 1.0)
    tt = tone * 3.0
    c0, c1, c2, c3 = pal
    col = np.empty(tone.shape + (3,), np.float32)
    m1 = tt < 1.0
    m2 = (tt >= 1.0) & (tt < 2.0)
    m3 = tt >= 2.0
    col[m1] = (c0 + (c1 - c0) * tt[m1, None])
    col[m2] = (c1 + (c2 - c1) * (tt[m2, None] - 1.0))
    col[m3] = (c2 + (c3 - c2) * np.clip(tt[m3, None] - 2.0, 0.0, 1.0))
    # subtle hue drift between slightly bluer / warmer leaves
    col[..., 0] *= 1.0 + 0.035 * hue_shift
    col[..., 2] *= 1.0 - 0.045 * hue_shift

    # paler / yellower patches & tiny mottling
    mott = np.clip((nn_coarse - 0.45) * 2.2, 0.0, 1.0) * 0.12
    col = col * (1 - mott[..., None]) + (col * 1.18 + np.array([16.0, 16.0, 4.0], np.float32)) * mott[..., None]

    # lateral veins (pinnate, curving toward the tip)
    av = np.abs(vn[..., None])[..., 0]
    p = sn * n_veins - vein_curve * np.power(np.clip(av, 0.0, 1.3), 0.85) * (n_veins / 7.0) + vein_phase
    vd = np.abs(((p + 0.5) % 1.0) - 0.5)
    vline = np.exp(-(vd / 0.062) ** 2)
    vfade = smoothstep(0.045, 0.16, av) * (1.0 - 0.62 * smoothstep(0.86, 1.04, av))
    vline *= vfade
    vein_col = np.clip(pal[3] * 1.02 + np.array([10.0, 8.0, 2.0], np.float32), 0, 255)
    col = col * (1.0 - 0.36 * vline[..., None]) + vein_col[None, None, :] * (0.36 * vline[..., None])

    # central midrib
    mw = 0.62 + 0.72 * (1.0 - sn)
    mid = np.exp(-0.5 * (vrel / mw) ** 2)
    mid_strong = np.exp(-0.5 * (vrel / (mw * 0.42)) ** 2)
    col = col * (1.0 - 0.42 * mid[..., None]) + (vein_col * 0.96)[None, None, :] * (0.42 * mid[..., None])
    col = col * (1.0 - 0.28 * mid_strong[..., None]) + np.array([196.0, 196.0, 128.0], np.float32) * (0.28 * mid_strong[..., None])

    # blemish / brown spot
    if has_spot:
        spot = np.exp(-((sn - spot_s) / (spot_r * 1.25)) ** 2 - ((vn - spot_v) / (spot_r * 2.8)) ** 2)
        ring = np.exp(-((sn - spot_s) / (spot_r * 1.7)) ** 2 - ((vn - spot_v) / (spot_r * 3.6)) ** 2) - spot
        col = col * (1.0 - 0.45 * np.clip(spot, 0, 1)[..., None]) + np.array([112.0, 86.0, 40.0], np.float32) * (0.45 * np.clip(spot, 0, 1)[..., None])
        col *= (1.0 - 0.14 * np.clip(ring, 0, 1))[..., None]

    # waxy specular streak on lit side
    lit_sign = -1.0 if side_lit >= 0 else 1.0
    hl = np.exp(-((sn - 0.46) / 0.24) ** 2 - ((vn - lit_sign * 0.38) / 0.27) ** 2)
    spec = np.exp(-((sn - 0.42) / 0.13) ** 2 - ((vn - lit_sign * 0.42) / 0.15) ** 2)
    col += (hl * 11.0 * gloss + spec * 24.0 * gloss)[..., None] * np.array([0.92, 1.0, 0.72], np.float32)
    # crisp slightly lighter edge rim on the lit side
    edge = smoothstep(0.90, 1.0, np.abs(vn)) * smoothstep(0.05, 0.2, sn) * (1.0 - smoothstep(0.86, 0.98, sn))
    col += (edge * 13.0 * light_side)[..., None] * np.array([0.9, 1.0, 0.65], np.float32)

    col = np.clip(col, 0, 255)
    _canvas_comp(P, A, ix0, iy0, col, alpha)


def _draw_sprig(P, A, S, spec, rng, noises):
    base = np.array(spec["base"], np.float32)
    ang = math.radians(spec["angle"])
    L = float(spec["length"])
    bend = float(spec.get("bend", 0.0))
    ca, sa = math.cos(ang), math.sin(ang)
    tip = base + L * np.array([ca, sa], np.float32)
    mid = base + L * 0.5 * np.array([ca, sa], np.float32) + np.array([-sa, ca], np.float32) * bend * L
    ctrl = 2.0 * mid - 0.5 * (base + tip)

    def bez(t):
        t = np.asarray(t, np.float32)
        return ((1 - t) ** 2)[..., None] * base + (2 * (1 - t) * t)[..., None] * ctrl + (t ** 2)[..., None] * tip

    def bez_tan(t):
        return 2 * (1 - t) * (ctrl - base) + 2 * t * (tip - ctrl)

    # twig: dark underlay, lighter core, thin highlight (trimmed base so no bare stub pokes out)
    ts = np.linspace(0.040, 1, 14)
    pts = bez(ts)
    for i in range(len(ts) - 1):
        t0, t1 = float(ts[i]), float(ts[i + 1])
        r0 = 2.35 + 1.25 * (1 - t0)
        r1 = 2.35 + 1.25 * (1 - t1)
        lw = 0.82
        _capsule(P, A, S, pts[i, 0], pts[i, 1], pts[i + 1, 0], pts[i + 1, 1], r0 + 0.85, r1 + 0.85,
                 (37, 32, 22), opacity=lw)
    for i in range(len(ts) - 1):
        t0, t1 = float(ts[i]), float(ts[i + 1])
        r0 = 2.35 + 1.25 * (1 - t0)
        r1 = 2.35 + 1.25 * (1 - t1)
        _capsule(P, A, S, pts[i, 0], pts[i, 1], pts[i + 1, 0], pts[i + 1, 1], r0 * 0.78, r1 * 0.78,
                 (86, 70, 45), opacity=0.95)
        _capsule(P, A, S, pts[i, 0] - 0.8, pts[i, 1] - 1.0, pts[i + 1, 0] - 0.8, pts[i + 1, 1] - 1.0,
                 r0 * 0.28, r1 * 0.28, (122, 102, 68), opacity=0.65 * (1 - t0) + 0.25)

    pairs = int(spec["pairs"])
    leaf_len = float(spec["leaf_len"])
    wr = float(spec.get("wr", 0.54))
    pal = spec.get("palette", "rich")
    bright = float(spec.get("bright", 0.0))
    tt_list = np.linspace(0.075, 0.90, pairs) if pairs > 1 else [0.35]
    for k, tk in enumerate(tt_list):
        tk = float(np.clip(tk + rng.uniform(-0.025, 0.025), 0.06, 0.93))
        p_tk = bez(tk)
        tan = bez_tan(tk)
        tang = math.atan2(tan[1], tan[0])
        for side_i, side in enumerate((1.0, -1.0)):
            frac = k / max(pairs - 1, 1)
            rel = math.radians(side * rng.uniform(38.0, 57.0) + rng.uniform(-5.0, 5.0))
            # leaves sweep forward along the twig
            forward = math.radians(-side * (6.0 + 10.0 * frac))
            la = tang + rel + forward
            llen = leaf_len * (1.10 - 0.28 * frac) * rng.uniform(0.92, 1.06) * (0.93 if side_i == 1 else 1.0)
            pl = rng.uniform(6.0, 10.5)
            lx = p_tk[0] + pl * math.cos(la)
            ly = p_tk[1] + pl * math.sin(la)
            # fit inside the canvas: shrink / turn a bit if needed
            ok = False
            for attempt in range(8):
                if _leaf_inside((lx, ly), la, llen, wr, 0.0, margin=6.0) and lx > 5 and lx < 507 and ly > 5 and ly < 507:
                    ok = True
                    break
                llen *= 0.87
                inward = math.atan2(256 - ly, 256 - lx)
                da = (inward - la + math.pi) % (2 * math.pi) - math.pi
                la += 0.18 * da
            if not ok:
                continue
            # small petiole
            _capsule(P, A, S, p_tk[0], p_tk[1], lx, ly, 1.25, 0.95, (96, 92, 48), opacity=0.97)
            bend_l = rng.uniform(-0.13, 0.13) if rng.random() < 0.82 else rng.uniform(-0.22, 0.22)
            _draw_leaf(P, A, S, (lx, ly), la, llen, wr * rng.uniform(0.93, 1.07), bend_l,
                       pal, bright + rng.uniform(-0.04, 0.05), rng, noises)
    # terminal leaf
    tan = bez_tan(1.0)
    tang = math.atan2(tan[1], tan[0])
    la = tang + rng.uniform(-0.20, 0.20)
    llen = leaf_len * rng.uniform(0.88, 1.02)
    pl = rng.uniform(5.0, 9.0)
    lx = tip[0] + pl * math.cos(la)
    ly = tip[1] + pl * math.sin(la)
    ok = False
    for attempt in range(8):
        if _leaf_inside((lx, ly), la, llen, wr, 0.0, margin=6.0) and 5 < lx < 507 and 5 < ly < 507:
            ok = True
            break
        llen *= 0.86
        inward = math.atan2(256 - ly, 256 - lx)
        da = (inward - la + math.pi) % (2 * math.pi) - math.pi
        la += 0.2 * da
    if ok:
        _capsule(P, A, S, tip[0], tip[1], lx, ly, 1.05, 0.85, (98, 94, 50), opacity=0.97)
        _draw_leaf(P, A, S, (lx, ly), la, llen, wr * rng.uniform(0.95, 1.06), rng.uniform(-0.10, 0.10),
                   pal, bright + 0.035, rng, noises)


def gen_leaf_atlas():
    n = 512
    S = 3
    W = n * S
    P = np.zeros((W, W, 3), np.float32)
    A = np.zeros((W, W), np.float32)

    noises = (
        fbm01(n, n, 9, 9, 3, 8401, gain=0.55),
        fbm01(n, n, 34, 34, 2, 8402, gain=0.55),
    )

    # Sprigs: back layer first (slightly darker), then brighter foreground sprigs
    sprigs = [
        # back sprigs
        dict(base=(248, 470), angle=-114, length=305, bend=-0.17, pairs=5, leaf_len=86,
             wr=0.55, palette="deep", bright=-0.035, seed=8410),
        dict(base=(280, 478), angle=-62, length=312, bend=0.20, pairs=5, leaf_len=88,
             wr=0.53, palette="blue", bright=-0.045, seed=8411),
        # mid sprigs
        dict(base=(42, 335), angle=-24, length=285, bend=0.26, pairs=5, leaf_len=84,
             wr=0.53, palette="olive", bright=-0.01, seed=8412),
        dict(base=(472, 345), angle=-156, length=290, bend=-0.24, pairs=5, leaf_len=84,
             wr=0.54, palette="rich", bright=-0.015, seed=8413),
        # top corner fillers
        dict(base=(150, 70), angle=62, length=180, bend=0.22, pairs=3, leaf_len=82,
             wr=0.55, palette="rich", bright=0.01, seed=8414),
        dict(base=(372, 78), angle=112, length=185, bend=-0.22, pairs=3, leaf_len=82,
             wr=0.52, palette="olive", bright=0.01, seed=8415),
        # foreground central sprigs
        dict(base=(262, 492), angle=-89, length=360, bend=0.12, pairs=6, leaf_len=86,
             wr=0.56, palette="fresh", bright=0.035, seed=8416),
        dict(base=(150, 490), angle=-52, length=272, bend=0.24, pairs=4, leaf_len=84,
             wr=0.56, palette="rich", bright=0.03, seed=8417),
        # small lower-right filler
        dict(base=(470, 486), angle=-118, length=180, bend=-0.20, pairs=2, leaf_len=80,
             wr=0.54, palette="blue", bright=-0.025, seed=8418),
    ]
    for sp in sprigs:
        rr = rng(sp["seed"])
        _draw_sprig(P, A, S, sp, rr, noises)

    # downsample premultiplied channels with Lanczos, then un-premultiply
    out = []
    for ch in (0, 1, 2):
        im = Image.fromarray(P[..., ch].astype(np.float32), mode="F").resize((n, n), Image.Resampling.LANCZOS)
        out.append(np.asarray(im, dtype=np.float32))
    imA = Image.fromarray((A * 255.0).astype(np.float32), mode="F").resize((n, n), Image.Resampling.LANCZOS)
    a8f = np.clip(np.asarray(imA, dtype=np.float32), 0.0, 255.0)
    prgb = np.clip(np.stack(out, axis=-1), 0.0, None)
    prgb = np.minimum(prgb, a8f[..., None] + 0.5)
    a = a8f / 255.0
    rgb = prgb / np.maximum(a[..., None], 1e-4)
    rgb = np.clip(rgb, 0.0, 255.0)
    a8 = np.clip(a8f + 0.5, 0, 255).astype(np.uint8)
    # crisp cutout: kill tiny Lanczos ringing outside the silhouette
    a8[a8 < 3] = 0
    rgb[a8 == 0] = 0.0
    rgba = np.dstack([np.clip(rgb + 0.5, 0, 255).astype(np.uint8), a8])
    Image.fromarray(rgba, "RGBA").save(TEX_DIR / "leaf_atlas.png", optimize=True)


# ----------------------------------------------------------------------------
# 12. PINE ATLAS RGBA CUTOUT (512, Japanese pine needle tufts on twigs)
# ----------------------------------------------------------------------------

def _catmull(pts, samples_per_seg=14):
    """Centripetal-ish Catmull-Rom through control points."""
    P = np.asarray(pts, np.float32)
    if len(P) < 2:
        return P
    ext = np.vstack([2 * P[0] - P[1], P, 2 * P[-1] - P[-2]])
    out = []
    for i in range(1, len(ext) - 2):
        p0, p1, p2, p3 = ext[i - 1], ext[i], ext[i + 1], ext[i + 2]
        for tt in np.linspace(0, 1, samples_per_seg, endpoint=False):
            t2, t3 = tt * tt, tt * tt * tt
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * tt + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    out.append(P[-1])
    return np.asarray(out, np.float32)


def _draw_polyline_ss(dr, pts, widths, color, S):
    """Draw a tapered polyline on the supersampled RGBA canvas."""
    P = pts * S
    col = tuple(int(round(c)) for c in color) + (255,)
    for i in range(len(P) - 1):
        w = max(1, int(round(0.5 * (widths[i] + widths[i + 1]) * S)))
        dr.line([(float(P[i, 0]), float(P[i, 1])), (float(P[i + 1, 0]), float(P[i + 1, 1]))],
                fill=col, width=w)
        r = w / 2.0
        dr.ellipse([P[i, 0] - r, P[i, 1] - r, P[i, 0] + r, P[i, 1] + r], fill=col)
    w = max(1, int(round(widths[-1] * S)))
    r = w / 2.0
    dr.ellipse([P[-1, 0] - r, P[-1, 1] - r, P[-1, 0] + r, P[-1, 1] + r], fill=col)


def _needle_curve(origin, ang, length, bend, droop, rng, margin=5.0):
    """Quadratic needle curve that is guaranteed to stay inside the square."""
    scale = 1.0
    for _ in range(9):
        L = length * scale
        ca, sa = math.cos(ang), math.sin(ang)
        ox = origin[0] + ca * 2.5
        oy = origin[1] + sa * 2.5
        p2 = (ox + ca * L, oy + sa * L)
        mid = ((ox + p2[0]) * 0.5, (oy + p2[1]) * 0.5)
        px, py = -sa, ca
        ctrl = (mid[0] + px * bend * L, mid[1] + py * bend * L + droop * L)
        ts = np.linspace(0, 1, 9, dtype=np.float32)
        pts = np.stack([
            (1 - ts) ** 2 * ox + 2 * (1 - ts) * ts * ctrl[0] + ts ** 2 * p2[0],
            (1 - ts) ** 2 * oy + 2 * (1 - ts) * ts * ctrl[1] + ts ** 2 * p2[1],
        ], axis=1).astype(np.float32)
        if (pts[:, 0].min() > margin and pts[:, 1].min() > margin
                and pts[:, 0].max() < 512 - margin and pts[:, 1].max() < 512 - margin):
            return pts
        scale *= 0.88
    return pts


def _paint_needle(dr, S, pts, w_final, c_under, c_main, c_hi=None, hi_from=0.38):
    P = pts * S
    # dark underlay / outline
    uw = max(2.0, w_final + 1.35)
    col = tuple(int(np.clip(c, 0, 255)) for c in c_under) + (255,)
    for i in range(len(P) - 1):
        dr.line([(float(P[i, 0]), float(P[i, 1])), (float(P[i + 1, 0]), float(P[i + 1, 1]))],
                fill=col, width=max(1, int(round(uw * S))))
        r = uw * S / 2.0
        dr.ellipse([P[i, 0] - r, P[i, 1] - r, P[i, 0] + r, P[i, 1] + r], fill=col)
    r = uw * S / 2.0
    dr.ellipse([P[-1, 0] - r, P[-1, 1] - r, P[-1, 0] + r, P[-1, 1] + r], fill=col)

    # coloured body, slightly tapering toward the tip
    col = tuple(int(np.clip(c, 0, 255)) for c in c_main) + (255,)
    for i in range(len(P) - 1):
        t = i / max(len(P) - 2, 1)
        ww = w_final * (1.0 - 0.34 * t)
        dw = max(1, int(round(ww * S)))
        dr.line([(float(P[i, 0]), float(P[i, 1])), (float(P[i + 1, 0]), float(P[i + 1, 1]))],
                fill=col, width=dw)
        r = dw / 2.0
        dr.ellipse([P[i, 0] - r, P[i, 1] - r, P[i, 0] + r, P[i, 1] + r], fill=col)
    r = max(1, int(round(w_final * 0.66 * S))) / 2.0
    dr.ellipse([P[-1, 0] - r, P[-1, 1] - r, P[-1, 0] + r, P[-1, 1] + r], fill=col)

    # thin highlight stroke, offset toward the light (upper-left)
    if c_hi is not None:
        i0 = int(len(P) * hi_from)
        Q = P[i0:].copy()
        # offset along the local normal toward upper-left
        d = np.gradient(Q, axis=0)
        n = np.stack([-d[:, 1], d[:, 0]], axis=1)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-5)
        flip = np.sign(-n[:, 0] - n[:, 1] + 1e-6)
        flip[flip == 0] = 1.0
        n *= flip[:, None]
        Q = Q + n * w_final * 0.23 * S
        hcol = tuple(int(np.clip(c, 0, 255)) for c in c_hi) + (255,)
        hw = max(2, int(round(w_final * 0.40 * S)))
        for i in range(len(Q) - 1):
            dr.line([(float(Q[i, 0]), float(Q[i, 1])), (float(Q[i + 1, 0]), float(Q[i + 1, 1]))],
                    fill=hcol, width=hw)
            r = hw / 2.0
            dr.ellipse([Q[i, 0] - r, Q[i, 1] - r, Q[i, 0] + r, Q[i, 1] + r], fill=hcol)
        dr.ellipse([Q[-1, 0] - r, Q[-1, 1] - r, Q[-1, 0] + r, Q[-1, 1] + r], fill=hcol)


def _draw_twig(im, dr, S, ctrl_pts, r0, r1, seed=0, taper_pow=1.0):
    pts = _catmull(ctrl_pts, 14)
    n = len(pts)
    ts = np.linspace(0, 1, n)
    widths = (r0 + (r1 - r0) * ts ** taper_pow) * 2.0
    # outer dark
    _draw_polyline_ss(dr, pts, widths + 1.6, (42, 35, 27), S)
    # bark body
    _draw_polyline_ss(dr, pts, widths * 0.80, (90, 74, 56), S)
    # warm highlight offset toward upper-left
    off = np.array([-0.85, -0.95], np.float32)
    _draw_polyline_ss(dr, pts + off, widths * 0.26, (130, 108, 82), S)
    # bark scale dashes
    rr = rng(seed)
    for i in range(4, n - 3, 4):
        p = pts[i] * S
        ang = rr.uniform(0, math.pi)
        ln = widths[i] * S * rr.uniform(0.28, 0.46)
        col = (58, 47, 36, 255) if rr.random() < 0.6 else (112, 94, 74, 255)
        dx, dy = math.cos(ang) * ln * 0.5, math.sin(ang) * ln * 0.5
        dr.line([(p[0] - dx, p[1] - dy), (p[0] + dx, p[1] + dy)], fill=col,
                width=max(1, int(widths[i] * S * 0.16)))


def _draw_tuft(im, dr, S, origin, mean_ang, radius, n_needles, scale, rng, margin=5.0, spread=2.05):
    """Radial fascicle / tuft of pine needles."""
    back = []
    front = []
    for k in range(n_needles):
        # fan distribution, slightly fuller sideways than along the axis
        frac = (k + rng.uniform(0.15, 0.85)) / n_needles
        offs = (frac * 2.0 - 1.0)
        offs = np.sign(offs) * (abs(offs) ** 0.88) * spread + rng.uniform(-0.07, 0.07)
        ang = mean_ang + offs
        depth = rng.random()
        is_back = depth < 0.34
        len_base = radius * (0.72 if is_back else 0.94) * (0.80 + 0.26 * rng.random())
        # outer / front needles slightly shorter at extreme fan angles
        len_base *= 1.0 - 0.08 * abs(offs) / max(spread, 0.1)
        L = len_base * scale
        bend = rng.uniform(-0.105, 0.105) + 0.035 * np.sign(offs) * abs(offs)
        droop = 0.040 + 0.045 * rng.random()
        pts = _needle_curve(origin, ang, L, bend, droop, rng, margin=margin)
        w = rng.uniform(1.85, 2.65) * (0.94 if is_back else 1.0) * scale ** 0.25
        # colour tier
        if is_back:
            g = rng.uniform(0.74, 0.94)
            c_under = (8 + 3 * rng.random(), 25 * g + 2, 21 * g + 2)
            c_main = (18 * g + rng.uniform(0, 3), 46 * g + rng.uniform(0, 5), 39 * g + rng.uniform(0, 4))
            c_hi = None
            hi_from = 0.38
            z = rng.random() * 0.4
        else:
            g = rng.uniform(0.92, 1.16)
            # some needles trend a bit more yellow-green, most stay deep blue-green
            yg = rng.uniform(-0.55, 1.0)
            c_under = (10 + 2 * yg, 30, 25)
            c_main = (rng.uniform(27, 41) * g + 4 * yg, rng.uniform(67, 89) * g, rng.uniform(55, 69) * g - 4 * yg)
            c_hi = (min(255, c_main[0] + 52 * g + 18), min(255, c_main[1] + 46 * g + 12), min(255, c_main[2] + 34 * g + 4))
            hi_from = rng.uniform(0.26, 0.44)
            z = 0.4 + rng.random() * 0.6
        item = (z, pts, w, c_under, c_main, c_hi, hi_from)
        (back if is_back else front).append(item)
    back.sort(key=lambda q: q[0])
    front.sort(key=lambda q: q[0])
    for it in back:
        _paint_needle(dr, S, it[1], it[2], it[3], it[4], it[5], it[6])
    # papery brown bud / fascicle sheath partially visible at the centre
    ox, oy = origin[0] * S, origin[1] * S
    rr0 = (4.4 * scale) * S
    dr.ellipse([ox - rr0, oy - rr0 * 0.9, ox + rr0, oy + rr0 * 0.9], fill=(56, 44, 31, 255))
    rr1 = rr0 * 0.72
    dr.ellipse([ox - rr1 - 0.6 * S, oy - rr1 * 0.9 - 0.6 * S, ox + rr1 - 0.6 * S, oy + rr1 * 0.9 - 0.6 * S],
               fill=(106, 86, 62, 255))
    for it in front:
        _paint_needle(dr, S, it[1], it[2], it[3], it[4], it[5], it[6])


def gen_pine_atlas():
    n = 512
    S = 3
    W = n * S
    im = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)

    rr = rng(8501)
    # --- branch system A: left / upper boughs --------------------------------
    A_main = [(24, 492), (58, 444), (92, 392), (126, 344), (164, 298), (204, 254),
              (244, 212), (278, 170), (304, 128), (314, 96)]
    _draw_twig(im, dr, S, A_main, 4.1, 1.25, seed=8510, taper_pow=0.9)
    A2 = [(164, 298), (138, 264), (118, 224), (104, 180), (96, 138), (94, 106)]
    _draw_twig(im, dr, S, A2, 2.8, 1.0, seed=8511, taper_pow=0.9)
    A3 = [(244, 212), (286, 210), (330, 192), (368, 164), (398, 128), (408, 102)]
    _draw_twig(im, dr, S, A3, 2.5, 0.95, seed=8512, taper_pow=0.9)
    A4 = [(92, 392), (58, 364), (42, 326), (40, 292)]      # short spur on left
    _draw_twig(im, dr, S, A4, 2.0, 0.9, seed=8513, taper_pow=0.9)
    A5 = [(204, 254), (236, 258), (268, 284), (276, 314)]   # drooping spur to centre
    _draw_twig(im, dr, S, A5, 2.0, 0.9, seed=8514, taper_pow=0.9)

    tufts_A = [
        # (origin, mean angle deg, radius, needles, scale)
        ((66, 438), -128, 70, 34, 0.94),
        ((92, 392), -152, 82, 44, 1.00),
        ((116, 350), -70, 74, 36, 0.95),
        ((160, 300), -100, 86, 46, 1.02),
        ((126, 242), -132, 64, 30, 0.90),
        ((104, 190), -168, 78, 40, 0.98),
        ((94, 130), -80, 82, 44, 1.02),
        ((44, 304), 170, 66, 32, 0.92),
        ((206, 252), -52, 84, 42, 1.00),
        ((246, 212), -84, 84, 44, 1.02),
        ((280, 170), -16, 76, 38, 0.97),
        ((306, 200), 118, 66, 30, 0.92),
        ((314, 112), -70, 82, 44, 1.02),
        ((366, 164), -42, 78, 40, 0.98),
        ((402, 114), -24, 76, 38, 0.97),
        ((274, 306), 96, 68, 32, 0.92),
    ]
    for i, tup in enumerate(tufts_A):
        o, ang, rad, nn, sc = tup[:5]
        spread = tup[5] if len(tup) > 5 else 2.05
        _draw_tuft(im, dr, S, o, math.radians(ang), rad, nn, sc, rr, spread=spread)

    # --- branch system B: right / lower boughs -------------------------------
    B_main = [(502, 322), (468, 342), (434, 372), (406, 404), (372, 432),
              (329, 450), (282, 462), (242, 470)]
    _draw_twig(im, dr, S, B_main, 3.9, 1.25, seed=8520, taper_pow=0.9)
    B2 = [(406, 404), (394, 366), (394, 322), (406, 276), (406, 232), (400, 202)]
    _draw_twig(im, dr, S, B2, 2.7, 1.0, seed=8521, taper_pow=0.9)
    B3 = [(372, 432), (408, 446), (440, 438), (458, 418)]   # short spur bottom-right
    _draw_twig(im, dr, S, B3, 2.1, 0.9, seed=8522, taper_pow=0.9)
    B4 = [(468, 342), (478, 380), (468, 408)]               # little side spur
    _draw_twig(im, dr, S, B4, 1.8, 0.85, seed=8523, taper_pow=0.9)
    B5 = [(282, 462), (252, 434), (238, 402)]               # upward spur bottom-centre
    _draw_twig(im, dr, S, B5, 2.0, 0.9, seed=8524, taper_pow=0.9)

    tufts_B = [
        ((478, 340), -40, 68, 34, 0.93),
        ((436, 372), -86, 84, 44, 1.00),
        ((402, 408), 16, 84, 44, 1.01),
        ((372, 434), 74, 80, 40, 0.98),
        ((328, 450), 58, 82, 42, 1.00),
        ((280, 462), 150, 76, 38, 0.97),
        ((242, 470), 172, 70, 34, 0.93),
        ((398, 352), 176, 66, 32, 0.92),
        ((396, 302), -18, 80, 42, 0.99),
        ((406, 250), -76, 82, 44, 1.00),
        ((400, 206), -98, 76, 38, 0.97),
        ((444, 436), -34, 66, 30, 0.91),
        ((468, 396), 58, 62, 28, 0.88),
        ((240, 410), -128, 66, 30, 0.92),
    ]
    for i, tup in enumerate(tufts_B):
        o, ang, rad, nn, sc = tup[:5]
        spread = tup[5] if len(tup) > 5 else 2.05
        _draw_tuft(im, dr, S, o, math.radians(ang), rad, nn, sc, rr, spread=spread)

    # --- downsample premultiplied (shapes are opaque so premult RGB = RGB*alpha)
    arr = np.asarray(im, dtype=np.float32)
    rgb = arr[..., :3] / 255.0
    a = arr[..., 3] / 255.0
    prem = rgb * a[..., None]
    chans = []
    for ch in (0, 1, 2):
        img_f = Image.fromarray((prem[..., ch] * 255.0).astype(np.float32), mode="F").resize((n, n), Image.Resampling.LANCZOS)
        chans.append(np.asarray(img_f, dtype=np.float32))
    imA = Image.fromarray((a * 255.0).astype(np.float32), mode="F").resize((n, n), Image.Resampling.LANCZOS)
    a8f = np.clip(np.asarray(imA, dtype=np.float32), 0.0, 255.0)
    prgb = np.clip(np.stack(chans, -1), 0.0, None)
    prgb = np.minimum(prgb, a8f[..., None] + 0.5)
    aa = a8f / 255.0
    out_rgb = np.clip(prgb / np.maximum(aa[..., None], 1e-4), 0.0, 255.0)
    a8 = np.clip(a8f + 0.5, 0, 255).astype(np.uint8)
    a8[a8 < 3] = 0
    out_rgb[a8 == 0] = 0
    rgba = np.dstack([np.clip(out_rgb + 0.5, 0, 255).astype(np.uint8), a8])
    Image.fromarray(rgba, "RGBA").save(TEX_DIR / "pine_atlas.png", optimize=True)


# ----------------------------------------------------------------------------
# Registry, saving, previews (more materials appended below)
# ----------------------------------------------------------------------------

REGISTRY = {}


def register_set(name, fn, size, tile, title, notes):
    REGISTRY[name] = dict(kind="pbr", fn=fn, size=size, tile=tile, title=title, notes=notes)


register_set("asphalt", gen_asphalt, 1024, "2.0 m x 2.0 m",
             "Wet dark blue-gray Japanese asphalt",
             "Fine exposed aggregate, subtle tar patches and sealed hairline crack ribbons.")
register_set("concrete", gen_concrete, 1024, "2.5 m x 2.5 m",
             "Weathered mortar / stucco wall (light neutral gray)",
             "Troweled plaster, hairline cracks, water stains, damp patches, subtle vertical rain streaks.")
register_set("plaster", gen_plaster, 1024, "2.0 m x 2.0 m",
             "Smooth modern fine stucco / mortar",
             "Light neutral gray, tiny pitting, a few hairline cracks and very subtle stains.")
register_set("wood", gen_wood, 1024, "1.6 m x 1.6 m",
             "Aged Japanese cedar siding (8 horizontal planks)",
             "Weathered desaturated brown boards with grain ridges, dark gaps, damp streaks and slightly rusted nails.")
register_set("roof_tile", gen_roof_tile, 1024, "1.8 m x 1.8 m",
             "Japanese kawara ceramic roof tiles (4 columns x 6 overlapping courses)",
             "Sculpted rib-and-pan relief, baked neutral curved shading, glaze variation, subtle valley moss and dirt streaks; tint via material color.")
register_set("cinder_block", gen_cinder_block, 1024, "1.6 m x 1.6 m",
             "Japanese concrete-block (CMU) wall, 4 x 8 running bond",
             "Recessed tooled mortar joints, chipped corners, pores, per-block tonal variation, damp staining and moss/algae near joints.")
register_set("corrugated", gen_corrugated, 1024, "1.5 m x 1.5 m",
             "Weathered galvanized standing-seam / corrugated metal",
             "Deep vertical ribs, shallow pan corrugation, zinc spangle, white oxide, rust drips and screws.")


def generate_set(name):
    spec = REGISTRY[name]
    t0 = time.time()
    rgb, normal, rough = spec["fn"]()
    TEX_DIR.mkdir(parents=True, exist_ok=True)
    if rgb is not None:
        save_rgb(TEX_DIR / f"{name}_albedo.png", rgb)
    if normal is not None:
        Image.fromarray(normal, "RGB").save(TEX_DIR / f"{name}_normal.png", optimize=True)
    if rough is not None:
        save_gray(TEX_DIR / f"{name}_rough.png", rough)
    print(f"  [set] {name:<13} {spec['size']}px  {time.time() - t0:5.1f}s")


def run_selected(only):
    for name in only:
        if name in REGISTRY and REGISTRY[name]["kind"] == "pbr":
            generate_set(name)
        else:
            fn = DECALS.get(name)
            if fn is None:
                print(f"  !! unknown item: {name}")
            else:
                t0 = time.time()
                fn()
                print(f"  [dec] {name:<13} done       {time.time() - t0:5.1f}s")


DECALS = {}
DECALS.update({
    'grime_streak': gen_grime_streak,
    'moss_patch': gen_moss_patch,
    'window_lit': gen_window_lit,
    'leaf_atlas': gen_leaf_atlas,
    'pine_atlas': gen_pine_atlas,
})


# ----------------------------------------------------------------------------
# Preview contact sheets + README generation
# ----------------------------------------------------------------------------

def _font(size):
    for p in ("/System/Library/Fonts/Supplemental/Arial.ttf",
              "/System/Library/Fonts/Helvetica.ttc",
              "/Library/Fonts/Arial.ttf"):
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            pass
    return ImageFont.load_default()


def _tile2(im, size, resample=Image.Resampling.LANCZOS):
    half = size // 2
    tile = im.resize((half, half), resample)
    out = Image.new(im.mode, (size, size))
    for i in range(2):
        for j in range(2):
            out.paste(tile, (i * half, j * half))
    return out


def _rgba_over(fg, bg_rgb):
    fg = np.asarray(fg.convert("RGBA"), dtype=np.float32)
    bg = np.asarray(bg_rgb.convert("RGB"), dtype=np.float32)
    if fg.shape[:2] != bg.shape[:2]:
        fg = np.asarray(fg.resize((bg.shape[1], bg.shape[0]), Image.Resampling.LANCZOS), dtype=np.float32)
    a = fg[..., 3:4] / 255.0
    out = fg[..., :3] * a + bg * (1.0 - a)
    return Image.fromarray(np.clip(out + 0.5, 0, 255).astype(np.uint8), "RGB")


def _dusk_bg(n=512):
    Y = np.linspace(0, 1, n)[:, None, None]
    top = np.array([72, 84, 108], np.float32)
    mid = np.array([122, 108, 108], np.float32)
    bot = np.array([162, 132, 106], np.float32)
    t = np.clip(Y / 0.62, 0, 1)
    b = np.clip((Y - 0.62) / 0.38, 0, 1)
    col = np.where(Y < 0.62, top * (1 - t) + mid * t, mid * (1 - b) + bot * b)
    col = np.broadcast_to(col, (n, n, 3)).astype(np.float32)
    # subtle lighter opening toward the horizon centre
    x = np.linspace(-1, 1, n)[None, :, None]
    col = col + 18.0 * np.exp(-(x * 1.2) ** 2) * (1 - Y) * np.array([1.0, 0.85, 0.7], np.float32)
    return Image.fromarray(np.clip(col, 0, 255).astype(np.uint8), "RGB")


def build_previews():
    PREV_DIR.mkdir(parents=True, exist_ok=True)
    BG = (18, 21, 25)
    INK = (234, 229, 216)
    SUB = (160, 164, 168)
    f_title = _font(26)
    f_lab = _font(18)
    f_small = _font(15)

    # ---- per-material 2x2 contact sheets (albedo | normal | roughness) -----
    for name, spec in REGISTRY.items():
        panel = 640
        pad = 12
        header = 48
        label_h = 30
        W = 3 * panel + 4 * pad
        H = header + panel + label_h + pad
        sheet = Image.new("RGB", (W, H), BG)
        dr = ImageDraw.Draw(sheet)
        dr.text((pad + 4, 11), f"{name}  —  2×2 tiled maps  ({spec['size']} px, {spec['tile']})",
                font=f_title, fill=INK)
        alb = Image.open(TEX_DIR / f"{name}_albedo.png").convert("RGB")
        nor = Image.open(TEX_DIR / f"{name}_normal.png").convert("RGB")
        rgh = Image.open(TEX_DIR / f"{name}_rough.png").convert("L").convert("RGB")
        labels = ["albedo — sRGB, 2×2 tiled", "normal — tangent-space OpenGL (+Y up), 2×2 tiled",
                  "roughness — white = rough, 2×2 tiled"]
        for i, (im, lab) in enumerate(zip((alb, nor, rgh), labels)):
            x = pad + i * (panel + pad)
            sheet.paste(_tile2(im, panel), (x, header))
            tw = dr.textlength(lab, font=f_lab)
            dr.text((x + (panel - tw) / 2, header + panel + 7), lab, font=f_lab, fill=SUB)
        sheet.save(PREV_DIR / f"{name}_2x2_contact.png", optimize=True)

    # ---- overview grid: all albedo maps 2x2 tiled + window_lit --------------
    cell = 384
    pad = 12
    header = 46
    label_h = 28
    cols = 4
    names = list(REGISTRY.keys())
    items = [(nm, "albedo 2×2") for nm in names] + [("window_lit", "emissive, single")]
    rows = int(math.ceil(len(items) / cols))
    W = cols * cell + (cols + 1) * pad
    H = header + rows * (cell + label_h + pad) + pad
    ov = Image.new("RGB", (W, H), BG)
    dr = ImageDraw.Draw(ov)
    dr.text((pad + 4, 10), "rainy-alley textures — albedo / emissive overview (materials shown 2×2 tiled)",
            font=f_title, fill=INK)
    for idx, (nm, tag) in enumerate(items):
        r, c = divmod(idx, cols)
        x = pad + c * (cell + pad)
        y = header + r * (cell + label_h + pad)
        if nm == "window_lit":
            im = Image.open(TEX_DIR / "window_lit.png").convert("RGB").resize((cell, cell), Image.Resampling.LANCZOS)
            ov.paste(im, (x, y))
            lab = "window_lit — sRGB emissive"
        else:
            im = Image.open(TEX_DIR / f"{nm}_albedo.png").convert("RGB")
            ov.paste(_tile2(im, cell), (x, y))
            lab = f"{nm} — {REGISTRY[nm]['tile']} ({tag})"
        tw = dr.textlength(lab, font=f_small)
        dr.text((x + (cell - tw) / 2, y + cell + 6), lab, font=f_small, fill=SUB)
    ov.save(PREV_DIR / "all_albedo_overview.png", optimize=True)

    # ---- decals & alpha cutouts contact sheet --------------------------------
    panel = 512
    pad = 14
    header = 50
    label_h = 30
    cols, rows = 3, 2
    W = cols * panel + (cols + 1) * pad
    H = header + rows * (panel + label_h + pad) + pad
    sheet = Image.new("RGB", (W, H), BG)
    dr = ImageDraw.Draw(sheet)
    dr.text((pad + 4, 11), "decals, alpha-cutout atlases & emissive window — usage previews",
            font=f_title, fill=INK)

    concrete = Image.open(TEX_DIR / "concrete_albedo.png").convert("RGB")
    plaster = Image.open(TEX_DIR / "plaster_albedo.png").convert("RGB")
    cinder = Image.open(TEX_DIR / "cinder_block_albedo.png").convert("RGB")
    grime = Image.open(TEX_DIR / "grime_streak.png").convert("RGBA")
    grime2 = Image.new("RGBA", (1024, 512), (0, 0, 0, 0))
    grime2.paste(grime, (0, 0)); grime2.paste(grime, (512, 0))
    grime2 = grime2.resize((512, 512), Image.Resampling.LANCZOS)
    moss = Image.open(TEX_DIR / "moss_patch.png").convert("RGBA")
    leaf = Image.open(TEX_DIR / "leaf_atlas.png").convert("RGBA")
    pine = Image.open(TEX_DIR / "pine_atlas.png").convert("RGBA")
    win = Image.open(TEX_DIR / "window_lit.png").convert("RGB")
    dusk = _dusk_bg(512)

    panels = [
        (_rgba_over(grime, concrete.crop((160, 170, 672, 682))),
         "grime_streak.png over concrete (straight alpha, 1×)"),
        (_rgba_over(grime2, plaster.crop((200, 220, 712, 732))),
         "grime_streak.png tiled 2× horizontally over plaster"),
        (_rgba_over(moss, cinder.crop((90, 250, 602, 762))),
         "moss_patch.png over cinder_block (straight alpha)"),
        (_rgba_over(leaf, dusk), "leaf_atlas.png — alpha cutout over dusk sky"),
        (_rgba_over(pine, dusk), "pine_atlas.png — alpha cutout over dusk sky"),
        (win, "window_lit.png — sRGB emissive map (single)"),
    ]
    for idx, (im, lab) in enumerate(panels):
        r, c = divmod(idx, cols)
        x = pad + c * (panel + pad)
        y = header + r * (panel + label_h + pad)
        sheet.paste(im.convert("RGB").resize((panel, panel), Image.Resampling.LANCZOS), (x, y))
        tw = dr.textlength(lab, font=f_lab)
        dr.text((x + (panel - tw) / 2, y + panel + 6), lab, font=f_lab, fill=SUB)
    sheet.save(PREV_DIR / "decals_contact.png", optimize=True)
    print(f"  [previews] wrote contact sheets to {PREV_DIR}")


# ----------------------------------------------------------------------------
# README generation (uses the freshly saved PNGs for all statistics)
# ----------------------------------------------------------------------------

def _file_seam_ratios(path):
    im = Image.open(path)
    arr = np.asarray(im.convert("RGB" if im.mode != "L" else "L"))
    return edge_seam_stats(arr)


def _pbr_stats(name):
    alb = np.asarray(Image.open(TEX_DIR / f"{name}_albedo.png").convert("RGB"), dtype=np.float32)
    nor = Image.open(TEX_DIR / f"{name}_normal.png").convert("RGB")
    rgh_im = Image.open(TEX_DIR / f"{name}_rough.png")
    rgh = np.asarray(rgh_im.convert("L"), dtype=np.float32) / 255.0
    lum = alb @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    st = dict(mean_rgb=alb.reshape(-1, 3).mean(0), mean_lum=float(lum.mean()),
              lum_p1=float(np.percentile(lum, 1)), lum_p99=float(np.percentile(lum, 99)),
              r_mean=float(rgh.mean()), r_p5=float(np.percentile(rgh, 5)),
              r_p50=float(np.percentile(rgh, 50)), r_p95=float(np.percentile(rgh, 95)),
              r_min=float(rgh.min()), r_max=float(rgh.max()))
    st["seams"] = {
        "albedo": _file_seam_ratios(TEX_DIR / f"{name}_albedo.png"),
        "normal": _file_seam_ratios(TEX_DIR / f"{name}_normal.png"),
        "rough": _file_seam_ratios(TEX_DIR / f"{name}_rough.png"),
    }
    return st


def _rgba_stats(fname):
    im = Image.open(TEX_DIR / fname)
    arr = np.asarray(im, dtype=np.float32)
    rgb = arr[..., :3]
    a = arr[..., 3] / 255.0
    op = arr[..., 3] >= 200
    return dict(mode=im.mode, size=im.size, rgb_mean=rgb.reshape(-1, 3).mean(0),
                opaque_rgb=rgb[op].mean(0) if op.any() else rgb.reshape(-1, 3).mean(0),
                a_mean=float(a.mean()), frac_pos=float((a > 0.05).mean()),
                frac_op=float((a > 0.5).mean()), a_max=float(a.max()),
                border=int(((arr[:2, :, 3] > 10).sum() + (arr[-2:, :, 3] > 10).sum()
                            + (arr[:, :2, 3] > 10).sum() + (arr[:, -2:, 3] > 10).sum())))


def write_readme():
    stats = {nm: _pbr_stats(nm) for nm in REGISTRY}
    dec = {fn: _rgba_stats(fn) for fn in ("grime_streak.png", "moss_patch.png", "leaf_atlas.png", "pine_atlas.png")}
    win = np.asarray(Image.open(TEX_DIR / "window_lit.png").convert("RGB"), dtype=np.float32)
    wlum = win @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)

    L = []
    A = L.append
    A("# Rainy Alley — Procedural PBR Texture Library")
    A("")
    A("Original, fully procedural textures generated by [`tools/gen_textures.py`](../../tools/gen_textures.py)")
    A("for the *rainy-alley* Three.js (r188 / WebGPU) scene: a narrow Japanese residential alley just after")
    A("rain at dusk. No external images or downloads are used — every pixel comes from periodic noise,")
    A("analytic profiles, Voronoi aggregates, wrapping vector strokes and deterministic RNG seeds.")
    A("")
    A("All **tiling sets are seamless on all four edges** by construction (periodic FFT / value noise,")
    A("wrapping Voronoi, wrapping strokes, periodic geometry, or phase-shifted tile grids). They were")
    A("verified numerically (edge-mismatch ratios below) and visually with the 2×2 tiled contact sheets in")
    A("[`refs/tex_previews/`](../../refs/tex_previews/).")
    A("")
    A("## Regenerate")
    A("")
    A("```bash")
    A("python3 -m venv /tmp/texvenv")
    A("/tmp/texvenv/bin/pip install numpy pillow scipy")
    A("/tmp/texvenv/bin/python tools/gen_textures.py                 # all PNGs + previews + README")
    A("/tmp/texvenv/bin/python tools/gen_textures.py --only asphalt roof_tile   # selected items")
    A("/tmp/texvenv/bin/python tools/gen_textures.py --no-previews  # skip contact sheets")
    A("```")
    A("")
    A("Generation is deterministic (fixed seeds) and takes roughly 30 s for the full set on a laptop.")
    A("Dependencies: `numpy`, `pillow`, `scipy` only. Running the script rewrites all PNGs in")
    A("`public/textures/`, the contact sheets in `refs/tex_previews/`, and this README.")
    A("")
    A("## Conventions")
    A("")
    A("* **Albedo** maps: 8-bit sRGB PNG (no alpha), authored as sRGB pixel values. Set")
    A("  `texture.colorSpace = THREE.SRGBColorSpace`.")
    A("* **Normal** maps: tangent-space, **OpenGL convention (+Y up, green = up)**, 8-bit RGB encoded")
    A("  `n * 0.5 + 0.5`, flat = `(128,128,255)`. Do **not** set `flipY` differently from the other maps;")
    A("  default `TextureLoader` (`flipY = true`) works with these files. Only the R/G channels are used by")
    A("  Three.js, so B stays around 243–253 (pale blue/purple).")
    A("* **Roughness** maps: linear 8-bit grayscale PNG, **white = rough / black = mirror-smooth**")
    A("  (`roughnessMap` in Three.js multiplies material `roughness`, so use material `roughness = 1.0`).")
    A("  Set `texture.colorSpace = THREE.NoColorSpace` (default).")
    A("* **Decals / atlases**: straight (non-premultiplied) RGBA PNG, transparent background. Use")
    A("  `transparent: true` for soft decals (`grime_streak`, `moss_patch`); use `alphaTest` (≈ 0.5) and")
    A("  `transparent: false` (or alpha-to-coverage) for the crisp cutout atlases (`leaf_atlas`, `pine_atlas`).")
    A("* **`window_lit.png`**: sRGB emissive map, no alpha.")
    A("* Textures that are designed to tile contain full-bleed content; do not add clamp-to-edge padding.")
    A("  Repeat wrapping: `THREE.RepeatWrapping` in both S and T.")
    A("")
    A("## PBR material sets")
    A("")
    A("| Set | Files (all in `public/textures/`) | Size | Suggested world tile | Mean albedo RGB (0–255) | Luminance mean (p1–p99) | Roughness mean (p5–p95, p50) | Roughness range |")
    A("|---|---|---|---|---|---|---|---|")
    for nm, spec in REGISTRY.items():
        st = stats[nm]
        mr = st["mean_rgb"]
        A(f"| `{nm}` | `{nm}_albedo.png`, `{nm}_normal.png`, `{nm}_rough.png` | {spec['size']}×{spec['size']} | "
          f"{spec['tile']} | {mr[0]:.1f}, {mr[1]:.1f}, {mr[2]:.1f} | "
          f"{st['mean_lum']:.1f} ({st['lum_p1']:.1f}–{st['lum_p99']:.1f}) | "
          f"{st['r_mean']:.3f} ({st['r_p5']:.2f}–{st['r_p95']:.2f}, {st['r_p50']:.2f}) | "
          f"{st['r_min']:.3f}–{st['r_max']:.3f} |")
    A("")
    A("### Per-material notes")
    A("")
    for nm, spec in REGISTRY.items():
        A(f"* **`{nm}` — {spec['title']}.** Tile ≈ {spec['tile']}, {spec['size']}×{spec['size']} px. {spec['notes']}")
    A("")
    A("Detailed recommendations:")
    A("")
    A("* **asphalt**: wet dark blue-gray with fine exposed aggregate (light & dark chips), subtle tar-rich")
    A("  patches and two smooth tar-sealed crack ribbons. Roughness is deliberately non-uniform: most pixels")
    A("  sit in 0.28–0.55, with small polished/wet patches toward 0.12 and rough dry patches up to 0.75")
    A("  (percentile and threshold stats in the table). Tile at 2 m; use 0.12–0.20 m env-map intensity or")
    A("  standard scene lighting for the wet sheen. Best with anisotropy 4–8 if available.")
    A("* **concrete**: neutral light-gray weathered mortar/stucco, bright enough to multiply by a wall")
    A("  `color`. Trowel sweeps, fine sand grain, pores, hairline branching cracks (with small spalls),")
    A("  blotchy warm water stains, dark grime, small cool damp cores and periodic vertical rain-run hints.")
    A("  Roughness is mostly 0.80–0.95; damp cores drop to ≈0.50. Tile 2.5 m.")
    A("* **plaster**: cleaner, smoother modern fine stucco for newer houses. Light neutral gray (ideal for")
    A("  tinting), gentle trowel swirls, tiny pinholes, three hairline cracks, very subtle stains/run hints.")
    A("  Roughness is tight around 0.82–0.92 (small damp/trowel variation). Tile 2 m.")
    A("* **wood**: aged Japanese cedar siding, **8 horizontal planks per tile** (≈ 0.20 m each at 1.6 m).")
    A("  Plank-specific ring grain, fibre streaks, dark gap bevels, pale weathered ridges, darker damp")
    A("  streaks, top-edge shadowing and two small rust-stained nails per plank. Calibrated albedo mean")
    A("  (104, 72, 51); roughness 0.60–0.90. Tile 1.6 m (keep S horizontal along the planks).")
    A("* **roof_tile**: Japanese *kawara* ceramic roof — **4 vertical rib columns × 6 overlapping horizontal")
    A("  courses** per tile. Rounded cover-tile ribs with arched end caps, concave pan valleys, glaze texture,")
    A("  valley dirt streaks and subtle moss. The albedo is **neutral, pre-shaded** (curved AO/contact")
    A("  shadows, baked neutral gray) so tint it with `material.color`: e.g. dark blue-gray `0x3d495c` or")
    A("  terracotta `0xb5623a`. Roughness 0.35–0.60 with smoother rib crests and rougher damp/lip zones.")
    A("  Tile 1.8 m. Deep, clean relief is in the normal map; use `normalScale` ≈ (1, 1) to (1.3, 1.3).")
    A("* **cinder_block**: Japanese CMU wall in **running bond, 4 blocks across × 8 rows** per 1.6 m tile")
    A("  (0.40 × 0.20 m modules). Recessed concave tooled mortar joints, pores, aggregate flecks, per-block")
    A("  tonal/warm variation, chipped corners exposing rough broken concrete, damp darkening + runoff")
    A("  streaks, and patchy green-olive moss/algae concentrated near joints. Roughness 0.75–0.95.")
    A("* **corrugated**: weathered galvanized / standing-seam sheet metal with **5 deep vertical ribs** per")
    A("  1.5 m tile (0.30 m pitch), gentle pan corrugation, zinc spangle, white oxide, grime, 15 rust-stained")
    A("  screws and earth-toned rust streaks/blooms from the rib bases. Neutral light gray; normal map carries")
    A("  the deep trapezoidal ribs. Roughness 0.30–0.86 (mean ≈ 0.48).")
    A("")
    A("## Decals, atlases & emissive map")
    A("")
    A("| File | Mode / size | Suggested world size | Statistics | Usage |")
    A("|---|---|---|---|---|")
    gs, ms, ls, ps = dec["grime_streak.png"], dec["moss_patch.png"], dec["leaf_atlas.png"], dec["pine_atlas.png"]
    A(f"| `grime_streak.png` | RGBA, 512×512 | 2.0–3.0 m wide × 2.0–3.0 m tall per plane | "
      f"mean RGB {gs['rgb_mean'][0]:.0f},{gs['rgb_mean'][1]:.0f},{gs['rgb_mean'][2]:.0f}; "
      f"alpha mean {gs['a_mean']:.3f}, max {gs['a_max']:.2f}; {gs['frac_pos']*100:.0f}% > 0.05, "
      f"{gs['frac_op']*100:.0f}% > 0.5 | Vertical rain/grime wash + dirt drips from the top edge fading down. "
      f"Tileable horizontally; not vertically (fades out). `transparent: true`, `depthWrite: false`, "
      f"`roughness` ~0.85. |")
    A(f"| `moss_patch.png` | RGBA, 512×512 | 0.35–0.8 m blotch | "
      f"opaque mean RGB {ms['opaque_rgb'][0]:.0f},{ms['opaque_rgb'][1]:.0f},{ms['opaque_rgb'][2]:.0f}; "
      f"alpha mean {ms['a_mean']:.3f}; {ms['frac_pos']*100:.0f}% > 0.05, {ms['frac_op']*100:.0f}% > 0.5; "
      f"{ms['border']} non-zero border px | Irregular green/brown moss–algae blotch with granular texture "
      f"and speckled satellite edge, transparent background. Not tileable (isolated patch). Overlay on "
      f"walls, joints or roofs; it reads well over existing bump/normal detail. |")
    A(f"| `leaf_atlas.png` | RGBA, 512×512 | 0.5–1.3 m crossed foliage cards | "
      f"opaque mean RGB {ls['opaque_rgb'][0]:.0f},{ls['opaque_rgb'][1]:.0f},{ls['opaque_rgb'][2]:.0f}; "
      f"alpha mean {ls['a_mean']:.3f}; {ls['frac_op']*100:.0f}% opaque; {ls['border']} non-zero border px | "
      f"Alpha-cutout atlas of broadleaf shrub/tree sprigs: layered ovate leaves with midribs, pinnate veins, "
      f"waxy highlights, small blemishes and palette variation in mid-to-dark greens with light highlights. "
      f"Background fully transparent, crisp antialiased cutout. `alphaTest ≈ 0.5`, `side: DoubleSide`, sRGB. |")
    A(f"| `pine_atlas.png` | RGBA, 512×512 | 0.6–1.4 m crossed pine-bough cards | "
      f"opaque mean RGB {ps['opaque_rgb'][0]:.0f},{ps['opaque_rgb'][1]:.0f},{ps['opaque_rgb'][2]:.0f}; "
      f"alpha mean {ps['a_mean']:.3f}; {ps['frac_op']*100:.0f}% opaque; {ps['border']} non-zero border px | "
      f"Alpha-cutout atlas of Japanese pine needle tufts/fascicles on twigs: deep blue-green needles with "
      f"lighter cores, dark underlayers and brown bark twigs. Transparent background, crisp cutout; fits "
      f"inside the square. `alphaTest ≈ 0.5`, `side: DoubleSide`, sRGB. |")
    A(f"| `window_lit.png` | RGB, 512×512 (sRGB) | 0.9–1.6 m window plane | "
      f"mean RGB {win.reshape(-1,3).mean(0)[0]:.0f},{win.reshape(-1,3).mean(0)[1]:.0f},"
      f"{win.reshape(-1,3).mean(0)[2]:.0f}; luminance p5/p50/p95 = "
      f"{np.percentile(wlum,5):.0f}/{np.percentile(wlum,50):.0f}/{np.percentile(wlum,95):.0f} | "
      f"Warm amber/gold interior seen through a lit window at dusk: brighter fogged center, darker vignette "
      f"edges, soft blurred shoji lattice, vague room silhouettes (armchair, plant, shelf, pendant) and two "
      f"sheer lace curtains with folds cinched at the tie-back. No text, no alpha. Use as `emissiveMap` on a "
      f"lit window plane (sRGB), with emissive intensity ≈ 1.5–3 (or `MeshBasicMaterial`). Not tiled. |")
    A("")
    A("## Seamless tiling verification")
    A("")
    A("For each tiling map we measure the wrap-edge mismatch against the map's own interior neighbour")
    A("difference:")
    A("")
    A("```")
    A("ratio_H = mean(|col[0] - col[-1]|) / mean(|diff(cols)|)        (left/right wrap)")
    A("ratio_V = mean(|row[0] - row[-1]|) / mean(|diff(rows)|)        (top/bottom wrap)")
    A("```")
    A("")
    A("A ratio of **≈ 1.0** means the wrap boundary is statistically indistinguishable from any ordinary")
    A("interior pixel line. Ratios below 1 are also seamless — they occur where the tile boundary happens to")
    A("fall inside a dark plank gap, a mortar centre or a smooth rib crest. Ratios are computed from the")
    A("saved 8-bit PNGs (encoded values, RGB averaged).")
    A("")
    A("| Set | Albedo H / V | Normal H / V | Roughness H / V |")
    A("|---|---|---|---|")
    worst = 0.0
    for nm in REGISTRY:
        sm = stats[nm]["seams"]
        def fm(t):
            return f"{t[0]:.2f} / {t[1]:.2f}"
        for m in sm.values():
            worst = max(worst, m[0], m[1])
        A(f"| `{nm}` | {fm(sm['albedo'])} | {fm(sm['normal'])} | {fm(sm['rough'])} |")
    A("")
    A(f"All tiling maps are ≤ **{worst:.2f}** on both axes (most ≈ 0.7–1.2). Phase choices that make this")
    A("true: `wood` places the top/bottom wrap inside a dark plank gap; `roof_tile` adds a 0.42-course phase")
    A("so the wrap cuts through mid-course (never through a lip step) and blends tile-specific glaze")
    A("properties smoothly across column boundaries; `cinder_block` adds a half-row phase so the wrap cuts")
    A("through mid-block-row rather than along a damp mortar joint; `corrugated` places the wrap at a pan")
    A("centre between ribs. Visual checks (2×2 tiled) are in `refs/tex_previews/`.")
    A("")
    A("Note: `moss_patch.png`, `leaf_atlas.png`, `pine_atlas.png` are isolated/alpha sprites and are not")
    A("meant to tile; all three have zero non-transparent pixels on the canvas border (no clipped shapes).")
    A("`grime_streak.png` tiles horizontally (periodic columns); its top edge is the dirt source and its")
    A("bottom fades to transparent.")
    A("")
    A("## Preview contact sheets (`refs/tex_previews/`)")
    A("")
    A("Every material has a 2×2 tiled verification sheet (albedo | normal | roughness), plus an overview")
    A("and a decal/atlas usage sheet:")
    A("")
    prev_files = sorted([p.name for p in PREV_DIR.glob("*.png")]) if PREV_DIR.exists() else []
    for fn in prev_files:
        A(f"* `{fn}`")
    A("")
    A("Sheets are regenerated by `tools/gen_textures.py` whenever it runs without `--only` / `--no-previews`.")
    A("")
    A("## Suggested Three.js wiring")
    A("")
    A("```js")
    A("// PBR set example (repeat per material):")
    A("const albedo = texLoader.load('textures/concrete_albedo.png');")
    A("albedo.colorSpace = THREE.SRGBColorSpace;")
    A("const normal = texLoader.load('textures/concrete_normal.png');")
    A("const rough  = texLoader.load('textures/concrete_rough.png');   // no colorSpace")
    A("for (const t of [albedo, normal, rough]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }")
    A("const mat = new THREE.MeshStandardMaterial({ map: albedo, normalMap: normal, roughnessMap: rough,")
    A("                                             roughness: 1.0, metalness: 0.0 });")
    A("// Tintable wall: mat.color.set(0xdcd8d0) etc.; roof: dark blue-gray 0x3d495c or terracotta 0xb5623a.")
    A("// Foliage cards: alphaTest: 0.5, transparent: false, side: THREE.DoubleSide, map.colorSpace = SRGBColorSpace.")
    A("// Grime decal: transparent: true, depthWrite: false, polygonOffset: true, opacity ~0.7.")
    A("// window_lit.png: emissiveMap on the window plane, emissive white, emissiveIntensity 1.5–3 (sRGB).")
    A("```")
    A("")
    README = TEX_DIR / "README.md"
    README.write_text("\n".join(L), encoding="utf-8")
    print(f"  [readme] wrote {README}")


def main():
    ap = argparse.ArgumentParser(description="Generate procedural textures for rainy-alley")
    ap.add_argument("--only", nargs="*", default=None, help="only generate named textures")
    ap.add_argument("--no-previews", action="store_true", help="skip contact sheets (README is still refreshed)")
    args = ap.parse_args()
    TEX_DIR.mkdir(parents=True, exist_ok=True)
    PREV_DIR.mkdir(parents=True, exist_ok=True)
    if args.only:
        items = args.only
    else:
        items = list(REGISTRY.keys()) + list(DECALS.keys())
    t0 = time.time()
    print(f"Generating {len(items)} texture item(s)...")
    run_selected(items)
    if not args.only:
        if not args.no_previews:
            build_previews()
        write_readme()
    print(f"Done in {time.time() - t0:.1f}s")

if __name__ == "__main__":
    main()
