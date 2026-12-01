"""Generate PS4Search's own package artwork (icon0 source and splash/background).

Writes engine/assets/icon.jpg (512x512) and engine/assets/splash.jpg (1920x1080);
OrbisFox's scripts/package.py converts them to sce_sys/icon0.png, pic0/pic1.png
and the native splash surface.
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'engine' / 'assets'


def font(size, bold=True):
    for name in (('segoeuib.ttf', 'arialbd.ttf', 'DejaVuSans-Bold.ttf') if bold else ('segoeui.ttf', 'arial.ttf', 'DejaVuSans.ttf')):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size)


def gradient(w, h, top=(10, 22, 52), bottom=(4, 96, 190)):
    img = Image.new('RGB', (w, h))
    px = img.load()
    for y in range(h):
        t = y / max(1, h - 1)
        row = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
        for x in range(w):
            px[x, y] = row
    return img


def magnifier(draw, cx, cy, r, width, color=(255, 255, 255)):
    draw.ellipse((cx - r, cy - r, cx + r, cy + r), outline=color, width=width)
    # Handle at 45 degrees, rounded.
    hx0, hy0 = cx + r * 0.68, cy + r * 0.68
    hx1, hy1 = cx + r * 1.55, cy + r * 1.55
    draw.line((hx0, hy0, hx1, hy1), fill=color, width=int(width * 1.5))
    draw.ellipse((hx1 - width * .75, hy1 - width * .75, hx1 + width * .75, hy1 + width * .75), fill=color)


def icon():
    size = 512
    img = gradient(size, size)
    glow = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse((60, 40, 420, 400), fill=(80, 170, 255, 90))
    img = Image.alpha_composite(img.convert('RGBA'), glow.filter(ImageFilter.GaussianBlur(40)))
    d = ImageDraw.Draw(img)
    magnifier(d, 220, 200, 105, 26)
    d.text((220, 200), '4', font=font(120), fill=(255, 255, 255), anchor='mm')
    d.text((size // 2, 448), 'PS4Search', font=font(64), fill=(255, 255, 255), anchor='mm')
    return img.convert('RGB')


def splash():
    w, h = 1920, 1080
    img = gradient(w, h).convert('RGBA')
    glow = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse((560, 120, 1360, 900), fill=(80, 170, 255, 70))
    img = Image.alpha_composite(img, glow.filter(ImageFilter.GaussianBlur(120)))
    d = ImageDraw.Draw(img)
    magnifier(d, 960, 400, 150, 34)
    d.text((960, 400), '4', font=font(170), fill=(255, 255, 255), anchor='mm')
    d.text((960, 760), 'PS4Search', font=font(140), fill=(255, 255, 255), anchor='mm')
    d.text((960, 860), 'Modern web browser for PS4 homebrew', font=font(46, bold=False), fill=(200, 222, 255), anchor='mm')
    return img.convert('RGB')


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    icon().save(OUT / 'icon.jpg', quality=92)
    splash().save(OUT / 'splash.jpg', quality=90)
    print('wrote', OUT / 'icon.jpg', 'and', OUT / 'splash.jpg')


if __name__ == '__main__':
    sys.exit(main())
