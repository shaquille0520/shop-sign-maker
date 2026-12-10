"""
Appliance Crush UK - Shop Sign Maker
====================================
Local web app that turns appliance model numbers into print-ready A4 shop signs
laid out exactly like the "shop signs.docx" Word template.

Run:  python app.py      (or double-click start.bat on Windows)
Then: http://127.0.0.1:8642  (or the next free port - the window shows which)

Lookup order for each model number:
  1. Currys UK  (currys.co.uk search -> product page)
  2. AO.com     (found via a site-restricted web search)
  3. Any other UK retailer product page found via DuckDuckGo / Bing
Every page is read with curl_cffi; if that fails the same URL is tried once in a browser
through Playwright. If a shop refuses automated requests, the app moves on to the next
source - and if none work, you type the details in and paste/drop the photo yourself.
"""

from __future__ import annotations

import asyncio
import base64
import html as htmllib
import concurrent.futures
import io
import json
import logging
import os
import queue
import re
import sys
import threading
import time
import webbrowser
import zipfile
from pathlib import Path
from urllib.parse import parse_qs, quote_plus, unquote, urljoin, urlparse

from bs4 import BeautifulSoup
from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import FileResponse, JSONResponse, Response
from PIL import Image, ImageChops

try:
    from curl_cffi import requests as creq
except ImportError:  # pragma: no cover - requirements.txt installs it
    creq = None

try:
    import playwright  # noqa: F401
    PLAYWRIGHT_OK = True
except ImportError:
    PLAYWRIGHT_OK = False

# --------------------------------------------------------------------------- #
# Settings
# --------------------------------------------------------------------------- #
BASE_DIR = Path(__file__).resolve().parent
TEMPLATE = BASE_DIR / "templates" / "index.html"
CACHE_DIR = BASE_DIR / "cache"            # scrape results (per model number)
BATCH_DIR = BASE_DIR / "saved_batches"    # disk backup of every batch
CACHE_DIR.mkdir(exist_ok=True)
BATCH_DIR.mkdir(exist_ok=True)

HOST = os.environ.get("SIGNS_HOST", "127.0.0.1")
PORT = int(os.environ.get("SIGNS_PORT", "8642"))  # if busy, the next free port is used
# Set SIGNS_HEADLESS=0 to see the Playwright browser window while it works
HEADLESS = os.environ.get("SIGNS_HEADLESS", "1") != "0"
CACHE_DAYS = 7

HTML_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-GB,en;q=0.9",
}

log = logging.getLogger("signs")
logging.basicConfig(level=logging.INFO, format="%(asctime)s  %(levelname)s  %(message)s", datefmt="%H:%M:%S")

# Retailers we trust for titles/prices, best first.
RETAILER_RANK = [
    ("currys.co.uk", "Currys"),
    ("ao.com", "AO"),
    ("johnlewis.com", "John Lewis"),
    ("argos.co.uk", "Argos"),
    ("very.co.uk", "Very"),
    ("appliancecity.co.uk", "Appliance City"),
    ("markselectrical.co.uk", "Marks Electrical"),
    ("hughes.co.uk", "Hughes"),
    ("appliancesdirect.co.uk", "Appliances Direct"),
    ("donaghybros.co.uk", "Donaghy Bros"),
    ("sonic-direct.co.uk", "Sonic Direct"),
    ("electricshop.com", "Electric Shop"),
    ("buyitdirect.co.uk", "Buy It Direct"),
]
SKIP_DOMAINS = ("ebay.", "amazon.", "youtube.", "facebook.", "manualslib", "manua.ls", "pdf",
                "google.", "bing.", "duckduckgo.", "pricespy", "idealo", "pricerunner",
                "reddit.", "which.co.uk", "trustpilot", "gumtree", "wikipedia")

BLOCK_MARKERS = ("access denied", "pardon our interruption", "captcha", "cf-chl", "_incapsula_resource",
                 "px-captcha", "request unsuccessful", "are you a robot", "bot detection",
                 "verify you are human", "attention required", "just a moment...")


class Blocked(Exception):
    """The site refused the request (bot protection, rate limit, ...)."""


def norm(s: str | None) -> str:
    return re.sub(r"[^A-Z0-9]", "", (s or "").upper())


# --------------------------------------------------------------------------- #
# HTTP: curl_cffi first, Playwright browser as a fallback
# --------------------------------------------------------------------------- #
_local = threading.local()


def _session():
    if creq is None:
        raise RuntimeError("curl_cffi is not installed - run: pip install -r requirements.txt")
    s = getattr(_local, "session", None)
    if s is None:
        s = creq.Session(impersonate="chrome")
        _local.session = s
    return s


def looks_blocked(text: str) -> bool:
    head = (text or "")[:6000].lower()
    if len(text or "") < 1500 and ("<html" in head or not head.strip()):
        return True  # tiny challenge/interstitial pages
    return any(m in head for m in BLOCK_MARKERS)


class BrowserWorker:
    """One real browser kept open in its own thread (Playwright's sync API is single-threaded).
    Pages are loaded one at a time and share cookies, which keeps repeat lookups quick."""

    def __init__(self):
        self.q: queue.Queue = queue.Queue()
        self.thread: threading.Thread | None = None
        self.lock = threading.Lock()
        self.unavailable: str | None = None

    def get(self, url: str, timeout: float = 90) -> tuple[str, str]:
        if self.unavailable:
            raise Blocked(self.unavailable)
        with self.lock:
            if self.thread is None or not self.thread.is_alive():
                self.thread = threading.Thread(target=self._run, name="browser", daemon=True)
                self.thread.start()
        fut: concurrent.futures.Future = concurrent.futures.Future()
        self.q.put((url, fut))
        return fut.result(timeout=timeout)

    def _launch(self, pw):
        errors = []
        for kw in ({"channel": "chrome"}, {"channel": "msedge"}, {}):
            try:
                return pw.chromium.launch(headless=HEADLESS, **kw)
            except Exception as e:  # that browser isn't installed - try the next
                errors.append(str(e).splitlines()[0])
        self.unavailable = "No browser for Playwright (run: python -m playwright install chromium)"
        raise Blocked(self.unavailable)

    def _run(self):
        from playwright.sync_api import sync_playwright
        pw = browser = ctx = None
        while True:
            url, fut = self.q.get()
            try:
                if ctx is None:
                    pw = sync_playwright().start()
                    browser = self._launch(pw)
                    ctx = browser.new_context(locale="en-GB", viewport={"width": 1366, "height": 900})
                page = ctx.new_page()
                try:
                    page.goto(url, wait_until="domcontentloaded", timeout=45000)
                    try:
                        page.wait_for_selector('script[type="application/ld+json"], a[href*="/products/"], '
                                               'a[href*="/product/"]', state="attached", timeout=8000)
                    except Exception:
                        pass
                    page.wait_for_timeout(400)
                    html = ""
                    for _ in range(3):  # the page may still be redirecting
                        try:
                            html = page.content()
                            break
                        except Exception:
                            page.wait_for_timeout(1000)
                    fut.set_result((page.url, html))
                finally:
                    page.close()
            except Exception as e:
                if not fut.done():
                    fut.set_exception(e)
                for closer in (ctx, browser):
                    try:
                        closer and closer.close()
                    except Exception:
                        pass
                try:
                    pw and pw.stop()
                except Exception:
                    pass
                pw = browser = ctx = None


