# Peero

Peero shares files, plain text and web links between two browsers over an ordered WebRTC data channel. It runs from a static site with no application backend, accounts, analytics, signaling service or TURN relay. Peero defaults to local network discovery on every deployment.

## Pair two devices

1. Open the deployed HTTPS site on **Device A**. Use a trusted local network that allows devices to reach each other. For separate networks, select **Different networks?** before sharing the invitation. Enter a trusted STUN server on each device when prompted.
2. On **Device B**, open Peero, choose the **Device B** tab and select **Scan invite code**. Allow camera access and point the camera at the first device’s QR code. You can also use a phone’s camera app to open the invite directly.
3. On **Device A**, select **Scan reply code** and scan the QR code displayed on Device B. Click either code to enlarge it.

WebRTC needs both devices to exchange session descriptions. The second scan carries the answer back to the original tab. If either camera is unavailable, copy that link through a private channel. Use **Paste invite link** on Device B, then **Paste reply** on Device A in the original tab. Keep both tabs open and awake.

Only exchange links with a trusted peer. Links contain temporary connection credentials and may expose network addresses. The pairing data travels in the URL fragment, which browsers omit from HTTP requests. Peero removes the fragment on load. Reload both devices and generate fresh codes after an update. A copied link may remain in clipboard history or the app used to send it.

## Share

Chat shows local previews of JPEG, PNG, GIF, WebP and AVIF files under 50 MiB when the browser can display them. Tap a preview to enlarge it or download the original. Files streamed directly to disk skip in-memory previews on the receiving device. Paste a screenshot into the message field to review it before sending. Use **Latest** to return to recent messages after scrolling up.

- Drop files onto the connected page or choose them with the paperclip. Peero offers files one at a time in each direction. You can still chat while a transfer is pending.
- Send messages of up to 4,000 UTF-16 code units. On desktop, Enter sends and Shift+Enter inserts a newline. Standalone HTTP and HTTPS links have an explicit open action.
- Files smaller than 50 MiB arrive automatically while they fit in the 100 MiB memory budget for received files. Use **Save file** before leaving. Saving a copy keeps the original available in the tab.
- For files of 50 MiB or more, or when the next file would exceed the memory budget, choose **Accept & save** and select a destination, or **Decline**. Use desktop Chrome or Edge over HTTPS on the receiving device. If the browser lacks the save picker, Peero skips the file and keeps the connection open.
- Streaming has no Peero file size cap. Allow enough disk space, including temporary storage. The receiver requests 1 MiB at a time in 16 KiB messages, waiting for each write before requesting more. Either side can cancel during transfer. Speed and remaining time are estimates.
- **Delivered** acknowledges receipt in memory. **Saved by peer** confirms the destination stream closed successfully. Peero does not scan files. Only accept files from trusted sources.
- Each direction allows 1,000 items per session.
- Refreshing ends the session and clears the local view. Interrupted transfers cannot resume.

## Develop and deploy

Use Node.js 24 and npm. Run `npm ci` and `npm run dev` for local development. Use two tabs at the same local address to test pairing. A localhost QR link cannot reach your computer from a phone.

### Test on a phone with a Quick Tunnel

Run `npm run dev:tunnel` on your computer. The first run downloads a checksum-verified Cloudflare client to the npm project cache. No account, domain or manual certificate installation is required. Set `CLOUDFLARED_PATH` to use your own executable.

1. Open the **computer** link printed by the command. Its loopback address works only on this computer.
2. Scan the invitation with your phone. The QR code opens the temporary public HTTPS site. Keep both devices on the same local network for WebRTC.
3. Scan the reply on the computer. Press Ctrl+C in the terminal when finished.

Anyone with the public URL can load the built app until the command stops. Only generated assets and the app icon are served. Pairing data stays in URL fragments and transfers use WebRTC. Source edits rebuild automatically. Refresh both tabs to pick up changes and pair again.

[Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) are for development. Each run creates a new URL. If the phone cannot resolve the hostname after a minute, check whether its network allows `trycloudflare.com`.

### Optional STUN server

Peero has no default ICE server. Choose **Different networks?** on Device A and enter a trusted STUN address such as `stun:host.example:3478` (replace the example with your server). Share the new invite. Device B enters its own trusted server when opening, scanning or pasting the invite. The servers can differ. The app keeps the choice in memory for that pairing and never puts the server address in the link. The link fragment requests the mode but cannot specify a server.

