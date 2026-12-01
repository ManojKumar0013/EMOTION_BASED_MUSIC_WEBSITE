"""Run with Python Playwright and Chromium. Uses a temporary database and local media fixtures."""
import io
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
import os
import shutil
import socket
import subprocess
import tempfile
import time
import wave
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from email import message_from_bytes
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def audio_fixture():
    stream = io.BytesIO()
    with wave.open(stream, "wb") as audio:
        audio.setparams((1, 1, 8000, 0, "NONE", "not compressed"))
        audio.writeframes(bytes([128]) * 8000 * 20)
    return stream.getvalue()


def read_mail(env, purpose):
    inbox = Path(env["NEXTUNE_FIXTURE_INBOX"])
    for _ in range(100):
        for path in inbox.glob("*.eml"):
            message = message_from_bytes(path.read_bytes())
            for line in message.get_payload().splitlines():
                parsed = urlparse(line)
                values = parse_qs(parsed.fragment)
                if parsed.hostname == "nextune.example" and values.get("purpose") == [purpose]:
                    path.unlink()
                    return parsed.fragment
        time.sleep(0.03)
    raise AssertionError("Local mail handoff did not complete")


def run(base, browser, env):
    context = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    page = context.new_page()
    errors = []
    calls = []
    fixture_tracks = {}
    fixture_ids = {}
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("https://fonts.**/*", lambda r: r.abort())
    page.route("https://media.example/**", lambda r: r.fulfill(
        content_type="audio/wav", headers={"Access-Control-Allow-Origin": "*"}, body=audio_fixture()))

    def catalog(route):
        params = parse_qs(urlparse(route.request.url).query)
        calls.append(params)
        def respond(songs):
            route.fulfill(content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
                          body=json.dumps({"headers": {"status": "success"}, "results": songs}))
        if "id" in params:
            refreshed = []
            for key in params["id"][0].split():
                if key in fixture_tracks:
                    track = dict(fixture_tracks[key])
                    if track["name"].startswith("recoverable"):
                        track.update(name="Updated recording title", artist_name="Updated artist", audio="https://media.example/refreshed.wav")
                    refreshed.append(track)
            respond(refreshed)
            return
        tag = params.get("tags", params.get("fuzzytags", params.get("search", ["track"])))[0]
        if params.get("lang") == ["ko"]:
            respond([])
            return
        if tag in ("energetic", "grunge", "alternative rock punk"):
            respond([])
            return
        off = int(params.get("offset", ["0"])[0])
        count = int(params["limit"][0]) if off == 0 else 1
        if tag == "sad" and sum(req.get("tags") == ["sad"] for req in calls) < 3:
            route.fulfill(status=503, body="unavailable", headers={"Access-Control-Allow-Origin": "*"})
            return
        songs = []
        for i in range(off, off + count):
            track_id = fixture_ids.setdefault((tag, i), str(len(fixture_ids) + 1))
            song = {"id": track_id, "name": f"{tag} {i}", "artist_name": "Test artist",
                    "audio": f"https://media.example/{tag}/{i}.wav"}
            if tag == "recoverable":
                song["audio"] = "https://media.example/expired.wav"
            fixture_tracks[track_id] = song
            songs.append(song)
        respond(songs)

    page.route("https://media.example/expired.wav", lambda r: r.fulfill(status=410, headers={"Access-Control-Allow-Origin": "*"}))
    page.route("https://api.jamendo.com/**", catalog)
    page.goto(base)
    def nav(name):
        page.locator("#menuBtn").click()
        page.locator("#snav-" + name).click()

    joy = page.locator("button[data-mood=joy]")
    expect(page.locator("#app")).to_be_visible()
    expect(joy).to_be_visible()
    joy.focus()
    expect(joy).to_be_focused()
    assert joy.evaluate("(el) => getComputedStyle(el).outlineStyle !== 'none' || getComputedStyle(el).boxShadow !== 'none'")
    joy.press("Enter")
    expect(joy).to_have_attribute("aria-pressed", "true")
    try:
        expect(page.locator("#songGrid article")).to_have_count(23)
    except AssertionError:
        print("First feed", {"requests": len(calls), "status": page.locator("#feedStatus").inner_text(), "page_errors": errors})
        raise
    page.locator("#songGrid article").filter(has_text="happy 0").locator(".song-fav-btn").click()
    expect(page.locator("#favBadge")).to_have_text("1")
    page.locator("#loadMore").click()
    expect(page.locator("#songGrid article")).to_have_count(24)
    expect(page.locator("#loadMore")).to_be_hidden()
    assert calls[-1]["offset"] == ["20"]
    page.get_by_role("button", name="Play happy 0", exact=True).click()
    expect(page.locator("#playBtn")).to_have_attribute("aria-label", "Pause")
    expect(page.locator("#playerTitle")).to_have_text("happy 0")
    expect(page.locator("#cardTitle")).to_have_text("happy 0")
    expect(page.locator("#cardFavourite")).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#cardArt")).to_be_hidden()
    expect(page.locator("#cardSource")).to_have_attribute("href", "https://www.jamendo.com/track/" + fixture_ids[("happy", 0)])
    nav("recent")
    expect(page.locator("#recentList article")).to_have_count(1)
    nav("home")
    page.locator("button[data-mood=sad]").click()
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
    page.locator("#draftList button[aria-label^=Remove]").first.click()
    edited = page.locator("#draftList .recent-name").all_text_contents()
    page.locator("#builderLang").select_option("ko")
    page.locator("#buildMix").click()
    expect(page.locator("#builderStatus")).to_contain_text("current draft")
    expect(page.locator("#draftList article")).to_have_count(11)
    assert page.locator("#draftList .recent-name").all_text_contents() == edited
    page.locator("#saveMix").click()
    expect(page.locator("#savedList")).to_contain_text("Morning")
    page.reload()
    nav("playlist-builder")
    page.get_by_role("button", name="Load Morning").click()
    expect(page.locator("#builderLang")).to_have_value("hi")
    expect(page.locator("#draftTitle")).to_have_text("Morning")
    other_tab = page.context.new_page()
    other_tab.route("https://fonts.**/*", lambda r: r.abort())
    other_tab.goto(base)
    other_tab.locator("#menuBtn").click()
    other_tab.locator("#snav-playlist-builder").click()
    other_tab.get_by_role("button", name="Load Morning").click()
    other_tab.locator("#builderName").fill("Updated in another tab")
    other_tab.locator("#saveMix").click()
    expect(other_tab.locator("#savedList")).to_contain_text("Updated in another tab")
    page.locator("#builderName").fill("My draft")
    page.locator("#saveMix").click()
    expect(page.locator("#copyMix")).to_be_visible()
    expect(page.locator("#savedList")).to_contain_text("Updated in another tab")
    page.locator("#copyMix").click()
    expect(page.locator("#savedList")).to_contain_text("My draft (copy)")
    expect(page.locator("#savedList .vpb-saved-row")).to_have_count(2)
    other_tab.close()
    page.locator("#searchInput").fill("piano")
    expect(page.locator(".sr-item")).to_have_count(8)
    page.locator(".sr-item").first.click()
    expect(page.locator("#playerTitle")).to_have_text("piano 0")
    page.locator("#searchInput").fill("recoverable")
    page.get_by_role("button", name="Play recoverable 0 by Test artist").click()
    expect(page.locator("#playerTitle")).to_have_text("Updated recording title")
    expect(page.locator("#playerArtist")).to_have_text("Updated artist")
    expect(page.locator("#playBtn")).to_have_attribute("aria-label", "Pause")
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.set_viewport_size({"width": 1280, "height": 800})
    nav("home")
    expect(page.locator(".hello-block a")).to_have_count(0)
    page.locator("#avatarBtn").click()
    page.locator("#profileDrop").get_by_role("link", name="Sign up", exact=True).click()
    expect(page).to_have_url(base + "/signup.html")
    expect(page.get_by_role("heading", name="Create your account")).to_be_visible()
    page.reload()
    expect(page.locator("#signupName")).to_be_enabled()
    page.get_by_role("link", name="Log in", exact=True).click()
    expect(page).to_have_url(base + "/login.html")
    page.go_back()
    expect(page).to_have_url(base + "/signup.html")
    page.set_viewport_size({"width": 320, "height": 640})
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.get_by_role("button", name="Show password").click()
    expect(page.locator("#signupPass")).to_have_attribute("type", "text")
    page.get_by_role("button", name="Hide password").click()
    page.locator("#signupName").fill("Test Listener")
    page.locator("#signupEmail").fill("listener@example.org")
    page.locator("#signupPass").fill("an adequate test password")
    page.locator("#signupForm [type=submit]").click()
    expect(page).to_have_url(base + "/manage.html")
    page.get_by_role("button", name="Send verification link").click()
    fragment = read_mail(env, "verify")
    page.goto(base + "/manage.html#" + fragment)
    page.get_by_role("button", name="Confirm my email address").click()
    expect(page.locator("#accountName")).to_have_text("Email verified.")
    page.get_by_role("link", name="Return to player").click()
    expect(page.locator("#helloName")).to_have_text("Hey Test")
    expect(page.locator("#favBadge")).to_have_text("0")
    play_requests = []

    def lose_first_play_response(route):
        body = route.request.post_data_json if route.request.method == "POST" else {}
        if body.get("type") == "played":
            play_requests.append(body["requestId"])
            if len(play_requests) == 1:
                response = route.fetch()
                assert response.ok
                route.abort()
                return
        route.continue_()

    page.route("**/api/library", lose_first_play_response)
    page.locator("button[data-mood=joy]").click()
    page.locator("#songGrid article").filter(has_text="happy 0").locator(".song-fav-btn").click()
    expect(page.locator("#favBadge")).to_have_text("1")
    page.get_by_role("button", name="Play happy 0", exact=True).click()
    expect(page.locator("#playBtn")).to_have_attribute("aria-label", "Pause")
    nav("playlist-builder")
    page.locator("#builderName").fill("Across devices")
    page.locator("#buildMix").click()
    expect(page.locator("#draftList article")).to_have_count(12)
    page.locator("#saveMix").click()
    expect(page.locator("#savedList")).to_contain_text("Across devices")
    second = browser.new_context()
    device = second.new_page()
    device.route("https://fonts.**/*", lambda r: r.abort())
    device.goto(base + "/login.html")
    device.get_by_label("Email", exact=True).fill("listener@example.org")
    device.locator("#loginPass").fill("an adequate test password")
    device.locator("#loginForm [type=submit]").click()
    expect(device.locator("#favBadge")).to_have_text("1")
    device.locator("#menuBtn").click()
    device.locator("#snav-playlist-builder").click()
    expect(device.locator("#savedList")).to_contain_text("Across devices")
    device.goto(base + "/manage.html")
    expect(device.get_by_text("Download my account data")).to_be_visible()
    with device.expect_download() as export:
        device.locator("#download").click()
    with open(export.value.path()) as output:
        data = json.load(output)
    assert len(play_requests) == 2 and play_requests[0] == play_requests[1]
    assert data["library"]["plays"] == 1
    assert data["library"]["playlists"][0]["name"] == "Across devices"
    device.once("dialog", lambda d: d.dismiss())
    device.locator("#erase").click()
    device.once("dialog", lambda d: d.accept())
    device.locator("#erase").click()
    expect(device.locator("#status")).to_have_text("Listening history erased.")
    check_favourite_sync(page, device, base)
    second.close()
    page.locator("#avatarBtn").click()
    page.locator("#profileDrop [data-action=doLogout]").click()
    expect(page.locator("#helloName")).to_contain_text("What are you")
    expect(page.locator("#favBadge")).to_have_text("1")
    page.goto(base + "/login")
    expect(page).to_have_url(base + "/login.html")
    page.locator("#loginEmail").fill("listener@example.org")
    page.locator("#loginPass").fill("wrong password")
    page.locator("#loginForm [type=submit]").click()
    expect(page.get_by_role("alert")).to_be_visible()
    expect(page.get_by_role("alert")).to_contain_text("Incorrect email or password")
    page.locator("#loginPass").fill("an adequate test password")
    page.locator("#loginForm [type=submit]").click()
    expect(page.locator("#helloName")).to_have_text("Hey Test")
    page.goto(base + "/signup")
    expect(page).to_have_url(base + "/")
    expect(page.get_by_role("link", name="Sign up", exact=True)).to_have_count(0)
    page.context.clear_cookies()
    page.locator("button[data-mood=joy]").click()
    expect(page.locator("#helloName")).to_contain_text("What are you")
    expect(page.locator("#favBadge")).to_have_text("1")

    def unavailable(route):
        route.fulfill(status=503, content_type="application/json", body='{"error":"Temporarily unavailable"}')

    page.route("**/api/session", unavailable)
    page.reload()
    expect(page.locator("#app")).to_be_hidden()
    expect(page.locator("#startup")).to_contain_text("Unable to reach your account")
    page.unroute("**/api/session", unavailable)
    page.get_by_role("button", name="Retry account connection").click()
    expect(page.locator("#app")).to_be_visible()
    page.route("**/api/session", unavailable)
    page.reload()
    page.get_by_role("button", name="Continue as guest", exact=True).click()
    expect(page.locator("#helloName")).to_contain_text("What are you")
    page.unroute("**/api/session", unavailable)
    page.route("**/api/session", lambda r: r.fulfill(status=404, body="static host"))
    page.reload()
    expect(page.locator("button[data-mood=joy]")).to_be_visible()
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
    # A full store must preserve both the persisted copy and the new in-tab edits.
    stored = page.evaluate("localStorage.getItem('nextune.guest.v2')")
    page.evaluate("""() => {
      const originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key === 'nextune.guest.v2') throw new DOMException('Storage full', 'QuotaExceededError');
        return originalSetItem.call(this, key, value);
      };
    }""")
    nav("home")
    page.locator("button[data-mood=calm]").click()
    page.locator("#songGrid .song-fav-btn").first.click()
    expect(page.locator("#favBadge")).to_have_text("2")
    expect(page.locator("#pdEmail")).to_have_text("Temporary library · this tab only")
    assert page.evaluate("localStorage.getItem('nextune.guest.v2')") == stored
    page.reload()
    expect(page.locator("#favBadge")).to_have_text("1")
    page.evaluate("localStorage.setItem('nextune.guest.v2', '{')")
    page.reload()
    expect(page.locator("#pdEmail")).to_have_text("Temporary library · this tab only")
    page.locator("button[data-mood=joy]").click()
    page.locator("#songGrid .song-fav-btn").first.click()
    expect(page.locator("#favBadge")).to_have_text("1")
    assert page.evaluate("localStorage.getItem('nextune.guest.v2')") == "{"
    page.route("**/api/identity", lambda r: r.fulfill(json={"id":None,"mailEnabled":False}))
    page.goto(base + "/login.html")
    expect(page.locator("#recoveryUnavailable")).to_be_visible()
    expect(page.get_by_role("link",name="Forgot your password?")).to_have_count(0)
    expect(page.locator("#loginForm [type=submit]")).to_be_enabled()
    page.unroute("**/api/identity")
    page.route("**/api/identity", lambda r: r.fulfill(status=404, body="static host"))
    page.goto(base + "/signup.html")
    expect(page.locator("#availability")).to_contain_text("guest listening")
    page.locator("#signupName").fill("Guest listener")
    page.locator("#signupEmail").fill("guest@example.org")
    page.locator("#signupPass").fill("an editable password")
    expect(page.locator("#signupForm [type=submit]")).to_be_disabled()
    page.get_by_role("link", name="Continue listening as a guest").click()
    expect(page.locator("#app")).to_be_visible()
    page.unroute("**/api/identity")
    page.route("**/api/identity", unavailable)
    page.goto(base + "/login.html")
    expect(page.locator("#retry")).to_be_visible()
    page.locator("#loginEmail").fill("listener@example.org")
    page.locator("#loginPass").fill("an adequate test password")
    expect(page.locator("#loginForm [type=submit]")).to_be_disabled()
    page.unroute("**/api/identity", unavailable)
    page.get_by_role("button", name="Retry connection").click()
    expect(page.locator("#loginForm [type=submit]")).to_be_enabled()
    expect(page.locator("#loginEmail")).to_have_value("listener@example.org")
    expect(page.locator("#loginPass")).to_have_value("an adequate test password")
    # Simulate a successful login response whose session cookie was not retained.
    page.route("**/api/login", lambda r: r.fulfill(
        content_type="application/json", body=json.dumps({"user": {"id": 1}})))
    page.locator("#loginEmail").fill("listener@example.org")
    page.locator("#loginPass").fill("an adequate test password")
    page.locator("#loginForm [type=submit]").click()
    expect(page.get_by_role("alert")).to_contain_text("allow cookies")
    expect(page).to_have_url(base + "/login.html")
    page.unroute("**/api/login")
    page.unroute("**/api/session")

    def login_listener():
        page.goto(base + "/login.html")
        expect(page.locator("#loginEmail")).to_have_attribute("autocomplete", "username")
        expect(page.locator("#loginPass")).to_have_attribute("autocomplete", "current-password")
        page.locator("#loginEmail").fill("listener@example.org")
        page.locator("#loginPass").fill("an adequate test password")
        page.locator("#loginForm [type=submit]").click()
        expect(page.locator("#helloName")).to_have_text("Hey Test")

    def change_role(command):
        subprocess.run(["node", "server.js", command, "listener@example.org"], cwd=ROOT, env=env, check=True)
        page.bring_to_front()
        page.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(page.locator("#helloName")).to_contain_text("What are you")
        expect(page.locator("#snav-admin")).to_be_hidden()

    login_listener()
    change_role("grant-admin")
    login_listener()
    nav("contact")
    page.locator("#cName").fill("Fixture listener")
    page.locator("#cEmail").fill("fixture@example.org")
    page.locator("#cMsg").fill("A local listening note")
    page.locator("[data-action=submitContact]").click()
    expect(page.locator("#contactSuccess")).to_be_visible()
    nav("admin")
    page.locator("[data-action=toggleAddSong]").first.click()
    page.locator("#asSongTitle").fill("Local recording")
    page.locator("#asSongArtist").fill("Fixture artist")
    page.locator("#asSongUrl").fill("https://media.example/fixture.wav")
    page.locator("[data-action=addAdminSong]").click()
    page.get_by_role("button", name="Edit Local recording").click()
    page.locator("#asSongTitle").fill("Revised recording")
    page.locator("[data-action=addAdminSong]").click()
    expect(page.locator("#adminSongList")).to_contain_text("Revised recording")
    page.locator("[data-admin-tab=site]").click()
    expect(page.locator("#adminInbox")).to_contain_text("A local listening note")
    change_role("revoke-admin")
    visitor = browser.new_context()
    visitor.route("https://fonts.**/*", lambda route: route.abort())
    reset_page = visitor.new_page()
    reset_page.goto(base + "/login.html")
    reset_page.get_by_role("link", name="Forgot your password?").click()
    reset_page.get_by_label("Account email").fill("listener@example.org")
    reset_page.get_by_role("button", name="Request a password reset").click()
    expect(reset_page.locator("#status")).to_contain_text("If this address")
    reset_page.goto(base + "/manage.html#" + read_mail(env, "reset"))
    reset_page.get_by_label("New password").fill("another adequate test password")
    reset_page.get_by_role("button", name="Save new password").click()
    expect(reset_page.locator("#loginEmail")).to_be_enabled()
    reset_page.locator("#loginEmail").fill("listener@example.org")
    reset_page.locator("#loginPass").fill("another adequate test password")
    reset_page.locator("#loginForm [type=submit]").click()
    expect(reset_page.locator("#helloName")).to_have_text("Hey Test")
    reset_page.goto(base + "/manage.html")
    reset_page.locator("summary").click()
    reset_page.get_by_label("Current password").fill("another adequate test password")
    reset_page.get_by_label("Type DELETE to confirm").fill("DELETE")
    reset_page.get_by_role("button", name="Delete account permanently").click()
    expect(reset_page.locator("#helloName")).to_contain_text("What are you")
    visitor.close()
    page.goto(base)
    check_discovery(page)
    assert not errors, errors
    context.close()