BROWSER = BrowserWorker()
_curl_blocked_hosts: set[str] = set()   # sites that refused curl this session -> go straight to the browser


def browser_get(url: str) -> tuple[str, str]:
    if not PLAYWRIGHT_OK:
        raise Blocked("Playwright not installed")
    return BROWSER.get(url)


def http_get(url: str, *, browser_fallback: bool = True, referer: str | None = None) -> tuple[str, str]:
    """Return (final_url, html). Raises Blocked / LookupError."""
    reason = ""
    host = urlparse(url).netloc.lower()
    try:
        if browser_fallback and PLAYWRIGHT_OK and host in _curl_blocked_hosts:
            raise Blocked("site blocks curl")
        headers = dict(HTML_HEADERS)
        if referer:
            headers["Referer"] = referer
        r = _session().get(url, headers=headers, timeout=25, allow_redirects=True)
        if r.status_code == 404:
            raise LookupError(f"404 at {url}")
        if r.status_code == 200 and not looks_blocked(r.text):
            return str(r.url), r.text
        reason = f"HTTP {r.status_code}" + (" (site refused automated request)" if looks_blocked(r.text) else "")
        _curl_blocked_hosts.add(host)
    except LookupError:
        raise
    except Exception as e:
        reason = f"{type(e).__name__}: {e}"
    if browser_fallback and PLAYWRIGHT_OK:
        if "site blocks curl" not in reason:
            log.info("  curl blocked (%s) - retrying in browser: %s", reason, url)
        try:
            final, page_html = browser_get(url)
            if not looks_blocked(page_html):
                return final, page_html
            reason += "; browser was refused too"
        except Blocked as e:
            reason += f"; {e}"
        except Exception as e:
            reason += f"; browser error: {e}"
    raise Blocked(reason or "request failed")


# --------------------------------------------------------------------------- #
# Product page parsing (JSON-LD first, then meta tags, then site-specific bits)
# --------------------------------------------------------------------------- #
def _walk(node):
    if isinstance(node, dict):
        yield node
        for v in node.values():
            yield from _walk(v)
    elif isinstance(node, list):
        for v in node:
            yield from _walk(v)


def _types(node) -> list[str]:
    t = node.get("@type", [])
    return [str(x) for x in (t if isinstance(t, list) else [t])]


def _to_price(v) -> float | None:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v) if v > 0 else None
    m = re.search(r"(\d[\d,]*(?:\.\d{1,2})?)", str(v))
    if not m:
        return None
    try:
        f = float(m.group(1).replace(",", ""))
        return f if f > 0 else None
    except ValueError:
        return None


def _offer_price(offers) -> float | None:
    for o in (offers if isinstance(offers, list) else [offers]):
        if not isinstance(o, dict):
            continue
        for key in ("price", "lowPrice", "highPrice"):
            p = _to_price(o.get(key))
            if p:
                return p
        spec = o.get("priceSpecification")
        for s in (spec if isinstance(spec, list) else [spec]):
            if isinstance(s, dict) and _to_price(s.get("price")):
                return _to_price(s.get("price"))
    return None


def _first_image(img) -> str | None:
    if isinstance(img, str):
        return img
    if isinstance(img, list):
        for i in img:
            u = _first_image(i)
            if u:
                return u
    if isinstance(img, dict):
        return img.get("contentUrl") or img.get("url")
    return None


def clean_title(t: str | None) -> str:
    t = htmllib.unescape(t or "")
    t = re.sub(r"\s+", " ", t).strip()
    t = re.sub(r"\s*[|\-–]\s*(Currys|ao\.com|AO|John Lewis(?: & Partners)?|Argos|Very(?:\.co\.uk)?|Appliance City|Marks Electrical)\s*$", "", t, flags=re.I)
    t = re.sub(r"^Buy\s+", "", t, flags=re.I)
    t = re.sub(r"\s*\|\s*.*$", "", t)  # anything else after a pipe
    return t.strip(" -|")


def parse_product(page_html: str, url: str) -> dict:
    """Extract title / price / image from a product page."""
    soup = BeautifulSoup(page_html, "html.parser")
    title = price = image = None

    for s in soup.find_all("script", attrs={"type": re.compile("ld\\+json", re.I)}):
        raw = s.string or s.get_text() or ""
        try:
            data = json.loads(raw)
        except Exception:
            try:  # some sites leave trailing commas / control chars
                data = json.loads(re.sub(r",\s*([}\]])", r"\1", raw.strip()), strict=False)
            except Exception:
                continue
        for node in _walk(data):
            types = _types(node)
            if "Product" in types or "ProductGroup" in types:
                title = title or node.get("name")
                price = price or _offer_price(node.get("offers"))
                if not price and isinstance(node.get("hasVariant"), list):
                    for v in node["hasVariant"]:
                        price = price or (_offer_price(v.get("offers")) if isinstance(v, dict) else None)
                image = image or _first_image(node.get("image"))

    def meta(*names):
        for n in names:
            tag = soup.find("meta", attrs={"property": n}) or soup.find("meta", attrs={"name": n}) \
                or soup.find("meta", attrs={"itemprop": n})
            if tag and tag.get("content"):
                return tag["content"]
        return None

    title = title or meta("og:title", "twitter:title")
    if not title and soup.find("h1"):
        title = soup.find("h1").get_text(" ", strip=True)
    price = price or _to_price(meta("product:price:amount", "og:price:amount", "price"))
    if not price:
        tag = soup.find(attrs={"itemprop": "price"})
        if tag:
            price = _to_price(tag.get("content") or tag.get_text())
    image = image or meta("og:image", "og:image:secure_url", "twitter:image")

    host = urlparse(url).netloc.lower()
    if "currys.co.uk" in host and not price:
        # Currys price block: <span class="value" content="329.00">
        tag = soup.select_one(".prices .value[content], .price .value[content], [data-price]")
        if tag:
            price = _to_price(tag.get("content") or tag.get("data-price"))
        if not price:
            m = re.search(r'"price"\s*:\s*"?(\d+(?:\.\d{1,2})?)', page_html)
            price = _to_price(m.group(1)) if m else None

    if image:
        image = urljoin(url, image.strip())
    return {"title": clean_title(title), "rrp": round(price, 2) if price else None, "image_url": image}


