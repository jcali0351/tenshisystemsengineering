"""
An entry's own page gets a search title that says what and where it is, kept near 70 characters, and a description cut
at a word; an entry's own seo_title / seo_description data win.
"""

import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
os.environ.setdefault("TENSHI_DATA", tempfile.mkdtemp(prefix="tenshi-test-"))

from cms.widgets.collection import entry_seo  # noqa: E402

LOCO = {"singular": "Locomotive", "fields": [
    {"name": "picture", "type": "media"}, {"name": "summary", "type": "textarea"}, {"name": "type", "type": "select"},
    {"name": "place", "type": "text"}, {"name": "state", "type": "text"}]}


def test_title_says_what_and_where():
    e = {"title": "UP 844", "data": {"type": "Steam locomotive", "place": "Cheyenne", "state": "Wyoming", "summary": "A 4-8-4 that never retired."}}
    title, desc = entry_seo(LOCO, e, "Only Trains")
    assert title == "UP 844: Steam locomotive in Cheyenne, Wyoming | Only Trains"
    assert desc == "A 4-8-4 that never retired."


def test_long_titles_are_shortened_and_descriptions_cut_at_a_word():
    e = {"title": "Southern Pacific 4449", "data": {"type": "Steam locomotive", "place": "Portland", "state": "Oregon",
                                                    "summary": "word " * 60}}
    title, desc = entry_seo(LOCO, e, "Only Trains")
    assert title == "Southern Pacific 4449: Steam locomotive in Portland, Oregon"
    assert len(desc) <= 155 and desc.endswith("word…")


def test_type_name_not_repeated_and_short_fields_not_used_as_description():
    e = {"title": "Chicago Union Station", "data": {"type": "Union station", "place": "Chicago", "state": "Illinois"}}
    title, desc = entry_seo(LOCO, e, "Only Trains")
    assert title == "Chicago Union Station, Chicago, Illinois | Only Trains"
    assert desc == "Chicago"


def test_entry_overrides_win():
    e = {"title": "X", "data": {"seo_title": "Custom title", "seo_description": "Custom text", "summary": "Other"}}
    assert entry_seo(LOCO, e, "Only Trains") == ("Custom title", "Custom text")
