# Peero

Send files, text and links directly between two browsers. Pair a phone with a computer by scanning two QR codes, then drag a file into the chat or paste a screenshot. Neither device needs an account or an installed app.

Peero is a static website. The host serves the app, and the browsers exchange messages and files over an encrypted WebRTC connection. There’s no upload server, cloud storage or relay.

## Connect two devices

Start with both devices on the same trusted network. A computer on Ethernet and a phone on Wi-Fi can pair if the router lets them communicate. Open the same Peero site over HTTPS in a current browser on each device.

1. **Device A** shows the invite. Leave that tab open.
2. On the other device, choose the **Device B** tab and select **Scan invite code**. Scan Device A’s invite to generate a reply. You can also open the invite with your phone’s camera app.
3. Back on **Device A**, select **Scan reply code** and scan the reply on Device B.

The two scans let each browser tell the other how to connect without a signaling server. Either device can send files once connected. Peero remembers your device tab across retries and new sessions until you reload or close the page.

Peero follows your system’s light or dark theme. Open **Appearance** next to **How it works** to choose **Light** or **Dark** for this browser. Choosing **System** clears the saved preference.

**No camera?** Copy the invite from Device A and send it privately to Device B. Choose **Paste invite link** on Device B, then copy its reply back to the original tab on Device A and choose **Paste reply**. You can mix scans and pasted links.

## Install and use offline

Installation is optional. On mobile, tap **Install** in Peero’s header when your browser offers installation, then confirm. In Chrome on Android, you can also choose **Add to Home screen → Install** from the browser menu. On desktop, look for the install icon in the address bar.

When an update is ready, the connection screen offers **Update now** or **Later**. Finish any chats and close other Peero tabs and windows before updating. Updating reloads Peero and generates a new invite. If you choose **Later**, the update can still activate automatically once all Peero windows and tabs close.

The installed mobile app opens on **Device B** so you can scan an invite right away. Switch to **Device A** to show an invite instead.

On Android, tapping an invite in your camera app can open the installed Peero app if the link belongs to the same site and installation path. Some camera apps open a browser directly. For a reconnection code, use Peero’s scanner in the original chat.

Open Peero online once on each device and let it finish downloading. The production site caches the app, fonts and QR scanner in the browser. As long as that cache remains available, you can reopen Peero and share files on the same local network without internet access. Leave external STUN servers disabled for offline use. The cache contains no chats or shared files.

## Send and save files

Drop files into the chat or select them with the paperclip. You can keep chatting while a file transfers. Tap an image preview to enlarge it.

### Share from Android

With Peero installed through Chrome, choose **Share → Peero** in another app to share text, a link or files. Peero opens on **Device B**. Use **Scan invite code** in that window to pair, review the draft, then tap **Send**. You can remove individual files or discard the whole share before pairing. Text longer than 4,000 characters becomes a text file.

Sharing to Peero starts a new pairing and can end a chat running in the installed app. Finish any transfers first. To send into an existing chat, use its paperclip or paste the link there. Reloading or closing Peero discards an unsent share.

The installed service worker intercepts the share locally, including offline. Android delivers the items as a form submission. If the service worker is missing, for example after clearing site data, the browser may send that submission to the site host. Reopen Peero online after clearing site data before using the share menu again.

### Optional destination folder

On the receiving device, choose **Set destination folder** in the chat and grant write access. Use a dedicated folder and only enable this for a trusted peer. Peero automatically saves new files and any pending **Accept & save** offer, including large files. Existing names get numbered copies such as `photo (1).jpg`. Images under 50 MiB can still appear in chat.

If earlier files are waiting in chat, choose **Save all** to copy them into the folder or **Not now** to skip them. Peero excludes files for which you already requested a download. It cannot verify whether those browser downloads finished.

Select the folder name to change it or **Unset folder** to stop automatic saving. A file already being written finishes in its original folder. Peero forgets the folder when you leave the chat or reload the page.

### Without a destination folder

| What happens on the receiving device | When |
| --- | --- |
| The file arrives in memory. Choose **Save file** to keep it. | The file is under 50 MiB and fits within the session’s 100 MiB receive budget. |
| Peero asks you to **Accept & save** or **Decline**. Accepted files stream directly to disk. | The file is 50 MiB or larger, or would exceed the remaining receive budget. |

**Save file** downloads a copy. The file remains available in chat and counts toward the receive budget until the session ends. For example, after receiving 95 MiB in memory, a 10 MiB photo needs **Accept & save**. A 5 MiB photo still fits.

For folder selection and direct-to-disk transfers, use desktop Chrome or Edge on the receiving device. If the browser lacks a compatible save picker, Peero skips files requiring direct saving and keeps the chat open. Peero imposes no size limit on streamed files.

**Delivered** means the file reached the receiving tab. **Saved by peer** means the streamed file finished saving. Saving an in-memory file keeps its original in the tab and does not restore the receive budget.

Keep both tabs open. If a picker or another app interrupts the connection, return to Peero on both devices. A recovered session continues the current transfer and keeps your chat, draft and destination folder. Refreshing or closing a tab ends the session and clears the chat.

