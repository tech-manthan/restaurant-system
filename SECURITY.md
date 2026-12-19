# Parosa security review

This review was done on December 18, 2026. It tested Parosa the way an attacker would, against a local copy and a local Docker copy only, never against anything public. Every problem found was fixed and has its own test, so the same hole can't quietly come back.

## How it was tested

- **Cross-restaurant sweep** (`apps/api/test/security.sweep.test.ts`). The test builds two restaurants. Logged in as restaurant A, it calls every staff route the API has, with every id that belongs to restaurant B, which comes to over 3,000 requests. After each request it checks that B's data never shows up in the reply and that nothing in B's database changed. The harness was checked by planting a missing tenant filter on purpose, and the sweep caught it.
- **Auth and roles.** The same sweep calls every route with no login, a forged login, a login signed with the wrong key and a login meant for another purpose. It also calls the sensitive routes with the kitchen role.
- **Junk input.** Every route gets malformed ids, huge numbers, wrong types and empty bodies. None may cause a server error.
- **Targeted tests** (`apps/api/test/security.fixes.test.ts`). These cover each finding below, plus payment tampering, injection and QR guessing.
- **Dependencies.** `pnpm audit` was run across the whole workspace.
- **Secrets.** The repository, its full git history and the Docker build context were searched for keys, passwords and env files.

## Findings

| # | What was found | How bad | What fixed it | Test |
|---|---|---|---|---|
| F1 | A login kept working after the person was switched off, demoted or changed their password, and after the restaurant was suspended. A sacked cashier's phone stayed logged in for up to 12 hours. | High | Each login carries a token version. Every request checks the person and the restaurant in the database and takes the role from there. Changing the password or role, or switching the person off, raises the version, which ends all their old logins. | F1 (4 tests) |
| — | Production could start with the example `APP_SECRET`, which would let anyone forge an owner login, or with mock payments switched on, which would mark orders paid with no money taken. | High | In production the server refuses to start with a placeholder, `dev-only…` or short secret (under 32 characters). It also refuses mock payments unless `ALLOW_MOCK_PAYMENTS=true` is set on purpose. | `config.test.ts` |
| F2 | The kitchen and order live stream took the staff login in its address. Addresses end up in server logs, proxies and browser history. | Medium | The app now asks for a two-minute stream ticket and opens the stream with that. A ticket can't be used as a login, and a login can't be used as a ticket. | F2 |
| F3 | There was a limit per network address, but none per account, so a slow password-guessing run could carry on forever. | Medium | Ten wrong passwords for one login in 15 minutes lock that login for the rest of the window. Logins for unknown emails take the same time as real ones, so timing doesn't reveal which emails exist. | F3 |
| F4 | Pages had no content security policy and could be framed by another site, which opens the way to clickjacking. | Medium | Every page now has a strict CSP, `X-Frame-Options: DENY`, `nosniff` and a same-origin referrer policy. API replies are marked not to be cached, and HSTS is sent when served over https. | F4 |
| F5 | Logo, cover and dish picture links accepted any scheme (`javascript:`, `http:`), and the cover link could break out of its CSS and restyle the guest menu. | Low–Medium | Picture links must be https and contain no quotes, brackets or spaces. The guest menu also quotes the link in CSS and drops any that fail the check, including old saved ones. | F5, `website.test.ts` |
| F6 | A cashier could cancel a bill that had already been paid. That is a known way for staff to pocket cash. | Medium | Only a manager or owner can cancel a paid order. The payment is then marked refunded, so it shows up in the books. | F6 |
| F7 | The guest's public bill link returned internal restaurant and order ids. | Low | The public bill now returns only the bill itself. | F7 |
| F8 | The links behind QR codes and guest orders had no rate limit. They are 96–144 random bits, so they can't be guessed, but nothing slowed down an attempt. | Low | The six public lookups are limited to 120 a minute per address, and the stream to 60. | QR test |
| F9 | Malformed ids or dates in a route (for example a broken uuid) caused a 500 error and a noisy log. | Low | Database input errors now come back as 400, and a missing linked record as 404. | sweep junk test |
| F10 | On self-hosted Docker, the licence check's public key could be swapped through an environment variable to accept self-made licences. | Low | The key is now baked into the image at build time and preferred over the environment. The licence is checked again every hour. Self-host code can still be edited by whoever runs it, so this only stops the easy swap, not a determined copier. | `licence.test.ts` |
| F11 | `pnpm audit` found 28 known holes (21 high, 7 moderate), all in the desktop app's build tools (`tar`, `glob`, `minimatch`, `semver`), none in anything the server ships. | Low | The root `package.json` pins fixed versions. `pnpm audit` now reports no known holes. | `pnpm audit` |
| F12 | The Docker build context let in `apps/web/.env.*` files. They only hold placeholder addresses, but a real secret put there later would have reached the image. | Low | `.dockerignore` now leaves out every `.env` file except `.env.example`. | build-context scan |

## Checked and found sound

