# squeeze

Shrink images to a size you actually need.

A form that refuses anything over 200 KB, an email with a 5 MB limit, a site that should not ship 4 MB photographs: you know the size you need, and the encoder does not. squeeze drops a batch of images on the page, searches the quality that fits your budget, resizes to the frame you set, and gives you the files back, or one zip. Nothing is uploaded.

**Open it: [darkdevill1.github.io/squeeze](https://darkdevill1.github.io/squeeze/)**

![squeeze shrinking two images in the browser: 3.4 MB to 389 KB, 89 percent smaller](screenshot.png)

*The screenshot is the sample batch: a 1.3 MB photograph to 194 KB at quality 80, and a 2.0 MB 2600x1700 image resized to 1920x1255 at 194 KB.*

## Why it searches instead of guessing

Quality and file size do not follow a formula. The same JPEG quality that gives 180 KB on a plain sky gives 900 KB on a field of grass, because size follows detail, not pixels. Any tool that offers "compress to 200 KB" and produces 480 KB is guessing.

squeeze encodes, reads the size, and tries again: it starts at the top quality, and if that is already under the budget it stops there; otherwise it bisects between the top and your floor, keeping the highest quality that fits. Seven steps is enough to land within a couple of percent of the budget, which is why it takes a fraction of a second per image.

If the picture cannot fit even at your floor, it says **could not reach the budget** and gives you the smallest it would go. It does not quietly destroy the picture to hit a number.

## What it does

- **A size budget per image**, typed the way you think about it: `200 KB`, `1.5mb`, `900000`. Leave it empty to keep the top quality and only resize.
- **A frame**: longest width and longest height, aspect ratio kept, never enlarged.
- **A format**: JPEG, WebP, or PNG. A browser that cannot write WebP falls back to JPEG rather than failing.
- **A floor**: the lowest quality it may use, 40% by default. Below that it stops and tells you.
- **A batch**: as many images as you drop. Each row shows what it was, what it is, the quality it settled on and how much smaller it got.
- **One zip**: the whole batch downloads as a single archive, with names kept distinct.
- **Metadata stripped**: the output is a fresh encode of the pixels, so EXIF, GPS, camera serials and editing history do not travel with it. That is a privacy feature and a size feature at once.

## On the command line

There is no CLI, and that is deliberate: the encoder is the browser's, and a Node build would either pull in a native image library or produce different results from the page. The page is the tool. Everything it does runs offline once it is open.

## Tests

```bash
npm test                      # 12 checks on the engine, node:test, no dependencies
node scripts/verify-ui.mjs    # 15 checks driving the real page in headless Chrome
```

The engine tests cover the parts that are not the browser's: size parsing, the aspect-ratio maths, the quality search (including the case where the top quality already fits and the case where the floor cannot reach the budget), the CRC32 against its known check value, and the ZIP writer, which is verified by writing an archive and having Python's `zipfile` open it, list it and read the entries back byte for byte.

The browser check does the real work: it squeezes the sample photo to 200 KB and checks the result is under it, tightens the budget and checks the quality came down, sets a floor that cannot fit and checks the page says so, resizes to 800 px and checks the aspect ratio, switches to WebP, adds a second image, builds the zip, and fails on any console error.

## How it is put together

```
assets/engine.js       sizes, the quality search, the zip writer
assets/app.js          the page: reading files, drawing, encoding, the list
index.html             the page itself
assets/styles.css      the styles
scripts/verify-ui.mjs  the headless browser check
test/                  the engine tests
samples/photo.jpg      the sample photograph
```

No dependencies, no build step, no fonts, no analytics.

## Limits, plainly

- Re-encoding is lossy. Shrinking a photo that is already a compressed JPEG loses a little more each time; work from the original when you can.
- PNG has no quality dial, so for PNG the only lever is the frame. The page still reports the budget and whether it was met.
- The floor is a promise: under it, squeeze stops rather than destroying the picture. If the budget is very small, resize as well as compress, or accept a lower floor knowingly.
- Phone photos carry their rotation in EXIF. The browser applies it when it decodes, so the picture comes out upright, but the tag itself is gone with the rest of the metadata.
- No AVIF, no HEIC input beyond what the browser decodes natively, and no animated images: an animated GIF or WebP becomes a single frame.
- Everything happens in the tab, so a batch of fifty 20 MP photos will be slow on a phone. Ten at a time is comfortable.

## The sample photo

`samples/photo.jpg` is "Calvados Apfel 0596" by Harald Bischoff, from Wikimedia Commons, licensed CC BY-SA 3.0. It is here to give the page a real photograph to shrink; the tool itself does not need it.
