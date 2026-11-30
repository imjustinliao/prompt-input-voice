// Design lab around the voice controller: the working demo, the side-by-side
// option cards, every state, and the timing controls.

;(function () {
  const { VoiceInput, Meter, capabilities, languageName, SR } = window.VoiceKit
  // Local runs are the design lab; anywhere else (the published demo) hides lab-only parts.
  const params = new URLSearchParams(location.search)
  const LAB = (["localhost", "127.0.0.1"].includes(location.hostname) || params.has("lab")) && !params.has("public")
  if (!LAB) document.documentElement.dataset.mode = "public"
  const $ = (s, el = document) => el.querySelector(s)
  const $$ = (s, el = document) => [...el.querySelectorAll(s)]

  // lucide icons (the set shadcn/ui uses)
  const svg = (inner, extra = "") =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${inner}</svg>`
  const I = {
    plus: svg('<path d="M5 12h14"/><path d="M12 5v14"/>'),
    arrowUp: svg('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>'),
    chev: svg('<path d="m6 9 6 6 6-6"/>', 'class="chev"'),
    mic: svg('<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>'),
    micOff: svg('<path d="M12 19v3"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M16.95 16.95A7 7 0 0 1 5 12v-2"/><path d="M18.89 13.23A7 7 0 0 0 19 12v-2"/><path d="m2 2 20 20"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/>'),
    stop: svg('<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/>'),
    spin: svg('<path d="M21 12a9 9 0 1 1-6.219-8.56"/>'),
    alert: svg('<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>'),
  }

  const PLACEHOLDER = "Ask the agent to change your code..."
  const LANG = navigator.language || "en-US"
  const STATUS = {
    idle: "",
    starting: "Starting the mic…",
    listening: "Listening",
    stopping: "Finishing…",
    transcribing: "Turning speech into text…",
    downloading: `Getting the ${languageName(LANG)} voice pack (one time)…`,
    error: "Didn't catch that. Try again.",
    denied: "Mic blocked. Allow it in site settings.",
    unsupported: "Voice input isn't available here.",
  }
  const MIC_LABEL = {
    idle: "Start dictation",
    starting: "Starting microphone",
    listening: "Stop dictation",
    stopping: "Finishing",
    transcribing: "Transcribing",
    downloading: "Downloading voice pack",
    error: "Try dictation again",
    denied: "Microphone blocked. Try again",
    unsupported: "Dictation unavailable",
  }
  const BUSY = ["starting", "listening", "stopping", "transcribing", "downloading"]
  const ERRORS = ["error", "denied", "unsupported"]

  const micInner = () =>
    `<span class="lvl" aria-hidden="true"></span>` +
    `<span class="ico ico-mic">${I.mic}</span><span class="ico ico-stop">${I.stop}</span>` +
    `<span class="ico ico-spin">${I.spin}</span><span class="ico ico-alert">${I.alert}</span>` +
    `<span class="ico ico-micoff">${I.micOff}</span>` +
    `<span class="bars" aria-hidden="true"><i></i><i></i><i></i></span>` +
    `<span class="tip" aria-hidden="true"></span>`
  const micButton = (cls) =>
    `<button type="button" class="btn btn-outline btn-icon mic mic-solo ${cls}" aria-label="Start dictation">${micInner()}</button>`

  function piMarkup(compact) {
    return `<form class="pi${compact ? " compact" : ""}" data-state="idle" novalidate>
  <div class="ig">
    ${compact ? "" : `<textarea class="ig-textarea" rows="1" placeholder="${PLACEHOLDER}" aria-label="Message"></textarea>`}
    <div class="ig-addon">
      <button type="button" class="btn btn-outline btn-icon" aria-label="Attach files">${I.plus}</button>
      ${micButton("mic-left")}
      <div class="status" aria-hidden="true"><span class="dot"></span><span class="txt"></span></div>
      <span class="spacer"></span>
      <div class="menus">
        <button type="button" class="btn btn-outline menu-model">GPT-5 ${I.chev}</button>
        <button type="button" class="btn btn-outline menu-effort"><span class="menu-label">Effort</span> Medium ${I.chev}</button>
      </div>
      ${micButton("mic-right")}
      <button type="submit" class="btn btn-default btn-icon mic send" aria-label="Send">${micInner()}<span class="send-ico">${I.arrowUp}</span></button>
    </div>
  </div>
  <div class="sr-only" aria-live="polite"></div>
</form>`
  }

  const fmt = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000))
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
  }

  class PIView {
    constructor(host, opts) {
      host.innerHTML = piMarkup(!!opts.compact)
      this.el = $(".pi", host)
      this.ta = $("textarea", this.el)
      this.live = $("[aria-live]", this.el)
      this.left = $(".mic-left", this.el)
      this.right = $(".mic-right", this.el)
      this.send = $(".send", this.el)
      this.state = "idle"
      this.detail = ""
      this.startedAt = 0
      this.opts = {}
      this.el.addEventListener("submit", (e) => e.preventDefault())
      this.ta?.addEventListener("input", () => this.sync())
      this.setOpts(opts)
    }
    setOpts(o) {
      Object.assign(this.opts, o)
      const d = this.el.dataset
      d.ring = this.opts.ring
      d.color = this.opts.color
      d.placement = this.opts.placement
      d.feedback = this.opts.feedback
      if (this.opts.reduced) d.reduced = this.opts.reduced
      else delete d.reduced
      this.el.style.setProperty("--growth", this.opts.growth)
      this.sync()
    }
    get hasText() {
      return this.ta ? this.ta.value.trim().length > 0 : !!this.opts.hasText
    }
    activeMic() {
      const p = this.opts.placement
      if (p === "swap") return this.state === "idle" && this.hasText ? null : this.send
      return p === "by-attach" ? this.left : this.right
    }
    setState(state, detail = "") {
      if (state === "listening" && this.state !== "listening") this.startedAt = performance.now()
      this.state = state
      this.detail = detail || STATUS[state]
      this.el.dataset.state = state
      this.sync()
      if (this.live) this.live.textContent = state === "listening" ? "Listening. Press Escape to stop." : this.detail
    }
    timer() {
      return this.opts.fakeTimer ?? fmt(performance.now() - this.startedAt)
    }
    sync() {
      const st = this.state
      const busy = BUSY.includes(st)
      const mic = this.activeMic()
      for (const b of [this.left, this.right, this.send]) {
        if (b === mic) b.setAttribute("data-mic", "")
        else b.removeAttribute("data-mic")
      }
      for (const b of [this.left, this.right]) {
        b.setAttribute("aria-label", MIC_LABEL[st])
        b.setAttribute("aria-pressed", String(st === "listening"))
      }
      if (mic === this.send) {
        this.send.type = "button"
        this.send.disabled = false
        this.send.setAttribute("aria-label", MIC_LABEL[st])
        this.send.setAttribute("aria-pressed", String(st === "listening"))
      } else {
        this.send.type = "submit"
        this.send.disabled = !this.hasText || busy
        this.send.setAttribute("aria-label", "Send")
        this.send.removeAttribute("aria-pressed")
      }
      this.renderStatus()
    }
    renderStatus() {
      const st = this.state
      const txt = $(".status .txt", this.el)
      const tips = $$(".tip", this.el)
      if (st === "listening") {
        txt.innerHTML = `Listening <span class="timer">${this.timer()}</span> <span class="esc">· Esc to stop</span>`
        tips.forEach((t) => (t.innerHTML = `Listening<span class="timer">${this.timer()}</span>`))
      } else {
        txt.textContent = this.detail
        tips.forEach((t) => (t.textContent = this.detail))
      }
      if (this.ta) {
        // Errors go in the bubble instead: a placeholder is hidden once the box has text.
        const ph =
          this.opts.feedback === "placeholder" && st !== "idle" && !ERRORS.includes(st)
            ? st === "listening"
              ? `Listening ${this.timer()} · Esc to stop`
              : this.detail
            : PLACEHOLDER
        if (this.ta.placeholder !== ph) this.ta.placeholder = ph
      }
    }
    setLevel(l) {
      this.el.style.setProperty("--level", l.toFixed(3))
    }
    setJitter(j) {
      this.el.style.setProperty("--j1", j[0].toFixed(2))
      this.el.style.setProperty("--j2", j[1].toFixed(2))
      this.el.style.setProperty("--j3", j[2].toFixed(2))
    }
  }

  // ---------- Picks (saved per browser) ----------
  const DEFAULTS = {
    theme: "system",
    engine: "auto",
    // The proposed design
    ring: "bars",
    color: "neutral",
    placement: "swap",
    feedback: "placeholder",
    reduced: "still",
    release: 180,
    growth: 5,
    silence: "30000",
    previewSource: "sim",
    simulateReduced: "system",
  }
  const KEY = "voice-input-lab-picks-v1"
  let picks = { ...DEFAULTS }
  try {
    picks = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") }
  } catch {}
  if (!LAB) picks.previewSource = "sim"
  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(picks))
    } catch {}
  }

  const reduceMQ = matchMedia("(prefers-reduced-motion: reduce)")
  const reducedNow = () => (picks.simulateReduced === "on" || reduceMQ.matches ? picks.reduced : null)
  const viewOpts = () => ({
    ring: picks.ring,
    color: picks.color,
    placement: picks.placement,
    feedback: picks.feedback,
    growth: picks.growth,
    reduced: reducedNow(),
  })

  // ---------- Working demo ----------
  const main = new PIView($("#main-demo"), { ...viewOpts() })
  // Where dictated words go: the insertion point when the mic was tapped, like
  // Apple's Dictation. `written` is the box's text after our last write, so we
  // never overwrite anything the person typed in the meantime.
  let spot = null
  let errorTimer = 0

  function startDictation() {
    const ta = main.ta
    const a = ta.selectionStart ?? ta.value.length
    const b = ta.selectionEnd ?? a
    spot = { before: ta.value.slice(0, a), after: ta.value.slice(b), original: ta.value, written: ta.value }
    voice.start()
  }

  function placeWords(t) {
    const ta = main.ta
    const cur = ta.value
    let before = spot.before
    let after = spot.after
    if (cur !== spot.written) {
      // They typed while we were busy: keep their text, put ours at the spot.
      if (cur.startsWith(spot.before)) after = cur.slice(spot.before.length)
      else (before = cur), (after = "")
    }
    const left = before && t && !/\s$/.test(before) ? " " : ""
    const right = after && t && !/^\s/.test(after) ? " " : ""
    ta.value = before + left + t + right + after
    const caret = (before + left + t).length
    ta.setSelectionRange(caret, caret)
    spot.written = ta.value
  }
  const info = { engine: null, switchedFrom: null, lastError: null, recording: null, languagePack: null }

  async function transcribeStub(blob, { duration }) {
    // A real app: const res = await fetch("/api/transcribe", { method: "POST", body: blob })
    await new Promise((r) => setTimeout(r, 700 + Math.min(1300, duration * 120)))
    return `(${duration.toFixed(1)} s recorded. In a real app the server's transcribe() call returns the words here.)`
  }

  const voice = new VoiceInput({
    lang: LANG,
    engine: picks.engine,
    silenceMs: Number(picks.silence),
    releaseMs: picks.release,
    transcribe: transcribeStub,
    onState(state, detail) {
      main.setState(state, detail)
      clearTimeout(errorTimer)
      if (state === "error") errorTimer = setTimeout(() => voice.dismiss(), 4000)
    },
    onText(text, interim, phase) {
      if (!spot) return
      if (phase === "cancel") {
        if (main.ta.value === spot.written) main.ta.value = spot.original
      } else placeWords((text + interim).trim())
      main.sync()
    },
    onLevel(l) {
      liveLevel = l
      main.setLevel(l)
    },
    onInfo(i) {
      Object.assign(info, i)
      renderDiag()
    },
  })
  voice.dismiss = function () {
    if (["error", "denied", "unsupported"].includes(this.state)) this._set("idle")
  }

  main.el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-mic]")
    if (!b) return
    e.preventDefault()
    if (voice.state === "listening") voice.stop()
    else if (!voice.busy) startDictation()
  })
  // Typing while listening is fine: it hands over from voice to keyboard.
  main.ta.addEventListener("input", () => {
    if (["starting", "listening", "stopping"].includes(voice.state)) voice.handOff()
  })
  main.el.addEventListener("submit", () => {
    if (!main.hasText || voice.busy) return
    main.ta.value = ""
    main.sync()
  })
  main.ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      if (main.activeMic() !== main.send) main.el.requestSubmit()
    }
  })
  document.addEventListener("keydown", (e) => {
    // Escape finishes and keeps the words, like Apple's Dictation on Mac.
    if (e.key === "Escape" && voice.busy) {
      e.preventDefault()
      voice.stop()
    }
  })
  setInterval(() => {
    if (main.state === "listening") main.renderStatus()
  }, 250)

  // Diagnostics: what this browser offers, and what the last try used.
  const caps = capabilities()
  let onDeviceStatus = caps.onDevice ? "checking…" : null
  if (caps.onDevice) {
    SR.available({ langs: [LANG], processLocally: true })
      .then((s) => (onDeviceStatus = s))
      .catch((e) => (onDeviceStatus = "error: " + (e?.name || e)))
      .finally(renderDiag)
  }
  let audioURL = null
  function renderDiag() {
    const rows = []
    rows.push(["Browser speech", caps.speech ? (caps.speechPrefixed ? "Yes (webkit prefix)" : "Yes") : "No"])
    rows.push(["On-device packs", caps.onDevice ? `Offered · ${LANG}: ${info.languagePack || onDeviceStatus}` : "Not offered"])
    rows.push(["Recording", caps.recorder ? `Yes · ${caps.mimeType || "default format"}` : "No"])
    let used = "Nothing yet"
    if (info.engine === "speech") used = "Browser speech"
    if (info.engine === "record")
      used = info.switchedFrom
        ? `Recording → transcribe(), because browser speech failed with “${info.switchedFrom}”`
        : "Recording → transcribe()"
    rows.push(["Last try used", used])
    rows.push(["Last error code", info.lastError || "None"])
    let rec = "None"
    if (info.recording) {
      if (audioURL) URL.revokeObjectURL(audioURL)
      audioURL = URL.createObjectURL(info.recording.blob)
      rec = `${info.recording.duration.toFixed(1)} s, ${Math.round(info.recording.blob.size / 1024)} KB <audio controls src="${audioURL}"></audio>`
      info.recording = { ...info.recording, shown: true }
    }
    const recCell = $("#diag")?.querySelector("[data-rec]")
    $("#diag").innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")
    const dt = document.createElement("dt")
    dt.textContent = "Last recording"
    const dd = document.createElement("dd")
    dd.dataset.rec = ""
    if (info.recording?.shown && rec !== "None") dd.innerHTML = rec
    else if (recCell) dd.innerHTML = recCell.innerHTML
    else dd.textContent = "None"
    $("#diag").append(dt, dd)
  }
  renderDiag()

  // ---------- Side-by-side option cards ----------
  const ROWS = [
    {
      key: "ring",
      host: "#row-ring",
      compact: true,
      fixed: { feedback: "none" },
      state: "listening",
      options: [
        ["ring", "Ring", "A thin ring around the button grows with your voice."],
        ["halo", "Glow", "A soft circle behind the button swells with your voice."],
        ["bars", "Bars", "Three small bars inside the button move with your voice."],
        ["still", "Still ring", "A ring shows it's on, but it doesn't move."],
      ],
    },
    {
      key: "color",
      host: "#row-color",
      compact: true,
      fixed: { feedback: "none" },
      state: "listening",
      options: [
        ["neutral", "Neutral", "The theme's primary color, same as the Send button."],
        ["red", "Red", "The theme's destructive red, the usual sign for recording."],
      ],
    },
    {
      key: "placement",
      host: "#row-placement",
      compact: false,
      state: "idle",
      options: [
        ["by-send", "Next to Send", "Right side, just before Send. The most common spot in chat apps."],
        ["by-attach", "Next to Attach", "Left side, after the + button, with the other input tools."],
        ["swap", "Inside Send", "One round button: a mic while the box is empty, Send once you type."],
      ],
    },
    {
      key: "feedback",
      host: "#row-feedback",
      compact: false,
      state: "listening",
      options: [
        ["status", "Status line", "Short text takes the model menus' place while it listens."],
        ["tooltip", "Tooltip", "A small bubble above the mic button."],
        ["placeholder", "Placeholder", "The box's grey hint text changes. Errors show in a small bubble."],
      ],
    },
    {
      key: "reduced",
      host: "#row-reduced",
      compact: true,
      fixed: { feedback: "none" },
      state: "listening",
      forceReduced: true,
      options: [
        ["still", "Fully still", "The ring stays on at one size and one brightness."],
        ["brightness", "Brightness only", "Same size, but the ring gets brighter when you talk."],
      ],
    },
  ]

  const previews = [] // { view, row, value }
  for (const row of ROWS) {
    const grid = $(".opts", $(row.host))
    for (const [value, name, why] of row.options) {
      const card = document.createElement("div")
      card.className = "opt"
      card.setAttribute("role", "radio")
      card.tabIndex = 0
      card.dataset.key = row.key
      card.dataset.value = value
      card.innerHTML = `<div class="stage" inert></div><div><div class="name">${name}<span class="picked">Picked</span></div><div class="why">${why}</div></div>`
      if (row.compact) $(".stage", card).style.paddingTop = row.key === "feedback" ? "0" : "4px"
      grid.append(card)
      const view = new PIView($(".stage", card), { compact: row.compact, fakeTimer: "0:04", ...viewOpts(), ...row.fixed })
      view.setState(row.state)
      previews.push({ view, row, value })
      const choose = () => {
        picks[row.key] = value
        apply()
      }
      card.addEventListener("click", choose)
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          choose()
        }
      })
    }
  }

  // Every state, with the current picks
  const STATES = [
    ["idle", "Ready", "Tap to talk"],
    ["starting", "Starting", "While the browser asks for the mic"],
    ["listening", "Listening", "Tap again or press Esc to stop. Typing works too"],
    ["transcribing", "Transcribing", "Recording path, while the server works"],
    ["downloading", "Voice pack", "First use of an on-device engine"],
    ["error", "Error", "Back to Ready after 4 s"],
    ["denied", "Mic blocked", "Stays until tapped"],
  ]
  const stateViews = []
  for (const [state, name, note] of STATES) {
    const card = document.createElement("div")
    card.className = "card state-card"
    card.innerHTML = `<div class="stage" inert style="padding-top:34px"></div><div class="cap"><b>${name}</b><span>${note}</span></div>`
    $("#states").append(card)
    const view = new PIView($(".stage", card), { compact: true, fakeTimer: "0:04", ...viewOpts() })
    view.setState(state)
    stateViews.push(view)
  }

  // ---------- Level animation for previews ----------
  let liveLevel = 0
  let simLevel = 0
  let micMeter = null
  let micStream = null
  let micCtx = null
  let micLevel = 0
  let last = performance.now()
  let jitter = [0.6, 0.9, 0.7]
  let lastJitter = 0
  function simTarget(t) {
    const phrase = t % 3.8
    if (phrase > 3.0) return 0 // a breath between phrases
    const syllable = Math.max(0, Math.sin(t * Math.PI * 2 * 3.6)) ** 0.8
    const word = 0.55 + 0.45 * Math.sin(t * Math.PI * 2 * 0.7 + 1)
    return Math.min(1, 0.1 + 0.8 * syllable * word)
  }
  function frame(now) {
    const dt = Math.min(100, now - last)
    last = now
    let level
    if (main.state === "listening") level = liveLevel
    else if (picks.previewSource === "mic" && micMeter) level = micLevel
    else {
      const target = simTarget(now / 1000)
      const tau = target > simLevel ? 30 : picks.release
      simLevel += (target - simLevel) * (1 - Math.exp(-dt / tau))
      level = simLevel
    }
    if (now - lastJitter > 90) {
      lastJitter = now
      jitter = jitter.map(() => 0.45 + Math.random() * 0.55)
    }
    for (const p of previews) {
      p.view.setLevel(level)
      p.view.setJitter(jitter)
    }
    for (const v of stateViews) {
      v.setLevel(level)
      v.setJitter(jitter)
    }
    if (main.state === "listening") main.setJitter(jitter)
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)

  async function setPreviewMic(on) {
    if (!on) {
      micMeter?.stop()
      micStream?.getTracks().forEach((t) => t.stop())
      micCtx?.close()
      micMeter = micStream = micCtx = null
      return
    }
    if (micMeter) return
    try {
      micCtx = new AudioContext()
      micCtx.resume()
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true })
      micMeter = new Meter(micCtx, micStream, {
        attackMs: 30,
        releaseMs: picks.release,
        onFrame: (l) => (micLevel = l),
      })
    } catch {
      micCtx?.close()
      micCtx = null
      picks.previewSource = "sim"
      apply()
    }
  }

  // ---------- Controls ----------
  for (const group of $$("[data-pick]")) {
    group.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-value]")
      if (!b) return
      picks[group.dataset.pick] = b.dataset.value
      apply()
    })
  }
  $("#in-release").addEventListener("input", (e) => {
    picks.release = Number(e.target.value)
    apply()
  })
  $("#in-growth").addEventListener("input", (e) => {
    picks.growth = Number(e.target.value)
    apply()
  })
  reduceMQ.addEventListener?.("change", apply)
  $("#copy-picks").addEventListener("click", async (e) => {
    const b = e.currentTarget
    try {
      await navigator.clipboard.writeText($("#picks-summary").textContent)
      b.textContent = "Copied"
    } catch {
      b.textContent = "Select and copy"
    }
    setTimeout(() => (b.textContent = "Copy"), 1500)
  })

  function apply() {
    save()
    if (picks.theme === "system") delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = picks.theme
    for (const group of $$("[data-pick]")) {
      for (const b of $$("button[data-value]", group))
        b.setAttribute("aria-pressed", String(String(picks[group.dataset.pick]) === b.dataset.value))
    }
    $("#in-release").value = picks.release
    $("#in-growth").value = picks.growth
    $("#val-release").textContent = `${picks.release} ms`
    $("#val-growth").textContent = `${picks.growth} px`
    const s = Number(picks.silence)
    $("#val-silence").textContent = s ? `${s / 1000} s` : "Never"

    const opts = viewOpts()
    main.setOpts(opts)
    voice.set({ engine: picks.engine, silenceMs: s, releaseMs: picks.release })
    if (micMeter) micMeter.o.releaseMs = picks.release
    for (const p of previews) {
      const o = { ...opts, ...p.row.fixed, [p.row.key]: p.value }
      if (p.row.forceReduced) o.reduced = p.value
      p.view.setOpts(o)
    }
    for (const v of stateViews) v.setOpts(opts)
    for (const card of $$(".opt")) card.setAttribute("aria-checked", String(picks[card.dataset.key] === card.dataset.value))
    const label = (key) =>
      $(`.opt[data-key="${key}"][data-value="${picks[key]}"] .name`)?.firstChild.textContent.trim() ?? picks[key]
    $("#picks-summary").textContent =
      `Level ring: ${label("ring")} · Listening color: ${label("color")} · Mic placement: ${label("placement")} · ` +
      `Status text: ${label("feedback")} · With Reduce Motion on: ${label("reduced")} · ` +
      `Ring settle time: ${picks.release} ms · Ring size: ${picks.growth} px · Stop after silence: ${s ? `${s / 1000} s` : "Never"}`
    setPreviewMic(picks.previewSource === "mic")
  }
  apply()

  $("#server-code").textContent = `// app/api/transcribe/route.ts
import { transcribe } from "ai"
import { openai } from "@ai-sdk/openai"

export async function POST(request: Request) {
  const audio = new Uint8Array(await request.arrayBuffer())
  const { text } = await transcribe({
    model: openai.transcription("gpt-4o-mini-transcribe"),
    audio,
  })
  return Response.json({ text })
}

// In the component, the recording path posts the clip:
async function transcribeAudio(blob: Blob) {
  const response = await fetch("/api/transcribe", { method: "POST", body: blob })
  if (!response.ok) throw new Error("Transcription failed")
  const { text } = await response.json()
  return text as string
}`

  // For testing from the console.
  window.lab = { voice, main, picks, previews, stateViews, startDictation }
})()
