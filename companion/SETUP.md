# LPO Queue Runner — rep machine setup (macOS)

Queue Runner is the Sales Engine in a native window: calling and texting
happen inside it (no separate phone app), plus the two things a browser
can't do — play a voicemail drop into a live call, and open Gorgias,
Shopify, ClickUp and the other tools as real windows that count toward
your engagement time.

## Install or update (~3 min)

1. Download https://lpo-sales-engine.vercel.app/download/companion and
   unzip it (contains the dmg + `install.command`).
2. Run **install.command**. macOS blocks a double-click ("Apple could not
   verify…") because the script is unsigned — either:
   - open **Terminal**, type `bash ` (with the space), drag `install.command`
     into the window and press Enter, **or**
   - try the double-click, then System Settings → Privacy & Security →
     scroll down → **Open Anyway**.
   It installs the app (replacing any older version — your login and
   settings are kept), installs BlackHole (the virtual audio device for
   voicemail drops — may ask for your Mac password), and launches Queue Runner.
3. Log in. When the dialer first asks for the microphone, click **Allow**.

### First-time voicemail drop setup

4. In the **Voicemail drop** panel click **⚙️ Create Mic + VM device**
   (one click, no admin needed). It builds a combined input around your
   current microphone — rerun it if you switch headsets.
5. System Settings → Sound → **Input** → choose **Mic + VM**, so calls hear
   both you and the drop.
6. Record your drops (Voicemail drop panel → Record new), one per queue
   type, under ~30 seconds each.

## Test it

Call your own cell, let it go to voicemail, click **Drop VM** at the beep,
hang up, then listen to the voicemail you received.

## Updating

Your **Profile** page shows the companion version you're running and an
**update** link whenever a newer release exists. Download the new zip and
run `install.command` again — same steps, nothing to uninstall first.

## Troubleshooting

- **"BlackHole ✗ not installed"** in the panel → rerun `install.command`, or
  install manually from https://existential.audio/blackhole/ then restart the app.
- **Voicemail recorded silence** → the Mic + VM device isn't your input (step 5).
- **Contact hears you fine but drops are silent** → same as above.
- **Dialer says "microphone blocked"** → the mic prompt was dismissed: System
  Settings → Privacy & Security → Microphone → turn on LPO Queue Runner, relaunch.
- **First app launch blocked** → right-click the app → Open (unsigned app, one-time).
- **A tool window's button, "Are you sure?" or sign-in popup does nothing** →
  you’re on a companion older than 0.2.10. Update.
- The browser version of the dialer logs "VM left" but cannot play audio into
  a call — real drops are companion-only.
