# Parosa

Parosa is one codebase for running restaurants: QR menu ordering, POS billing, a live kitchen screen, UPI/card payments through Razorpay, GST invoices, staff accounts and reports.

It runs two ways from the same code:

- **Hosted (SaaS):** many restaurants on one server. Each one signs up, gets its own space at `/r/<their-name>` and its own settings.
- **Self-hosted:** a restaurant runs it on its own server with Docker. A signed licence key unlocks the paid modules.

Every restaurant space can be shaped to fit it: modules are switched on or off per restaurant, and branding, GST rules, invoice numbering, ordering rules, payment keys and staff roles are all per-restaurant settings. Nothing is forked per customer.

## What's in the MVP

| Area | What works |
| --- | --- |
| Guest QR menu | Table QR codes open a branded menu at `/r/<slug>/t/<table>`. Guests search, filter veg, pick add-ons, add kitchen notes, place the order and follow it live. Takeaway uses `/r/<slug>`. |
| Payments | UPI and card through Razorpay Checkout, verified on the server by signature and by webhook. Cash, card and UPI at the counter. A test-mode checkout (`PAYMENTS_MODE=mock`) lets you try the whole flow with no keys. Optional "pay before the kitchen sees it". |
| POS | Counter, table and takeaway orders with add-ons, live totals and payment. |
| Kitchen display | `/kitchen`: live New / Preparing / Ready columns, chime for new orders, late tickets highlighted. |
| Menu | Categories, dishes, prices, per-dish GST rate, veg/non-veg, photos, add-ons, sold-out toggle. |
| Tables | Tables with printable QR sheets; a code can be replaced if a photo of it leaks. |
| GST invoices | Tax invoice or bill of supply, CGST/SGST split, prices with or without tax, rounding, numbers per financial year (`INV/2026-27/0001`). Guests can open and save their bill. |
| Staff | Owner, manager, cashier, kitchen and waiter roles. |
| Reports | Sales, orders, average order, GST, payment methods, top dishes, busy hours, sales by day. |
| Settings | Branding (name, colour, logo, cover), GST, invoice prefix and footer, ordering rules, modules, Razorpay keys (stored encrypted), staff. |
| Live updates | Postgres LISTEN/NOTIFY to WebSockets (with Server-Sent Events as the fallback), so several servers can share one database. |

Planned modules are already in the module registry (Settings › Modules shows them as coming soon) so they plug in as switches: inventory, table layout and call-waiter, split bills, Swiggy/Zomato sync, offline billing, loyalty, coupons, feedback, WhatsApp bills, multi-outlet, recipe inventory, supplier POs, reservations, shifts and tips, AI insights, printers and hardware, website builder, Tally/Zoho export.

## Layout

```
packages/shared   money, GST maths, module registry, settings schema, order rules (used by API and web)
apps/api          Fastify + PostgreSQL API, migrations, seed, licence tool
apps/web          React + Vite web app (staff screens and guest pages)
```

## Run it locally

Needs Node 20+, pnpm 10 and PostgreSQL 14+.

```bash
pnpm install
createdb restaurant                       # or point DATABASE_URL at any empty database
pnpm migrate
pnpm seed                                 # demo restaurant "Spice Route"
pnpm dev                                  # API on :8080, web on :5173
```

Open http://localhost:5173 and sign in with restaurant `spice-route`, `owner@spiceroute.test`, password `spiceroute123`. The seed also adds `kitchen@spiceroute.test` and `cashier@spiceroute.test` with the same password. Open Tables & QR codes to get a table's menu link.

The API reads settings from environment variables (see `.env.example`). Defaults suit local development: database `postgres://postgres@localhost:5432/restaurant`, payments in test mode.

Tests (the API tests create and drop their own throwaway databases):

```bash
TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres pnpm test
pnpm typecheck
```

## Run it with Docker

```bash
cp .env.example .env      # set POSTGRES_PASSWORD, APP_SECRET and PUBLIC_URL
docker compose up -d --build
docker compose exec app node dist/seed.js     # optional demo restaurant
```

The app listens on port 8080 (change `APP_PORT`). It applies database migrations on start (set `AUTO_MIGRATE=false` to run `node dist/migrate-cli.js` yourself). Put it behind HTTPS (Caddy, Nginx or a cloud load balancer) and set `PUBLIC_URL` to the public address, because table QR codes use it.

### Self-host licences

With `DEPLOY_MODE=selfhost` and no licence, the core runs (QR ordering, POS, kitchen display) for one restaurant. A licence unlocks the other modules and sets how many restaurants the server may hold.

