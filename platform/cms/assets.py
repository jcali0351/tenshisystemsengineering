"""
assets.py: makes a published site light and cacheable. Runs once at the end of every hosted build (render.build_to).

    1. Smaller pictures. Every PNG/JPEG the build copied into media/ also gets WebP copies at 320, 800 and 1600 px wide
       (never wider than the original), named <name>-320.webp … . Pages and scripts can pick the small one: a 540 KB logo
       that shows 160 px wide needs the 320 px copy, not the original. (Pictures uploaded through the Media Center already
       have these copies; this covers originals that a page or a script refers to directly.)
    2. Sizes on <img>: a local picture without width/height gets both from the file, and one with only a height or only a
       width gets the other from the picture's shape, so the page doesn't jump while pictures load.
    3. Version stamps: local CSS, scripts, fonts and pictures in the pages and stylesheets become  file.css?v=<hash of the
       file>. The address changes when the file changes, so the server can say "keep this for a year" (app.py).

    4. Font preloads: the page's first two WOFF2 fonts are announced in <head> so they don't swap in late and shift the text.
    5. Pictures named in a page's HTML: a file of the site's Media Center written straight into rich text or Custom HTML
       (<img src="media/x-800.webp">, a <picture>'s srcset, a JSON file the site's scripts read) is copied into the build
       too, not only the pictures chosen in a block's picture field.
    6. AVIF, when the server's Pillow can write it (PIL.features.check("avif")): a <picture> whose WebP <source> lists
       local media/ copies gets an AVIF <source> in front, made once and kept in DATA_DIR/opt-cache/<site>/ so later
       builds copy instead of encoding again. Without AVIF support nothing changes.

Nothing here touches the editor's data: it only edits the finished build folder.
"""

import hashlib
import re
import shutil
from pathlib import Path
from urllib.parse import unquote

from . import config

RASTER = {".png", ".jpg", ".jpeg"}
VERSIONED = {".css", ".js", ".mjs", ".woff", ".woff2", ".ttf", ".otf", ".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif", ".svg", ".ico"}
SIZED = re.compile(r"-(?:320|800|1600)\.webp$")
MIN_BYTES_FOR_COPIES = 20_000              # tiny icons don't need smaller copies
MAX_BYTES_FOR_COPIES = 25_000_000          # a build never stalls on a huge original
MAX_FILES_PER_BUILD = 600

ATTR = re.compile(r"""(?P<pre>\b(?:src|href|poster|data-src)\s*=\s*)(?P<q>["'])(?P<url>[^"'#?]+?)(?P=q)""", re.I)
SRCSET = re.compile(r"""(?P<pre>\bsrcset\s*=\s*)(?P<q>["'])(?P<val>[^"']+)(?P=q)""", re.I)
CSS_URL = re.compile(r"""url\(\s*(?P<q>["']?)(?P<url>[^)"'#?]+?)(?P=q)\s*\)""", re.I)
# width/height attributes reserve room; this keeps a picture we sized in proportion when the page's CSS sets only its width.
# :where() has no weight, so any rule of the template's own still wins.
AUTO_HEIGHT = "<style id=\"tc-img-auto\">:where(.tc-sz){height:auto}</style>"
IMG = re.compile(r"<img\b[^>]*>", re.I)


def _local(url):
    return bool(url) and not re.match(r"^([a-z][a-z0-9+.-]*:|//|/|data:|#)", url, re.I)


def _resolve(base_dir, url, root):
    """The file a local URL points at inside the build, or None."""
    try:
        path = (base_dir / unquote(url)).resolve()
        path.relative_to(root)
    except (ValueError, OSError):
        return None
    return path if path.is_file() else None


