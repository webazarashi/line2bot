# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow>=11", "resvg-py>=0.2"]
# ///
"""The avatar a reply speaks with, one per AI: the AI's own icon as the LP shows it
(public/brand/), its colored part repainted in LINE's green and its see-through part white.

LINE crops a sender icon to a circle. Muse's mark is scaled until its farthest pixel sits
inside that circle with a margin, on white. Grok Bot's mark is itself a ball, so it fills
the circle and the corners outside it take the same green. Run from the repository root:

    uv run scripts/agent-icons.py
"""

import io
import math
from pathlib import Path

import resvg_py
from PIL import Image, ImageChops, ImageDraw, ImageFilter

SIZE = 480  # the size of public/icons/bot.png
WORK = 2048  # drawn this large, then scaled down once, so the edges stay smooth
LINE_GREEN = (0x06, 0xC7, 0x55)
WHITE = (255, 255, 255)


def muse_mask() -> Image.Image:
    png = resvg_py.svg_to_bytes(svg_path="public/brand/muse.svg", width=WORK, height=WORK)
    return Image.open(io.BytesIO(bytes(png))).convert("RGBA").getchannel("A")


def grok_mask() -> Image.Image:
    # Black on transparent at 256 px. The alpha is scaled up and its soft edge pulled tight,
    # which redraws the outline at the working size instead of blurring it.
    alpha = Image.open("public/brand/grokbot.webp").convert("RGBA").getchannel("A")
    big = alpha.resize((WORK, WORK), Image.Resampling.LANCZOS)
    return big.point(lambda a: max(0, min(255, (a - 128) * 6 + 128)))


def centered(mask: Image.Image, reach: float) -> Image.Image:
    """The mark moved to the middle, scaled so no pixel lies beyond `reach` of the circle's radius."""
    box = mask.getbbox()
    if box is None:
        raise SystemExit("empty icon")
    mark = mask.crop(box)
    cx, cy = mark.width / 2, mark.height / 2
    px = mark.load()
    far = max(
        math.hypot(x + 0.5 - cx, y + 0.5 - cy)
        for y in range(0, mark.height, 2)
        for x in range(0, mark.width, 2)
        if px[x, y] > 8
    )
    scale = reach * (WORK / 2) / far
    mark = mark.resize((round(mark.width * scale), round(mark.height * scale)), Image.Resampling.LANCZOS)
    out = Image.new("L", (WORK, WORK), 0)
    out.paste(mark, ((WORK - mark.width) // 2, (WORK - mark.height) // 2))
    return out


def holes(mark: Image.Image) -> Image.Image:
    """The see-through parts inside the mark: whatever the outside cannot reach. The inside is
    pulled in a few pixels so the mark's soft outer edge does not count as a hole."""
    solid = mark.point(lambda a: 255 if a > 127 else 0)
    ImageDraw.floodfill(solid, (0, 0), 128)
    inside = solid.point(lambda a: 0 if a == 128 else 255).filter(ImageFilter.MinFilter(9))
    return ImageChops.subtract(inside, mark)


def on_white(mask: Image.Image) -> Image.Image:
    canvas = Image.new("RGB", (WORK, WORK), WHITE)
    canvas.paste(LINE_GREEN, (0, 0, WORK, WORK), centered(mask, 0.86))
    return canvas


def filling(mask: Image.Image) -> Image.Image:
    canvas = Image.new("RGB", (WORK, WORK), LINE_GREEN)
    canvas.paste(WHITE, (0, 0, WORK, WORK), holes(centered(mask, 1.0)))
    return canvas


def main() -> None:
    for kind, drawn in (("muse", on_white(muse_mask())), ("grok", filling(grok_mask()))):
        path = Path(f"public/icons/bot-{kind}.png")
        drawn.resize((SIZE, SIZE), Image.Resampling.LANCZOS).save(path, optimize=True)
        print(path, path.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
