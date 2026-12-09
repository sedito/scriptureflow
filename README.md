# ScriptureFlow

Church presentation software for Windows, with offline scripture detection from the preacher's microphone.

- **Schedule** panel on the left, **Preview** and **Live** panes in the centre and right (slides are sized to fill the pane: one slide fills it, a few share it as a grid, long passages scroll), and **Resources** tabs at the bottom: Songs, Scriptures, Verse Detection, Themes, Media (photos, videos, cameras and motion backgrounds), Alerts, Stage, Timers, Record, Stream, Browser. Drag songs, verses and media straight onto the schedule.
- **Motion backgrounds** library in folders, with six built-in loops made by ScriptureFlow itself, drag-and-drop import and free downloads from Pexels; per theme you choose the speed, darkening and blur.
- **Media library** with separate **Photos** and **Videos** collections, plus **Cameras** (webcams and HDMI/SDI capture cards) as live sources.
- **Alerts**: a message that crawls across the live output (for example a nursery or car-park call), with saved messages.
- **Offline Bibles**: KJV, BSB (Berean Standard Bible), WEB (World English Bible), ASV and YLT built in, all public domain. You can import other versions you are licensed to use (NIV, NKJV, NLT, AMP, …). Includes reference entry (`Jn 3:16-18`, `1 Cor 13`) and word search.
- **Several outputs**: give each display a role (**Projector**, **Stage** or none), with **Black** (B) and **Clear text** (C, or in the ☰ Menu: hides the words but keeps the background). A **Stream output** (lower third on green or transparent) goes to its own window and over **NDI** to OBS or vMix.
- **Stage display** (confidence monitor): current and next slide, a clock, the sermon countdown and a message line the booth types (“5 minutes left”).
- **Countdowns and announcement loops**: count down to a time or for some minutes, full screen or over a theme; slides that advance by themselves before the service, with an optional countdown in the corner.
- **Imports**: songs from EasyWorship, OpenLP, ProPresenter and text files (with a preview and duplicate check); PowerPoint and PDF slides as pictures.
- **Phone remote**: a built-in web page for any phone on the church Wi-Fi (QR code, 4-digit PIN) that shows what the operator sees: the live output, the whole ScriptureFlow screen, Preview and Live with their slides, and the schedule, with Next/Back, Go Live, Black, Clear and stage messages.
- **Browser**: search the web for song lyrics, pictures and videos without leaving the app; add pictures and videos to Media with a right-click, or make a song from selected lyrics.
- **Lower third / green screen** mode for OBS chroma keying, or the lower third over a live camera.
- **Recording**: Program (camera + lower third), ISO (clean camera + slides) or audio-only, encoded by a bundled FFmpeg with NVIDIA/Intel/AMD hardware encoding when available, with a timeline of every verse and slide shown.
- **Livestreaming** to YouTube, Facebook, Restream or any RTMP server, with live captions, alongside recording.
- **Sermon archive** of every recorded service, searchable by words, verse or preacher, with **auto-backup** to a NAS, network share or Google Drive.
- **Reliability**: crash recovery to the same slide, a **Panic** key (F12) and automatic updates (not on Sundays).
- **Verse detection**: listens to a selected input (for example a mixer feed) and/or the **desktop audio** (a sermon video or an online preacher playing on this computer), recognises speech offline with Whisper (or the lighter Vosk engine) and queues the references it hears. The operator can preview them or send them live, or turn on **Auto-live**.
- Songs, themes, settings and the current schedule are stored locally. Schedules can be saved and opened as `.lwschedule` files.

## Install

Run `release\ScriptureFlow-Setup-1.8.0.exe`. The installer is not code-signed, so Windows SmartScreen may warn: choose **More info → Run anyway**.

ScriptureFlow was called **LiveWord** before version 1.8.0. Installing it replaces LiveWord, and it keeps using LiveWord's songs, settings, media, Bibles, recordings folder and backup folder. Close LiveWord before installing.

The **☰ Menu** at the top left has New, Open, Save and Save As for schedules, **Clear text** and **Settings**.

