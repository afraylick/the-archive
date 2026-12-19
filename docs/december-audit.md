# Archive review, December 19, 2026

## What was verified locally

The production build ran on Node 24 with Next.js 16.5.3. The full npm audit returned zero known vulnerabilities after the dependency refresh. All 162 Node tests passed. Lint and production compilation passed, and 41 build traces passed the private-file check. The local backup manifest matched all 92 files including 86 recordings after testing. The Debian VM was checked for SSH reachability only.

Browser checks used headless Chromium over loopback HTTPS with a separate temporary archive, generated audio and 40 initial tracks. Widths were 1366 and 375 CSS pixels. No horizontal document overflow was observed on the checked pages. Browser testing used an isolated test certificate. Separate curl checks validated local CA trust and IP login, with both proposed Host values tested on loopback.

| Area | Checks and changes |
| --- | --- |
| Login and session | HTTPS redirects, cookie attributes, rejected host and cross-origin requests, private directory, clearer network failures, safe return destination. |
| Library | Search, default filters hiding all results, show-all recovery, rating persistence, like/unlike, comment, note save, play and pause. Save requests now preserve click order for ratings, likes and comments. |
| Focused player | Play, pause, stop, keyboard handling, named star buttons and return link. Metadata and waveform load separately. |
| Upload | Generated WAV, MP3, M4A, AIFF, FLAC, OGG and AAC files in one batch at each width. Changing the remembered archive in a second tab was simulated before submit. Both requests retained the original target. Invalid audio and ZIP signatures were rejected in route tests. Header checks cannot certify a complete or safe file. |
| Collections | Chat, reordering and add-song picker. Reordering reads indexed metadata. Private access, deletion and version boundaries have route tests. |
| Administration | Opened the members page and all seven management sections at both widths. Account roles, quota, trash, permanent deletion and interrupted operations were tested with fixtures. No destructive operation was run on the real library. |
| Deployment | Caddy configuration validation, isolated HTTPS, login and redirects. Updater success, no-op, failed build, failed backup and failed health check were simulated. Backup file copying and verification ran on real temporary files. |

## Local measurements

Run `node --expose-gc scripts/benchmark-library.cjs` for disposable synthetic fixtures. These are uncompressed response bytes, excluding waveform, audio, session and transport. Timings are single-machine route measurements with a substituted session. The synthetic records have no tags or comments, so actual response sizes depend on content.

| Recordings | Previous full metadata sent to focused player | New focused response | Upload tag choices |
| ---: | ---: | ---: | ---: |
| 100 | 58,381 B | 598 B | 46 B |
| 1,000 | 585,781 B | 598 B | 46 B |
| 5,000 | 2,937,781 B | 598 B | 46 B |

The ordinary library still needs its metadata. At 1,000 songs a warm library request took 5.78 ms and a focused request took 0.40 ms in the sample. The benchmark requests the legacy full endpoint first, which can warm the index. Do not interpret its first metadata request as a cold process start.

## SQLite rehearsal

The offline converter read a verified local backup. All 86 recording objects, individual metadata reads and waveform values matched the original. The 91 other files matched by hash. Tests used synthetic data for interrupted batches, a stopped-service backup, reverse export with a newer rating, and explicit waveform removal. The browser checks ran against both storage formats.

Run `node scripts/benchmark-storage.cjs` for synthetic rating edits with 1,000 recordings and 4,000 samples per recording. After one warm-up, the median of nine handler calls with a substituted session was 398.00 ms for JSON and 0.53 ms for SQLite on this Mac. These exclude browser, network and production disk latency. The response-size comparison above used the legacy store.

## Remaining constraints

- The production host, credentials, storage mount, signing secret, remote backup, DNS, firewall, Proxmox routing, and real Cloudflare tunnel remain unverified. Complete the [deployment checklist](redeployment.md) before opening the site to friends. No Cloudflare Access enrollment is planned. Rate-limit the public login and use unique passwords.
- Actual Safari and Android codecs, background playback, long files, high concurrency, maximum-size uploads, and service recovery after VM power loss require device or deployment testing. This review does not certify every individual interaction or provide a penetration-test guarantee.
- One writer per archive remains essential. SQLite covers recordings and waveform samples. Accounts, archive permissions, playlists, messages and settings still use separate files. Cross-file operations do not share a database transaction.
- The updater keeps the active release, two managed rollback releases and ten verified metadata snapshots. Separate media backups are required. Monitor free space and keep separate off-VM backups. The first installation needs an explicit storage and credential check. The updater requires the release to be present on the trusted main branch.
