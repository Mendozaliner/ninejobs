"""Layout regression tests for Diamond IQ.

Verifies the three-column arrangement (settings | field | assignments) and that
the field graphic actually fills its column. Run with the dev server up:

    python serve.py 8777          # in one shell
    python -m pytest tests -v     # in another

Screenshots land in tests/shots/ for eyeballing.
"""

import pathlib
import pytest
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8777/"
SHOTS = pathlib.Path(__file__).parent / "shots"
SHOTS.mkdir(exist_ok=True)

WIDE = {"width": 1920, "height": 1080}


@pytest.fixture(scope="module")
def page():
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport=WIDE)
        pg = ctx.new_page()
        pg.goto(BASE, wait_until="networkidle")
        pg.wait_for_timeout(400)
        yield pg
        browser.close()


def boxes(page):
    return {
        name: page.locator(sel).bounding_box()
        for name, sel in {
            "settings": ".panel.left",
            "field": ".fieldwrap",
            "assign": ".panel.right",
            "svg": "svg#field",
        }.items()
    }


def test_assets_are_cache_busted(page):
    """Every stylesheet/script must carry a ?v= matching the header stamp.

    This is the guard for the failure that wasted a whole round: the browser
    silently served a stale style.css, so the layout looked broken while the
    source on disk was correct.
    """
    stamp = page.locator(".build").inner_text().strip()
    assert stamp.startswith("v"), f"missing build stamp, got {stamp!r}"
    version = stamp[1:]

    urls = page.evaluate(
        "() => [...document.querySelectorAll('link[rel=stylesheet], script[src]')]"
        "        .map(e => e.getAttribute('href') || e.getAttribute('src'))"
    )
    assert urls, "no assets found"
    for u in urls:
        assert f"?v={version}" in u, f"{u} is not cache-busted to v{version}"


def test_three_columns_left_to_right(page):
    """settings, then field, then assignments — horizontally, same row."""
    b = boxes(page)
    page.screenshot(path=str(SHOTS / "layout_wide.png"))

    assert b["settings"]["x"] + b["settings"]["width"] <= b["field"]["x"] + 1, \
        "settings panel must sit entirely left of the field"
    assert b["field"]["x"] + b["field"]["width"] <= b["assign"]["x"] + 1, \
        "field must sit entirely left of the assignments panel"

    # All three start on the same row (tops within 8px of each other).
    tops = [b[k]["y"] for k in ("settings", "field", "assign")]
    assert max(tops) - min(tops) < 8, f"columns are not on one row: {tops}"


def test_field_is_the_widest_column(page):
    """The field is the point of the page; it gets the leftover width."""
    b = boxes(page)
    assert b["field"]["width"] > b["settings"]["width"], "field narrower than settings"
    assert b["field"]["width"] > b["assign"]["width"], "field narrower than assignments"
    assert b["field"]["width"] > 700, f"field column only {b['field']['width']:.0f}px"


def test_svg_fills_its_card(page):
    """The <svg> should span its card, not float in the middle of it."""
    b = boxes(page)
    card, svg = b["field"], b["svg"]
    assert svg["width"] >= card["width"] - 24, \
        f"svg {svg['width']:.0f}px inside a {card['width']:.0f}px card"


def test_fair_field_fills_the_viewbox(page):
    """The cropped viewBox should put the fair field across ~85% of the canvas.

    This is the check that catches a stale geometry.js: the old transform left
    the diamond occupying about half the canvas.
    """
    ratio = page.evaluate(
        "() => { const p = F.S(F.pt(F.fenceR(45), 45));"
        "        return 2 * (p.x - F.VB_W / 2) / F.VB_W; }"
    )
    assert ratio > 0.78, f"fair field spans only {ratio:.0%} of the canvas (stale geometry?)"


