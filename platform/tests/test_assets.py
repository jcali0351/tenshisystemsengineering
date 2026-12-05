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


def test_media_named_in_html_is_copied_and_gets_avif(tmp_path):
    src = tmp_path / "library"
    src.mkdir()
    photo = Image.effect_noise((900, 600), 60).convert("RGB")
    photo.save(src / "train-abc.jpg", quality=90)
    for w in (320, 800):
        p = photo.copy()
        p.thumbnail((w, w))
        p.save(src / f"train-abc-{w}.webp", "WEBP")
    (src / "secret.txt").write_text("not a picture")
    out = tmp_path / "build"
    out.mkdir()
    (out / "post-x.html").write_text(
        '<html><head></head><body><main><figure class="ot-fig r"><picture><source type="image/webp" '
        'srcset="media/train-abc-320.webp 320w, media/train-abc-800.webp 800w" sizes="400px">'
        '<img src="media/train-abc.jpg" width="900" height="600" alt="a" loading="lazy"></picture></figure>'
        '<a href="media/secret.txt">x</a><img src="media/../tenshi.db"></main></body></html>')
    (out / "list.json").write_text('[{"src": "media/train-abc-320.webp"}]')
    report = assets.optimize_build(out, src, tmp_path / "cache")
    assert report["media_copied"] == 3
    assert (out / "media" / "train-abc.jpg").exists() and (out / "media" / "train-abc-800.webp").exists()
    assert not (out / "media" / "secret.txt").exists()
    html = (out / "post-x.html").read_text()
    if assets.avif_supported():
        assert report["avif"] == 1 and (out / "media" / "train-abc-800.avif").exists()
        assert html.index('type="image/avif"') < html.index('type="image/webp"')
        assert "media/train-abc-320.avif?v=" in html and (tmp_path / "cache" / "train-abc-800.avif").exists()
        again = tmp_path / "build2"
        again.mkdir()
        (again / "p.html").write_text('<html><head></head><body><picture><source type="image/webp" srcset="media/train-abc-800.webp 800w"><img src="media/train-abc.jpg"></picture></body></html>')
        assets.optimize_build(again, src, tmp_path / "cache")                  # from the cache: no new encode needed
        assert (again / "media" / "train-abc-800.avif").exists()
        assets.optimize_build(out, src, tmp_path / "cache")
        assert (out / "post-x.html").read_text().count('type="image/avif"') == 1   # never twice
    else:
        assert report["avif"] == 0 and 'type="image/avif"' not in html


def test_seo_head_tags_and_h1():
    from cms import seo_head
    page = ('<!doctype html><html lang="de"><head><title>T</title><meta property="og:title" content="Only Trains — Welt | Only Trains">'
            '<link rel="alternate" hreflang="en" href="https://ot.example/"><link rel="alternate" hreflang="de" href="https://ot.example/de.html">'
            '</head><body><header><h2>menu</h2></header><main><section class="band"><div class="wrap"><h2 data-edit="heading">Locomotives</h2>'
            '<img src="__visit?p=x" width="1" height="1"><img src="media/loco-800.webp" alt="A loco" width="800" height="500"></div></section></main></body></html>')
    assert "<h1" not in seo_head.apply(page, base_url="https://ot.example/", file="de-locomotives.html", site_name="Only Trains")
    out = seo_head.apply(page, base_url="https://ot.example/", file="de-locomotives.html", site_name="Only Trains", h1=True)
    head = out[:out.index("</head>")]
    assert '<link rel="canonical" href="https://ot.example/de-locomotives.html">' in head
    assert 'og:url" content="https://ot.example/de-locomotives.html"' in head and 'og:locale" content="de_DE"' in head
    assert 'og:image" content="https://ot.example/media/loco-800.webp"' in head and 'og:image:alt" content="A loco"' in head
    assert 'twitter:card" content="summary_large_image"' in head and 'og:site_name" content="Only Trains"' in head
    assert 'content="Only Trains — Welt"' in head
    assert 'hreflang="x-default" href="https://ot.example/"' in head
    assert '<h1 class="tc-h1" data-edit="heading">Locomotives</h1>' in out and "<h2>menu</h2>" in out
    assert seo_head.apply(out, base_url="https://ot.example/", file="de-locomotives.html", site_name="Only Trains", h1=True).count('rel="canonical"') == 1
    home = seo_head.apply('<html lang="en"><head></head><body><main><section class="hero" style="background-image:url(media/h.webp)"><h1>Hi</h1></section></main></body></html>',
                          base_url="https://ot.example/", file="index.html", site_name="Only Trains", is_home=True, h1=True)
    assert 'href="https://ot.example/"' in home and '"@type": "WebSite"' in home and 'og:image" content="https://ot.example/media/h.webp"' in home
    assert 'class="tc-h1"' not in home


def test_seo_head_structured_data_logo_and_alts():
    from cms import seo_head
    page = ('<html lang="en"><head><title>Farmall H | Only Farms</title><meta name="description" content="A row-crop tractor."></head><body>'
            '<header class="top"><a class="brand" href="index.html"><img src="media/logo.png" alt="Only Farms"></a></header>'
            '<main><h1>Farmall H</h1><figure><img src="media/h.webp" width="800"><figcaption>A <b>Farmall H</b> at a show</figcaption></figure>'
            '<img src="media/b.webp" alt=""><img src="__visit?p=x" width="1"></main></body></html>')
    out = seo_head.apply(page, base_url="https://of.example/", file="machines-farmall-h.html", site_name="Only Farms")
    head = out[:out.index("</head>")]
    assert '"@type": "WebPage"' in head and '"BreadcrumbList"' in head and '"name": "Farmall H"' in head
    assert '"description": "A row-crop tractor."' in head and '"image": "https://of.example/media/h.webp"' in head
    assert '<img src="media/h.webp" width="800" alt="A Farmall H at a show">' in out
    assert '<img src="media/b.webp" alt="Farmall H">' in out and '<img src="__visit?p=x" width="1">' in out
    bare = seo_head.apply('<html><head><title>About | Only Farms</title></head><body><header><a class="brand"><img src="media/logo.png"></a></header><main><h1>About</h1></main></body></html>',
                          base_url="https://of.example/", file="about.html", site_name="Only Farms")
    assert 'og:image" content="https://of.example/media/logo.png"' in bare
    card = seo_head.apply('<html><head><title>T</title><meta name="tc-default-image" content="media/card.webp"></head><body><header><a class="brand"><span>Site</span></a></header><main><h1>T</h1></main></body></html>',
                          base_url="https://of.example/", file="t.html", site_name="Site")
    assert 'og:image" content="https://of.example/media/card.webp"' in card
    post = seo_head.apply('<html><head><title>News</title></head><body><main><h1>News</h1></main></body></html>', base_url="https://of.example/", file="journal-news.html", site_name="Only Farms", is_post=True)
    assert '"@type": "Article"' in post and '"headline": "News"' in post
