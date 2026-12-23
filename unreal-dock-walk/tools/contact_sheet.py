"""Put a folder of pictures on one sheet, for a quick look:  python contact_sheet.py <folder> <output.jpg>  (needs Pillow)"""
import glob, os, sys
from PIL import Image
fs = sorted(glob.glob(os.path.join(sys.argv[1], '*.png'))); n = 3; w, h = 640, 360
s = Image.new('RGB', (n * w, -(-len(fs) // n) * h))
for i, f in enumerate(fs): s.paste(Image.open(f).convert('RGB').resize((w, h), Image.LANCZOS), (i % n * w, i // n * h))
s.save(sys.argv[2], quality=88); print(len(fs), 'pictures')
