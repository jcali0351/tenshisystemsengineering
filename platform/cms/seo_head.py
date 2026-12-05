"""
seo_head.py: the tags search engines and link previews read, added to every page of a published (hosted) site when
the template didn't write them itself:

    <link rel="canonical">            the page's own address on the live site
    og:url, og:type, og:site_name, og:locale, og:image (+ og:image:alt), twitter:card
                                      og:image is the page's first picture: the hero's background, else the first <img>
                                      in <main>, as a full address
    og:title                          "Title | Site" loses the " | Site" when the title already names the site
    hreflang="x-default"              on translated pages, pointing at the main-language version
    one <h1>                          for templates that ask for it (their style.css styles .tc-h1): a page with no <h1>
                                      gets its first <h2> in <main> as the <h1>, with class tc-h1 so the template can
                                      keep it looking like the section heading it was
    JSON-LD                           the home page says it is a WebSite (name, address, language); every other page is a
                                      WebPage (an Article for blog posts) with its name, description, picture and address,
                                      part of the WebSite, with a BreadcrumbList (Home > the page)
    og:image fallback                 a page with no picture of its own shows the template's default picture (a
                                      <meta name="tc-default-image" content="…"> in its layout), else the site's logo
    alt text                          a content picture in <main> with no alt text gets its figure caption, else the page's
                                      name (tracking pixels and icons are left alone)

Templates that already write a tag keep theirs. Only the published copy changes; the CMS preview is left alone.
"""

from __future__ import annotations

import json
import re

from markupsafe import escape

LOCALES = {"en": "en_US", "de": "de_DE", "ja": "ja_JP", "es": "es_ES", "fr": "fr_FR", "it": "it_IT", "pt": "pt_PT", "nl": "nl_NL",
           "pl": "pl_PL", "sv": "sv_SE", "no": "nb_NO", "da": "da_DK", "fi": "fi_FI", "zh": "zh_CN", "ko": "ko_KR"}


def _has(head, pattern):
    return re.search(pattern, head, re.I) is not None


def _abs(url, base):
    url = (url or "").strip()
    if not url or url.startswith("data:"):
        return ""
    if re.match(r"^https?://", url, re.I):
        return url
    if url.startswith("//"):
        return "https:" + url
    return base + url.lstrip("./")


def first_image(html):
    """(src, alt) of the page's first picture: the hero's background, else the first <img> in <main>."""
    main_at = html.find("<main")
    body = html[main_at:] if main_at >= 0 else html
    m = re.search(r"""<section\b[^>]*class=["'][^"']*\bhero\b[^>]*style=["'][^"']*url\(\s*["']?([^)"']+)""", body, re.I)
    if m:
        return m.group(1), ""
    for img in re.finditer(r"<img\b[^>]*>", body, re.I):
        tag = img.group(0)
        src = re.search(r"""\bsrc\s*=\s*["']([^"']+)""", tag, re.I)
        if not src or src.group(1).startswith("data:") or "__visit" in src.group(1):
            continue
        w = re.search(r"""\bwidth\s*=\s*["']?(\d+)""", tag)
        if w and int(w.group(1)) < 120:            # icons and tracking pixels aren't a preview picture
            continue
        alt = re.search(r"""\balt\s*=\s*["']([^"']*)""", tag, re.I)
        return src.group(1), alt.group(1) if alt else ""
    return "", ""


def _text(s):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", s or "")).strip()


def logo_image(html):
    """the site's logo in the header (the brand link's picture), for pages with no picture of their own"""
    main_at = html.find("<main")
    top = html[:main_at] if main_at >= 0 else html
    m = re.search(r"""class=["'][^"']*\bbrand\b[^>]*>\s*<img\b[^>]*\bsrc\s*=\s*["']([^"']+)""", top, re.I) or re.search(r"""<header\b[\s\S]*?<img\b[^>]*\bsrc\s*=\s*["']([^"']+)""", top, re.I)
    return m.group(1) if m else ""


def fill_alts(html, name):
    """content pictures in <main> with no alt text: the caption of their <figure>, else the page's name"""
    main_at = html.find("<main")
    if main_at < 0 or not name:
        return html
    body = html[main_at:]

    def fix(m):
        tag = m.group(0)
        if re.search(r"""\balt\s*=\s*["'][^"']+["']""", tag, re.I) or "__visit" in tag:
            return tag
        w = re.search(r"""\bwidth\s*=\s*["']?(\d+)""", tag)
        if w and int(w.group(1)) < 48:
            return tag
        rest = body[m.end():m.end() + 3000]
        end = rest.find("</figure>")
        cap = re.search(r"<figcaption\b[^>]*>([\s\S]*?)</figcaption>", rest[:end]) if end >= 0 else None
        alt = (_text(cap.group(1)) if cap else "") or name
        tag = re.sub(r"""\s\balt\s*=\s*(["'])\1""", "", tag, flags=re.I)
        return tag[:-1].rstrip("/").rstrip() + f' alt="{escape(alt[:150])}"' + (" />" if tag.endswith("/>") else ">")
    return html[:main_at] + re.sub(r"<img\b[^>]*>", fix, body, flags=re.I)