## Keyboard shortcuts

| Key | Action |
|---|---|
| → ↓ Space PageDown | Next slide (Live) |
| ← ↑ PageUp | Previous slide (Live) |
| B | Black screen on/off |
| C | Clear text on/off (background stays) |
| Enter | Send Preview to Live |
| Ctrl+S / Ctrl+Shift+S | Save / Save As schedule |
| Ctrl+O | Open schedule |
| Delete | Remove the selected schedule item (when the schedule has focus) |
| F12 | Panic: logo or black on every output, press again to return (works even while typing) |
| Ctrl+Shift+I | Developer tools |

Shortcuts also work while the output window has focus.

## Using it

- **Drag and drop into the schedule**: drag a song from the Songs list, a verse from the Scriptures table (dragging one of the selected verses takes the whole selected range), or a picture, video or camera from Media onto the Schedule. Drop it on an item to put it above that item, or on the empty space to add it at the end. Items in the schedule can still be dragged to change the order.

- **Songs**: blank lines separate slides. A first line such as `[Chorus]` or `Verse 2` becomes the slide label. You can also import/export the whole library as JSON. Click a song to put it in **Preview**, then press Enter (or double-click it) to send it **Live**; in the search box ↑ ↓ choose a song and Enter sends it Live.
- **Importing songs**: **Import Songs…** takes several files at once and shows every song found, with its words, before anything is added. Songs already in the library (same title, or the same opening words) are marked, and you choose to skip them, replace their words or keep both. Supported:
  - **EasyWorship**: the song database (`Songs.db`, from `Documents\Softouch\EasyWorship\Default\Databases\Data`; `SongWords.db` must be next to it) and schedule files (`.ewsx`).
  - **OpenLP**: the song database (`songs.sqlite`), service files (`.osz`) and OpenLyrics `.xml` exports.
  - **ProPresenter**: `.pro6` (and older `.pro5`/`.pro4`) and ProPresenter 7 `.pro` files.
  - **Text files** (`.txt`), with optional `Title:` and `Author:` header lines.
  The EasyWorship schedule and ProPresenter 7 formats are not published; ScriptureFlow reads them as well as it can and lists any file it couldn't read.