def retailer_name(url: str) -> str:
    host = urlparse(url).netloc.lower()
    for dom, name in RETAILER_RANK:
        if dom in host:
            return name
    return host.replace("www.", "")


def currys_style_title(title: str, source: str) -> str:
    """Currys writes the brand in capitals ("BOSCH Series 2 ..."); copy that for other sources."""
    if not title or source == "Currys":
        return title
    first, _, rest = title.partition(" ")
    if first.isalpha() and len(first) > 1:
        first = first.upper()
    return f"{first} {rest}".strip()


def matches(model: str, *texts: str | None) -> bool:
    key = norm(model)
    return bool(key) and any(key in norm(t) for t in texts if t)


def strip_query(url: str) -> str:
    return url.split("?")[0].split("#")[0]


def pick_links(page_html: str, base: str, pattern: str, model: str) -> list[str]:
    """Product links on a search page whose address contains the model number."""
    found = []
    for m in re.finditer(pattern, page_html):
        u = strip_query(urljoin(base, htmllib.unescape(m.group(0)).replace("\\/", "/")))
        if u not in found and matches(model, u):
            found.append(u)
    return found


# --------------------------------------------------------------------------- #
# Sources (every one must return a product whose title or URL contains the model)
# --------------------------------------------------------------------------- #
def currys_lookup(model: str) -> dict | None:
    search = f"https://www.currys.co.uk/search?q={quote_plus(model)}"
    final, page = http_get(search)
    if "/products/" not in urlparse(final).path:   # no direct redirect -> pick from the results
        links = pick_links(page, final, r"(?:https://www\.currys\.co\.uk)?/products/[^\"'?#\s<>\\]+?\.html", model)
        if not links:
            return None  # Currys doesn't list this model (its search shows other products instead)
        final, page = http_get(links[0], referer=search)
    data = parse_product(page, final)
    data.update(source="Currys", url=strip_query(final))
    return data if matches(model, data["title"], final) else None


def search_engine(query: str) -> list[tuple[str, str]]:
    """(url, result text) pairs from DuckDuckGo, falling back to Bing."""
    results: list[tuple[str, str]] = []
    for ddg in (f"https://html.duckduckgo.com/html/?q={quote_plus(query)}&kl=uk-en",
                f"https://lite.duckduckgo.com/lite/?q={quote_plus(query)}&kl=uk-en"):
        try:
            _, page = http_get(ddg, browser_fallback=False)
            soup = BeautifulSoup(page, "html.parser")
            for a in soup.select("a.result__a, a.result-link"):
                href = a.get("href", "")
                if "uddg=" in href:
                    href = unquote(parse_qs(urlparse(href).query).get("uddg", [""])[0])
                block = a.find_parent(["div", "tr"])
                text = a.get_text(" ", strip=True) + " " + (block.get_text(" ", strip=True) if block else "")
                if href.startswith("http"):
                    results.append((href, text))
            if results:
                return results
        except Exception as e:
            log.info("  DuckDuckGo: %s", e)
    try:
        _, page = http_get(f"https://www.bing.com/search?q={quote_plus(query)}&cc=GB&setlang=en-GB", browser_fallback=False)
        soup = BeautifulSoup(page, "html.parser")
        for li in soup.select("li.b_algo"):
            a = li.select_one("h2 a")
            if not a:
                continue
            href = a.get("href", "")
            if "bing.com/ck/" in href:
                u = parse_qs(urlparse(href).query).get("u", [""])[0]
                if not u.startswith("a1"):
                    continue
                try:
                    href = base64.urlsafe_b64decode(u[2:] + "=" * (-len(u[2:]) % 4)).decode("utf-8", "ignore")
                except Exception:
                    continue
            if href.startswith("http"):
                results.append((href, li.get_text(" ", strip=True)))
    except Exception as e:
        log.info("  Bing: %s", e)
    return results


def _rank(url: str) -> int:
    host = urlparse(url).netloc.lower()
    for i, (dom, _) in enumerate(RETAILER_RANK):
        if dom in host:
            return i
    return len(RETAILER_RANK)


def candidate_urls(query: str, model: str, domain: str | None = None) -> list[str]:
    urls = []
    for url, text in search_engine(query):
        low = url.lower()
        if any(s in low for s in SKIP_DOMAINS) or (domain and domain not in urlparse(low).netloc):
            continue
        if matches(model, url, text) and url not in urls:
            urls.append(url)
    urls.sort(key=_rank)
    return urls


def try_product_urls(urls: list[str], model: str, limit: int = 4) -> dict | None:
    """First page that is a product page for this model, preferring ones with a price."""
    best = None
    for u in urls[:limit]:
        try:
            final, page = http_get(u)
        except Exception as e:
            log.info("  skip %s (%s)", u, e)
            continue
        data = parse_product(page, final)
        if not data["title"] or not matches(model, data["title"], final):
            continue
        data.update(source=retailer_name(final), url=strip_query(final))
        if data["rrp"] and data["image_url"]:
            return data
        best = best or data
    return best


def ao_lookup(model: str) -> dict | None:
    urls = [u for u in candidate_urls(f"{model} site:ao.com", model, "ao.com") if "/product/" in u.lower()]
    return try_product_urls(urls, model, limit=2) if urls else None


def web_lookup(model: str) -> dict | None:
    urls = candidate_urls(f"{model} UK price", model)
    return try_product_urls(urls, model, limit=4) if urls else None


SOURCES = (("Currys", currys_lookup), ("AO.com", ao_lookup), ("Web search", web_lookup))


# --------------------------------------------------------------------------- #
# Images -> base64 data URIs (white background, trimmed, JPEG)
# --------------------------------------------------------------------------- #
def _image_candidates(url: str) -> list[str]:
    c = []
    if "media.currys.biz" in url:
        c.append(url.split("?")[0] + "?$l-large$&fmt=jpg")
    c.append(url)
    return c


def trim_white(im: Image.Image, tol: int = 14, pad: float = 0.02) -> Image.Image:
    bg = Image.new("RGB", im.size, (255, 255, 255))
    mask = ImageChops.difference(im, bg).convert("L").point(lambda v: 255 if v > tol else 0)
    box = mask.getbbox()
    if not box:
        return im
    w, h = im.size
    px, py = int((box[2] - box[0]) * pad), int((box[3] - box[1]) * pad)
    return im.crop((max(0, box[0] - px), max(0, box[1] - py), min(w, box[2] + px), min(h, box[3] + py)))


