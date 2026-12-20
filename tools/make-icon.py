# 앱 아이콘 build/icon.png 를 그린다: 어두운 바탕에 페이더 세 개.
# 실행: python tools/make-icon.py  (Pillow 필요)
from pathlib import Path
from PIL import Image, ImageDraw

S = 1024  # 크게 그리고 줄여서 가장자리를 부드럽게
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([24, 24, S - 24, S - 24], radius=200, fill=(29, 33, 39, 255))
for x, y in ((280, 620), (512, 380), (744, 520)):
    d.rounded_rectangle([x - 22, 190, x + 22, 834], radius=22, fill=(70, 78, 92, 255))
    d.rounded_rectangle([x - 22, y, x + 22, 834], radius=22, fill=(86, 196, 130, 255))
    d.rounded_rectangle([x - 88, y - 52, x + 88, y + 52], radius=30, fill=(240, 243, 248, 255))
    d.rounded_rectangle([x - 60, y - 8, x + 60, y + 8], radius=8, fill=(107, 143, 199, 255))

out = Path(__file__).resolve().parent.parent / 'build' / 'icon.png'
out.parent.mkdir(exist_ok=True)
img.resize((512, 512), Image.LANCZOS).save(out)
