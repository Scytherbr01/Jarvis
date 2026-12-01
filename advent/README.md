# Advent Studio

A personal digital advent calendar builder. You fill each door with messages,
photos, voice notes, videos, songs and gift vouchers, then send one private
link. The person who gets it can only open the doors whose date has arrived.

No dependencies and no build step. You need Node 18 or newer.

```bash
cd advent
npm start            # or: node server.js
# open http://localhost:3000
```

`PORT` and `DATA_DIR` env vars are optional (defaults: `3000`, `./data`).
Calendars are stored as JSON files and media as plain files under `DATA_DIR`.

## Hosted version (claude.ai Artifact)

`artifact/` runs the same app as a claude.ai Artifact. Calendars are kept
in the artifact's database, and photos and video in its file storage.
MP3/WAV/OGG audio is split into chunks and stored in the database. Share
links look like `<artifact url>#c-<shareId>`.

Things that work differently from the self-hosted version:
- **Voice notes are uploaded, not recorded.** Artifacts can't use the
  microphone, so record on your phone and upload the file.
- **Spotify/YouTube links open in a new tab.** Artifacts can't embed other
  sites.
- **No print button.** The keepsake and gift card are for viewing on screen.
- **Locked doors are hidden by the page only.** Anyone the artifact is
  shared with can read the stored data, so locks aren't enforced the way
  the server enforces them.
- **Recipients need a claude.ai account and access to the artifact.**
  Contributor access saves which doors they opened, their reactions and
  redeemed gifts. Viewer access only lets them look.

## For the creator

- **3-step setup**: their name and yours, then the dates, then a look.
  - Dates: Advent (Dec 1–24), Advent + Christmas Day, 12 Days of Christmas,
    a countdown to any date, or fully custom (1–31 doors).
  - The time zone you pick sets when midnight happens for them.
- **Every door can hold any number of these, in any order:**
  - ✍️ **Message**: 6 fonts, 4 sizes, alignment
  - 📷 **Photos**: up to 20 per block, shown as polaroids, a grid, a swipe
    carousel or full width, with a handwritten caption. Large images are
    resized in the browser before upload.
  - 🎙️ **Voice note**: record in the browser (live level meter, listen
    back, re-record) or upload an audio file
  - 🎬 **Video**: upload, or record on a phone
  - 🎵 **Song or link**: Spotify, Apple Music, YouTube, SoundCloud and
    Vimeo links play inside the door. Any other URL shows as a link card.
  - 🎁 **Gift voucher**: ticket, card or wrapped style, with a title,
    description, code (with a copy button), how to redeem, expiry date,
    link and picture. The recipient can mark it as redeemed.
  - 🧩 **Riddle**: tap to reveal, or they must guess (forgiving matching),
    with an optional hint
- **Per door**: title, text on the door instead of the number, an icon,
  its own colour, and a cover photo that peeks out once the door is open.
- **Design**:
  - 10 theme presets, plus 7 custom colours
  - 8 background patterns, or your own background photo with a darkness
    slider
  - 8 door shapes (rounded, square, circle, arch, gift box, bauble, house,
    ticket) and 7 number fonts
  - 4 arrangements: in order, shuffled (reshuffle any time), Christmas
    tree, or week view
  - Effect toggles: falling snow, bigger last door, confetti, countdown,
    icons on doors
  - The live preview shows the calendar as it looks today.
- **Gift wrapping**: paper colour, ribbon colour, paper pattern and a gift
  tag message
- **Background music**: upload a track. It can start automatically when
  they unwrap.
- **Optional PIN** to open the calendar (checked on the server)
- **Autosave**: there is no save button. Doors stay editable after you
  send the link; locked ones stay secret.
- **Preview as them**: shows the calendar on any simulated date, or with
  every door open. You can replay the unwrapping or close the doors again.
- **Sharing**:
  - Copy the link, or use the share sheet, WhatsApp, SMS or email
  - QR code to download, and a printable gift card with the QR code
- **Activity feed**: when they unwrapped it, which doors they opened and
  when, their reactions and notes, and which gifts they redeemed

## For the recipient

- Nothing to install and no sign-up. They open the link.
- **Unwrapping**: pull the ribbon (or swipe) to open the gift, with confetti.
- **Locked doors**:
  - A door unlocks at midnight on its date, in the calendar's time zone.
  - Locked doors show a padlock. Tapping one shakes it and says
    "opens Saturday, December 5 — in 4 days".
  - Today's door glows. A countdown shows when the next one opens.
- **Opening a door**: it swings open in 3D, then a sheet shows what's
  inside. They can move to the previous or next open door.
  - Doors they have opened stay ajar and show a photo or icon.
- **Reactions**: they can send an emoji reaction and a note back to you
  from any door.
- **Last day**: the final door is bigger and opens with confetti and your
  final message.
- **Keepsake**: a printable page of every opened door. Use "Save as PDF"
  in the print dialog.

## Security model

- **Two secrets**:
  - The edit key is a 160-bit secret that only the creator has. It is
    kept in their browser and is part of the edit link.
  - The share id is an 80-bit id that goes to the recipient.
- **Locked doors are enforced by the server, not just hidden in the
  browser.** For a door whose date hasn't come yet, the share API returns
  only the number, label, icon and colour. Its photos, audio and video
  files return 403.
- Preview and date simulation need the edit key.
- **No accounts.** Anyone with the edit link can edit, so keep it private.

## Files

- `server.js`: HTTP server, REST API, storage, and checks on uploads and
  input
- `public/index.html`, `public/styles.css`, `public/app.js`: the single-page
  app
- `public/vendor/qrcode.js`: qrcode-generator 1.4.4 (MIT, Kazuhiko Arase)

## Known limits

- The server keeps everything on local disk. Back up `DATA_DIR`, or put a
  real database or object storage behind it for production.
- HEIC photos upload fine but only display in Safari.