def check_favourite_sync(page, device, base):
    device.goto(base)
    heart = device.locator("#cardFavourite")
    expect(heart).to_have_attribute("aria-pressed", "false")
    writes = []
    held = []

    def slow_save(route):
        if route.request.method == "POST" and route.request.post_data_json.get("type") == "favourite":
            writes.append(route.request.post_data_json["on"])
            if len(writes) == 1:
                held.append(route)
                return
        route.continue_()

    device.route("**/api/library", slow_save)
    with device.expect_request(lambda req: req.method == "POST" and req.url.endswith("/api/library")):
        heart.click()
    expect(heart).to_have_attribute("aria-pressed", "true")
    heart.click()
    expect(heart).to_have_attribute("aria-pressed", "false")
    with device.expect_response(lambda r: r.url.endswith("/api/library") and r.request.method == "POST"
                                and r.request.post_data_json.get("on") is False):
        held[0].continue_()
    assert writes == [True, False]
    device.unroute("**/api/library", slow_save)
    assert all(song["id"] != "nextune-afterglow" for song in device.request.get(base + "/api/library").json()["library"]["favourites"])

    def reject_save(route):
        route.fulfill(status=503, json={"error":"Try again."})
    device.route("**/api/library", reject_save)
    heart.click()
    expect(device.locator("#toast")).to_contain_text("Try again.")
    expect(heart).to_have_attribute("aria-pressed", "false")
    device.unroute("**/api/library", reject_save)

    heart.click()
    expect(device.locator("#favBadge")).to_have_text("2")
    page.locator("#menuBtn").click()
    page.locator("#snav-favorites").click()
    expect(page.locator("#favoritesGrid")).to_contain_text("Afterglow")
    heart.click()
    expect(device.locator("#favBadge")).to_have_text("1")
    page.bring_to_front()
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(page.locator("#favoritesGrid")).not_to_contain_text("Afterglow")
    expect(page.locator("#favBadge")).to_have_text("1")