```bash
pnpm issue-licence keygen                                  # once, by the vendor; keep the private key safe
LICENCE_PRIVATE_KEY=... pnpm issue-licence issue "Spice Route Pvt Ltd" 1 2027-12-31             # checks in, one server
LICENCE_PRIVATE_KEY=... pnpm issue-licence issue "Hill Dhaba" 1 2027-12-31 --offline            # never checks in
DATABASE_URL=<licence server db> pnpm issue-licence revoke lic_0123abcd "refunded"               # withdraw a licence
```

Put the printed key in the customer's `.env` as `LICENSE_KEY`, and bake the vendor's public key into their image (see Security notes).

Licences check in by default. The install sends its licence, a random install id and its number of restaurants to `LICENSE_SERVER_URL` every 6 hours, and gets a signed lease that lasts 7 days. Until the first check-in, and once a lease runs out, the install runs the free core only. The licence server refuses a key already active on another server, an install running more restaurants than it paid for, and a withdrawn licence.

The licence server is the same Parosa API with `LICENSING_PRIVATE_KEY` set to the vendor's private key: it then serves `POST /api/licensing/checkin`. Use `--offline` only for a restaurant with no internet; such a licence can't be withdrawn or kept to one server.

## Payments with Razorpay

1. Keep `PAYMENTS_MODE=mock` to try everything with a simulated checkout.
2. To use Razorpay, set `PAYMENTS_MODE=razorpay` and use **test** keys (`rzp_test_...`) from the Razorpay dashboard until you're ready to go live.
3. Keys can be platform-wide (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`) or per restaurant (Settings › Payments, saved encrypted with `APP_SECRET`).
4. Add a webhook in Razorpay pointing to `https://<your-domain>/api/webhooks/razorpay/<slug>` for `payment.captured`, `order.paid` and `payment.failed`, with the same webhook secret.

Amounts are always computed on the server from the menu; the browser's prices are never trusted.

## Phone and desktop apps

All three apps carry the same web app inside them, built for their use, so every module works in them the moment it works on the web. Each app talks to the Parosa cloud by default (`VITE_API_BASE` in `apps/web/.env.guest`, `.env.staff`, `.env.desktop`; the address there is a placeholder until the cloud has its real domain), and staff can sign in to a restaurant's own server instead.

| App | Folder | What it is |
| --- | --- | --- |
| **Parosa** (guests) | `apps/mobile-guest` | Android and iOS. Scan the table's QR code or open a restaurant's link, then the usual menu, ordering, payment and bill. A restaurant on its own server is opened only after the guest says yes once. |
| **Parosa Staff** (waiters, cashiers, managers) | `apps/mobile-staff` | Android and iOS. Sign in with the server, restaurant and login; POS, floor, kitchen and back office as on the web. Plain http is allowed only for a server on the restaurant's own network. |
| **Parosa desktop** | `apps/desktop` | Windows, macOS and Linux (Electron). The staff app in its own window, a full-screen kitchen mode (Ctrl+K), and direct printing to network thermal printers and cash drawers from the computer, even on the cloud plan. |

Build them:

```bash
# phone apps (needs Android Studio for Android, Xcode on a Mac for iOS)
cd apps/mobile-guest && pnpm sync && npx cap open android
cd apps/mobile-staff && pnpm sync && npx cap open ios
python3 scripts/app-icons.py apps/mobile-guest apps/mobile-staff   # Parosa icons and splash

# desktop
cd apps/desktop && pnpm start        # run it
cd apps/desktop && pnpm dist         # installers for this computer's system
```

The API allows these apps' origins (`APP_ORIGINS`, default `capacitor://localhost,https://localhost,app://parosa`) and nothing else from other origins. Logins travel in the Authorization header, never cookies. Publishing to the Play Store and App Store needs the restaurant's own developer accounts and signing keys.

## Restaurant website

Turn on **Website builder** and fill in **Website**: headline, about, cover and gallery photos, opening hours, address, map, phone and social links, with three looks (classic, bold, minimal). The page lives at `/s/<restaurant-address>`, shows the live menu with prices and sold-out dishes, an "Open now" badge, and Order online / Book a table buttons when those modules are on. Every link and photo must be `https://`; text is shown as text, never as HTML. Pointing a custom domain at the page is a hosting step for later.

## Tally and Zoho Books

Turn on **Tally/Zoho export** and open **Accounting export** to download GST invoices for any range up to a year:

- **Tally Prime** XML: one Sales voucher per invoice, debiting cash, card, UPI, Razorpay, delivery-platform or debtor ledgers and crediting sales, CGST, SGST and round off. Import it in Tally under Import > Vouchers.
- **Zoho Books** CSV for Sales > Invoices > Import, one row per dish.
- **GST summary** CSV: taxable value and tax by day and rate, for the B2C part of a GST return.

Ledger names are set per restaurant to match its books. CSV cells that start like a formula are made safe for spreadsheets.

## Insights

Turn on **AI insights** for an **Insights** page built from the restaurant's own paid orders, computed on its own server with nothing sent anywhere:

- **Menu engineering**: each dish sorted by popularity against margin (popular and profitable, popular with a low margin, profitable but rarely ordered, neither). With recipe-linked inventory on, margins use real ingredient cost and dishes over 35% food cost are flagged with the price that brings them back.
- **Price and menu ideas** per dish, rounded to ₹5, offered as suggestions to check.
- **Busy hours** by weekday and hour, the quietest trading slots, a 7-day forecast from the same weekdays, and dishes up or down 30% or more against the week before.

## Printers, cash drawer and kitchen tablets

Turn on **Printers & hardware** to add printers for bills and kitchen tickets:

- **Through the browser**: any printer, using the print window with a 58 or 80 mm slip layout.
- **USB or Bluetooth from Chrome**: ESC/POS thermal printers through Web Serial, with no extra software.
- **Network printers** (port 9100): the server prints directly when Parosa runs inside the restaurant (`DEPLOY_MODE=selfhost`, or `LAN_PRINTING=true`). Only private addresses (10.x, 172.16-31.x, 192.168.x) and ports 9100-9109 are accepted, and the hosted cloud never opens these connections.
- Kitchen printers can print a ticket for every POS order, bill printers can print when payment is taken, and a cash drawer plugged into a bill printer opens for cash payments.
- **Kitchen stations** split dishes by menu section (say the bar sees only drinks). Each kitchen tablet picks its station, and can stay awake and go full screen.

## Several outlets

Turn on **Multi-outlet** and the owner gets an **Outlets** page.

- **Start a group** with the restaurant you're in, then **open new outlets** (each gets its own address, staff and data, with the same owner email and password), or **bring in an existing restaurant** with a one-time join code its owner enters. Join codes are stored hashed and expire after 7 days.
- **Overview** adds up sales, orders, average bill, open orders and low stock across outlets, with the top dishes, for any range up to 92 days.
- **Central menu** starts from one outlet's menu or from scratch, and **Send to outlets** adds, updates and removes dishes in the outlets you pick. Outlets keep their own sold-out switches, and a price an outlet sets for itself stays unless you reset prices.
- **Switch to it** moves the owner between outlets without signing in again. Only the group's owner logins can see the group; managers and other restaurants can't.
- On self-host, each outlet counts toward the licence's restaurant limit.

## Offline billing

Turn on **Offline billing** and the POS keeps a copy of the menu, tables and tax rules on the device, and a service worker keeps the app itself loadable with no internet.

- When the connection drops, **Send to kitchen** offers to save the bill on the device, with how it was paid and whether the food is already served. A bar at the top shows how many bills are waiting.
- Bills sync by themselves when the connection is back (and every 30 seconds), through `POST /api/offline/sync`. Each bill carries its own key, so a bill sent twice is saved once.
- The server prices every bill again from the menu and keeps the time it was made, so reports land on the right day. A total that differs from what the till charged is flagged on the order.
- Only cashiers and managers can record a payment; bills older than 14 days or dated in the future are refused and stay on the device with the reason.

## Swiggy and Zomato orders

Turn on the **Swiggy/Zomato sync** module, then open **Delivery** and connect each platform with its store id. Parosa shows a webhook address and a secret once; the platform posts orders there.

- Each platform has an adapter in `apps/api/src/delivery/adapters.ts` that turns its webhook into one normalised order and turns kitchen status changes into the platform's accept, food-ready and reject calls.
- Swiggy and Zomato only open their partner APIs to approved partners, so the field names in those adapters are a draft. Confirm them against the partner docs once approved; nothing else needs to change.
- `DELIVERY_MODE=mock` (the default) takes orders in for real but sends nothing back. Managers can send themselves test orders from the Delivery page. Set `DELIVERY_MODE=live` with `SWIGGY_API_BASE` / `ZOMATO_API_BASE` and a saved partner API token to call the platforms.
- Webhooks must carry `x-parosa-timestamp` (unix seconds) and `x-parosa-signature`, the hex HMAC-SHA256 of `<timestamp>.<raw body>` with the channel's secret. Signatures older than five minutes are refused, and a platform order id is only ever turned into one Parosa order.
- Orders arrive paid at the platform's prices. Under GST section 9(5) the platform pays the tax, so the bill carries none unless a restaurant turns that off in Settings › Ordering.
- Platform dishes match your menu by saved mapping or exact name; unmatched ones still reach the kitchen by name and are listed under **Match dishes**.

## Live orders and pop-up alerts

Staff screens (dashboard, POS, orders, floor, bookings, kitchen) and the guest's order page get live updates over a WebSocket:

- `GET /api/ws?ticket=...` for staff. The app first swaps its login for a two-minute ticket (`POST /api/stream/ticket`), so the login never goes in an address.
- `GET /api/public/orders/<token>/ws` for a guest's own order.

Every staff screen in a browser tab shares one connection. The app sends `ping` every 20 seconds and the server answers `pong`. The server also pings and closes a socket that stops answering. Dropped connections reconnect with a growing wait. If a WebSocket can't connect twice in a row (an old proxy, a strict network), the app switches to the event stream (`/api/stream`, `/api/public/orders/<token>/stream`), which carries the same events. Behind nginx or another proxy, pass the `Upgrade` and `Connection` headers through for `/api/ws` and `/api/public/orders/*/ws`.

Events carry only what a screen needs: the order's number, table, source, status and payment status. A call from a table carries its kind, a booking request its party size, and low stock the item's name. Guests get only their own order's status. Nothing personal goes over the wire.

The same events drive pop-up alerts (toasts) on staff screens:

- new QR and delivery orders;
- orders ready or cancelled, and orders paid;
- tables calling for a waiter, the bill or water;
- booking requests and cancellations;
- low stock, for managers.

The kitchen screen pops up every order it has to cook. Guests see their order move along and get "Your order is ready". Sound is off until someone taps **Sound on** on that device (kitchen screen header, or the staff menu), and the choice is saved per device.

Toasts are also how the rest of the app answers:

- **Changes:** saves and changes say Saved or Removed, and actions say what they did (Order #12 sent to the kitchen, Payment recorded, Clocked in, Coupon applied, Stock updated).
- **Failures:** a refused request shows the server's reason, and a lost connection says so.
- **Offline sync:** offline sync results show, including bills held for a manager.
- **Session:** signing in and out show a toast. An ended session shows one on the sign-in page.

In code, call `toast.success / error / warning / info` from `apps/web/src/lib/toast.ts`. `api()` takes `ok: "..."` for a success message, `ok: false` for none and `quiet: true` when the screen shows the problem itself.

## Security notes

The full findings report is in [SECURITY.md](SECURITY.md).

- `APP_SECRET` signs staff logins and encrypts stored Razorpay secrets. In production the server refuses to start with a placeholder, `dev-only…` or under-32-character secret.
- In production the server also refuses `PAYMENTS_MODE=mock` unless `ALLOW_MOCK_PAYMENTS=true` is set on purpose, for a demo.
- Every request checks the person and the restaurant in the database. Switching someone off, changing their role or changing a password ends their old logins at once.
- Ten wrong passwords for one login in 15 minutes lock that login for the rest of the window.
- The live order stream and WebSocket open with a short-lived ticket, never with a login in its address. Staff sockets only open from Parosa's own site, the same server, or its apps (`APP_ORIGINS`). They take no client message bigger than 1 KB, recheck the login every minute and close when it ends. One address may hold 30 live connections, WebSockets and event streams together.
- Each restaurant's data is scoped by tenant in every query, and a test sweeps every staff route with another restaurant's ids.
- Guests only see their own order, through an unguessable link. Public lookups, login, signup, guest ordering and payment endpoints are rate limited.
- Loyalty points can only be used with a one-time code texted to the guest's phone (`OTP_MODE`). Points earned on a number nobody has checked wait until the guest checks it.
- Each time a till is online it gets a signed offline pass. Offline bills must fall inside the time their pass was current, keep the device's bill numbers in order and arrive within a few hours; any that don't wait for a manager under **Offline bills**.
- Set `TRUST_PROXY` only when Parosa sits behind a reverse proxy or load balancer, to its hop count or addresses, so visitors can't fake their address to get past rate limits.
- Picture links must be https. Pages carry a strict content security policy and can't be framed.
- Self-host images bake in the licence public key with `--build-arg LICENSE_PUBLIC_KEY=...`, and the licence is checked again every hour.
- Network printing to the LAN is off unless `LAN_PRINTING=true`, and only private addresses on ports 9100–9109 are allowed.
