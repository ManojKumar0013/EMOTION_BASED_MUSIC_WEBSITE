"""Run with Python Playwright and Chromium. Uses a temporary database and local media fixtures."""
import io
import json
import os
import socket
import subprocess
import tempfile
import time
import wave
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def audio_fixture():
    stream = io.BytesIO()
    with wave.open(stream, "wb") as audio:
        audio.setparams((1, 1, 8000, 0, "NONE", "not compressed"))
        audio.writeframes(bytes([128]) * 8000 * 20)
    return stream.getvalue()


def run(base, browser):
    page = browser.new_page(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    errors = []
    calls = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("https://fonts.**/*", lambda r: r.abort())
    page.route("https://media.example/**", lambda r: r.fulfill(
        content_type="audio/wav", headers={"Access-Control-Allow-Origin": "*"}, body=audio_fixture()))

    def catalog(route):
        params = parse_qs(urlparse(route.request.url).query)
        calls.append(params)
        tag = params.get("tags", params.get("search", ["track"]))[0]
        off = int(params.get("offset", ["0"])[0])
        count = int(params["limit"][0]) if off == 0 else 1
        if tag == "sad":
            route.fulfill(status=503, body="unavailable", headers={"Access-Control-Allow-Origin": "*"})
            return
        songs = [{"id": str(i + 100 * len(tag) + off), "name": f"{tag} {i+off}",
                  "artist_name": "Test artist", "audio": f"https://media.example/{tag}/{i}.wav"}
                 for i in range(count)]
        route.fulfill(content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
                      body=json.dumps({"headers": {"status": "success"}, "results": songs}))

    page.route("https://api.jamendo.com/**", catalog)
    page.goto(base)
    def nav(name):
        page.locator("#menuBtn").click()
        page.locator("#snav-" + name).click()

    joy = page.locator("[data-mood=joy]")
    joy.focus()
    page.keyboard.press("Enter")
    expect(page.locator("#songGrid article")).to_have_count(20)
    page.locator("#songGrid .song-fav-btn").first.click()
    expect(page.locator("#favBadge")).to_have_text("1")
    page.locator("#loadMore").click()
    expect(page.locator("#songGrid article")).to_have_count(21)
    expect(page.locator("#loadMore")).to_be_hidden()
    assert calls[-1]["offset"] == ["20"]
    page.locator("#songGrid .song-play-btn").first.click()
    expect(page.locator("#playBtn")).to_have_attribute("aria-label", "Pause")
    expect(page.locator("#playerTitle")).to_have_text("happy 0")
    nav("recent")
    expect(page.locator("#recentList article")).to_have_count(1)
    nav("home")
    page.locator("[data-mood=sad]").click()
    expect(page.locator("#feedStatus")).to_contain_text("Retry")
    expect(page.locator("#playerTitle")).to_have_text("happy 0")
    page.locator("[data-action=nextSong]").click()
    expect(page.locator("#playerTitle")).to_have_text("happy 1")
    page.reload()
    nav("favorites")
    expect(page.locator("#favoritesGrid")).to_contain_text("happy 0")
    nav("playlist-builder")
    page.locator("#builderName").fill("Morning")
    page.locator("#builderLang").select_option("hi")
    page.locator("#builderEnergy").select_option("4")
    page.locator("#builderMood").select_option("calm")
    page.locator("#buildMix").click()
    expect(page.locator("#draftList article")).to_have_count(12)
    assert calls[-1]["lang"] == ["hi"] and calls[-1]["speed"] == ["high"]
    page.locator("#draftList .song-play-btn").nth(1).click()
    expect(page.locator("#playerTitle")).to_have_text("relaxing 1")
    page.locator("#saveMix").click()
    expect(page.locator("#savedList")).to_contain_text("Morning")
    page.reload()
    nav("playlist-builder")
    page.get_by_role("button", name="Load Morning").click()
    expect(page.locator("#builderLang")).to_have_value("hi")
    expect(page.locator("#draftTitle")).to_have_text("Morning")
    page.locator("#searchInput").fill("piano")
    expect(page.locator(".sr-item")).to_have_count(8)
    page.locator(".sr-item").first.click()
    expect(page.locator("#playerTitle")).to_have_text("piano 0")
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.set_viewport_size({"width": 1280, "height": 800})
    page.locator("#avatarBtn").click()
    page.locator("#profileDrop [data-action=doLogout]").click()
    page.locator("#tabSignup").click()
    page.locator("#signupName").fill("Test Listener")
    page.locator("#signupEmail").fill("listener@example.org")
    page.locator("#signupPass").fill("an adequate test password")
    page.locator("#signupForm [type=submit]").click()
    expect(page.locator("#helloName")).to_have_text("Hey Test")
    expect(page.locator("#favBadge")).to_have_text("0")
    page.locator("#avatarBtn").click()
    page.locator("#profileDrop [data-action=doLogout]").click()
    expect(page.locator("#helloName")).to_contain_text("What are you")
    expect(page.locator("#favBadge")).to_have_text("1")
    page.route("**/api/session", lambda r: r.fulfill(status=404, body="static host"))
    page.reload()
    expect(page.locator("[data-mood=joy]")).to_be_visible()
    nav("contact")
    expect(page.locator("#page-contact")).to_contain_text("Project feedback")
    page.evaluate("""localStorage.setItem('mt_moods', JSON.stringify([{mood:'calm',ts:100000}]));
                     localStorage.setItem('mt_played','7');""")
    page.reload()
    nav("dashboard")
    page.once("dialog", lambda dialog: dialog.accept())
    page.get_by_role("button", name="Import earlier listening history").click()
    expect(page.get_by_role("button", name="Import earlier listening history")).to_have_count(0)
    expect(page.locator("#dsFavs")).to_have_text("1")
    assert page.evaluate("JSON.parse(localStorage.getItem('nextune.guest.v2')).legacyImported") is True
    page.reload()
    nav("dashboard")
    expect(page.get_by_role("button", name="Import earlier listening history")).to_have_count(0)
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        base = f"http://127.0.0.1:{port}"
        env = dict(os.environ, NEXTUNE_DB=str(Path(tmp) / "test.sqlite"), PORT=str(port), HOST="127.0.0.1")
        proc = subprocess.Popen(["node", "server.js"], cwd=ROOT, env=env)
        try:
            for _ in range(60):
                try:
                    with urlopen(base + "/api/session", timeout=1):
                        break
                except OSError:
                    time.sleep(0.1)
            with sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"),
                                             args=["--no-sandbox"])
                run(base, browser)
                browser.close()
            print("Desktop, mobile, guest, account, library and playback flows passed.")
        finally:
            proc.terminate()
            proc.wait(timeout=5)