def check_discovery(page):
    page.locator("button[data-mood=angry]").click()
    expect(page.locator("#feedStatus")).to_contain_text("related")
    expect(page.locator("#songGrid article")).to_have_count(23)
    page.locator("#playFeed").click()
    expect(page.locator("#playerTitle")).to_have_text("Redline")
    page.locator("#loadMore").click()
    expect(page.locator("#songGrid article")).to_have_count(24)
    original_order = page.locator("#songGrid .song-name").all_text_contents()
    page.locator("#shuffleFeed").click()
    expect(page.locator("#cardPosition")).to_have_text("1 / 24")
    assert page.locator("#playerTitle").inner_text() in original_order
    assert page.locator("#songGrid .song-name").all_text_contents() == original_order
    page.locator("button[data-mood=disgust]").click()
    expect(page.locator("#feedStatus")).to_contain_text("similar tempo")
    expect(page.locator("#songGrid .song-name").first).to_have_text("Frayed Signal")
    expect(page.locator("#streamLabel")).to_be_visible()
    page.get_by_role("button",name="Play Redline",exact=True).click()
    expect(page.locator("#cardPlay")).to_have_attribute("aria-label","Pause track")
    expect(page.locator("#cardTitle")).to_have_text("Redline")
    page.locator("button[data-mood=sad]").click()
    expect(page.locator("#songGrid .song-name").first).to_have_text("Rain on Glass")
    page.get_by_role("button",name="Retry loading tracks").click()
    expect(page.locator("#songGrid .song-name")).to_contain_text(["sad 0"])
    expect(page.locator("#cardTitle")).to_have_text("Redline")


