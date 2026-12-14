# macOS native engines

The mac build bundles its own copies of the whisper.cpp speech engine and FFmpeg here. Unlike the
Windows binaries (which are committed under `resources/whisper`, `resources/whisper-gpu` and
`resources/ffmpeg`), these are **not committed** — they are produced on a macOS runner by
`.github/workflows/build-mac.yml`:

```
resources/mac/whisper/whisper-server   + its *.dylib        (whisper.cpp, CPU, built from source)
resources/mac/ffmpeg/ffmpeg            + libs/*.dylib        (Homebrew FFmpeg, made relocatable)
```

`package.json` maps these into the app bundle as `Contents/Resources/whisper` and
`Contents/Resources/ffmpeg`, the same destinations the Windows build uses, so the main process finds
them with the same paths (it only changes the executable suffix: `whisper-server` / `ffmpeg` vs the
`.exe` names on Windows).

## Building locally on a Mac

If you want to run `npm run dist:mac` on your own Mac, first populate these folders the way the CI
workflow does (build whisper.cpp with `-DGGML_METAL=OFF`, and make a relocatable FFmpeg with
`dylibbundler`). See the `Build whisper.cpp` and `Make relocatable FFmpeg` steps in
`.github/workflows/build-mac.yml` for the exact commands.

## Not signed yet

The CI build is unsigned and not notarized. Before first launch, clear the quarantine flag:

```
xattr -dr com.apple.quarantine /Applications/ScriptureFlow.app
```

To ship signed, notarized builds, add the Apple Developer secrets listed at the top of the workflow.
