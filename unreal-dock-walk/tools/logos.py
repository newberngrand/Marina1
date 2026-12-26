"""Turns the boat owner's logo into two clean pictures (black on white) for the boat in slip A19: the whole logo for the sides,
and just the name for the stern. The logo itself is kept out of the website's files, in <Unreal project>\\Logos."""
import os
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps


def make(project, out):
    src = os.path.join(project, 'Logos', 'moonlight-lady.png')
    if not os.path.exists(src): print('No logo at %s, so the boat in A19 gets no name.' % src); whole = name = Image.new('L', (64, 64), 255)
    else:
        im = ImageOps.autocontrast(Image.open(src).convert('RGB').getchannel('R'), cutoff=1)
        im = im.resize((im.width * 5, im.height * 5), Image.LANCZOS).filter(ImageFilter.GaussianBlur(2.2)).point(lambda v: max(0, min(255, int((v - 176) * 3.2 + 128))))   # smooth the small picture's jagged edges
        text = im.copy(); solid = text.point(lambda v: 255 if v > 150 else 0)
        for x, y in SAILBOAT:   # take the sailboat away, leaving the lettering
            for q in range(x * 5 - 25, x * 5 + 25):
                if solid.getpixel((q, y * 5)) == 0: ImageDraw.floodfill(solid, (q, y * 5), 128); break
        text = ImageChops.lighter(text, solid.point(lambda v: 255 if v == 128 else 0).filter(ImageFilter.MaxFilter(9)))
        whole, name = (fit(p) for p in (im, text.crop((0, 0, 400 * 5, 252 * 5))))
    for k, p in (('logo_a19', whole), ('name_a19', name)):
        f = os.path.join(out, k + '.png')
        same = False
        if os.path.exists(f):
            with Image.open(f) as was: same = was.size == p.size and not ImageChops.difference(was.convert('L'), p).getbbox()
        if not same: p.convert('RGB').save(f)   # an unchanged picture keeps its date, so Unreal does not import it again
    return whole, name


SAILBOAT = [(420, 200), (440, 282)]   # points on the sail's edge and the hull in the 624 x 364 logo


def fit(p):  # trim, then stretch to 2048 x 1024 with a small margin; the boat's material puts the proportions back
    b = ImageOps.invert(p).point(lambda v: 255 if v > 60 else 0).getbbox(); p = p.crop(b); print('logo proportions %.3f' % (p.width / p.height))
    c = Image.new('L', (2048, 1024), 255); c.paste(p.resize((2008, 984), Image.LANCZOS), (20, 20)); return c
