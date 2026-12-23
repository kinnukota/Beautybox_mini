# BeautyPOD SmartBox for Windows

Staff kiosk for a beauty RFID box. It runs on this PC in Microsoft Edge or Chrome. It does not need Android.

The app stays on this computer only (`127.0.0.1`). Catalogue, settings, and photos are saved under `data\`.

## What you need

- Windows
- [Node.js 18 or newer](https://nodejs.org)

Check the install:

```bat
node -v
```

## Run it

1. Open the project folder `D:\BeautyPOD-SmartBox`.
2. Double-click `start.bat`.

The first run installs packages, then opens the kiosk. The window that stays open is the server. Leave it open while you use the app.

If port 8787 is already taken, the server moves to the next free port and prints the address, for example:

```text
BeautyPOD SmartBox  http://127.0.0.1:8787
```

### From a terminal

```bat
cd /d D:\BeautyPOD-SmartBox
npm install
npm start
```

`npm start` opens the app. `npm run dev` starts the server without opening a browser. Then go to the address printed in the terminal.

Stop the app by closing that terminal window, or press `Ctrl+C` in it.

## Customer screen

The home screen is the Beauty Box banner. Plug in the same USB reader used by RFID Reader Demo (`04D8:033F` or `04D8:003F`) and close that demo program so Windows can give the reader to SmartBox.

The app learns the tags in the box, then watches them. When a product is taken out and its tag is missing for about 2.5 seconds:

1. The screen shows the product name, category, price, saved product photo (or a photo placeholder), and a payment QR.
2. With Razorpay turned on in Settings, the thank-you screen appears when Razorpay marks the payment paid, then the home screen returns on its own.
3. With only a UPI id, the customer pays from the QR and taps **Payment received**. **Not a sale** clears the QR if the product was not taken to buy.
4. Putting the product back before payment also returns to the home screen.
5. After payment is confirmed, stock for that product decreases by one. Products with zero stock cannot start another checkout.

Tags from the RFID project are added to the catalogue the first time SmartBox starts.

## Sign in

On the Beauty Box screen, click **Smart Hub**.

| Field | First login |
| --- | --- |
| User name | `staff` |
| Password | `smartbox` |

Change the user name and password under **Settings → Staff login**.

## Use the box

- **Dashboard** shows what is in the box, the value in INR, the last product added, and the last product removed.
- **Catalogue → Add product** registers a tag: EPC, name, category, price, stock quantity, and an optional photo. Stock starts at one for existing catalogue entries and new products; update it while editing a product as needed.
- **Event log** lists inserts, removals, unknown tags, and payments. Export with **CSV** or **JSON**.
- **Settings** holds the UPI id, Razorpay keys, webhook, store and box ids, and backup / restore.

A new tag that is not in the catalogue shows a banner on the dashboard. Use **Register** on that banner. On the kiosk home screen, **Register tag** opens staff login and carries the EPC into the dashboard registration prompt.

## RFID reader

Plug the reader into this PC.

On the Dashboard, click the reader status pill to connect using the selected reader mode. In HID keyboard mode, the pill explains that the reader listens automatically and no connection step is needed.

| Mode | When to use it |
| --- | --- |
| HID keyboard | Default. The reader types the EPC and presses Enter. No extra connect step. |
| Raw HID (RapidRadio) | Reader Diagnostics → **Connect reader**. Use Edge or Chrome. |
| Serial | Same **Connect reader** button when the mode is not raw HID. Pick the baud rate in Settings first. |

Reads that are not the configured EPC length (24 hex characters for a 96-bit tag) are ignored.

Without a reader, open **Reader**, click **Demo EPC**, then **Present**. **Remove** starts the absence timer (5 seconds by default). After that, the product counts as taken out.

## Payments and webhook

- **Direct UPI:** enter a UPI id in Settings. A removal shows a QR for the product price. The app does not confirm that the customer paid.
- **Razorpay:** turn on Razorpay UPI, save the key id and key secret, then **Check keys**. To confirm payments by webhook, also save the Razorpay webhook signing secret in the Razorpay payment settings and configure the Razorpay event `payment_link.paid` to call `/api/payments/razorpay/webhook`. Without a signing secret, SmartBox uses Razorpay status polling.
- **Outgoing webhook:** every insert and removal, plus each confirmed payment, is sent as JSON to the URL in **Settings → Webhook**. Payment events include the amount paid and remaining stock. Use **Send test webhook** to check the URL.
- Razorpay's callback needs a public HTTPS URL routed to this PC. SmartBox itself listens only on `127.0.0.1`; configure a reverse proxy to expose only `/api/payments/razorpay/webhook` and keep the rest of the app private. Razorpay signing secrets are encrypted with the Windows login and are excluded from backups.

## Backup

**Settings → Data → Back up** saves the catalogue and settings to a JSON file. Photos, event history, and secrets are not in that file. **Restore** loads a backup from this app.

## Tests

```bat
npm test
```
