// Voice input controller for the Prompt Input prototype.
//
// No framework, no dependencies. It picks a speech-to-text path per browser:
//   1. The browser's own speech recognition (Web Speech API) when it exists.
//      If it needs a one-time on-device language pack (Firefox 160+, Chrome
//      with processLocally), it installs it first.
//   2. Otherwise, or when the browser's engine fails (for example `network`
//      in Electron, or a blocked speech service in Safari), it records with
//      MediaRecorder and hands the audio to `transcribe(blob)`, which is where
//      a server route calling the AI SDK's `transcribe()` goes.
// A Web Audio AnalyserNode on the same microphone drives the level ring.

;(function (global) {
  const SR = global.SpeechRecognition || global.webkitSpeechRecognition || null

  function pickMimeType() {
    if (!global.MediaRecorder) return null
    const types = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus",
    ]
    return types.find((t) => MediaRecorder.isTypeSupported?.(t)) ?? ""
  }

  function capabilities() {
    const mic = !!navigator.mediaDevices?.getUserMedia
    return {
      mic,
      speech: !!SR,
      speechPrefixed: !global.SpeechRecognition && !!global.webkitSpeechRecognition,
      onDevice: !!(SR && typeof SR.available === "function"),
      recorder: mic && !!global.MediaRecorder,
      mimeType: pickMimeType(),
    }
  }

  // Loudness meter: RMS of the waveform in dBFS, mapped to 0..1 and smoothed
  // with separate rise (attack) and fall (release) times, like a VU meter.
  //
  // Two loops on purpose: animation frames drive the ring (they pause in a
  // background tab, which is fine for visuals), and a plain timer drives the
  // "did it hear anything / gone quiet" logic, which must keep running if the
  // person switches tabs while dictating.
  class Meter {
    constructor(ctx, stream, opts) {
      this.o = opts // { attackMs, releaseMs, onFrame(level), onSample?(db, now) }
      this.ctx = ctx
      this.level = 0
      this.src = ctx.createMediaStreamSource(stream)
      this.an = ctx.createAnalyser()
      this.an.fftSize = 1024
      this.src.connect(this.an)
      this.buf = new Float32Array(this.an.fftSize)
      this.last = performance.now()
      const tick = (now) => {
        if (!this.an) return
        const db = this.db()
        // -60 dBFS (quiet room) -> 0, -15 dBFS (close, loud voice) -> 1
        const target = Math.min(1, Math.max(0, (db + 60) / 45))
        const dt = Math.max(0, now - this.last)
        this.last = now
        const tau = target > this.level ? this.o.attackMs : this.o.releaseMs
        this.level += (target - this.level) * (1 - Math.exp(-dt / Math.max(1, tau)))
        this.o.onFrame(this.level)
        this.raf = requestAnimationFrame(tick)
      }
      this.raf = requestAnimationFrame(tick)
      if (this.o.onSample)
        this.timer = setInterval(() => this.an && this.o.onSample(this.db(), performance.now()), 50)
    }
    db() {
      this.an.getFloatTimeDomainData(this.buf)
      let sum = 0
      for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i]
      return 10 * Math.log10(sum / this.buf.length + 1e-12)
    }
    stop() {
      cancelAnimationFrame(this.raf)
      clearInterval(this.timer)
      try {
        this.src.disconnect()
      } catch {}
      this.an = null
    }
  }

  const SPEAKING_DB = -50 // louder than this counts as "heard something"

  class VoiceInput {
    constructor(options) {
      this.o = {
        lang: navigator.language || "en-US",
        engine: "auto", // "auto" | "speech" | "record"
        silenceMs: 0, // 0 = never stop on silence
        attackMs: 30,
        releaseMs: 180,
        transcribe: null, // async (blob, { duration, lang }) => string
        onState() {}, // (state, detail)
        onText() {}, // (text, interim, phase) phase: "live" | "done" | "cancel"
        onLevel() {}, // (level 0..1)
        onInfo() {}, // diagnostics
        ...options,
      }
      this.state = "idle"
      this.session = null
      this.speechBroken = false // after a `network` failure, go straight to recording
    }

    set(options) {
      Object.assign(this.o, options)
      if (this.meter) {
        this.meter.o.attackMs = this.o.attackMs
        this.meter.o.releaseMs = this.o.releaseMs
      }
    }

    get busy() {
      return ["starting", "listening", "stopping", "transcribing", "downloading"].includes(this.state)
    }

    _set(state, detail = "") {
      this.state = state
      this.o.onState(state, detail)
    }

    async start() {
      if (this.busy) return
      const caps = capabilities()
      const s = { final: "", interim: "", heardMs: 0, samples: 0, quietSince: 0, startedAt: 0 }
      this.session = s
      this._set("starting")

      // Everything up to the first await runs inside the click:
      // - the AudioContext, so browsers that need a gesture (Safari) let it run;
      // - the browser's speech engine, because Firefox 160+ uses this click to
      //   offer its one-time model download (the offer needs a fresh click).
      const AC = global.AudioContext || global.webkitAudioContext
      if (caps.mic && AC) {
        this.ctx = new AC()
        this.ctx.resume?.()
      }
      let micError = null
      s.mic = (caps.mic
        ? navigator.mediaDevices
            .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
            .catch((err) => ((s.micError = micError = err), null))
        : Promise.resolve(null)
      ).then((stream) => {
        if (s !== this.session) {
          stream?.getTracks().forEach((t) => t.stop())
          return null
        }
        if (stream) {
          this.stream = stream
          if (this.ctx)
            this.meter = new Meter(this.ctx, stream, {
              attackMs: this.o.attackMs,
              releaseMs: this.o.releaseMs,
              onFrame: (level) => this.o.onLevel(level),
              onSample: (db, now) => this._sample(s, db, now),
            })
        }
        return stream
      })

      const engine = this._chooseEngine(caps)
      this.o.onInfo({ engine, switchedFrom: null })
      if (!engine) return this._fail("unsupported", "Voice input isn't available here.")
      if (engine === "speech") this._startSpeech(s)

      const stream = await s.mic
      if (s !== this.session) return
      if (!stream) {
        if (micError) this.o.onInfo({ lastError: micError.name })
        const blocked = micError?.name === "NotAllowedError" || micError?.name === "SecurityError"
        // The speech engine can carry on without the ring, unless the mic is blocked.
        if (engine === "speech" && !blocked) return
        if (blocked) return this._fail("denied", "Mic blocked. Allow it in site settings.")
        if (micError?.name === "NotFoundError") return this._fail("error", "No microphone found.")
        return this._fail("error", "Couldn't start the mic. Try again.")
      }
      if (engine === "record") this._startRecorder(s)
    }

    // Tap the mic again: finish and keep the words.
    stop() {
      const s = this.session
      if (!s) return
      if (this.state === "starting") return this.cancel()
      if (this.state !== "listening") return
      if (this.rec) {
        // The browser sends its last words, then `end`.
        this._set("stopping")
        this.rec.stop()
        clearTimeout(this.stopTimer)
        this.stopTimer = setTimeout(() => {
          if (s === this.session && this.state === "stopping") this._finishSpeech(s)
        }, 2000)
      } else if (this.recorder && this.recorder.state !== "inactive") {
        this.recorder.stop() // -> onstop -> transcribe
      }
    }

    // The person started typing. Like Apple's Dictation, typing is never
    // blocked. Browser speech: stop listening and keep the words already on
    // screen. Recording: stop and transcribe; the words still arrive.
    handOff() {
      if (!this.session) return
      if (this.state === "starting") return this.cancel()
      if (this.state === "listening" && this.recorder) return this.stop()
      if (this.state === "listening" || this.state === "stopping") {
        this.session = null
        this._release()
        this._set("idle")
      }
    }

    // Drop everything, for example when the mic never started.
    cancel() {
      if (!this.session) return
      this.session = null
      this._release()
      this.o.onText("", "", "cancel")
      this._set("idle")
    }

    _chooseEngine(caps) {
      const want = this.o.engine
      const canRecord = caps.recorder
      if (want === "speech") return caps.speech ? "speech" : null
      if (want === "record") return canRecord ? "record" : null
      if (caps.speech && !this.speechBroken) return "speech"
      return canRecord ? "record" : null
    }

    _listening(s) {
      if (s !== this.session) return
      if (!s.startedAt) s.startedAt = performance.now()
      this._set("listening")
    }

    // ---- Path 1: the browser's speech recognition ------------------------

    _startSpeech(s, { processLocally = false } = {}) {
      const rec = new SR()
      this.rec = rec
      rec.lang = this.o.lang
      rec.interimResults = true
      rec.continuous = true
      if (processLocally && "processLocally" in rec) rec.processLocally = true
      rec.onstart = () => this._listening(s)
      rec.onresult = (e) => {
        if (s !== this.session) return
        let final = ""
        let interim = ""
        for (let i = 0; i < e.results.length; i++) {
          const r = e.results[i]
          if (r.isFinal) final += r[0].transcript
          else interim += r[0].transcript
        }
        s.final = final
        s.interim = interim
        this.o.onText(final, interim, "live")
      }
      rec.onerror = (e) => this._speechError(s, rec, e.error)
      rec.onend = () => {
        if (s !== this.session || this.rec !== rec) return
        this._finishSpeech(s)
      }
      try {
        rec.start()
      } catch {
        this._speechError(s, rec, "start-failed")
      }
    }

    async _speechError(s, rec, code) {
      if (s !== this.session || this.rec !== rec) return
      this.o.onInfo({ lastError: code })
      if (code === "aborted") return
      this.rec = null
      try {
        rec.abort()
      } catch {}

      if (code === "no-speech") return this._fail("error", "Didn't hear anything. Try again.")

      // On-device engines (Firefox 160+, Chrome with processLocally) need a
      // one-time language pack. Firefox offers it from start() itself; this
      // covers the case where that offer didn't happen.
      if ((code === "service-not-allowed" || code === "language-not-supported") && SR?.available) {
        const ready = await this._languagePack(s)
        if (s !== this.session) return
        if (ready) return this._startSpeech(s, { processLocally: true })
      }

      // The speech engine may fail before the mic answers; wait for it.
      const stream = await s.mic
      if (s !== this.session) return
      if (!stream) {
        const name = s.micError?.name
        if (name === "NotAllowedError" || name === "SecurityError" || code === "not-allowed")
          return this._fail("denied", "Mic blocked. Allow it in site settings.")
        return this._fail("error", name === "NotFoundError" ? "No microphone found." : "Speech recognition failed. Try again.")
      }

      // Anything else (`network` in Electron and some Chromium builds,
      // `not-allowed` when Safari's speech service is off or a model download
      // was refused, `audio-capture`): keep listening by recording instead,
      // if we're allowed to choose.
      if (this.o.engine === "auto" && capabilities().recorder) {
        if (code === "network") this.speechBroken = true
        this.o.onInfo({ engine: "record", switchedFrom: code })
        return this._startRecorder(s)
      }
      return this._fail("error", "Speech recognition failed. Try again.")
    }

    async _languagePack(s) {
      const opts = { langs: [this.o.lang], processLocally: true }
      try {
        const status = await SR.available(opts)
        this.o.onInfo({ languagePack: status })
        if (status === "available") return true
        if (status !== "downloadable" && status !== "downloading") return false
        if (s !== this.session) return false
        const name = languageName(this.o.lang)
        this._set("downloading", `Getting the ${name} voice pack (one time)…`)
        const ok = await SR.install(opts)
        this.o.onInfo({ languagePack: ok ? "installed" : "install failed" })
        return ok
      } catch (err) {
        this.o.onInfo({ languagePack: "error: " + (err?.name || err) })
        return false
      }
    }

    _finishSpeech(s) {
      if (s !== this.session) return
      clearTimeout(this.stopTimer)
      const text = (s.final + s.interim).trim()
      this.session = null
      this.rec = null
      this._release()
      if (!text) return this._fail("error", "Didn't catch that. Try again.", true)
      this.o.onText(text, "", "done")
      this._set("idle")
    }

    // ---- Path 2: record, then transcribe on a server ----------------------

    _startRecorder(s) {
      const mimeType = pickMimeType()
      let recorder
      try {
        recorder = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined)
      } catch {
        return this._fail("error", "Recording isn't supported here.")
      }
      this.recorder = recorder
      const chunks = []
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data)
      recorder.onstop = () => this._afterRecording(s, recorder, chunks)
      recorder.start(250)
      this._listening(s)
    }

    async _afterRecording(s, recorder, chunks) {
      if (s !== this.session) return
      this.recorder = null
      const duration = (performance.now() - s.startedAt) / 1000
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" })
      // Too few samples to judge (timers throttled hard) counts as heard.
      const heard = s.heardMs > 150 || s.samples < 4
      this._release()
      this.o.onInfo({ recording: { blob, duration, heard } })
      // Don't send silence to a paid transcription API.
      if (!heard) {
        this.session = null
        return this._fail("error", "Didn't hear anything. Try again.", true)
      }
      this._set("transcribing")
      try {
        const text = await this.o.transcribe(blob, { duration, lang: this.o.lang })
        if (s !== this.session) return
        this.session = null
        this.o.onText(text.trim(), "", "done")
        this._set("idle")
      } catch {
        if (s !== this.session) return
        this.session = null
        this._fail("error", "Couldn't turn that into text. Try again.", true)
      }
    }

    // ---- Shared -------------------------------------------------------------

    _sample(s, db, now) {
      if (s !== this.session || this.state !== "listening") return
      // Background tabs throttle timers to about 1 per second, so cap each
      // step: a single loud sample can't count as more than 100 ms of speech.
      const dt = s.lastSample ? Math.min(100, now - s.lastSample) : 0
      s.lastSample = now
      s.samples++
      if (db > SPEAKING_DB) {
        s.heardMs += dt
        s.quietSince = 0
        return
      }
      if (!s.quietSince) s.quietSince = now
      if (this.o.silenceMs > 0 && s.heardMs > 150 && now - s.quietSince > this.o.silenceMs) this.stop()
    }

    _fail(state, detail, alreadyEnded = false) {
      if (!alreadyEnded) {
        this.session = null
        if (this.rec) {
          const r = this.rec
          this.rec = null
          try {
            r.abort()
          } catch {}
        }
        this._release()
      }
      this.o.onText("", "", "cancel")
      this._set(state, detail)
    }

    _release() {
      clearTimeout(this.stopTimer)
      if (this.rec) {
        const r = this.rec
        this.rec = null
        try {
          r.abort()
        } catch {}
      }
      if (this.recorder && this.recorder.state !== "inactive") {
        this.recorder.onstop = null
        try {
          this.recorder.stop()
        } catch {}
      }
      this.recorder = null
      this.meter?.stop()
      this.meter = null
      this.stream?.getTracks().forEach((t) => t.stop())
      this.stream = null
      this.ctx?.close?.()
      this.ctx = null
      this.o.onLevel(0)
    }
  }

  function languageName(lang) {
    try {
      return new Intl.DisplayNames(["en"], { type: "language" }).of(lang.split("-")[0])
    } catch {
      return lang
    }
  }

  global.VoiceKit = { VoiceInput, Meter, capabilities, languageName, SR }
})(window)
