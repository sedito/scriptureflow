# Bishop detection — per-step results

Measured with `tools/eval_bishop.js` in **caption-replay mode**: the 20 held-out sermons'
YouTube caption transcripts (the silver-standard truth) are replayed segment-by-segment through the
real `RefParser` + the active speaker profile and its 3-minute continuation state machine. Scored
against `eval_set.json` (406 truth references) with a ±45 s window, KJV numbering.

Caption mode measures **reference recall / precision** (the parser, normaliser, aliases, chapter-only
arming and continuation). It does **not** exercise Whisper, so it reports no ASR latency and no gain
from the rolling Whisper prompt — the caption text is itself the truth, so the detection offset is ~0
by construction. For true latency and the Whisper-prompt effect, run the harness in `--mode audio`
(needs `yt-dlp`; see `reports/README.md`).

> Precision here is a **lower bound**: the captions miss real references and contain errors, so some
> "false positives" are genuine references the captions never logged (especially bare "verse N"
> continuations the preacher clearly spoke). Hand-check the false-positive lists before reading too
> much into the precision column.

## Progression

| Step | What changed | Recall | Precision |
|---|---|--:|--:|
| 0 | **Baseline** — current code, no speaker profile | 91.9% (373/406) | 74.2% (377/508) |
| 4 | **+ Normalisation & profile aliases** — glued `verse4`, drop `um`/`uh`/`>>`, congregation noise; profile book-name variants ("philippines", "second king"…) | 93.8% (381/406) | 74.1% (383/517) |
| 5–6 | **+ Chapter-only arming** — a scripture lead-in ("in the book of …") arms the detector so chapter-only refs ("Genesis 15", "Ezekiel 37") are caught as Preview suggestions | **95.3% (387/406)** | **74.2% (400/539)** |

**Net: +3.4 points of recall (14 of the 33 baseline misses now caught) with precision held flat.**

The biggest single lever was fixing what the normaliser unblocks plus chapter-only arming: before,
"In the book of Exodus **um** chapter 23 verse 20" failed to parse because `um` sat between the book
and the chapter, and chapter-first references like "the book of Genesis 15" were rejected outright in
speech mode.

## Steps measured elsewhere

- **Step 3 (Whisper rolling prompt + budget)** — only observable in `--mode audio`; verified by unit
  test that the built prompt stays within the 220-token budget and keeps the profile prompt + last
  reference (`scripts/test-profile.js`).
- **Step 7 (unreferenced-quote matching: priors re-rank + formula blacklist)** — run the harness with
  `--quotes` to measure the extra recall from quote matches and its precision. The blacklist (prayer
  formulas such as "in the name of Jesus Christ of Nazareth" / Acts 2:38, 3:6, 16:18 …) is verified by
  unit test: those verses never surface from a text match alone.

## How to reproduce

```
# baseline (no profile)
npm run eval-bishop -- --mode captions --profile off --report bishop_data/reports/baseline.md
# current (Bishop profile)
npm run eval-bishop -- --mode captions --profile bishop_simeon --report bishop_data/reports/profile.md
# with quote matching (Step 7)
npm run eval-bishop -- --mode captions --profile bishop_simeon --quotes
```

Point the harness at the transcript corpus with `--transcripts "<dir>"` or the `BISHOP_TRANSCRIPTS`
environment variable (default `D:\01 - Services (Part 1)`).