def image_bytes_to_data_uri(data: bytes) -> str:
    im = Image.open(io.BytesIO(data))
    im.load()
    if im.mode in ("RGBA", "LA", "P", "PA"):
        im = im.convert("RGBA")
        flat = Image.new("RGB", im.size, (255, 255, 255))
        flat.paste(im, mask=im.split()[-1])
        im = flat
    else:
        im = im.convert("RGB")
    im = trim_white(im)
    im.thumbnail((1400, 1400), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=88, optimize=True)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def download_image(url: str, referer: str | None = None) -> str:
    last = None
    for u in _image_candidates(url):
        try:
            headers = {"Accept": "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5",
                       "Accept-Language": "en-GB,en;q=0.9"}
            if referer:
                headers["Referer"] = referer
            r = _session().get(u, headers=headers, timeout=25)
            if r.status_code == 200 and len(r.content) > 500:
                return image_bytes_to_data_uri(r.content)
            last = f"HTTP {r.status_code}"
        except Exception as e:
            last = str(e)
    raise RuntimeError(f"image download failed ({last})")


# --------------------------------------------------------------------------- #
# Lookup orchestration + cache
# --------------------------------------------------------------------------- #
def _cache_path(model: str) -> Path:
    return CACHE_DIR / f"{norm(model)}.json"


def lookup(model: str, force: bool = False) -> dict:
    model = model.strip()
    key = norm(model)
    if not key:
        return {"ok": False, "model": model, "error": "Empty model number"}
    cp = _cache_path(model)
    if not force and cp.exists() and time.time() - cp.stat().st_mtime < CACHE_DAYS * 86400:
        try:
            cached = json.loads(cp.read_text("utf-8"))
            cached["cached"] = True
            return cached
        except Exception:
            pass

    log.info("Looking up %s", model)
    errors, best = [], None
    for name, fn in SOURCES:
        try:
            data = fn(model)
        except Exception as e:
            errors.append(f"{name}: {e}")
            log.info("  %s failed: %s", name, e)
            continue
        if not data:
            errors.append(f"{name}: not listed")
            continue
        if data.get("rrp") and data.get("image_url"):
            best = data
            break
        if best is None or (data.get("rrp") and not best.get("rrp")):
            best = data
        errors.append(f"{name}: {'no price' if not data.get('rrp') else 'no image'}")

    data = best
    if not data:
        return {"ok": False, "model": model, "title": "", "rrp": None, "image": None, "warnings": [],
                "error": "Couldn't find this model online - type the details in. (" + "; ".join(errors) + ")"}

    warnings = []
    if not data.get("rrp"):
        warnings.append("No price found - type the RRP in.")
    image = None
    if data.get("image_url"):
        try:
            image = download_image(data["image_url"], referer=data.get("url"))
        except Exception as e:
            warnings.append(f"Image not downloaded ({e}) - add one manually.")
    else:
        warnings.append("No image found - add one manually.")

    out = {
        "ok": True,
        "model": model,
        "title": currys_style_title(data["title"], data["source"]),
        "rrp": data.get("rrp"),
        "image": image,
        "source": data["source"],
        "url": data.get("url"),
        "warnings": warnings,
        "fetchedAt": int(time.time()),
    }
    if out["title"] and out["rrp"] and image:
        cp.write_text(json.dumps(out), "utf-8")
    log.info("  -> %s | %s | £%s", out["source"], out["title"], out["rrp"])
    return out


# --------------------------------------------------------------------------- #
# Wix listing package: all photos, specs, category - retailer references removed
# --------------------------------------------------------------------------- #
WIX_DIR = CACHE_DIR / "wix"
WIX_DIR.mkdir(exist_ok=True)

RETAILER_RE = re.compile(
    r"\b(currys(?:\s*pc\s*world)?|pc\s*world|team\s*knowhow|knowhow|care\s*(?:&|and)\s*repair|care\s*plan|"
    r"ao\.com|ao\s+care|ao\s+member|john\s+lewis|argos|very\.co\.uk|appliance\s*city|marks\s*electrical|"
    r"hughes|euronics|richer\s*sounds|appliances\s*direct|donaghy|sonic\s*direct|electric\s*shop|"
    r"buy\s*it\s*direct)\b", re.I)
AO_RE = re.compile(r"\bAO\b")  # case-sensitive so "ao" inside words is safe
# spec rows about the retailer's own services, not the product
SERVICE_KEYS = re.compile(r"deliver|install|recycl|collect(?!ion)|return|finance|pay monthly|price promise|"
                          r"stock|availability|review|customer rating|star rating|click\s*&|reserve|basket|^product code$|^item code$|"
                          r"^sku$|catalogue|^code$", re.I)

CATEGORY_RULES = [
    ("Range Cooker", r"range\s*(cooker|oven)"),
    ("American Fridge Freezer", r"american|side[\s-]*by[\s-]*side|french\s*door|multi[\s-]*door"),
    ("Wine Cooler", r"wine\s*(cooler|fridge|cabinet)|beverage\s*(cooler|centre|center)|drinks\s*cooler"),
    ("Fridge Freezer", r"fridge[\s-]*freezer"),
    ("Washer Dryer", r"washer[\s-]*dryer"),
    ("Washing Machine", r"washing\s*machine"),
    ("Tumble Dryer", r"tumble\s*dryer|heat\s*pump\s*dryer|condenser\s*dryer|vented\s*dryer|\bdryer\b"),
    ("Dishwasher", r"dish\s*washer"),
    ("Cooker Hood", r"cooker\s*hoods?|chimney\s*hood|canopy|extractor|\bhoods?\b"),
    ("Microwave", r"microwave"),
    ("Hob", r"\bhobs?\b"),
    ("Built-in Oven", r"built[\s-]*(in|under)|single\s*oven|double\s*oven|\bovens?\b"),
    ("Cooker", r"\bcookers?\b"),
    ("Freezer", r"freezer"),
    ("Fridge", r"fridge|larder|refrigerator"),
    ("Television", r"\btvs?\b|television"),
]
CATEGORIES = [c for c, _ in CATEGORY_RULES]


def _txt(el) -> str:
    return re.sub(r"\s+", " ", el.get_text(" ", strip=True)).strip() if el is not None else ""


def mentions_retailer(s: str) -> bool:
    return bool(RETAILER_RE.search(s or "") or AO_RE.search(s or ""))