def seek_bundled_audio(base, browser):
    page = browser.new_page()
    page.route("https://fonts.**/*", lambda r: r.abort())
    page.add_init_script("""(() => {
      const play = HTMLMediaElement.prototype.play;
      let starts = 0;
      HTMLMediaElement.prototype.play = function() {
        this.addEventListener('playing', () => {
          document.body.dataset.audioStarts = String(++starts);
        }, {once:true});
        return play.call(this);
      };
    })()""")
    page.route("https://api.jamendo.com/**", lambda route: route.fulfill(json={"headers":{"status":"success"},"results":[]}))
    page.goto(base)
    page.locator("#cardPlay").click()
    expect(page.locator("#cardPlay")).to_have_attribute("aria-label", "Pause track")
    page.locator("#cardPlay").click()
    expect(page.locator("#playBtn")).to_have_attribute("aria-label", "Play")
    slider = page.locator("#cardSeek")
    expect(slider).to_be_enabled()
    bounds = slider.bounding_box()
    slider.click(position={"x": bounds["width"] / 2, "y": bounds["height"] / 2})
    page.wait_for_function("Math.abs(Number(document.querySelector('#seekBar').value) - 50) < 2")
    expect(page.locator("#cardElapsed")).to_have_text("0:11")
    slider.press("Home")
    expect(page.locator("#seekCurrent")).to_have_text("0:00")
    page.locator("button[data-mood=angry]").click()
    page.locator("#playFeed").click()
    expect(page.locator("body")).to_have_attribute("data-audio-starts","2")
    page.locator("#queuePanel summary").click()
    last = page.locator("#queueList button").last
    last.click()
    expect(page.locator("body")).to_have_attribute("data-audio-starts","3")
    # A plain Python static handler cannot satisfy MP3 byte-range seeks.
    for mode,title,count in [("track","Pulse Arcade","4"),("queue","Redline","5")]:
        page.locator("#repeatMode").select_option(mode)
        slider.focus()
        slider.press("End")
        expect(page.locator("body")).to_have_attribute("data-audio-starts",count)
        expect(page.locator("#cardTitle")).to_have_text(title)
        expect(page.locator("#cardPlay")).to_have_attribute("aria-label","Pause track")
    page.locator("#repeatMode").select_option("off")
    last.click()
    expect(page.locator("body")).to_have_attribute("data-audio-starts","6")
    slider.press("End")
    expect(page.locator("#cardPlay")).to_have_attribute("aria-label","Play track")
    expect(page.locator("#cardTitle")).to_have_text("Pulse Arcade")
    page.close()