def test_keelesdale_wall_shape(page):
    """Lock in the park: angled corners, flat centre, alleys deeper than centre.

    Keelesdale's outfield is a square stood on one corner with the far point
    sliced flat, so the power alleys play deeper than dead centre. That is the
    reverse of a normal ballpark and it is the whole point of modelling this
    field, so it gets asserted rather than eyeballed.
    """
    w = page.evaluate(
        "() => ({ line: F.fenceR(45), alley: F.fenceR(F.CORNER_A), cf: F.fenceR(0),"
        "         cornerA: F.CORNER_A, verts: F.FENCE.length })"
    )
    assert round(w["line"]) == 295, f"foul line is {w['line']:.0f} ft"
    assert round(w["cf"]) == 315, f"centre field is {w['cf']:.0f} ft"
    assert w["alley"] > w["cf"] + 10, (
        f"alleys ({w['alley']:.0f}) must play deeper than centre ({w['cf']:.0f})"
    )
    assert w["verts"] == 4, "wall should be 4 vertices: pole, corner, corner, pole"
    assert 15 < w["cornerA"] < 21, f"corner sits at {w['cornerA']:.1f} deg"

    # The wall must be straight between vertices, not curved: sample the
    # flat centre section and confirm constant depth in y.
    ys = page.evaluate(
        "() => [-14,-7,0,7,14].map(a => { const r = F.fenceR(a);"
        "        return r * Math.cos(a * Math.PI / 180); })"
    )
    assert max(ys) - min(ys) < 0.5, f"centre-field wall is not flat: {ys}"


def test_foul_poles_marked_at_line_ends(page):
    """A yellow pole sits at the end of each foul line, and nowhere else."""
    poles = page.locator("#field .foulpole")
    assert poles.count() == 2, f"expected 2 foul poles, got {poles.count()}"

    ends = page.evaluate(
        "() => [-45, 45].map(a => { const p = F.S(F.pt(F.PARK.foulPole, a));"
        "        return [p.x, p.y]; })"
    )
    for i, (ex, ey) in enumerate(ends):
        cx = float(poles.nth(i).get_attribute("cx"))
        cy = float(poles.nth(i).get_attribute("cy"))
        assert abs(cx - ex) < 1 and abs(cy - ey) < 1, (
            f"pole {i} at ({cx:.0f},{cy:.0f}) but line ends at ({ex:.0f},{ey:.0f})"
        )


def test_outfielders_play_off_the_wall(page):
    """OF depth is derived from the wall, so nobody stands on the track."""
    cushions = page.evaluate(
        "() => { const a = ALIGN.compute({r1:0,r2:0,r3:0,outs:0,hand:'R',"
        "          flags:{noDoubles:0,infieldIn:0,bunt:0,guardLines:0,pullHeavy:0}});"
        "        return ['LF','CF','RF'].map(p => {const s = a.spots[p];"
        "          return F.fenceR(F.ang(s)) - F.dist(s); }); }"
    )
    for pos, c in zip(("LF", "CF", "RF"), cushions):
        assert 40 < c < 90, f"{pos} plays {c:.0f} ft off the wall"


def test_no_horizontal_page_scroll(page):
    over = page.evaluate(
        "() => document.documentElement.scrollWidth - document.documentElement.clientWidth"
    )
    assert over <= 0, f"page scrolls horizontally by {over}px"


def test_running_a_play_assigns_all_nine(page):
    """Click Run the play; every position gets a row and the field animates."""
    page.click("#btnPlay")
    page.wait_for_timeout(1300)
    page.screenshot(path=str(SHOTS / "layout_play.png"))

    rows = page.locator("#assignments .arow").count()
    assert rows == 9, f"expected 9 assignment rows, got {rows}"

    labelled = page.evaluate(
        "() => [...document.querySelectorAll('#players .rolelabel')]"
        "        .filter(t => t.textContent.trim()).length"
    )
    assert labelled == 9, f"expected 9 role labels on the field, got {labelled}"


def test_narrow_viewport_stacks(page):
    page.set_viewport_size({"width": 900, "height": 1000})
    page.wait_for_timeout(300)
    b = boxes(page)
    page.screenshot(path=str(SHOTS / "layout_narrow.png"), full_page=True)
    assert b["assign"]["y"] > b["field"]["y"], "assignments should drop below the field"
    over = page.evaluate(
        "() => document.documentElement.scrollWidth - document.documentElement.clientWidth"
    )
    assert over <= 0, f"narrow layout scrolls horizontally by {over}px"
    page.set_viewport_size(WIDE)