def strip_retailer(s: str) -> str:
    s = RETAILER_RE.sub("", s or "")
    s = AO_RE.sub("", s)
    return re.sub(r"\s{2,}", " ", s).strip(" -|,")


def detect_category(title: str, breadcrumb: list[str], specs: list[dict]) -> tuple[str, str]:
    type_values = " ".join(f"{s['value']}" for s in specs if re.search(r"\btype\b|category", s["name"], re.I))
    for label, text in (("title", title), ("breadcrumb", " ".join(breadcrumb)), ("specs", type_values)):
        for cat, pattern in CATEGORY_RULES:
            if text and re.search(pattern, text, re.I):
                return cat, label
    return "", ""


def _best_src(img) -> str | None:
    for attr in ("data-zoom-image", "data-zoom", "data-large", "data-full", "data-src"):
        if img.get(attr):
            return img[attr]
    srcset = img.get("srcset") or img.get("data-srcset")
    if srcset:
        best, best_w = None, -1
        for part in srcset.split(","):
            bits = part.strip().split()
            if not bits:
                continue
            w = int(re.sub(r"\D", "", bits[1]) or 0) if len(bits) > 1 else 0
            if w >= best_w:
                best, best_w = bits[0], w
        if best:
            return best
    return img.get("src")


_IMG_JUNK = re.compile(r"logo|icon|sprite|badge|placeholder|payment|klarna|paypal|trustpilot|rating|stars?[_\-.]|"
                       r"flag|avatar|banner|promo|\.svg|\.gif|pixel|spacer|loader", re.I)
_SIZE_WORDS = ("zoom", "xlarge", "large", "medium", "small", "thumb")


def _img_key(u: str) -> str:
    p = urlparse(u)
    path = p.path.lower()
    if "media.currys.biz" in p.netloc:
        return path.rsplit("/", 1)[-1]
    path = re.sub(r"/(zoom|xlarge|large|medium|small|thumbs?|thumbnails?)/", "/", path)
    path = re.sub(r"[_-](xl|l|m|s|t|large|medium|small|thumb)(?=\.\w+$)", "", path)
    return p.netloc + path


def _img_size_rank(u: str) -> int:
    low = u.lower()
    for i, w in enumerate(_SIZE_WORDS):
        if w in low:
            return i
    return 2


def extract_images(soup, page_html: str, url: str, model: str, ld_images: list[str]) -> list[dict]:
    found: list[str] = []

    def add(u):
        if not u or str(u).startswith("data:"):
            return
        u = urljoin(url, htmllib.unescape(str(u).strip()).replace("\\/", "/"))
        if u.startswith("//"):
            u = "https:" + u
        if u.startswith("http") and not _IMG_JUNK.search(urlparse(u).path):
            found.append(u)

    for u in ld_images:
        add(u)
    host = urlparse(url).netloc.lower()
    if "currys.co.uk" in host:
        pid = re.search(r"-(\d{6,9})\.html", url)
        for i in re.findall(r"https?:\\?/\\?/media\.currys\.biz\\?/i\\?/currysprod\\?/([A-Za-z0-9_\-]+)", page_html):
            if not pid or pid.group(1) in i:
                add(f"https://media.currys.biz/i/currysprod/{i}")
    elif "ao.com" in host:
        for u in re.findall(r"https?://media\.ao\.com/[^\"'\s<>]+?\.(?:jpe?g|png|webp)", page_html, re.I):
            add(u)
    for img in soup.select('[class*="gallery" i] img, [class*="carousel" i] img, [class*="slider" i] img, '
                           '[class*="product-image" i] img, [class*="productimage" i] img, [id*="gallery" i] img, '
                           '[class*="media" i] img'):
        add(_best_src(img))
    og = soup.find("meta", attrs={"property": "og:image"})
    if og and og.get("content"):
        add(og["content"])

    # keep only this product's photos when the page also shows other products
    key = norm(model)
    if "currys.co.uk" not in host:
        own = [u for u in found if key and key in norm(u)]
        if own:
            found = [u for u in found if u in ld_images or u in own]

    best: dict[str, str] = {}
    order: list[str] = []
    for u in found:
        k = _img_key(u)
        if k not in best:
            best[k] = u
            order.append(k)
        elif _img_size_rank(u) < _img_size_rank(best[k]):
            best[k] = u
    out = []
    for k in order[:24]:
        u = best[k]
        kind = "energy" if re.search(r"energy|label|fiche|erp", u, re.I) else "product"
        out.append({"url": u, "kind": kind})
    return out


def _heading_for(el) -> str:
    cap = el.find("caption") if el.name == "table" else None
    if cap and _txt(cap):
        return _txt(cap)[:60]
    h = el.find_previous(["h2", "h3", "h4", "h5", "summary"])
    t = _txt(h)
    return t[:60] if t and len(t) < 60 else "Specifications"


def extract_specs(soup, ld_product: dict | None) -> list[dict]:
    specs: list[dict] = []
    seen: set = set()

    def add(group, name, value):
        name = re.sub(r"\s+", " ", str(name or "")).strip().rstrip(":").strip()
        value = re.sub(r"\s+", " ", str(value or "")).strip()
        if not name or not value or len(name) > 80 or len(value) > 400 or name.lower() == value.lower():
            return
        if mentions_retailer(name) or mentions_retailer(value) or SERVICE_KEYS.search(name):
            return
        sig = (name.lower(), value.lower())
        if sig in seen:
            return
        seen.add(sig)
        specs.append({"group": strip_retailer(group) or "Specifications", "name": name, "value": value})

    if ld_product:
        props = ld_product.get("additionalProperty") or []
        for p in props if isinstance(props, list) else [props]:
            if isinstance(p, dict):
                val = p.get("value")
                if isinstance(val, (list, tuple)):
                    val = ", ".join(map(str, val))
                unit = p.get("unitText") or p.get("unitCode") or ""
                add("Specifications", p.get("name"), f"{val} {unit}".strip() if val is not None else "")
    for table in soup.find_all("table"):
        if table.find_parent(["header", "footer", "nav"]):
            continue
        group = _heading_for(table)
        for tr in table.find_all("tr"):
            cells = tr.find_all(["th", "td"], recursive=False)
            if len(cells) == 2:
                add(group, _txt(cells[0]), _txt(cells[1]))
    for dl in soup.find_all("dl"):
        if dl.find_parent(["header", "footer", "nav"]):
            continue
        group = _heading_for(dl)
        for dt in dl.find_all("dt"):
            dd = dt.find_next_sibling("dd")
            if dd:
                add(group, _txt(dt), _txt(dd))
    for box in soup.select('[class*="spec" i], [id*="spec" i]'):
        if box.find_parent(["header", "footer", "nav"]):
            continue
        group = _heading_for(box)
        for row in box.find_all(["li", "div", "p"]):
            if row.find(["table", "dl", "ul", "ol", "li"]):
                continue
            kids = [c for c in row.find_all(recursive=False) if _txt(c)]
            if len(kids) == 2:
                add(group, _txt(kids[0]), _txt(kids[1]))
    return specs


