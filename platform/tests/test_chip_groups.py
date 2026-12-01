"""
Two or more filter fields give one row of chips per field, each with its own "All", so choices combine; one field keeps
the single row.
"""

import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
os.environ.setdefault("TENSHI_DATA", tempfile.mkdtemp(prefix="tenshi-test-"))

from cms.widgets.modkit import chip_bar  # noqa: E402


def test_groups_make_one_row_per_field():
    html = str(chip_bar([], "Railroads", groups=[("Status", [("Operating", "Operating")]), ("Era", [("1980s", "1980s")])]))
    assert html.count("tw-chips-group") == 2
    assert 'data-tw-group="0" data-tw-filter="Operating"' in html and 'data-tw-group="1" data-tw-filter="1980s"' in html
    assert html.count('data-tw-filter=""') == 2


def test_a_single_group_keeps_the_plain_row():
    html = str(chip_bar([], "Railroads", groups=[("Status", [("Operating", "Operating")])]))
    assert "tw-chips-group" not in html and 'data-tw-filter="Operating"' in html and "data-tw-group" not in html
