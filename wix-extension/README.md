# Wix Auto-Fill (Chrome extension)

Fills a Wix Stores product from the Shop Sign Maker in one click, then imports the photos you pick.

## Install (once)
Double-click **install-extension.bat** in the shop-sign-maker folder and follow the 3 steps it shows
(Developer mode → Load unpacked → paste the folder path). Chrome only allows true one-click installs
for extensions published on the Chrome Web Store.

After you update the app, open `chrome://extensions` and press the ↻ reload arrow on Wix Auto-Fill.

## Use it
1. Start the Sign Maker (**start.bat**). The extension reads your saved batches from it.
2. In Wix open **Store Products → + New Product** (or open an existing product).
3. Click **⚡ Auto-fill from Sign Maker** (bottom right) or the extension's toolbar icon.
4. Pick a sign from a batch, or type a model number and press **Get**.
5. Check the values (price, RRP, ribbon…), then press **Fill all fields**.
   It fills: name, description, price, strikethrough price (RRP), SKU, shipping weight, brand,
   ribbon, category and a “Specifications” info section. Each one gets a ✓, or a ⚠ with a **Copy**
   button so you can paste it in yourself.
6. **Photos come last.** Tick the stock photos you want (the numbers are the order in Wix; the
   first is the main photo) and press **Import**. Photos you left out in the Sign Maker start unticked.
7. It then asks whether to stay open for **real photos**. Say yes, drop your own photos in, press
   **Import**.
8. Check the page and press Wix's **Save**. The extension never saves for you.

## Good to know
- Nothing leaves your computer except into the Wix page you have open. The extension only talks to
  the Sign Maker on `127.0.0.1` (ports 8642-8681) and to `manage.wix.com`.
- Category: it ticks an existing Wix category with the same name. If there isn't one, create it in
  Wix once (Store Products → Categories) and it will be found next time.
- If Wix changes its page and a field stops filling, that field shows ⚠ with a Copy button; the rest
  still fill.
- If photos can't be imported automatically, press **Save photos** and drag them into Wix's
  Images box.