def make_copies(out: Path):
    """Step 1. Returns how many WebP copies were written."""
    made = checked = 0
    media = out / "media"
    if not media.is_dir():
        return made
    try:
        from PIL import Image, ImageOps
    except Exception:                                                    # Pillow missing: skip, the site still works
        return made
    for file in sorted(media.iterdir()):
        if file.suffix.lower() not in RASTER or not file.is_file() or not MIN_BYTES_FOR_COPIES <= file.stat().st_size <= MAX_BYTES_FOR_COPIES:
            continue
        if checked >= MAX_FILES_PER_BUILD:
            break
        checked += 1
        base = file.with_suffix("")
        try:
            with Image.open(file) as img:
                img.load()
                img = ImageOps.exif_transpose(img)
                alpha = img.mode in ("RGBA", "LA", "PA") or (img.mode == "P" and "transparency" in img.info)
                img = img.convert("RGBA" if alpha else "RGB")
                for width in config.IMAGE_SIZES:
                    target = Path(f"{base}-{width}.webp")
                    if target.exists() or (img.width <= width and width != config.IMAGE_SIZES[0]):
                        continue
                    copy = img.copy()
                    copy.thumbnail((width, width * 4))
                    copy.save(target, "WEBP", quality=config.IMAGE_QUALITY, method=5)
                    made += 1
        except Exception:
            continue                                                     # an unreadable picture is left as it is
    return made


def _dimensions(path, cache):
    if path in cache:
        return cache[path]
    size = None
    if path.suffix.lower() in RASTER | {".webp", ".gif", ".avif"}:
        try:
            from PIL import Image
            with Image.open(path) as img:
                size = img.size
        except Exception:
            size = None
    cache[path] = size
    return size


def _attr(tag, name):
    m = re.search(rf"""\b{name}\s*=\s*(?:"([^"]*)"|'([^']*)')""", tag, re.I)
    return (m.group(1) if m.group(1) is not None else m.group(2)) if m else None


def _add_class(tag, name):
    m = re.search(r"""\bclass\s*=\s*(["'])(.*?)\1""", tag, re.I)
    if m:
        return tag[:m.start()] + f'class={m.group(1)}{m.group(2)} {name}{m.group(1)}' + tag[m.end():]
    return tag.replace("<img", f'<img class="{name}"', 1)


def add_image_sizes(html, page_dir, root, cache):
    """Step 2, for one page."""
    def fix(match):
        tag = match.group(0)
        src = _attr(tag, "src")
        if not src or not _local(src) or "style=" in tag.lower() and re.search(r"(?:width|height)\s*:", tag, re.I):
            return tag
        path = _resolve(page_dir, src.split("?")[0], root)
        size = _dimensions(path, cache) if path else None
        if not size or not size[0] or not size[1]:
            return tag
        w, h = _attr(tag, "width"), _attr(tag, "height")
        add = ""
        if not w and not h:
            add = f' width="{size[0]}" height="{size[1]}"'
            tag = _add_class(tag, "tc-sz")
        elif h and not w and h.isdigit():
            add = f' width="{max(1, round(int(h) * size[0] / size[1]))}"'
        elif w and not h and w.isdigit():
            add = f' height="{max(1, round(int(w) * size[1] / size[0]))}"'
        if _attr(tag, "decoding") is None:
            add += ' decoding="async"'
        return tag[:-2].rstrip() + add + " />" if tag.endswith("/>") else tag[:-1].rstrip() + add + ">"
    return IMG.sub(fix, html)


def _stamp(url, base_dir, root, hashes):
    if not _local(url) or "?" in url:
        return url
    path = _resolve(base_dir, url, root)
    if not path or path.suffix.lower() not in VERSIONED:
        return url
    if path not in hashes:
        hashes[path] = hashlib.sha1(path.read_bytes()).hexdigest()[:10]
    return f"{url}?v={hashes[path]}"


