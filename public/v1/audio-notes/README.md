# Audio notes

Audio notes are regular Channels messages with three coordinated pieces:

- `text` is the searchable transcript. Agents and existing message search read it
  without any audio-specific logic.
- The original recording is a normal Channels attachment.
- `metadata.audio_note` contains waveform presentation data:

```json
{
  "version": 1,
  "duration_seconds": 18.42,
  "peaks": [0.12, 0.44, 0.81],
  "transcription_model": "gpt-4o-transcribe"
}
```

## Server API

`POST /v1/audio-notes/organizations/:orgId/transcriptions` accepts authenticated
`multipart/form-data` with a required `file` and optional `language` and `prompt`
fields. It returns:

```json
{
  "ok": true,
  "transcription": {
    "text": "Searchable transcript",
    "model": "gpt-4o-transcribe",
    "usage": {}
  }
}
```

The server calls OpenAI so API keys never reach the browser. Configure
`OPENAI_API_KEY`; optionally override `OPENAI_TRANSCRIPTION_MODEL` and
`OPENAI_TRANSCRIPTION_TIMEOUT_MS`.

The reusable provider wrapper is `audio-notes/transcription.ts`. It validates
supported audio types and the 25 MB application limit before calling OpenAI.

## Browser library

`libraries/audio-notes/audio-notes.js` exposes `window.FirstMateAudioNotes`:

- `record(options)` records and returns a `File`, duration, and waveform peaks.
- `recordInline({ mount })` records directly inside a composer.
- `transcribe(orgId, file, options)` calls the authenticated server endpoint.
- `prepare(orgId, channelId, options)` records, transcribes, and uploads.
- `prepareInline(orgId, channelId, { mount, onRemove })` runs the inline
  record → transcribe → attach flow while rendering each state in `mount`.
- `createPlayer(options)`, `playerHtml(options)`, `hydrate(container)` and
  `formatTime(seconds)` hand off to the shared player below (same signatures;
  note players leave out the speed control).

## Playback: one player

`libraries/audio-player/audio-player.js` (`window.FirstMateAudioPlayer`) plays
every recording on the platform: audio notes, call recordings and voicemail in
Communications and Phone settings, the `audio` custom field, and Google LSA call
recordings. It loads before `audio-notes.js`. Do not add another `<audio controls>`
player; the hidden autoplay element for a live WebRTC call and the phone tray's
tone test are not players and stay as they are.

- `html({ url, duration, peaks, label, speed, download })` returns markup that
  works as soon as it is in the page: one set of document listeners drives every
  player, so there is no hydrate step and a list patched in place keeps playing
  (`data-patch-opaque`). `create(options)` returns the element.
- Long recordings: `preload="none"` (nothing is fetched before play), seeking only
  sets `currentTime` so the browser asks the media route for a byte range, and a
  speed control (0.75x–2x, on by default). The waveform is drawn only from stored
  peaks (`metadata.audio_note.peaks`, at most 120 bars); without them the player
  shows a plain progress bar. It never downloads or decodes a file to draw it.
- One recording plays at a time.

Run `tests/audio-player-browser.test.mjs` for changes to the player.

`prepare()` returns `{ text, attachment, metadata }`. Post `text` as the normal
message body, `attachment.id` in `attachment_ids`, and
`{ audio_note: metadata }` as message metadata.
