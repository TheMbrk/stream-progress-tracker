import os
from PIL import Image, ImageDraw

base = os.path.dirname(os.path.abspath(__file__))
icons_dir = os.path.join(base, "icons")
os.makedirs(icons_dir, exist_ok=True)
print("Target:", icons_dir)

for size in [16, 48, 128]:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    bg_color = (30, 27, 75, 255)
    accent_color = (99, 102, 241, 255)
    play_color = (255, 255, 255, 255)
    margin = max(1, size // 16)
    draw.rounded_rectangle([margin, margin, size - margin, size - margin], radius=size // 4, fill=bg_color, outline=accent_color, width=max(1, size // 24))
    cx, cy = size / 2, size / 2
    r = size * 0.28
    p1 = (cx - r * 0.6 + size * 0.05, cy - r)
    p2 = (cx - r * 0.6 + size * 0.05, cy + r)
    p3 = (cx + r * 0.9 + size * 0.05, cy)
    draw.polygon([p1, p2, p3], fill=play_color)
    path = os.path.join(icons_dir, f"icon-{size}.png")
    img.save(path, "PNG")
    print(f"Saved {path}")

