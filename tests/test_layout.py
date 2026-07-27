"""Layout regression tests for Nine Jobs.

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


# One driver for the whole module. Two concurrent sync_playwright() contexts in
# the same thread is an error, so every fixture below shares this one.
@pytest.fixture(scope="module")
def pw():
    with sync_playwright() as p:
        yield p


@pytest.fixture(scope="module")
def page(pw):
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
    stamp = (page.get_attribute("meta[name=build]", "content") or "").strip()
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


def test_outfield_wall_dimensions(page):
    """Standard arc outfield: 330 down the lines, 400 to centre, deepest in centre."""
    w = page.evaluate(
        "() => ({ line: F.fenceR(45), alley: F.fenceR(22.5), cf: F.fenceR(0) })"
    )
    assert round(w["line"]) == 330, f"foul line is {w['line']:.0f} ft"
    assert round(w["cf"]) == 400, f"centre field is {w['cf']:.0f} ft"
    assert w["line"] < w["alley"] < w["cf"], (
        f"wall should deepen toward centre: {w['line']:.0f} / "
        f"{w['alley']:.0f} / {w['cf']:.0f}"
    )


def test_foul_poles_marked_at_line_ends(page):
    """A yellow pole sits at the end of each foul line, and nowhere else."""
    poles = page.locator("#field .foulpole")
    assert poles.count() == 2, f"expected 2 foul poles, got {poles.count()}"

    ends = page.evaluate(
        "() => [-45, 45].map(a => { const p = F.S(F.pt(F.fenceR(a), a));"
        "        return [p.x, p.y]; })"
    )
    for i, (ex, ey) in enumerate(ends):
        cx = float(poles.nth(i).get_attribute("cx"))
        cy = float(poles.nth(i).get_attribute("cy"))
        assert abs(cx - ex) < 1 and abs(cy - ey) < 1, (
            f"pole {i} at ({cx:.0f},{cy:.0f}) but line ends at ({ex:.0f},{ey:.0f})"
        )


def test_outfielders_stand_in_front_of_the_wall(page):
    """Nobody should be aligned on the warning track or past the fence."""
    cushions = page.evaluate(
        "() => { const a = ALIGN.compute({r1:0,r2:0,r3:0,outs:0,hand:'R',"
        "          flags:{noDoubles:0,infieldIn:0,bunt:0,guardLines:0,pullHeavy:0}});"
        "        return ['LF','CF','RF'].map(p => {const s = a.spots[p];"
        "          return F.fenceR(F.ang(s)) - F.dist(s); }); }"
    )
    for pos, c in zip(("LF", "CF", "RF"), cushions):
        assert c > 30, f"{pos} plays only {c:.0f} ft off the wall"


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


# ---------------------------------------------------------------- touch devices
#
# Real device profiles, not just a narrow window: these carry touch emulation and
# the device pixel ratio, so `pointer: coarse` actually applies and the on-field
# SVG text is measured at the size a phone really renders it.

TOUCH_DEVICES = ["iPhone 13", "iPad (gen 7)"]


@pytest.fixture(params=TOUCH_DEVICES)
def device_page(pw, request):
    browser = pw.chromium.launch()
    ctx = browser.new_context(**pw.devices[request.param])
    pg = ctx.new_page()
    pg.goto(BASE, wait_until="networkidle")
    pg.wait_for_timeout(400)
    pg.device_name = request.param
    yield pg
    browser.close()


def test_touch_device_has_no_horizontal_scroll(device_page):
    """Nothing may run off the side of a phone or tablet."""
    slug = device_page.device_name.replace(" ", "_").replace("(", "").replace(")", "")
    device_page.screenshot(path=str(SHOTS / f"device_{slug}.png"), full_page=True)
    over = device_page.evaluate(
        "() => document.documentElement.scrollWidth - document.documentElement.clientWidth"
    )
    assert over <= 0, f"{device_page.device_name} scrolls horizontally by {over}px"


def test_touch_targets_are_at_least_44px(device_page):
    """Apple's minimum. These buttons are the entire interface."""
    small = device_page.evaluate(
        "() => [...document.querySelectorAll('button')]"
        "        .map(b => ({t: b.textContent.trim(), h: b.getBoundingClientRect().height}))"
        "        .filter(x => x.h < 44)"
    )
    assert not small, f"{device_page.device_name} has undersized targets: {small}"


def test_field_labels_are_legible_on_the_device(device_page):
    """The labels are drawn in viewBox units, so they shrink with the field.

    On a 390px phone the canvas renders at ~0.64 scale, so an unscaled 9.5-unit
    label lands near 6 real pixels. Measure what the device actually paints.
    """
    device_page.click("#btnPlay")
    device_page.wait_for_timeout(1300)

    px = device_page.evaluate(
        "() => { const svg = document.getElementById('field');"
        "        const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;"
        "        const f = el => parseFloat(getComputedStyle(el).fontSize) * scale;"
        "        return { pos: f(document.querySelector('#players .plabel')),"
        "                 role: f(document.querySelector('#players .rolelabel')) }; }"
    )
    assert px["pos"] >= 9, f"{device_page.device_name}: position labels render at {px['pos']:.1f}px"
    assert px["role"] >= 8, f"{device_page.device_name}: role labels render at {px['role']:.1f}px"


def test_field_leaves_room_to_scroll(device_page):
    """The field swallows touches, so it must not fill the viewport."""
    h = device_page.evaluate(
        "() => document.getElementById('field').getBoundingClientRect().height"
    )
    vh = device_page.evaluate("() => window.innerHeight")
    assert h <= vh * 0.85, (
        f"{device_page.device_name}: field is {h:.0f}px of a {vh:.0f}px viewport — "
        "nothing left to scroll by"
    )


def test_memorial_patch_and_footer_present(page):
    """The ZAK / 13 patch sits top-right; the footer is the plain tribute line."""
    assert page.locator("footer svg.patch").count() == 0, \
        "footer should be the tribute line only, no patch"

    patch = page.locator("header svg.patch")
    assert patch.count() == 1, "memorial patch missing from the top-right corner"

    box = patch.bounding_box()
    assert abs(box["width"] - box["height"]) < 1, f"patch is not round: {box}"
    assert box["width"] >= 30, f"patch is only {box['width']:.0f}px"

    assert patch.locator(".patch-name").text_content().strip() == "ZAK"
    assert patch.locator(".patch-num").text_content().strip() == "13"

    footer = page.locator("footer").inner_text()
    assert "Zakkak" in footer, f"footer reads {footer!r}"
