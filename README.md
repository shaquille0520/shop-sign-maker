# Appliance Crush UK – Shop Sign Maker

Makes A4 shop signs laid out like `shop signs.docx`: one appliance per page, ready to laminate.

## Download
On the GitHub page press the green **Code** button, then **Download ZIP**. Unzip it and follow the steps below. To update later, download the ZIP again and copy your `cache` and `saved_batches` folders across if you want to keep them.

## Start it (Windows)
1. Install Python 3.10 or newer from https://www.python.org/downloads/ and tick **"Add python.exe to PATH"**.
2. Unzip this folder anywhere, for example `Desktop\shop-sign-maker`.
3. Double-click **start.bat**. The first run installs everything (1–3 minutes); after that it opens in a few seconds.
4. Your browser opens at http://127.0.0.1:8642 (if that port is busy it picks the next free one and shows the address in the black window). Leave the black window open while you use it. Close it to stop.

## Make signs
- Paste model numbers, one per line. You can add your own sale price and RRP after commas:
  ```
  DWK65DK60B
  BHCA66341BBH, 139.99
  MC55240DES, 219.99, 260
  ```
- Press **Generate signs** (or Ctrl+Enter). Each sign fills in from Currys. If Currys fails, it tries AO.com, then other UK shops.
- Click any title, price or condition on the sign to change it. Click the photo to replace it, drop a file on it, or press Ctrl+V to paste one.
- Use **Print all signs**. Choose A4 paper, Margins Default or None, Scale 100%.

## Wix listings
Press **Wix listing** under any sign. The app opens the product page it found (usually Currys) and collects:
- the product name, category (range cooker, American fridge freezer, fridge, etc.), SKU, prices, discount, ribbon, weight and dimensions, each with a **Copy** button
- every specification, with Currys/AO names, delivery, installation, Care & Repair and other retailer-service rows removed. Untick any you don't want, then **Copy formatted** and paste into a Wix "Additional info section".
- all the product photos as Wix-ready JPEGs. Click to include or leave out, then **Download selected (.zip)**.

The **Description** is pulled from the product page too (Currys "Product information", or AO's description), with retailer wording, installation small print and "our Tech experts" lines removed. **Copy formatted (Wix)** pastes it into Wix with its headings. The **Open on Currys** link takes you to the original page.
If it can't find the page, paste the Currys link into the box at the top and press **Fetch**.

## eBay descriptions
Scroll to the bottom of the same **Wix / eBay listing** window.
- **eBay title** is filled in for you (with the condition added when it fits) and counts up to eBay's 80-character limit.
- The **description box** holds the site description. Edit it freely: start a line with `## ` for a heading, `- ` for a bullet point, and leave a blank line between paragraphs. **Reset text to site description** puts the original back.
- **Condition notes** are for this one item (marks, missing parts, what you tested). They appear in a highlighted box under the condition.
- Tick or untick key features, specifications (the ticked rows above), the condition box and your shop footer. The preview on the right updates as you type.
- Open **Shop info footer and header** once to set your shop name, header colour and a footer (delivery, collection, warranty, returns). It is saved and added to every listing.
- **Copy HTML code**, then in eBay's description editor switch to the **HTML** tab and paste. Or use **Copy formatted** to paste straight into the normal editor, or **Download .html** to keep a copy.

The HTML has no scripts and no links, so it follows eBay's active-content rules and reads well on phones. Signs fetched before this update have no description yet: press **Re-fetch** in the listing window.

## Wix Auto-Fill extension (Chrome)
Fill a Wix product straight from your signs: double-click **install-extension.bat** once, then on a
Wix product page click **⚡ Auto-fill from Sign Maker**. It fills the name, description, prices,
SKU, weight, brand, ribbon, category and specs, then lets you pick which photos to import, and
stays open for your own real photos if you want. Keep the Sign Maker running while you use it.
Details: `wix-extension/README.md`.

## Pricing rules (when you don't type a price)
| RRP | Sale price |
|---|---|
| £900 and over | £689.99 |
| £400 – £899.99 | 16% off, rounded down to .99 |
| under £400 | 18% off (at least £20 off), rounded down to .99 |

No price goes above £689.99. To change any of these, edit the `PRICING` block near the top of the script in `templates/index.html`.

## Where things are saved
- `saved_batches\` – every batch, saved automatically (it's in your browser storage too)
- `cache\` – lookups, so the same model is instant for 7 days (**Re-scrape** skips the cache)

## If a lookup fails
Some shops refuse automated requests now and then. When every source fails, the sign still appears with the model number as its title. Click the title and prices to type them in, then drop, paste or link a photo. Use **Re-scrape** to try again later.
