# Prompt Input voice prototype

A prototype for adding voice input to [shadcn/ui's Prompt Input](https://ui.shadcn.com/docs/ai-elements/radix/prompt-input). Plain HTML, CSS and JavaScript with shadcn/ui's theme tokens and sizes. Not an official shadcn page.

**Live demo:** https://imjustinliao.github.io/prompt-input-voice/

![The mic in Send's spot: tap, talk, and the words land in the box](images/demo.gif)

## What it does

- A mic in Send's spot while the box is empty, like Messages on iPhone. Once you type, it's Send again.
- Clear states: starting, listening, transcribing, error, mic blocked, and a one-time voice pack download.
- Speech-to-text in every browser:
  1. The browser's own speech recognition (Web Speech API) when it works.
  2. When it's missing or fails (`network`, `not-allowed`, `service-not-allowed`), it records with `MediaRecorder` and posts the clip to a server route that calls the AI SDK's `transcribe()`. The route is a stub here, so nothing is sent anywhere.
- Small level bars from a Web Audio `AnalyserNode`, so you can see the mic hears you. They hold still with `prefers-reduced-motion`.
- Behaves like Apple's Dictation: Escape finishes and keeps the words, typing takes over from voice, and it stops after 30 s of silence.

![Every state](images/states.png)

## Files

- `voice.js`: the voice controller (engine choice, fallbacks, level meter). No dependencies.
- `index.html`, `lab.js`: the demo page and the design options.
- `serve.py`: a local static server. Run `python3 serve.py`, then open http://localhost:4600. Locally the page also shows the design lab controls.

## Browser notes (November 2026)

- Chrome, Edge and Safari have the Web Speech API (Safari with the `webkit` prefix).
- Firefox 160+ on desktop recognizes speech on-device only. The first use downloads a language model, which Firefox offers when `start()` runs inside a click.
- Firefox for Android has no Web Speech API, so the button records instead.
- Electron apps have the API, but it fails with `network`, so the button records instead.

## Known limits

Tested in Chrome 158 on macOS with a recorded sentence as the microphone: the recording path works end to end, and Chrome's speech engine transcribed the same clip. Not tested yet with a live mic, in Safari, in Firefox, or on Android.

## License

MIT