- **Restaurant isolation.** No route leaked or changed another restaurant's data, in the sweep or in the targeted tests.
- **SQL and other injection.** Every query is parameterised. Probes in ids, searches, names and notes were stored and returned as plain text.
- **XSS in menu items, names and notes.** React escapes all text, and nothing uses `dangerouslySetInnerHTML`. Script typed into a dish name or note is shown as text.
- **CSRF.** Logins are bearer tokens sent in a header and there are no login cookies, so another site can't make requests as a logged-in person.
- **Payment tampering.** Prices and totals are always worked out on the server from the menu, whatever the guest's phone sends. Razorpay callbacks and webhooks must carry a valid signature for that restaurant's own secret. A webhook whose amount doesn't match is refused, and a replayed payment changes nothing.
- **Delivery webhooks.** They are signed with a time stamp, refused when older than five minutes, and each platform order becomes only one Parosa order.
- **File uploads.** There are none. Pictures are links, and request bodies are capped at 256 KB.
- **Secrets.** No real key, password or private key is in the repository or its history. The only Razorpay ids are the `rzp_test_XXXX` placeholder and a fake id in a test. Razorpay secrets that restaurants save are encrypted with `APP_SECRET`.

## Risks closed on December 19, 2026

The first review left three risks open. All three were then fixed, and each fix is tested in `apps/api/test/risks.test.ts` and `apps/web/test/risks.test.tsx`.

| # | Risk | What fixed it |
|---|---|---|
| R1 | **Loyalty phone numbers weren't checked.** A guest or cashier could collect points on someone else's number, and staff could spend a regular's points on another bill. | Points can only be spent with a six-digit code texted to the guest's phone (`OTP_MODE`), entered for each use. Points earned on a number nobody has checked wait as pending points until the guest checks it, at the till or from their order page. Each code is stored only as a keyed hash, lasts 10 minutes, works once, and dies after 5 wrong tries. A number can be sent 3 codes in 15 minutes, a restaurant 60 an hour. A live server refuses to show or fake a code. |
| R2 | **Offline bills could be backdated by up to 14 days.** | Each time a till is online it gets an offline pass signed by the server. An offline bill must fall inside the time its pass was the device's newest. A forged pass, or one from another device or restaurant, is refused. Bills that fall outside their pass, have no pass, arrive more than 4 hours late (a setting), skip or reuse one of the device's bill numbers, or are priced differently, are saved but wait under **Offline bills**. A manager keeps each one or rejects it, and rejecting cancels the bill and marks its money as owed back. The hard limit is now 7 days. |
| R3 | **A self-host licence key could be copied to many servers, and couldn't be withdrawn.** | Licences now check in with the Parosa licence server every 6 hours for a signed 7-day lease that names one install. The licence server refuses a key already active on another server, an install running more restaurants than it paid for, and a withdrawn licence, and the lease's terms override the key's. Until the first check-in, or once the lease runs out, the install runs the free core only. A short outage doesn't stop a restaurant mid-service. |

### What still can't be fully stopped

- A self-hosted copy runs code that its owner controls. Someone who edits the code can remove the licence check, or copy a whole database to clone an install. The check-in stops sharing one key between servers and allows a licence to be withdrawn, but no code-side check can stop a determined copier. That is true of any self-hosted software.
- An offline bill can still be dated anywhere inside the time the device was offline, normally under 24 hours, because a till with no internet has nothing else to go by. Bills outside that window, or synced late, go to a manager.
- `--offline` licences, for restaurants with no internet, never check in, so they keep the old limits.

## Round two: a deeper attack, December 19, 2026

The second review went after Parosa the way a skilled attacker would, still only against a local copy. It tried:

- chained attacks from a low role toward the owner;
- requests fired at the same instant to beat limits and double-spend;
- abuse of business rules;
- token tricks and mass assignment;
- SSRF and denial of service;
- the offline and delivery paths;
- the desktop and phone apps;
- the Docker setup.

Every finding below has its test in `apps/api/test/security.round2.test.ts`, `apps/desktop/test/hardening.test.mjs` or the phone apps' `test/config.test.mjs`.