- **PowerPoint and PDF**: **Media → Import PowerPoint / PDF…** turns every slide or page into a picture and adds them to the schedule as one presentation item. PDF works on its own. PowerPoint (`.pptx`, `.ppt`, `.odp`) needs the free [LibreOffice](https://www.libreoffice.org) installed; without it ScriptureFlow explains what to do (or use PowerPoint's **File → Save As → PDF**). Animations and slide videos are not kept.
- **Scriptures**: the installed translations are listed on the left (click one to switch; **More available…** adds or imports others). Type in the box above the table: a book name is completed as you type (“isa” → **Isaiah**, “1co” → **1 Corinthians**; →, a space or a number keeps it) and the whole book loads into the **Translation · Reference · Text** table with its first verse selected, which jumps to the chapter or verse you add (“Genesis 5:1”, “John 3:16-18”). The chosen verse goes straight to **Preview**; ↑ ↓ move verse by verse (Preview follows) and Enter sends it **Live**. Click a verse to preview it, Shift+click for a range, double-click to send it Live. Typing words that are not a reference runs a word search. Choose 1–4 verses per slide.
- **Bible versions**: pick the version from the list next to the reference box. New previews, detected verses and slides use it, and each slide shows its version, e.g. “John 3:16 (BSB)”. Schedule items keep the version they were made with. Verses a translation leaves out (such as Matthew 17:21 in BSB) are skipped. If an imported version lacks a book, that passage falls back to the KJV.
- **Importing a Bible**: click **Versions… → Import Bible…** and choose the file, then confirm the short name shown on slides (e.g. NIV) and the full name. Supported formats: Zefania XML, OpenSong XML, OSIS XML, MyBible modules (`.SQLite3`), OpenLP Bibles (`.sqlite`), JSON, VPL text (`GEN 1:1 …`) and CSV/TSV with book, chapter, verse and text columns. Imported versions are stored in `%APPDATA%\ScriptureFlow\bibles` and can be removed in the same window. NIV, NKJV, NLT, AMP, MSG, GNT, GW and TPT are copyrighted, so ScriptureFlow can't ship them. Import them only from a copy you are licensed to use.
- **Themes**: colour, gradient, image or looping video backgrounds, with font, size, alignment, shadow and outline. You can set a default theme for songs and one for scripture, or apply a theme to a single schedule item. For a picture or video background, **Blur** (0–30 px) and **Darken background** (0–80 %) keep the words readable; for a video, **Playback speed** runs it from 0.25× to 2×, and **Library…** picks one from the Media → Backgrounds.
- **Motion backgrounds** (Media tab → **Backgrounds**): video loops in the folders **Worship**, **Sermon**, **Countdown** and **Seasonal**, plus **Built-in**.
  - **Built-in loops**: a new installation makes six loops itself in the first minutes (slow gradient, particles, light rays, bokeh, soft clouds, solid with grain), in the background and never while recording or streaming. No third-party files are needed.
  - **Import**: drag MP4 or MOV files onto the tab, or click **Import…**. ScriptureFlow makes a thumbnail with FFmpeg and keeps the video without sound. Files the player can't decode (ProRes, HEVC, DNxHD …) are converted to H.264 at up to 1080p, with a progress bar. Drag a card onto a folder to move it.
  - **Get backgrounds…** searches the free videos on [Pexels](https://www.pexels.com) with your own free API key (get one at pexels.com/api, then paste it in **☰ Menu → Settings → Motion backgrounds**; it is stored encrypted). Results show as thumbnails; **Download** fetches the 1080p version into the chosen folder and stores the Pexels page and the photographer's name, shown with the background so you can credit them.
  - **Use in theme** (or double-click a card) sets it as the background of a theme; **New theme with it…** starts a theme from it. Deleting a background that a theme uses switches that theme back to its gradient.
  - Loops are seamless: two copies take turns and cross-fade over the last moment, so there is no jump or black frame at the loop point. Video is decoded by the graphics card (the tab says if this PC can't), background videos pause while the output is black, in Panic or covered by a photo or video slide, and thumbnails use still pictures instead of playing video.
- **Media**: in the Media tab, choose **Photos**, **Videos** or **Cameras**. **Import Photos…/Import Videos…** copies the files into ScriptureFlow's media folder. Pick several photos with Ctrl+click or Shift+click to make a slideshow (arrow keys step through it). **Scaling** chooses between Fit (whole picture, black bars) and Fill (crop to the screen). Videos can loop. Use MP4 (H.264) where you can: ProRes and some other `.mov` files can't be played. If a picture or video can't be loaded, the operator gets a message and the output keeps running. While a video is live, the Live pane shows **❚❚ Pause / ▶ Play**, **⟲ Restart** and **🔊 Mute**. Video sound plays from the output window.
- **Cameras**: every webcam or capture card is listed with a live preview. Send one to Preview, Live or the schedule like any other item. To put lyrics or scripture over a camera, make a theme with the background type **Camera feed**.
- **Alerts**: type a message (or pick a saved one) and click **Show Alert** (or press Enter). It crawls across the top or bottom of the output over whatever is showing, for 1–5 passes or until you click **Stop**. You can set speed, text size and colours. While an alert runs, the Live pane shows it with a **Stop** button. Black hides it, and in lower-third mode the bar moves up so the crawl doesn't cover it.
- **Outputs**: click **Displays…** and give each connected display a role: **Projector** (the slides), **Stage** (confidence monitor) or none. **Output Off/On** opens or closes them all. With no projector chosen, the projector goes to the first secondary display (or the main one if there is only one). **☰ Menu → Settings** has windowed output (1280×720, handy for OBS Window Capture or testing on one screen) and the lower-third styling.
- **Stream output and NDI**: in **Displays…**, tick **Stream output window** for a lower third on green (for OBS Window Capture with a Chroma Key) and/or **Send over NDI** for a source with a transparent or green background that OBS (with the DistroAV/obs-ndi plugin) or vMix finds on the network by its name (default “ScriptureFlow”). NDI needs the free **NDI Tools** (or NDI Runtime) from [ndi.video](https://ndi.video) installed on this PC; ScriptureFlow says so if it is missing. The stream output never shows media slides, and Panic leaves it clear rather than black.
- **Stage tab**: set the sermon length and start/pause/reset the countdown (it turns amber near the end and red, counting up, when over time), and type a message for the stage display (quick buttons: 5 min, 2 min, Wrap up). **Where the timer shows**: at the top of the stage display (normal); **Stage display: timer only, full screen**, where the stage display shows nothing but a big countdown and the clock (booth messages still appear; no extra window opens, so a display needs the Stage role under Displays…); or **also in the corner of the live screen** over the slides. A ⏱ button in the Live pane shows the corner timer is on and takes it off with one click. Black and Panic hide it, Clear doesn't, and it never goes to the stream, NDI or recordings. The tab shows exactly what the stage display shows. A red dot on the tab means a timer or message is running.
- **Timers tab**: a **countdown** to a time of day (“until 10:30”) or for some minutes, with text above it and text at zero, on black or over a theme. An **announcement loop** from photos (click them in order) and text slides, a few seconds each, starting over after the last; optionally with a countdown in the corner. While a loop is live, **Auto** in the Live pane pauses and resumes it, and clicking a slide still works.
- **Phone remote**: click the phone button 📱 in the toolbar, tick **Let phones on this network control ScriptureFlow**, and scan the QR code with a phone on the same Wi-Fi. The phone asks for the 4-digit PIN shown there (**New PIN** signs every phone out). The phone has two views. **Control** shows a picture of the live output (when an output window is open), the current and next slide, the **Live** item with all its slides (tap one to show it), the **Preview** item with its slides (tap one to choose it) and **Go Live ▶**, Black, Clear, stage messages, the sermon timer and the schedule. **Host screen** shows the whole ScriptureFlow window, updated every second (tap to zoom), with Back, Go Live and Next. The pictures only travel on your network, and only to phones that entered the PIN. The first time, Windows Firewall asks about ScriptureFlow: allow it on **private** networks. Too many wrong PINs lock a phone out for a minute.
- **OBS**: switch to **Lower third (OBS)**, capture the output in OBS (Display or Window Capture) and add a **Chroma Key** filter using the key colour from Settings (default `#00b140`). In this mode, Black shows only the key colour.

- **Browser** tab: type what you are looking for and choose **Web**, **♪ Song lyrics**, **🖼 Pictures**, **▶ YouTube**, **Free photos** (Unsplash) or **Free videos** (Pexels); a web address opens directly. Select the lyrics on a page and click **♪ New song from selection** (or right-click them) to open a new song with the words filled in. Right-click a picture and choose **Add picture to Media** (videos: **Add video to Media**); downloads from the free photo and video sites also go straight into Media. Streamed videos (YouTube) play in the tab but can't be downloaded. Only pictures and videos can be downloaded. The browser is kept apart from the rest of ScriptureFlow: pages can't use the camera, microphone or your files. Check that you may use what you find (copyright, CCLI).

## Recording

The **Record** tab and the **● Record** button at the top right control it. While recording, the button turns into **Stop** with a red timer beside it, the CPU use of the PC under the timer (amber above 85 %, red above 95 %), and a small left/right audio level meter (outlined in red when the sound clips).

- **Camera**: pick a webcam or HDMI/SDI capture card. The tile shows its live picture. Tick **Use this camera behind the lower third** to put the camera behind the lower third on the output (in **Lower third** mode) instead of the key colour, so the output shows the camera with verses captioned over it.
- **Sound**: the **Audio input** (the mixer feed, an audio interface or a microphone; it defaults to the input chosen in Verse Detection) and/or **Desktop audio**, the sound of everything playing on this computer (videos, music, an online call), captured from Windows without any extra driver. Each has its own volume slider (0–200 %) and meter; they are mixed together for the recording and the stream. Notification sounds are captured too, so turn them off during the service. The combined L/R meters show the level whenever the Record tab is open. If the sound and picture drift apart, set **A/V sync: audio delay** (ms; negative makes the sound earlier).
- **Modes**:
  - **Program**: one file with the camera full frame and the live slide as a lower third over it. Photos and videos sent live fill the frame. Black hides the words but keeps the camera. With no camera chosen, it records the output exactly as the projector shows it.
  - **ISO**: two files, the clean camera and the slides on their own (full screen, or as a lower third on the key colour for keying later). Both carry the sound, so they line up in an editor.
  - **Audio only**: an MP3.
- **Encoding**: ScriptureFlow uses NVIDIA NVENC, Intel Quick Sync or AMD AMF when the PC has one (tested when you start; the Encoder box shows which), otherwise x264 *veryfast* on the CPU. Choose 1080p or 720p, 25 or 30 fps, and the bitrate (default 8 Mbps, about 3.7 GB per hour).
- **Files**: `Documents\ScriptureFlow\Recordings\YYYY-MM-DD\`, named by start time, e.g. `ScriptureFlow 10-30-00 Program 001.mkv`. Video is recorded to MKV, which survives a crash or power cut. With **Start a new file every 30 minutes**, files are numbered 001, 002, … After you stop, each MKV is converted to MP4 (no re-encoding, takes seconds) with chapter markers. The MKV is kept unless you tick **Delete the MKV once the MP4 is made**.
- **Timeline**: `ScriptureFlow 10-30-00 timeline.json` sits next to the recording and is updated as you go. Each entry gives the time from the start (`t`, and `segment`/`segmentT` for split files), and what was shown: verse reference and text, song and slide, photo/video name, Black, Clear and alerts. The MP4 chapters are made from it, and it is meant for cutting clips later.
- **Checks**: before starting, ScriptureFlow checks the recordings drive and warns if it has less than **20 GB** free (or less than two hours' worth at the chosen quality); you can still start. It refuses to start with less than 2 GB free, and stops cleanly if the disk drops under 400 MB. The CPU box shows overall CPU use. The Frames box shows the frame rate and any dropped frames.
- **If FFmpeg fails**, only the recording stops. The output, the control window and verse detection keep running. A red banner gives the reason, with **Restart recording** (new files) and **Open folder**. Whatever was recorded up to that point is kept.

FFmpeg runs as a separate program and gets its pictures from hidden windows that draw the same slides as the projector, so the projector doesn't have to be on to record.

## Livestreaming

The **Stream** tab and the **Go Live** button at the top right control it. The stream carries the same **Program** picture as a recording: the camera chosen in the Record tab with the live slide as a lower third (or the output as shown when no camera is chosen), and the Record tab's sound (audio input and/or desktop audio).

- **Destination**: YouTube, Facebook, Restream or **Custom** (any `rtmp://` or `rtmps://` server, e.g. a church's own server). The server address is filled in for the services; double-click it to change it.
- **Stream key**: paste it and click **Save**. Keys are encrypted with your Windows account (DPAPI) in `%APPDATA%\ScriptureFlow\data\stream-keys.json` and are never shown again or written to logs. A Custom server can be used without a key.
- **Quality**: 720p or 1080p at 30 fps with a constant bitrate of 3–6 Mbps. Your upload speed should be at least twice the bitrate. The same hardware encoder as recording is used, in its own FFmpeg process, so recording and streaming run together and one failing doesn't stop the other.
- **Health**: while live, the toolbar shows the bitrate with a green, amber or red dot, and the Stream tab shows bitrate, frame rate, dropped frames and the encoder. Amber or red means FFmpeg can't keep up (the upload is too slow) or frames are being dropped.
- **If the connection drops** during a service, ScriptureFlow reconnects by itself after 2, 4, 8, 15 and then every 30 seconds, and the button shows **Reconnecting**. If the very first connection fails (wrong key, wrong server, no internet), it stops and a banner explains why, with **Try again**.

### Live captions

With **Show the sermon as subtitles on the stream** ticked, the transcript from Verse Detection appears on the stream as roll-up captions (newest words at the bottom). Choose top or bottom, the text size and 1–3 lines. They clear after a few seconds of silence, keep above the lower third and alerts, and only appear on the stream, never on the projector. Verse Detection must be listening for captions to appear.

Every recording also gets an `.srt` subtitle file with the same name as the video (e.g. `ScriptureFlow 10-30-00 Program 001.srt`, one per split file), whether or not captions are shown on the stream. Video players and YouTube pick it up as subtitles.

## Backup

**Auto-backup** (bottom of the right-hand column of the Record tab): after each recording ScriptureFlow copies the recording files, the subtitles and timeline, the current schedule and the library (songs, themes, settings, imported Bibles, and optionally photos and videos) to `<folder>\ScriptureFlow Backup`.

- **Folder or network share (NAS)**: any folder, e.g. `\\NAS\Church` or a mapped drive.
- **Google Drive**: install **Google Drive for desktop** and sign in. ScriptureFlow finds its **My Drive** folder (e.g. `G:\My Drive`) and Google Drive uploads the files, also after ScriptureFlow is closed.
- Copying pauses while you record or stream, so the service always has the disk and network to itself. If the destination is offline, the files wait in a queue (saved, so it survives a restart) and ScriptureFlow tries again every minute, and later with longer pauses for files that fail. Files are copied to a `.partial` name first and checked, so a backup is never half a file. Unchanged files are skipped.
- **Back up everything now** runs a backup straight away, even when auto-backup is off.

## Reliability

- **Crash recovery**: every few seconds ScriptureFlow saves the live and preview slides, Black/Clear and whether the output was on. If it closes unexpectedly (crash, power cut, Task Manager), it opens on the same schedule and slide, with the output back on, and says so. After a normal close it still reopens the last slides, but leaves the output off. If the output or control window itself crashes, it reloads by itself.
- **Panic (F12)**: one key covers the projector, the recording and the stream with black, or with the church logo (choose it in **☰ Menu → Settings → Panic key**). Live captions are hidden too. Press F12 or the **Panic** button again to go back to exactly what was showing. It works in any dialog or text box.
- **Updates**: put an **Update address** in **☰ Menu → Settings → Updates**: a web folder holding `latest.yml` and the installer (`npm run dist` makes both in `release\`). ScriptureFlow checks 20 seconds after it starts and every 6 hours, downloads in the background and installs when you close ScriptureFlow. With **Don't update on Sundays** (on by default) it doesn't check, download or install on a Sunday, and it never installs while recording or streaming.

## Verse detection

1. Open **Verse Detection**, choose the audio input (for example the mixer feed) and the speech engine, then click **Start Listening**.
2. Everything runs offline. Pick the engine that suits the speaker:
   - **Whisper** (default): whisper.cpp with the `base.en` model. It handles accents far better. In tests with Nigerian English voices it got 31–32 of 32 spoken references, against 12 of 32 for Vosk (18 after parser improvements). Speech is cut into phrases at pauses (at most ~7 s), so a reference appears about 1 s after the phrase ends.
   - **Vosk**: lighter, and shows words as they are spoken, but is reliable only with US-style accents. Its first start unpacks a ~40 MB model, which takes a few seconds.
3. Detected references appear in the queue and the newest goes to Preview. From the queue, use **Preview**, **Live**, **+** (add to schedule) or **✕**.
4. **Auto-live** sends each new detection straight to the output.

Recognised forms include:
- "John three sixteen" / "John chapter three verse sixteen"
- "first Corinthians thirteen four to seven" / "verses four through seven"
- "Psalm twenty three" (chapter only: Psalms, or when "chapter" is said)
- "Psalm one hundred and nineteen verse one hundred and five"
- Follow-ups: after John 3:16, "verse seventeen" gives John 3:17 (can be turned off)
- Common mishearings, such as "romans **a** twenty eight", "look **adverse** thirty one", "vest" or "reverse" for "verse", and "efficient" for Ephesians
- Speech-to-text number styles: "Romans 828" → 8:28, "Jeremiah 2911" → 29:11, "13-4 to 7" → 13:4-7
- Accent effects: if a verse can't exist, a "-ty" number is read as "-teen" (John 3 verse "60" → 3:16), and a chapter that lost its "-ty" gains it back (Isaiah "4, 31" → 40:31)

To avoid false hits from everyday words like "Mark", "Job" or "Acts", a spoken reference needs a chapter and a verse, or the word "chapter". Every reference is checked against the Bible, so impossible chapters or verses are ignored.

### Follow mode

After a reference is detected (or you put a scripture on screen yourself), ScriptureFlow follows that passage. The Live pane shows **Following: John 3:16** with an on/off switch and a lock.

- **Voice commands**: “next verse”, “following verse”, “read on”, “continue reading” (+1); “previous verse”, “go back one verse” (−1); “verse 18”, “skip to verse eighteen”, “verse number five”; “next chapter” / “previous chapter”. Moves wrap at chapter and book ends (John 3:36 → John 4:1, Malachi 4:6 → Matthew 1:1). Plain “continue” and “go back” count only when said on their own, so “let us continue to pray” and “go back to Egypt” are ignored.
- **Read-along**: the last spoken words are compared with the current and next verse, ignoring case, punctuation, old spellings (thee/thou, -eth/-est) and single misheard letters. When the next verse scores at least 60% and better than the current one, ScriptureFlow moves on. It compares against both the selected version and the KJV.
- **Quote search**: a sentence of 6+ words that closely matches a verse's wording (≥75%) is suggested in the queue with its score, even when the preacher doesn't give the reference. Nothing is downloaded: it searches the Bibles already in ScriptureFlow.
- **Bible version by voice**: "switch to the NIV", "read it in the King James", "N.I.V.", "the New International Version", "John 3:16 in the ESV". The version changes in the Scriptures tab, and the passage in Preview and on Live is shown again in it. A reference in the same sentence comes up in that version. Only versions installed in the Scriptures tab can be used; for any other, ScriptureFlow says it heard it and that it isn't installed. Names that are also ordinary words (the Message, Amplified, Good News, New Living, God's Word) only count after a word like "switch", "read it in" or before "version" / "translation", so "the message of the cross" changes nothing. Turn it off with **Bible version by voice** in the Verse Detection tab.
- **AI verse finder (optional, ☰ Menu → Settings)**: sentences no other method matched can be sent to Claude (Anthropic API, `claude-opus-5-5`; needs an API key and internet, and the sermon text leaves the computer) or to a local [Ollama](https://ollama.com) model (offline). The AI returns a verse with a confidence. ScriptureFlow checks it against the Bible and puts it in **Preview** only. Requests are limited to one every few seconds (default 5).
- **Safety**: Auto-live only acts on exact references, voice commands and read-along. Quote matches and AI suggestions never go live by themselves. Any manual change to the output (Go Live, arrow keys, clicking a slide, Black, Clear) pauses automation for 10 seconds: the indicator shows “paused”, and detections go to Preview instead. **Lock** (🔒) keeps the followed passage: references the preacher mentions in passing go to the queue only, while voice commands and read-along keep working in the locked passage.

The text box under the transcript runs typed sentences through the same detection path, so you can test without a microphone.

## Building from source

```bash
npm install
npm run setup-assets   # downloads the KJV, BSB, WEB, ASV and YLT Bibles, the Vosk model, whisper.cpp + the Whisper base.en model, and FFmpeg; copies pdf.js
npm start              # run in development
npm test               # reference-parser, follow-mode, recorder, archive/backup/stream/remote and song-import tests
npm run dist           # build release/ScriptureFlow-Setup-<version>.exe
```

If Electron's own download step is blocked by npm, run `npm approve-scripts electron` and then `node node_modules/electron/install.js`.

Project layout:

```
src/main/        Electron main process (windows, app:// protocol, storage, outputs.js + ndi-worker.js, recorder.js,
                 streamer.js, archive.js, backup.js, updater.js, remote.js, songimport.js, present.js, backgrounds.js) + preload
src/renderer/    control window (index.html, app.js, detection.js, recording.js, streaming.js, archive.js, outputs.js,
                 timers.js, importers.js, backgrounds.js, styles.css)
src/projector/   output window (projector, and the stream output with ?view=stream)
src/stage/       stage display window
src/remote/      phone remote page
src/bggen/       the built-in motion background generator (drawn on a canvas, encoded by FFmpeg)
src/vendor/      pdf.js
src/recorder/    hidden pages whose frames are recorded or streamed (program, stream with captions, clean camera, slides)
src/shared/      refparser.js (reference parser), follow.js (follow mode, read-along, quote search), render.js (slide renderer), stagerender.js (stage display)
resources/       Bibles, speech models, whisper.cpp and FFmpeg (bundled as extra resources)
scripts/         asset download, icon generator, parser tests
```

User data is stored in `%APPDATA%\ScriptureFlow\data`, and imported photos, videos and theme backgrounds in `%APPDATA%\ScriptureFlow\media`.

Development aids, controlled by environment variables: `LW_SELFTEST=<file.wav>` runs an audio file through recognition and detection and prints the result. `LW_BENCH=<folder>` (with optional `LW_ENGINE=vosk`) does the same for every clip in a folder. `LW_SCREENSHOT=<folder>` saves screenshots of the windows. `LW_USERDATA=<folder>` uses a separate profile folder. `LW_RECORDINGS_DIR=<folder>` records somewhere other than Documents. `LW_FFMPEG_CMD='["node.exe","scripts/fake-ffmpeg.js"]'` replaces FFmpeg with a stand-in that checks the frame and audio plumbing without encoding. `LW_OFFSCREEN_OUTPUTS=1` opens output windows off screen, `LW_FAKE_DISPLAYS=1` adds a pretend second display, `LW_NDI_FAKE=1` runs NDI without the runtime, `LW_NDI_DLL` and `LW_SOFFICE` point at the NDI library and LibreOffice, and `LW_TEST_SONG_FILES` / `LW_TEST_PRESENT_FILE` skip the file dialogs of the importers, and `LW_FAKE_FREE_GB=<n>` pretends the recordings drive has that much free space. With `LW_SCREENSHOT` the built-in backgrounds are only made if `LW_BGGEN=1` (`LW_BGGEN_FAST=1` makes small 2-second versions); `LW_PEXELS_BASE` and `LW_PEXELS_KEY` point Pexels searches at a stand-in server.

## Credits

- Speech recognition: [whisper.cpp](https://github.com/ggml-org/whisper.cpp) with OpenAI Whisper `base.en` (MIT), and [Vosk](https://alphacephei.com/vosk/) via [vosk-browser](https://github.com/ccoreilly/vosk-browser) (Apache 2.0)
- Motion backgrounds from [Pexels](https://www.pexels.com) (free to use under the Pexels license; downloaded by the user with their own API key)
- PDF rendering: [pdf.js](https://mozilla.github.io/pdf.js/) (Apache 2.0); NDI via [koffi](https://koffi.dev) (MIT) and the NDI Runtime installed by the user (NDI® is a registered trademark of Vizrt NDI AB); QR codes: [node-qrcode](https://github.com/soldair/node-qrcode) (MIT)
- Recording: [FFmpeg](https://ffmpeg.org) 8.0 essentials build by [Gyan Doshi](https://www.gyan.dev/ffmpeg/builds/), GPL v3. It is shipped unmodified as a separate program in the installation's `resources\ffmpeg` folder (with its licence); its source is available from ffmpeg.org.
- Bible texts: King James Version, American Standard Version, Young's Literal Translation (public domain); World English Bible (public domain, from [eBible.org](https://ebible.org)); Berean Standard Bible (CC0, via [scrollmapper/bible_databases](https://github.com/scrollmapper/bible_databases))