# --------------------------------------------------------------------------- #
# Product description (for eBay / Wix)
# --------------------------------------------------------------------------- #
# lines about the shop's own services, not the product
_DESC_DROP = re.compile(r"\bour\b|\bwe\b|tech experts?|in[\s-]store|order today|buy now|click here|"
                        r"terms and conditions|t&cs|finance|pay monthly|price promise|available in the uk only", re.I)
_DESC_STOP = re.compile(r"^[_\-=*~\s]{6,}$")


def _clean_line(s: str) -> str:
    s = htmllib.unescape(s or "").replace("\xa0", " ")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _keep_line(s: str) -> bool:
    return bool(s) and not mentions_retailer(s) and not _DESC_DROP.search(s) and len(s) > 2


def _blocks_from_html(el) -> list[dict]:
    """Turn a description element into [{'t': 'h'|'p'|'li', 'x': text}], keeping bold one-liners as headings."""
    el = BeautifulSoup(str(el), "html.parser")
    for bad in el.find_all(["script", "style", "button", "noscript", "iframe", "svg", "img", "video"]):
        bad.decompose()
    for pc in el.select('[class*="product-code" i]'):
        pc.decompose()
    for b in el.find_all(["strong", "b"]):
        b.insert_before("⁣")  # invisible markers around bold text
        b.insert_after("⁤")
    for br in el.find_all("br"):
        br.replace_with("\n")
    for tag in el.find_all(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "ul", "ol", "section"]):
        prefix = "\n##" if tag.name in ("h2", "h3", "h4", "h5", "h6") else ("\n- " if tag.name == "li" else "\n")
        tag.insert_before(prefix)
        tag.insert_after("\n")
    raw = el.get_text("")
    blocks: list[dict] = []
    bold = False  # bold can start on one line and end on the next
    for line in raw.split("\n"):
        plain_chars = 0
        for ch in line:
            if ch == "\u2063":
                bold = True
            elif ch == "\u2064":
                bold = False
            elif not bold and not ch.isspace():
                plain_chars += 1
        stripped = re.sub(r"(?<=[a-z])\u2064(?=[a-z])", " ", line)  # "<b>Range Cooker</b>is" -> "Cooker is"
        stripped = stripped.replace("\u2063", "").replace("\u2064", "")
        if _DESC_STOP.match(stripped) and blocks:
            break  # separator before retailer small print
        kind = "p"
        if stripped.strip().startswith("##"):
            kind, stripped = "h", stripped.strip()[2:]
        elif stripped.strip().startswith("- "):
            kind, stripped = "li", stripped.strip()[2:]
        elif plain_chars == 0 and 2 < len(stripped.strip()) <= 70 and not stripped.strip().endswith((".", ":")):
            kind = "h"
        text = _clean_line(stripped)
        if kind == "h":
            text = text.rstrip(":")
        if not _keep_line(text):
            continue
        if kind == "h" and blocks and blocks[-1]["t"] == "h":
            blocks[-1] = {"t": "h", "x": text}  # two headings in a row: keep the later one
            continue
        blocks.append({"t": kind, "x": text})
    while blocks and blocks[-1]["t"] == "h":
        blocks.pop()
    return blocks


def _blocks_from_text(text: str) -> list[dict]:
    """Plain description text (e.g. JSON-LD) -> paragraphs, with 'X — Y' sentences as bullet points."""
    text = _clean_line(re.sub(r"<[^>]+>", " ", text or ""))
    text = re.sub(r"(?<=[a-z])([.!?])(?=[A-Z])", r"\1 ", text)  # "for you.Flexible" -> "for you. Flexible"
    text = re.split(r"_{6,}|-{6,}", text)[0]
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9])", text) if s.strip()]
    blocks, para = [], []
    for s in sentences:
        if not _keep_line(s):
            continue
        if re.search(r"\s[—–-]\s", s) and len(s) < 140:
            if para:
                blocks.append({"t": "p", "x": " ".join(para)})
                para = []
            blocks.append({"t": "li", "x": s.rstrip(".")})
            continue
        para.append(s)
        if len(para) >= 3:
            blocks.append({"t": "p", "x": " ".join(para)})
            para = []
    if para:
        blocks.append({"t": "p", "x": " ".join(para)})
    return blocks


def extract_description(soup, ld_product: dict | None) -> tuple[list[dict], list[str]]:
    """Returns (description blocks, key feature bullets), retailer wording removed."""
    features: list[str] = []
    for el in soup.select('.key-features-desktop-tab .item-title, .key-features-container .item-title, '
                          '[class*="key-feature" i] li, [class*="keyfeature" i] li, [class*="product-highlights" i] li'):
        t = _clean_line(_txt(el))
        if _keep_line(t) and t not in features and len(t) < 160:
            features.append(t)
    features = features[:10]

    blocks: list[dict] = []
    candidates = []
    pc = soup.select_one('.product-description-container, [class*="product-code" i]')
    if pc is not None:  # Currys: the description sits beside the product code
        candidates.append(pc.find_parent(class_=re.compile("card-body")) or pc.parent)
    for h in soup.find_all(["h2", "h3"]):
        if re.fullmatch(r"\s*(product (information|description|details|overview)|description|overview)\s*", _txt(h), re.I):
            box = h.find_parent(class_=re.compile(r"card|accordion|panel|section", re.I))
            if box is not None:
                candidates.append(box)
    candidates += soup.select('[itemprop="description"], #product-description, #productDescription, '
                              '[class*="product-description" i], [class*="productDescription" i], #description')
    for c in candidates:
        if c is None or c.find_parent(["header", "footer", "nav"]):
            continue
        got = _blocks_from_html(c)
        if sum(len(b["x"]) for b in got if b["t"] != "h") >= 150:
            blocks = got
            break
    if not blocks and ld_product and ld_product.get("description"):
        blocks = _blocks_from_text(str(ld_product.get("description")))
    if not blocks:
        meta = soup.find("meta", attrs={"property": "og:description"}) or soup.find("meta", attrs={"name": "description"})
        if meta and meta.get("content") and len(meta["content"]) > 80:
            blocks = _blocks_from_text(meta["content"])
    # drop a leading heading that is just "Product information" etc.
    blocks = [b for b in blocks if not (b["t"] == "h" and re.fullmatch(r"(product )?(information|description|overview)", b["x"], re.I))]
    return blocks[:60], features


