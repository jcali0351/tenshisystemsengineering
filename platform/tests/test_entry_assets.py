"""
A content entry's own page (the hidden "entry" widget) links the Collection's stylesheet from the Collection's folder,
so deployments don't ask for widgets/entry/collection.css, which never exists.
"""

import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
os.environ.setdefault("TENSHI_DATA", tempfile.mkdtemp(prefix="tenshi-test-"))

from cms import widgets  # noqa: E402


def test_entry_pages_use_the_collection_stylesheet():
    used = widgets.used_in([{"id": "en1", "type": "entry", "data": {"entry_id": 1}}])
    assert "collection" in used and "modkit" in used
    html = widgets.inject_assets("<html><head></head><body></body></html>", used, "hosted")
    assert "widgets/collection/collection.css" in html
    assert "widgets/entry/" not in html