def promote_h1(html):
    """The first <h2> in <main> becomes the page's <h1> when the page has none."""
    main_at = html.find("<main")
    if main_at < 0 or re.search(r"<h1\b", html[main_at:], re.I):
        return html
    m = re.search(r"<h2\b([^>]*)>", html[main_at:], re.I)
    if not m:
        return html
    start = main_at + m.start()
    end = html.find("</h2>", start)
    if end < 0:
        return html
    attrs = m.group(1)
    if re.search(r"""\bclass\s*=\s*["']""", attrs, re.I):
        attrs = re.sub(r"""\bclass\s*=\s*(["'])""", lambda q: f"class={q.group(1)}tc-h1 ", attrs, count=1, flags=re.I)
    else:
        attrs = ' class="tc-h1"' + attrs
    return html[:start] + f"<h1{attrs}>" + html[start + len(m.group(0)):end] + "</h1>" + html[end + len("</h2>"):]


def apply(html: str, *, base_url: str, file: str, site_name: str = "", is_post: bool = False, is_home: bool = False, h1: bool = False) -> str:
    if not base_url or "</head>" not in html:
        return html
    at = html.find("</head>")
    head = html[:at]
    url = base_url + ("" if file == "index.html" else file)
    lang = (re.search(r"""<html\b[^>]*\blang=["']([^"']+)""", html, re.I) or [None, "en"])[1].split("-")[0].lower()
    add = []
    if not _has(head, r"""rel=["']canonical["']"""):
        add.append(f'<link rel="canonical" href="{escape(url)}">')
    if not _has(head, r"""property=["']og:url["']"""):
        add.append(f'<meta property="og:url" content="{escape(url)}">')
    if not _has(head, r"""property=["']og:type["']"""):
        add.append(f'<meta property="og:type" content="{"article" if is_post else "website"}">')
    if site_name and not _has(head, r"""property=["']og:site_name["']"""):
        add.append(f'<meta property="og:site_name" content="{escape(site_name)}">')
    if not _has(head, r"""property=["']og:locale["']"""):
        add.append(f'<meta property="og:locale" content="{LOCALES.get(lang, lang)}">')
    img = ""
    if not _has(head, r"""property=["']og:image["']"""):
        src, alt = first_image(html)
        dflt = re.search(r"""<meta\s+name=["']tc-default-image["']\s+content=["']([^"']+)""", head, re.I)   # a template's own fallback picture
        img = _abs(src, base_url) or (_abs(dflt.group(1), base_url) if dflt else "") or _abs(logo_image(html), base_url)
        if img:
            add.append(f'<meta property="og:image" content="{escape(img)}">')
            if alt:
                add.append(f'<meta property="og:image:alt" content="{escape(alt)}">')
    else:
        img = "yes"
    if not _has(head, r"""name=["']twitter:card["']"""):
        add.append(f'<meta name="twitter:card" content="{"summary_large_image" if img else "summary"}">')
    if site_name:                                            # "Only Trains — … | Only Trains" → "Only Trains — …"
        def dedupe(m):
            text = m.group(2)
            tail = f" | {escape(site_name)}"
            if text.endswith(tail) and str(escape(site_name)).lower() in text[:-len(tail)].lower():
                text = text[:-len(tail)]
            return m.group(1) + text + m.group(3)
        head = re.sub(r"""(<meta\s+property=["']og:title["']\s+content=["'])([^"']*)(["'])""", dedupe, head, count=1, flags=re.I)
    alts = re.findall(r"""<link rel="alternate" hreflang="([a-z-]+)" href="([^"]+)">""", head + html[at:at + 4000])
    if alts and not any(a[0] == "x-default" for a in alts):
        add.append(f'<link rel="alternate" hreflang="x-default" href="{alts[0][1]}">')
    h1m = re.search(r"<h1\b[^>]*>([\s\S]*?)</h1>", html[at:], re.I)
    tm = re.search(r"<title[^>]*>([\s\S]*?)</title>", head, re.I)
    title = _text(tm.group(1)) if tm else ""
    if site_name:
        title = re.sub(r"\s*[|·—-]\s*" + re.escape(site_name) + r"\s*$", "", title)
    name = _text(h1m.group(1)) if h1m else title
    if "application/ld+json" not in html:
        if is_home:
            data = {"@context": "https://schema.org", "@type": "WebSite", "name": site_name or "", "url": base_url, "inLanguage": lang}
        else:
            dm = re.search(r"""<meta\s+name=["']description["']\s+content=["']([^"']*)""", head, re.I)
            og = re.search(r"""property=["']og:image["']\s+content=["']([^"']+)""", head + "\n".join(add), re.I)
            page = {"@type": "Article" if is_post else "WebPage", "@id": url + "#page", "url": url, "name": name, "inLanguage": lang,
                    "isPartOf": {"@type": "WebSite", "name": site_name or "", "url": base_url}}
            if is_post:
                page["headline"] = name[:110]
            if dm and dm.group(1).strip():
                page["description"] = dm.group(1).strip()
            if og:
                page["image"] = og.group(1)
            crumbs = {"@type": "BreadcrumbList", "itemListElement": [
                {"@type": "ListItem", "position": 1, "name": site_name or "Home", "item": base_url},
                {"@type": "ListItem", "position": 2, "name": name or file, "item": url}]}
            data = {"@context": "https://schema.org", "@graph": [page, crumbs]}
        add.append('<script type="application/ld+json">' + json.dumps(data, ensure_ascii=False).replace("</", "<\\/") + "</script>")
    html = head + "\n".join(add) + ("\n" if add else "") + html[at:]
    html = fill_alts(html, name)
    return promote_h1(html) if h1 else html
