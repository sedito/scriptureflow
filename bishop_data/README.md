# Bishop Joshua N. Simeon: speaker profile data for ScriptureFlow

Built on 10 Dec 2026 from 297 service transcripts (YouTube captions) in `D:\01 - Services (Part 1)`: 690 hours and 4.65M words.
Two duplicate files were skipped (081 is a copy of 082, and 239 is part of 226).

How references were found: a regex parser over spoken and captioned forms, validated against KJV versification. Repeats of the same reference within 90 s count once.
How quotes were found: matches of 8+ consecutive words against KJV text (public domain).
Translation comparison: KJV, ASV, YLT and BBE only (public-domain texts). NKJV, NIV, AMP, MSG and TPT weren't available to compare.

**Train/eval split:** 20 sermons (6 Breakthrough, 8 Prophetic, 4 Waste My Wasters, 2 Wonder Night) are held out in `eval_set.json`.
`verse_priors.json` was built *without* them. The Whisper prompt uses only verses that are also top-ranked in the training sermons.

**Known limits:**
- YouTube captions are imperfect. They garble words and glue numbers ("Exodus 232"), and they mix in the congregation's responses. Counts are approximate, and the eval "truth" is silver-standard.
- Bare "verse N" mentions and chapter-only references are counted, but they aren't resolved to a full reference in `all_references.csv`.
- Quote detection only sees KJV-like wording. Paraphrases and quotes from other translations are under-counted.