def stamp_versions(out: Path, page_dirs=None):
    """Step 3. CSS first (so a stylesheet's own hash is final before the pages mention it), then the pages."""
    root = out.resolve()
    hashes = {}
    changed = 0
    for css in sorted(out.rglob("*.css")):
        text = css.read_text(encoding="utf-8", errors="ignore")
        new = CSS_URL.sub(lambda m: f"url({m.group('q')}{_stamp(m.group('url'), css.parent, root, hashes)}{m.group('q')})", text)
        if new != text:
            css.write_text(new, encoding="utf-8")
            hashes.pop(css.resolve(), None)
            changed += 1
    for page in sorted(out.glob("*.html")):
        text = page.read_text(encoding="utf-8", errors="ignore")
        new = ATTR.sub(lambda m: f"{m.group('pre')}{m.group('q')}{_stamp(m.group('url'), out, root, hashes)}{m.group('q')}", text)
        new = SRCSET.sub(lambda m: m.group("pre") + m.group("q") + ", ".join(
            " ".join([_stamp(part.split()[0], out, root, hashes)] + part.split()[1:]) for part in m.group("val").split(",") if part.strip())
            + m.group("q"), new)
        new = CSS_URL.sub(lambda m: f"url({m.group('q')}{_stamp(m.group('url'), out, root, hashes)}{m.group('q')})", new)
        if new != text:
            page.write_text(new, encoding="utf-8")
            changed += 1
    return changed


FONT_URL = re.compile(r"""url\(\s*["']?(?P<u>[^)"']+?\.woff2(?:\?v=[0-9a-f]+)?)["']?\s*\)""", re.I)
STYLE = re.compile(r"<style\b[^>]*>(.*?)</style>", re.I | re.S)
SHEET = re.compile(r"""<link\b[^>]*\brel\s*=\s*["']stylesheet["'][^>]*\bhref\s*=\s*["']([^"'?#]+)""", re.I)


def preload_fonts(out: Path, limit=2):
    """Step 4. The first fonts a page's own stylesheet asks for are announced in <head>, so they arrive with the first
    paint and the text doesn't change size when they swap in (the layout shift this removes is the page's biggest)."""
    done = 0
    for page in sorted(out.glob("*.html")):
        text = page.read_text(encoding="utf-8", errors="ignore")
        if 'rel="preload" as="font"' in text:
            continue
        css = "\n".join(STYLE.findall(text))
        for href in SHEET.findall(text):
            sheet = out / href
            if _local(href) and sheet.is_file() and sheet.parent == out and sheet.suffix == ".css":
                css += "\n" + sheet.read_text(encoding="utf-8", errors="ignore")
        urls = []
        for m in FONT_URL.finditer(css):
            u = m.group("u")
            if _local(u) and u not in urls:
                urls.append(u)
        tags = "".join(f'<link rel="preload" as="font" type="font/woff2" href="{u}" crossorigin>' for u in urls[:limit])
        if tags:
            new = re.sub(r"(<head\b[^>]*>)", lambda m: m.group(1) + tags, text, count=1, flags=re.I)
            if new != text:
                page.write_text(new, encoding="utf-8")
                done += 1
    return done


MEDIA_REF = re.compile(r"""(?<![\w/.-])media/([A-Za-z0-9][A-Za-z0-9._-]{0,200}\.(?:png|jpe?g|webp|gif|svg|avif|mp4|webm|pdf))(?![\w.-])""", re.I)


def copy_referenced_media(out: Path, media_src) -> int:
    """Step 5. Returns how many files were copied in."""
    if not media_src:
        return 0
    src = Path(media_src)
    if not src.is_dir():
        return 0
    names = set()
    files = list(out.glob("*.html")) + [f for f in out.rglob("*.json") if not f.name.startswith(".")] + list(out.glob("*.js"))
    for f in files:
        try:
            names.update(MEDIA_REF.findall(f.read_text(encoding="utf-8", errors="ignore")))
        except OSError:
            continue
    copied = 0
    for name in sorted(names):
        target, source = out / "media" / name, src / name
        if not target.exists() and source.is_file():
            target.parent.mkdir(exist_ok=True)
            shutil.copy2(source, target)
            copied += 1
    return copied


def avif_supported() -> bool:
    try:
        from PIL import features
        return bool(features.check("avif"))
    except Exception:
        return False