STUN helps each browser discover its public network address. The selected server sees that address and the pairing links may contain it. Messages and files travel directly between devices. TURN relays are unsupported, so some networks cannot connect. The development tunnel is independent of this setting.

### Troubleshoot direct connections

LAN-only mode is the default. To return from **Different networks?**, choose **Use local network only** on the first device. Scan the new invite and reply. This mode skips STUN and advertises only private IPv4 and local mDNS host candidates over UDP. The public tunnel can still serve the app. A wired computer and a phone on Wi-Fi can use this mode if the router allows traffic between them.

In LAN-only mode, scan the reply with Device A as usual. If the devices are still waiting five seconds after Device B generates its reply, Device B automatically starts checking the connection in the other direction. Select **Connect from here** on Device B to start those checks sooner. Keep both tabs open until connected.

Connection errors summarize the routes and WebRTC connectivity checks observed by each browser. These are counts, not network addresses. If neither side receives checks, check that both devices are on the main network and have local network access. A firewall, VPN or guest network can prevent direct pairing. Peero has no relay.

### Deploy

Run `npm run build` and serve the contents of `dist/` on a static HTTPS host. A subdirectory works with a trailing slash. Serve the HTML with revalidation and allow long-lived caching for hashed assets. Keep camera access enabled for the site. No environment variables are required.

Pairing requires WebRTC data channels, `Promise.withResolvers()`, `AbortSignal.timeout()` and native `Uint8Array` Base64 and hex methods (`toBase64`, `fromBase64`, `toHex` and `fromHex`). QR scanning also requires camera access. If a scan stalls, enlarge the QR code on the other device, keep the white border visible, and move back until the camera focuses. Peero reads the full camera frame locally. If pairing fails, check camera and local network permissions or try a different network. VPNs, firewalls, browser privacy restrictions and guest Wi-Fi can prevent local discovery. Without relays, connections across separate networks are unreliable.

## Verify

`npm test` builds the site and runs independent headless browser tests. Install Microsoft Edge or set `BROWSER_CHANNEL=chrome` for an installed Chrome browser. The tests use two independent browser contexts, a mobile viewport, a simulated camera, real WebRTC, a byte comparison of a downloaded file, and drag and drop. Screenshots go to `.test-output/`. Run `npm run lint` to check the project with ESLint and `npm run lint:fix` to apply automatic fixes. Use tabs for code indentation as configured in `.editorconfig`.

The suite covers overlapping camera requests, wrong link types, mobile landscape layout, simultaneous transfers, session limits and a disconnect during the final disk save. The streaming test substitutes a browser-private file handle for the native save dialog and verifies a transfer larger than 100 MiB byte for byte. Before releasing to a new device combination, test both pairing directions over HTTPS on physical devices. Check camera focus, manual link exchange, the native save dialog and disconnection.

## Source

- `src/main.js` coordinates pairing and page state.
- `src/pairing/connection.js` manages WebRTC connection state, timeouts and disconnection.
- `src/ui/dialog.js` handles dialogs, link entry and camera permissions.
- `src/pairing/pair.js` creates WebRTC peers, gathers ICE candidates and draws QR codes.
- `src/pairing/codec.js` packs the 128-bit session ID, pairing mode and message type into the link fragment. It stores standard SHA-256 fingerprints as 32 bytes, compresses the remaining SDP with a shared DEFLATE dictionary and validates incoming links. Both directions enforce the same limits of 32 KiB for SDP, 3,500 characters for the encoded payload and 4,096 characters for the full link.
- `src/pairing/network.js` selects LAN candidates and summarizes connectivity checks.
- `src/ui/scanner.js` uses native QR detection first. It loads the ZXing WebAssembly fallback from `src/ui/decoder.js` if detection is unavailable, fails or misses three times.
- `src/chat/share.js` handles messages and channel events.
- `src/chat/composer.js` handles drafts, file selection, pasting and drag and drop.
- `src/chat/chat.js` renders message actions, file details, timestamps and image previews.
- `src/chat/transfers.js` handles file offers, flow control, saving and cancellation.
- `index.html` and the styles in `src/styles/` define the responsive interface. `src/style.css` imports the component styles.

## License

Peero is licensed under the [Apache License, Version 2.0](LICENSE).
Third-party libraries, icons and fonts retain their respective licenses.