def _spec_pick(specs, *patterns) -> str:
    for pat in patterns:
        for s in specs:
            if re.search(pat, s["name"], re.I):
                return s["value"]
    return ""


def parse_listing(page_html: str, url: str, model: str) -> dict:
    base = parse_product(page_html, url)
    soup = BeautifulSoup(page_html, "html.parser")
    ld_product, ld_images, breadcrumb = None, [], []
    for s in soup.find_all("script", attrs={"type": re.compile("ld\\+json", re.I)}):
        try:
            data = json.loads(s.string or s.get_text() or "", strict=False)
        except Exception:
            continue
        for node in _walk(data):
            types = _types(node)
            if ("Product" in types or "ProductGroup" in types) and ld_product is None:
                ld_product = node
                img = node.get("image")
                for i in (img if isinstance(img, list) else [img]):
                    u = _first_image(i)
                    if u:
                        ld_images.append(u)
            if "BreadcrumbList" in types and not breadcrumb:
                for item in node.get("itemListElement") or []:
                    name = item.get("name") or (item.get("item") or {}).get("name") if isinstance(item, dict) else None
                    if name:
                        breadcrumb.append(htmllib.unescape(str(name)).strip())
    if not breadcrumb:
        nav = soup.select_one('[aria-label*="breadcrumb" i], [class*="breadcrumb" i]')
        if nav:
            breadcrumb = [_txt(a) for a in nav.find_all(["a", "span", "li"]) if _txt(a)][:8]
    breadcrumb = [b for b in dict.fromkeys(breadcrumb) if b.lower() not in ("home",) and not mentions_retailer(b)]

    specs = extract_specs(soup, ld_product)
    description, features = extract_description(soup, ld_product)
    brand = ""
    if ld_product:
        b = ld_product.get("brand")
        brand = (b.get("name") if isinstance(b, dict) else b) or ""
    title = strip_retailer(base["title"])
    brand = str(brand).strip() or (title.split(" ")[0] if title else "")
    category, cat_from = detect_category(title, breadcrumb, specs)

    h = _spec_pick(specs, r"^height\b", r"\bheight\b")
    w = _spec_pick(specs, r"^width\b", r"\bwidth\b")
    d = _spec_pick(specs, r"^depth\b", r"\bdepth\b")
    dims = _spec_pick(specs, r"^dimensions\b", r"dimensions") or (
        " x ".join(f"{k} {v}" for k, v in (("H", h), ("W", w), ("D", d)) if v) if (h or w or d) else "")
    weight = _spec_pick(specs, r"^(product |net |unpacked )?weight\b", r"\bweight\b")

    return {
        "title": currys_style_title(title, retailer_name(url)),
        "brand": brand,
        "rrp": base["rrp"],
        "category": category,
        "categoryFrom": cat_from,
        "breadcrumb": breadcrumb,
        "specs": specs,
        "description": description,
        "features": features,
        "dimensions": dims,
        "weight": weight,
        "images": extract_images(soup, page_html, url, model, ld_images),
    }


def save_listing_image(data: bytes, path: Path) -> tuple[int, int]:
    """Save as a Wix-friendly JPEG on white, max 2000px. Returns (width, height)."""
    im = Image.open(io.BytesIO(data))
    im.load()
    if im.mode in ("RGBA", "LA", "P", "PA"):
        im = im.convert("RGBA")
        flat = Image.new("RGB", im.size, (255, 255, 255))
        flat.paste(im, mask=im.split()[-1])
        im = flat
    else:
        im = im.convert("RGB")
    im.thumbnail((2000, 2000), Image.LANCZOS)
    im.save(path, "JPEG", quality=92, optimize=True)
    return im.size


def _fetch_image_bytes(url: str, referer: str | None) -> bytes:
    last = None
    for u in _image_candidates(url):
        try:
            headers = {"Accept": "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5"}
            if referer:
                headers["Referer"] = referer
            r = _session().get(u, headers=headers, timeout=25)
            if r.status_code == 200 and len(r.content) > 500:
                return r.content
            last = f"HTTP {r.status_code}"
        except Exception as e:
            last = str(e)
    raise RuntimeError(last or "download failed")


def slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (s or "").lower()).strip("-")[:60] or "product"


def build_listing(model: str, url: str | None = None, force: bool = False) -> dict:
    key = norm(model)
    if not key:
        return {"ok": False, "error": "No model number on this sign."}
    folder = WIX_DIR / key
    pkg_path = folder / "package.json"
    if not force and pkg_path.exists():
        try:
            cached = json.loads(pkg_path.read_text("utf-8"))
            if not url or strip_query(url) == cached.get("sourceUrl"):
                return cached
        except Exception:
            pass

    url = (url or "").strip()
    if url and not url.lower().startswith(("http://", "https://")):
        return {"ok": False, "error": "The product page link must start with https://"}
    if not url:
        found = lookup(model)
        url = found.get("url") or ""
        if not url:
            return {"ok": False, "error": "Couldn't find the product page. Paste the Currys link above and press Fetch."}

    log.info("Wix listing for %s from %s", model, url)
    try:
        final, page = http_get(url)
    except Exception as e:
        return {"ok": False, "error": f"Couldn't open the product page ({e}). Try again, or paste a different link."}
    data = parse_listing(page, final, model)
    warnings = []
    if not matches(model, data["title"], final):
        warnings.append("The model number isn't in this page's title - check it's the right product.")

    # download every photo now (thumbnails + zip are then instant)
    if folder.exists():
        for old in folder.glob("*.jpg"):
            old.unlink()
    folder.mkdir(parents=True, exist_ok=True)

    def grab(item_n):
        n, item = item_n
        try:
            path = folder / f"{n:02d}.jpg"
            w, h = save_listing_image(_fetch_image_bytes(item["url"], final), path)
            return dict(item, file=path.name, w=w, h=h)
        except Exception as e:
            log.info("  image %s failed: %s", item["url"], e)
            return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        got = [g for g in pool.map(grab, enumerate(data["images"], 1)) if g]
    images = [g for g in got if min(g["w"], g["h"]) >= 250 or g["kind"] == "energy"]
    for g in got:
        if g not in images:
            (folder / g["file"]).unlink(missing_ok=True)
    if not images:
        warnings.append("No photos could be downloaded - use the sign photo or save them from the product page.")
    if not data["specs"]:
        warnings.append("No specifications found on this page.")
    if not data["category"]:
        warnings.append("Category not recognised - pick one.")

    pkg = {
        "ok": True, "model": model, "key": key, "sourceUrl": strip_query(final), "source": retailer_name(final),
        "slug": slugify(f"{data['brand']} {model}"), "warnings": warnings, "fetchedAt": int(time.time()),
        **{k: v for k, v in data.items() if k != "images"},
        "images": [{"file": g["file"], "kind": g["kind"], "w": g["w"], "h": g["h"]} for g in images],
    }
    pkg_path.write_text(json.dumps(pkg), "utf-8")
    log.info("  -> %d photos, %d specs, category %s", len(images), len(pkg["specs"]), pkg["category"] or "?")
    return pkg