| # | What was found | How bad | What fixed it |
|---|---|---|---|
| S1 | Parosa trusted every `X-Forwarded-For` header. Anyone could send a made-up address with each request and slip past every per-address limit: logins, QR and guest link lookups, coupon checks and codes. | High | `TRUST_PROXY` now defaults to off, so the connection's own address counts. Behind a load balancer you name its hop count or addresses. `TRUST_PROXY=true` (trust anyone) is refused at startup. |
| S2 | An owner whose restaurant joined a group with a code became an owner of the whole group. They could see every other outlet's sales, push menus to them, make join codes and remove outlets. | High | Joining now hands the restaurant to the group's owners without making the joining owner a group owner. That owner can also take the restaurant back out (**Leave the group**), which switches off the group's logins there. |
| S3 | A cashier could record any tip up to ₹1 lakh, and the tip payout then shares that money out of the till. | Medium | Tips over a limit (₹2,000 by default, in settings) need a manager. Tips on cancelled orders are refused. A payout now holds new tips back while it runs, so it can't mark tips paid that it didn't count. |
| S4 | Requests sent at the same moment got past two limits: 40 login tries at once all counted as tries before the 10-try lock, and a burst of loyalty code requests sent more texts than the 3 allowed. | Medium | Each login try is written down before the password is checked, so a burst counts in full. A refused try doesn't stretch the lock, or someone could keep a login locked forever. Code sending counts and saves under one database lock. |
| S5 | One manager could reset another manager's password and work under their name, and could add new managers. | Medium | Managers look after waiters, cashiers and kitchen staff. Adding or changing managers is the owner's. |
| S6 | One bill could be big enough (₹1 crore or more) that the day's report totals ran past the database's 32-bit number range and the reports stopped working. A large chain over a quarter would have hit the same limit. Add-ons sent twice were charged twice. | Medium | Bills are capped at ₹1 crore. Report totals are added up in 64-bit, and a report covers at most a year. Each add-on counts once. |
| S7 | Live order screens stay open, so one address could open thousands and hold the server's connections. | Medium | One address may hold 30 live screens at once. |
| S8 | The desktop app could be started as a plain Node.js runtime, or with Node options and a debugger attached. That would let another program use the signed Parosa app to run its own code. Dev tools were on in release builds. A build-check setting could run code in a packaged app. New windows, redirects and frames weren't held to the same rules as the main window. | Medium | Electron fuses switch off run-as-Node, `NODE_OPTIONS` and the inspector, check the app's files and load them only from the packaged archive. Dev tools are off in packaged builds, and the build check works only unpackaged. Every window gets the same locked-down settings. Redirects, frames, webviews and permission checks are all refused. |
| S9 | Android backups (`allowBackup`) would copy the staff app's login to another device. | Medium | Backups are off in both phone apps. WebView debugging is off by setting, not only by default. |
| S10 | A stolen login stayed good until it expired, up to 12 hours. | Low | **Sign out everywhere** ends every login a person has. |
| S11 | The Docker app container could write to its own files and gain extra privileges. | Low | The container now runs read-only, with no Linux capabilities and `no-new-privileges`. It still runs as the unprivileged `node` user. |

### Attacks that held

- **Token tricks:** `alg: none`, a token signed with the development default secret, a live-stream ticket or offline pass used as a login, and a 100 KB token were all refused.
- **Races:** 10 cash payments fired at one bill took exactly one, with one invoice. 8 orders racing for a one-use coupon got it once. 6 payments of one split part took one. Offline bills and delivery orders sent twice at once made one order.
- **Business rules:** zero, negative and part quantities were refused, as were prices, totals and a "paid" status sent by the client. A coupon can't take a bill below zero, and discounts are locked once payment or a split starts.
- **Mass assignment:** extra fields (plan, status, tenant id, token version, ids) on the restaurant, staff and menu writes were dropped.
- **Denial of service:** deeply nested JSON was refused, bodies are capped at 256 KB, lists in requests have limits, and no regular expression has nested repeats that could be made to run for ever.
- **SSRF:** the server never fetches a link a user typed. Pictures and website links are only shown in the browser. The only outbound calls go to addresses set in the server's own settings (Razorpay, WhatsApp, text gateway, delivery platforms, licence server), and to network printers on private addresses at ports 9100 to 9109, which is off on the cloud by default.
- **Webhooks:** Swiggy and Zomato webhooks are checked with a timing-safe signature and a 5-minute window, and a platform order only ever makes one Parosa order. Razorpay callbacks were covered in the first review.
- **Desktop and phone apps:** the desktop preload exposes only printing and the version number. The print handler checks that the call came from the app's own page and allows only private printer addresses. The `app://` file handler can't be walked out of its folder. The staff phone app speaks plain http only to a server on a private network address, and the guest app only https.
- **Dependencies:** `pnpm audit` found no known holes.

### What couldn't be tested here

- **Docker image:** the full image couldn't be built in this cloud machine (its network blocks the package download), so the container settings were checked by reading them.
- **Phone apps:** the Android and iOS apps need an Android SDK and a Mac to build and test on a device.

## Live orders over WebSockets, December 19, 2026

The WebSocket channel added for live orders was checked the same way as the rest. It is tested in `apps/api/test/live.test.ts`.

- **Login:** a socket needs the same two-minute ticket as the event stream. A login token, a forged token or a missing ticket is refused before the connection upgrades. The login is checked at connect and again every minute, so a switched-off person is cut off.
- **Cross-site hijacking:** a staff socket opened from another website's page is refused (`Origin` must be Parosa's site, the same server or one of its apps), on top of needing a ticket.
- **Isolation:** a staff socket gets only its own restaurant's events, and a guest socket only its own order's status. Order links, guest names and phone numbers are never sent.
- **Flooding:** messages over 1 KB from a client close the socket. Upgrades are rate limited, and WebSockets and event streams share the cap of 30 open connections per address. Dead sockets are found by ping and closed.

## Reporting a problem

Please don't open a public issue for a security problem. Email the maintainer privately with the steps to reproduce it, and allow time for a fix before telling anyone else.
