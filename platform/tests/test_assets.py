"""assets.py (version stamps, picture sizes, smaller copies) and the cache rules in app.py."""
from pathlib import Path

from PIL import Image

from cms import app as cms_app, assets


def _site(tmp_path: Path):
    (tmp_path / "media").mkdir()
    (tmp_path / "fonts").mkdir()
    big = Image.effect_noise((1200, 600), 80).convert("RGBA")             # noisy, so the PNG is big
    big.save(tmp_path / "media" / "logo-abc123.png")
    Image.new("RGB", (100, 50), "red").save(tmp_path / "media" / "tiny.png")
    (tmp_path / "fonts" / "f.woff2").write_bytes(b"font")
    (tmp_path / "style.css").write_text('@font-face{src:url("fonts/f.woff2") format("woff2")}\nbody{background:url(media/tiny.png)}\n.x{background:url(https://e.com/a.png)}')
    (tmp_path / "site.js").write_text("console.log(1)")
    (tmp_path / "index.html").write_text(
        '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body>'
        '<img src="media/logo-abc123.png" alt="a"><img src="media/tiny.png" height="25" alt="b"><img src="https://x.org/a.png">'
        '<img src="media/tiny.png" width="50" height="10" style="height:10px"><a href="about.html">x</a><script src="site.js" defer></script>'
        '<img srcset="media/tiny.png 1x, media/logo-abc123.png 2x" src="media/tiny.png"></body></html>')
    return tmp_path


def test_copies_sizes_and_stamps(tmp_path):
    out = _site(tmp_path)
    report = assets.optimize_build(out)
    assert (out / "media" / "logo-abc123-320.webp").exists() and (out / "media" / "logo-abc123-800.webp").exists()
    assert not (out / "media" / "logo-abc123-1600.webp").exists()          # never wider than the original
    assert not (out / "media" / "tiny-320.webp").exists()                  # tiny pictures need no copies
    assert (out / "media" / "logo-abc123-320.webp").stat().st_size < (out / "media" / "logo-abc123.png").stat().st_size / 3
    html = (out / "index.html").read_text()
    assert 'width="1200" height="600"' in html and 'class="tc-sz"' in html
    assert 'height="25" alt="b" width="50"' in html                      # width from the height and the shape
    assert 'width="50" height="10" style="height:10px"' in html              # own sizes left alone
    assert 'src="https://x.org/a.png"' in html and "?v=" not in "https://x.org/a.png"
    assert 'href="style.css?v=' in html and 'src="site.js?v=' in html and 'href="about.html"' in html
    assert "tc-img-auto" in html and html.index("tc-img-auto") < html.index("style.css")
    css = (out / "style.css").read_text()
    assert "fonts/f.woff2?v=" in css and "media/tiny.png?v=" in css and "https://e.com/a.png)" in css
    assert report["copies"] >= 2 and report["files_stamped"] >= 2


def test_stamp_follows_file_content(tmp_path):
    out = _site(tmp_path)
    assets.optimize_build(out)
    first = (out / "index.html").read_text()
    # a second run on the same folder changes nothing (no double stamps)
    assets.optimize_build(out)
    assert (out / "index.html").read_text() == first
    assert "?v=" in first and "?v=" not in first.split("?v=", 1)[1].split('"')[0]


def test_cache_control_rules():
    f = cms_app.static_cache_control
    assert f(Path("style.css"), "style.css", "0123456789") == "public, max-age=31536000, immutable"
    assert f(Path("style.css"), "style.css", None) == "public, max-age=60"
    assert f(Path("index.html"), "index.html", "0123456789") == "public, max-age=60"
    assert f(Path("a.json"), "logos.json", "0123456789") == "public, max-age=60"
    assert f(Path("a.png"), "media/a.png", None).startswith("public, max-age=86400")
    assert f(Path("a.js"), "widgets/x/a.js", "not hex!") == "public, max-age=60"


def test_font_preload_matches_stamped_url(tmp_path):
    out = _site(tmp_path)
    page = (out / "index.html").read_text().replace("<head>", '<head><style>@font-face{font-family:F;src:url("fonts/f.woff2") format("woff2")}</style>')
    (out / "index.html").write_text(page)
    assets.optimize_build(out)
    html = (out / "index.html").read_text()
    import re
    pre = re.search(r'<link rel="preload" as="font" type="font/woff2" href="(fonts/f\.woff2\?v=[0-9a-f]+)" crossorigin>', html)
    assert pre and f'url("{pre.group(1)}")' in html                      # the very same address, or the font would load twice