# --------------------------------------------------------------------------- #
# Web app
# --------------------------------------------------------------------------- #
app = FastAPI(title="Appliance Crush UK - Shop Sign Maker")
BATCH_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


@app.get("/")
def index():
    return FileResponse(TEMPLATE, media_type="text/html", headers={"Cache-Control": "no-store"})


@app.get("/api/health")
def health():
    return {"ok": True, "curl_cffi": creq is not None, "playwright": PLAYWRIGHT_OK}


@app.post("/api/lookup")
def api_lookup(payload: dict = Body(...)):
    model = str(payload.get("model", "")).strip()
    if not model:
        raise HTTPException(400, "model is required")
    try:
        return lookup(model, force=bool(payload.get("force")))
    except Exception as e:
        log.exception("lookup crashed")
        return {"ok": False, "model": model, "error": f"{type(e).__name__}: {e}", "warnings": []}


@app.post("/api/image-url")
def api_image_url(payload: dict = Body(...)):
    url = str(payload.get("url", "")).strip()
    if not url.lower().startswith(("http://", "https://")):
        raise HTTPException(400, "Enter a full image URL starting with http:// or https://")
    try:
        return {"image": download_image(url)}
    except Exception as e:
        raise HTTPException(502, str(e))


@app.get("/api/batches")
def list_batches():
    items = []
    for p in BATCH_DIR.glob("*.json"):
        try:
            b = json.loads(p.read_text("utf-8"))
            items.append({"id": b.get("id", p.stem), "name": b.get("name", p.stem),
                          "updatedAt": b.get("updatedAt", int(p.stat().st_mtime * 1000)),
                          "count": len(b.get("signs", []))})
        except Exception:
            continue
    items.sort(key=lambda b: b["updatedAt"], reverse=True)
    return items


def _batch_path(batch_id: str) -> Path:
    if not BATCH_ID.match(batch_id):
        raise HTTPException(400, "bad batch id")
    return BATCH_DIR / f"{batch_id}.json"


@app.get("/api/batches/{batch_id}")
def get_batch(batch_id: str):
    p = _batch_path(batch_id)
    if not p.exists():
        raise HTTPException(404, "not found")
    return JSONResponse(json.loads(p.read_text("utf-8")))


@app.put("/api/batches/{batch_id}")
def put_batch(batch_id: str, batch: dict = Body(...)):
    p = _batch_path(batch_id)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(batch), "utf-8")
    tmp.replace(p)
    return {"ok": True}


@app.delete("/api/batches/{batch_id}")
def delete_batch(batch_id: str):
    p = _batch_path(batch_id)
    if p.exists():
        p.unlink()
    return {"ok": True}


WIX_KEY = re.compile(r"^[A-Z0-9]{1,40}$")
WIX_FILE = re.compile(r"^\d{2}\.jpg$")


@app.post("/api/wix")
def api_wix(payload: dict = Body(...)):
    model = str(payload.get("model", "")).strip()
    try:
        return build_listing(model, payload.get("url") or None, force=bool(payload.get("force")))
    except Exception as e:
        log.exception("wix listing crashed")
        return {"ok": False, "error": f"{type(e).__name__}: {e}"}


@app.get("/api/wix/{key}/img/{name}")
def api_wix_image(key: str, name: str):
    if not WIX_KEY.match(key) or not WIX_FILE.match(name):
        raise HTTPException(400, "bad path")
    p = WIX_DIR / key / name
    if not p.exists():
        raise HTTPException(404, "not found")
    return FileResponse(p, media_type="image/jpeg")


@app.get("/api/wix/{key}/images.zip")
def api_wix_zip(key: str, sel: str = "", slug: str = "product"):
    if not WIX_KEY.match(key):
        raise HTTPException(400, "bad key")
    folder = WIX_DIR / key
    pkg = json.loads((folder / "package.json").read_text("utf-8")) if (folder / "package.json").exists() else {}
    kinds = {i["file"]: i["kind"] for i in pkg.get("images", [])}
    wanted = [f for f in sel.split(",") if WIX_FILE.match(f)] or sorted(kinds)
    slug = slugify(slug)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        n = 0
        for f in wanted:
            p = folder / f
            if not p.exists():
                continue
            if kinds.get(f) == "energy":
                z.write(p, f"{slug}-energy-label.jpg")
            else:
                n += 1
                z.write(p, f"{slug}-{n:02d}.jpg")
    return Response(buf.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{slug}-photos.zip"'})


def port_is_free(host: str, port: int) -> bool:
    """True if nothing is listening on the port and Windows lets us bind it
    (Windows reserves some port ranges for Hyper-V/WSL - binding those fails with WinError 10013)."""
    import socket
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        if s.connect_ex((host, port)) == 0:
            return False  # another program answers on this port
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        if sys.platform == "win32" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            s.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            s.bind((host, port))
            return True
        except OSError:
            return False


def pick_port(host: str, preferred: int) -> int:
    for port in list(range(preferred, preferred + 40)) + [0]:
        if port == 0:  # nothing free nearby: let Windows choose any free port
            import socket
            with socket.socket() as s:
                s.bind((host, 0))
                return s.getsockname()[1]
        if port_is_free(host, port):
            return port
    return preferred


def main():
    import uvicorn

    port = pick_port(HOST, PORT)
    if port != PORT:
        print(f"\n  Port {PORT} is in use by another program - using {port} instead.")
    url = f"http://{HOST}:{port}"
    print(f"\n  Appliance Crush UK - Shop Sign Maker\n  Open {url} in Chrome or Edge (opening automatically)\n"
          f"  Playwright fallback: {'on' if PLAYWRIGHT_OK else 'off (pip install playwright)'}\n"
          f"  Close this window to stop the app.\n")
    if os.environ.get("SIGNS_NO_BROWSER") != "1":
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()
    uvicorn.run(app, host=HOST, port=port, log_level="warning")


if __name__ == "__main__":
    main()