def instant_mood_mix(page):
    held = []
    page.route("https://api.jamendo.com/**", lambda route: held.append(route))
    grid = page.locator("#songGrid")
    with page.expect_request(lambda req: "api.jamendo.com" in req.url):
        page.locator("button[data-mood=angry]").click()
    expect(grid.locator(".song-name")).to_have_text(["Redline", "Frayed Signal", "Pulse Arcade"])
    expect(page.locator("#cardTitle")).to_have_text("Redline")
    expect(page.locator("#cardPlay")).to_have_attribute("aria-label", "Play track")
    opener = grid.get_by_role("button", name="Play Redline", exact=True)
    opener.focus()
    empty = {"headers":{"status":"success"}, "results":[]}
    page.unroute("https://api.jamendo.com/**")
    page.route("https://api.jamendo.com/**", lambda r: r.fulfill(json=empty))
    held[0].fulfill(json=empty)
    expect(page.locator("#feedStatus")).to_contain_text("Studio mix is ready")
    expect(opener).to_be_focused()
    page.locator("#playFeed").click()
    expect(page.locator("#cardPlay")).to_have_attribute("aria-label","Pause track")
    page.locator("#queuePanel summary").click()
    expect(page.locator("#queueList button")).to_have_count(3)
    page.locator("#queueList button").last.click()
    expect(page.locator("#queueList button").last).to_have_attribute("aria-current","true")
    expect(page.locator("#cardNext")).to_be_disabled()
    slider = page.locator("#cardSeek")
    page.locator("#queuePanel summary").click()
    page.locator("#browseCatalogue").click()
    expect(page.locator("#songSectionTitle")).to_have_text("All music")
    expect(grid.locator("article")).to_have_count(8)
    page.locator("#moodAutoplay").check()
    moods = dict(joy="Afterglow", sad="Rain on Glass", angry="Redline", fear="Low Lantern",
                 calm="Night Tide", excited="Pulse Arcade", disgust="Frayed Signal", love="Velvet Letters")
    for mood,title in moods.items():
        mood_button = page.locator(f"button[data-mood={mood}]")
        mood_button.click()
        expect(mood_button).to_have_attribute("aria-pressed","true")
        expect(grid.locator(".song-name").first).to_have_text(title)
        expect(page.locator("#cardTitle")).to_have_text(title)
        expect(page.locator("#cardPlay")).to_have_attribute("aria-label","Pause track")
        expect(slider).to_be_enabled()
    page.locator("#genreFilter").select_option("classical")
    expect(grid.locator("article")).to_have_count(0)
    page.locator("#clearGenre").click()
    expect(grid.locator(".song-name").first).to_have_text("Velvet Letters")
    page.locator("#homePresets").get_by_role("button",name="Workout playlist").click()
    expect(page.locator("#cardTitle")).to_have_text("Redline")
    page.reload()
    expect(page.locator("#moodAutoplay")).to_be_checked()
    page.locator("#moodAutoplay").uncheck()
    page.route("https://api.jamendo.com/**", lambda route: route.fulfill(status=503, body="unavailable", headers={"Access-Control-Allow-Origin":"*"}))
    page.locator("#searchInput").fill("redline")
    expect(page.get_by_role("button",name="Retry search")).to_be_visible()
    page.get_by_role("button",name="Play Redline by NexTune Studio").click()
    expect(page.locator("#cardTitle")).to_have_text("Redline")
    expect(page.locator("#cardPlay")).to_have_attribute("aria-label","Pause track")
    expect(page.locator("#searchResults")).to_be_hidden()


