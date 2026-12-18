#!/usr/bin/env python3
"""Put the Parosa icon and splash into the Capacitor Android and iOS projects.

Usage: python3 scripts/app-icons.py apps/mobile-guest apps/mobile-staff
Reads the web app's icons from apps/web/public. Needs Pillow.
"""
import glob
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(ROOT, "apps", "web", "public")
BRAND = (15, 118, 110)  # Parosa teal, the maskable icon's background

icon = Image.open(os.path.join(PUBLIC, "icon-512.png")).convert("RGBA")
mask = Image.open(os.path.join(PUBLIC, "icon-maskable-512.png")).convert("RGB")

LEGACY = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
ADAPTIVE = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}


def fit(img, size):
    return img.resize((size, size), Image.LANCZOS)


def splash(w, h):
    s = Image.new("RGB", (w, h), BRAND)
    side = int(min(w, h) * 0.28)
    logo = fit(icon, side)
    s.paste(logo, ((w - side) // 2, (h - side) // 2), logo)
    return s


for app in sys.argv[1:]:
    res = os.path.join(ROOT, app, "android", "app", "src", "main", "res")
    for d, px in LEGACY.items():
        fit(mask, px).save(os.path.join(res, f"mipmap-{d}", "ic_launcher.png"))
        # round launcher: the same square icon inside a circle
        r = fit(mask, px).convert("RGBA")
        m = Image.new("L", (px, px), 0)
        from PIL import ImageDraw
        ImageDraw.Draw(m).ellipse((0, 0, px - 1, px - 1), fill=255)
        r.putalpha(m)
        r.save(os.path.join(res, f"mipmap-{d}", "ic_launcher_round.png"))
    for d, px in ADAPTIVE.items():
        fit(mask, px).save(os.path.join(res, f"mipmap-{d}", "ic_launcher_foreground.png"))
    with open(os.path.join(res, "values", "ic_launcher_background.xml"), "w") as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0F766E</color>\n</resources>\n')
    for p in glob.glob(os.path.join(res, "drawable*", "splash.png")):
        w, h = Image.open(p).size
        splash(w, h).save(p)
    ios = os.path.join(ROOT, app, "ios", "App", "App", "Assets.xcassets")
    fit(mask, 1024).save(os.path.join(ios, "AppIcon.appiconset", "AppIcon-512@2x.png"))
    for p in glob.glob(os.path.join(ios, "Splash.imageset", "*.png")):
        splash(*Image.open(p).size).save(p)
    print(f"icons and splash written for {app}")
