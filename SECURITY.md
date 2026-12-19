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

## Reporting a problem

Please don't open a public issue for a security problem. Email the maintainer privately with the steps to reproduce it, and allow time for a fix before telling anyone else.