def static_project_pages(browser):
    class QuietStatic(SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

    # Serve only the public assets, inside a project subdirectory like GitHub Pages.
    with tempfile.TemporaryDirectory() as tmp:
        site = Path(tmp) / "nextune"
        subprocess.run(["node", "scripts/build-public.js"], cwd=ROOT, check=True)
        shutil.copytree(ROOT / "dist", site)
        handler = partial(QuietStatic, directory=tmp)
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                base = f"http://127.0.0.1:{server.server_port}/nextune/"
                page = browser.new_page(viewport={"width": 320, "height": 640})
                page.route("https://fonts.**/*", lambda r: r.abort())
                page.goto(base)
                expect(page.locator(".hello-block a")).to_have_count(0)
                expect(page.locator("#cardTitle")).to_have_text("Afterglow")
                expect(page.locator("#cardPrev")).to_be_disabled()
                page.locator("#cardPlay").click()
                expect(page.locator("#cardPlay")).to_have_attribute("aria-label", "Pause track")
                expect(page.locator("#playerTitle")).to_have_text("Afterglow")
                page.locator("#cardPlay").click()
                expect(page.locator("#playBtn")).to_have_attribute("aria-label", "Play")
                expect(page.locator("#cardSeek")).to_be_enabled()
                page.locator("#cardNext").click()
                expect(page.locator("#cardTitle")).to_have_text("Night Tide")
                expect(page.locator("#cardNext")).to_be_enabled()
                page.locator("#cardFavourite").click()
                expect(page.locator("#playerFavBtn")).to_have_attribute("aria-pressed", "true")
                page.locator("#cardPrev").click()
                expect(page.locator("#cardTitle")).to_have_text("Afterglow")
                page.locator("[data-action=stopAudio]").click()
                expect(page.locator("#cardSeek")).to_be_disabled()
                instant_mood_mix(page)
                assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
                page.locator("#avatarBtn").click()
                page.locator("#profileDrop").get_by_role("link", name="Log in").click()
                expect(page).to_have_url(base + "login.html")
                expect(page.locator("#availability")).to_contain_text("guest listening")
                page.locator("#loginEmail").fill("guest@example.org")
                page.locator("#loginPass").fill("an editable password")
                expect(page.locator("#loginForm [type=submit]")).to_be_disabled()
                page.get_by_role("link", name="Create an account").click()
                expect(page).to_have_url(base + "signup.html")
                expect(page.locator("#availability")).to_contain_text("guest listening")
                page.get_by_role("link", name="Continue listening as a guest").click()
                expect(page).to_have_url(base)
                expect(page.locator("#app")).to_be_visible()
                page.goto(base + "manage.html")
                expect(page.locator("#status")).to_contain_text("guest listening")
                page.close()
            finally:
                server.shutdown()
                worker.join()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        base = f"http://127.0.0.1:{port}"
        env = dict(os.environ, NEXTUNE_DB=str(Path(tmp) / "test.sqlite"), PORT=str(port), HOST="127.0.0.1")
        adapter = Path(tmp) / "local-mail"
        adapter.write_text("""#!/usr/bin/env python3
import os, sys, uuid
from pathlib import Path
target = Path(os.environ['NEXTUNE_FIXTURE_INBOX']) / uuid.uuid4().hex
target.write_bytes(sys.stdin.buffer.read())
target.rename(target.with_suffix('.eml'))
""")
        adapter.chmod(0o700)
        env.pop("RESEND_API_KEY", None)
        env.update(NEXTUNE_SENDMAIL=str(adapter), NEXTUNE_MAIL_FROM="noreply@example.org",
                   NEXTUNE_PUBLIC_ORIGIN="https://nextune.example", NEXTUNE_FIXTURE_INBOX=tmp)
        proc = subprocess.Popen(["node", "server.js"], cwd=ROOT, env=env)
        try:
            for _ in range(60):
                try:
                    with urlopen(base + "/api/session", timeout=1):
                        break
                except OSError:
                    time.sleep(0.1)
            with sync_playwright() as pw:
                engine = os.getenv("BROWSER_ENGINE", "chromium")
                if engine == "chromium":
                    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"), args=["--no-sandbox"])
                else:
                    browser = pw.firefox.launch()
                run(base, browser, env)
                seek_bundled_audio(base, browser)
                static_project_pages(browser)
                browser.close()
            print(f"{engine}: desktop, mobile, static subpath, server accounts, library and playback passed.")
        finally:
            proc.terminate()
            proc.wait(timeout=5)