## Privacy and connectivity

- Share pairing codes and links only with someone you trust. They contain temporary connection credentials and may reveal network addresses. Browsers omit the link fragment from HTTP requests, but copied links can remain in clipboard or chat history.
- Peero processes camera frames locally. It does not scan received files for malware.
- By default, Peero looks for a direct connection on the local network without contacting a STUN server. Guest Wi-Fi isolation, VPNs, firewalls and browser permissions can prevent devices from reaching each other.
- To try **different networks**, select **Different networks?** on Device A before sharing the invite. On Device B, you can choose a STUN server before scanning or enter one when prompted. Use Peero’s scanner or paste the invite in the same browser tab to reuse your choice. The selected address appears above the device tabs.
- Each device chooses its own trusted STUN server. The server sees that device’s public IP address. Pairing links never include the server address. If the networks block a direct route, pairing fails.
- Peero remembers the server in this tab until you reload or close it. Check **Save on this device** to reuse it in this browser on future visits. To forget it, select **Change server**, uncheck the box and select **Use server**. Local-only pairing skips STUN without clearing the address.

Device B briefly checks whether it can reach Device A before showing the reply. If the check succeeds, Peero keeps that connection. Otherwise, Peero prepares a fresh reply that waits for Device A to initiate. This works the same way with or without STUN. If **Connect from here** appears, use it only if the devices are still waiting after Device A scans the reply.

If a code is hard to scan, tap it to enlarge it and keep the white border in view. Leave both tabs open.

Peero sets no expiry time on QR codes. After 30 seconds of connection checks, it shows a hint and keeps waiting. If the network changes, Peero keeps the displayed code so an exchange already in progress can finish. If pairing fails, choose **Start over** and exchange fresh codes.

Once paired, the devices exchange standby WebRTC connection details through their encrypted chat connection. Each device has its own direct route to try, using the same network mode as the original connection. If one device’s attempt fails, the other can still initiate recovery. Peero resends missing data after reconnecting.

While **Reconnecting…** is displayed, bring both tabs to the foreground. The returning device tries to reconnect automatically. If the other device saw it go into the background, it also tries once after 20 seconds of interruption. For longer interruptions, select **Reconnect from here** on the device that stayed open.

If the direct attempts fail, select **Use QR codes** on both devices. Scan the new invite and reply with Peero’s scanner in the original tabs. Each device checks the other’s WebRTC certificate against the identity exchanged in the chat before resuming queued messages and transfers. **Back to chat** cancels the QR exchange.

Recovery requires both pages to stay loaded and a usable direct route. If a browser discards a tab, someone ends the session or the initial connection drops before recovery setup finishes, pair again to start a new chat. Transfers cannot resume across separate sessions.

## Run locally

With Node.js 24 and npm installed, run these commands from the repository root.

```sh
npm ci
npm run dev
```

Open the printed local URL in two tabs to try pairing on one computer. To test with a phone, run `npm run dev:tunnel` instead. The command checks that the public HTTPS address serves Peero before printing the links. Open the computer link and scan its invite on the phone.

To test the PWA, run `npm run preview:tunnel` and open the printed HTTPS URL on both devices. Keep the command running. It rebuilds the production app and service worker when you edit files, keeping the same URL and installation. After a rebuild, finish any chats, reload Peero on each device and choose **Update now**. Restarting the command creates a new address.

To test offline use without stopping the tunnel, keep both devices on the same local network and disconnect that network from the internet after Peero has finished downloading. Reopen Peero and try pairing.

Both tunnel commands retry for up to two minutes if the public hostname does not resolve. If a command times out, try again later. You can still use `npm run dev` for local testing.

The tunnel command downloads a checksum-verified Cloudflare client unless you provide one through `CLOUDFLARED_PATH`. Anyone with the temporary public URL can load the app until you stop the command with Ctrl+C. The tunnel serves the site only. The devices still need a direct WebRTC connection.

## Self-hosting

Run `npm run build` and serve the contents of `dist/` on any static HTTPS host. Peero works at the domain root or under a path such as `/peero/` with a trailing slash. No backend or environment variables are required.

Serve the built files unchanged. Peero verifies their contents before saving an offline update. Automatic HTML rewriting or script injection by a host can prevent offline installation.

The [GitHub Pages workflow](.github/workflows/deploy.yml) is one example of deploying the tested build.

## Development

- `npm run lint` checks the project with ESLint.
- `npm test` builds the site and runs the test suite. Browser tests use an installed Microsoft Edge by default. Set `BROWSER_CHANNEL=chrome` to use Google Chrome.
- The browser tests pair independent browser contexts over WebRTC. They simulate camera input and the save picker, so test those interactions on physical devices when changing them.

The [pairing code](src/pairing/) handles QR payloads and WebRTC connections. The [chat code](src/chat/) handles messages and file transfers. The [UI code](src/ui/) handles dialogs and scanning.

## License

Peero is licensed under the [Apache License, Version 2.0](LICENSE).
Third-party libraries, icons and fonts retain their respective licenses.