PICTURE = re.compile(r"<picture\b[^>]*>.*?</picture>", re.I | re.S)
WEBP_SOURCE = re.compile(r"""<source\b[^>]*\btype\s*=\s*["']image/webp["'][^>]*>""", re.I)
MAX_AVIF_PER_BUILD = 400


def add_avif_sources(out: Path, cache_dir=None) -> int:
    """Step 6. Returns how many <picture>s got an AVIF source."""
    if not avif_supported():
        return 0
    from PIL import Image
    cache = Path(cache_dir) if cache_dir else None
    if cache:
        cache.mkdir(parents=True, exist_ok=True)
    budget = [MAX_AVIF_PER_BUILD]

    def avif_for(webp: Path):
        target = webp.with_suffix(".avif")
        if target.exists():
            return target
        cached = cache / target.name if cache else None
        if cached and cached.is_file() and cached.stat().st_mtime >= webp.stat().st_mtime:
            shutil.copy2(cached, target)
            return target
        if budget[0] <= 0:
            return None
        budget[0] -= 1
        try:
            with Image.open(webp) as img:
                img.load()
                img.save(target, "AVIF", quality=55, speed=6)
        except Exception:
            target.unlink(missing_ok=True)
            return None
        if cached:
            shutil.copy2(target, cached)
        return target

    done = 0
    for page in sorted(out.glob("*.html")):
        text = page.read_text(encoding="utf-8", errors="ignore")
        if "<picture" not in text.lower():
            continue

        def fix(m):
            nonlocal done
            pic = m.group(0)
            if re.search(r"""type\s*=\s*["']image/avif["']""", pic, re.I):
                return pic
            src = WEBP_SOURCE.search(pic)
            if not src:
                return pic
            tag = src.group(0)
            srcset = _attr(tag, "srcset") or ""
            parts = [x.strip() for x in srcset.split(",") if x.strip()]
            new_parts = []
            for part in parts:
                url, *rest = part.split()
                bare = url.split("?")[0]
                if not _local(bare) or not bare.lower().endswith(".webp"):
                    return pic
                path = _resolve(out, bare, out.resolve())
                made = avif_for(path) if path else None
                if not made:
                    return pic
                new_parts.append(" ".join([bare[:-5] + ".avif"] + rest))
            if not new_parts:
                return pic
            avif = re.sub(r"""\bsrcset\s*=\s*(["']).*?\1""", lambda _: f'srcset="{", ".join(new_parts)}"', tag, count=1, flags=re.I | re.S)
            avif = re.sub(r"""\btype\s*=\s*["']image/webp["']""", 'type="image/avif"', avif, count=1, flags=re.I)
            done += 1
            return pic.replace(tag, avif + tag, 1)

        new = PICTURE.sub(fix, text)
        if new != text:
            page.write_text(new, encoding="utf-8")
    return done


def optimize_build(out, media_src=None, cache_dir=None):
    """Run every step on a finished build folder. Returns a short report (for the build log)."""
    out = Path(out)
    root = out.resolve()
    report = {"media_copied": copy_referenced_media(out, media_src)}
    report["copies"] = make_copies(out)
    report["avif"] = add_avif_sources(out, cache_dir)
    cache = {}
    sized = 0
    for page in sorted(out.glob("*.html")):
        text = page.read_text(encoding="utf-8", errors="ignore")
        new = add_image_sizes(text, out, root, cache)
        if new != text:
            page.write_text(new, encoding="utf-8")
            sized += 1
    report["pages_sized"] = sized
    for page in sorted(out.glob("*.html")):                  # a stylesheet-proof way to keep sized pictures in proportion
        text = page.read_text(encoding="utf-8", errors="ignore")
        if "tc-img-auto" not in text:
            new = re.sub(r"(<head\b[^>]*>)", lambda m: m.group(1) + AUTO_HEIGHT, text, count=1, flags=re.I)
            if new != text:
                page.write_text(new, encoding="utf-8")
    report["files_stamped"] = stamp_versions(out)
    report["font_preloads"] = preload_fonts(out)
    return report
