// R+ fork: Ranger's guided stretch routine, ported from the old training-log app. A fixed
// sequence, each step announced by voice, the last three seconds counted down aloud and a
// short boxing-bell triple at the end of every step. Nothing is logged; it is a timer, not a
// workout. Everything runs off a wall-clock end time, so throttled timers on iOS cannot drift it.
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'
import { primeBell, ringBell } from '../lib/bell.js'
import { beep } from '../lib/sound.js'
import { api } from '../lib/api.js'
import { deviceId } from '../lib/push.js'

// The end of each step also goes to whatever announces a rest end with the page not looking (inside
// NOOP: strap buzz and lock-screen notification; in a browser: the server push). A locked phone
// still hears the step end; the next step starts once the page runs again.
const book = sec => api('/api/push/rest-timer', { method: 'POST', body: JSON.stringify({ seconds: Math.max(1, Math.round(sec)), deviceId: deviceId() }) }).catch(() => {})
const unbook = () => api('/api/push/rest-timer/cancel', { method: 'POST', body: JSON.stringify({ deviceId: deviceId() }) }).catch(() => {})

const STEPS = [
  { name: 'Get ready', s: 5, desc: '准备' },
  { name: 'Arm werfen', s: 60, desc: '手臂投掷(做投掷动作)' },
  { name: 'Break', s: 5, desc: '过渡休息' },
  { name: 'Oberkörper', s: 60, desc: '上半身(活动躯干)' },
  { name: 'Break', s: 5, desc: '过渡休息' },
  { name: 'Hacken', s: 60, desc: '脚跟(点地/活动脚踝)' },
  { name: 'Break', s: 5, desc: '过渡休息' },
  { name: 'Waden rechts', s: 60, desc: '右小腿' },
  { name: 'Break', s: 5, desc: '过渡休息' },
  { name: 'Waden links', s: 60, desc: '左小腿' },
  { name: 'Break', s: 5, desc: '过渡休息' },
  { name: 'Schritt rechts', s: 60, desc: '向右迈步' },
  { name: 'Break', s: 15, desc: '过渡休息' },
  { name: 'Schritt links', s: 60, desc: '向左迈步' },
  { name: 'Break', s: 15, desc: '过渡休息' },
  { name: 'Knee rechts', s: 60, desc: '右膝' },
  { name: 'Break', s: 15, desc: '过渡休息' },
  { name: 'Knee links', s: 60, desc: '左膝' },
  { name: 'Hinsetzen', s: 5, desc: '坐下' },
  { name: 'Beide Füße', s: 60, desc: '双脚' },
  { name: 'Break', s: 5, desc: '过渡休息' },
  { name: 'Einzel', s: 60, desc: '单脚/单侧' },
  { name: 'Break', s: 5, desc: '过渡休息' },
  { name: 'Dreh setz rechts', s: 60, desc: '转身坐右侧' },
  { name: 'Break', s: 5, desc: '过渡休息' },
  { name: 'Dreh setz links', s: 60, desc: '转身坐左侧' },
  { name: 'Break', s: 5, desc: '过渡休息' },
  { name: 'Fuß an Fuß', s: 60, desc: '脚对脚' },
  { name: 'Break', s: 5, desc: '过渡休息' },
  { name: 'Stehen rechts', s: 60, desc: '右侧站立' },
  { name: 'Break', s: 5, desc: '过渡休息' },
  { name: 'Stehen links', s: 60, desc: '左侧站立' }
]
const TOTAL = STEPS.reduce((n, x) => n + x.s, 0)

// --- sound ---------------------------------------------------------------------------------
let ctx = null
function audio() {
  if (ctx && ctx.state === 'closed') ctx = null
  if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)() } catch { /* none */ } }
  if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {})
  return ctx
}
function speak(text) {
  try {
    const synth = window.speechSynthesis
    if (!synth) return
    const u = new SpeechSynthesisUtterance(text)
    if (/[\u4e00-\u9fff]/.test(text)) u.lang = 'zh-CN'   // Chinese step names need a Chinese voice
    synth.resume()   // iOS can leave synthesis paused after the page was in the background
    // WebKit can swallow an utterance spoken in the same tick as cancel(): cancel only what is
    // still talking, and give it a moment before the new one.
    if (synth.speaking || synth.pending) { synth.cancel(); setTimeout(() => synth.speak(u), 80) }
    else synth.speak(u)
  } catch { /* no speech */ }
}

const fmt = sec => Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0')

export default function Stretch() {
  const nav = useNavigate()
  const [idx, setIdx] = useState(null)           // null: not running
  const [end, setEnd] = useState(0)              // wall-clock end of the current step
  const [paused, setPaused] = useState(null)     // ms left when paused
  const [now, setNow] = useState(Date.now())
  const [done, setDone] = useState(false)
  const wake = useRef(null)
  const ticked = useRef(null)

  const go = i => {
    if (i >= STEPS.length) { setIdx(null); setDone(true); speak('Fertig'); return }
    setIdx(i); setPaused(null); ticked.current = null
    setEnd(Date.now() + STEPS[i].s * 1000)
    book(STEPS[i].s)
    speak(STEPS[i].name)
  }
  // iOS mutes Web Audio on the ring/silent switch unless the page asks for 'playback' (iOS 17+).
  // The routine is useless without its bell, so it asks for the whole session.
  const playback = () => { try { if (navigator.audioSession) navigator.audioSession.type = 'playback' } catch { /* older iOS */ } }
  const start = () => { primeBell(); playback(); audio(); setDone(false); go(0) }
  const stop = () => { setIdx(null); setPaused(null); unbook(); window.speechSynthesis?.cancel() }

  // tick: countdown voice in the last three seconds, bell and advance at zero
  useEffect(() => {
    if (idx == null || paused != null) return
    let advancing = false
    const id = setInterval(() => {
      const t = Date.now(); setNow(t)
      const left = Math.ceil((end - t) / 1000)
      if (left >= 1 && left <= 3 && ticked.current !== left) { ticked.current = left; audio(); beep(true, 660, 0.12); speak(String(left)) }   // the tick is heard even when speech drops out
      if (t >= end && !advancing) {
        advancing = true; clearInterval(id)
        ringBell()
        try { navigator.vibrate && navigator.vibrate([200, 80, 200]) } catch { /* iOS */ }
        setTimeout(() => go(idx + 1), 1400)
      }
    }, 200)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx, end, paused])

  // keep the screen on while running; iOS drops the lock when backgrounded, so take it again
  useEffect(() => {
    const running = idx != null
    const take = async () => { try { if (running && navigator.wakeLock && !wake.current) wake.current = await navigator.wakeLock.request('screen') } catch { /* unsupported */ } }
    const release = () => { try { wake.current && wake.current.release() } catch { /* gone */ } wake.current = null }
    if (running) take(); else release()
    const vis = () => { if (document.visibilityState === 'visible') { audio(); wake.current = null; take() } }
    document.addEventListener('visibilitychange', vis)
    return () => document.removeEventListener('visibilitychange', vis)
  }, [idx])
  useEffect(() => () => { try { wake.current && wake.current.release() } catch { /* gone */ } }, [])

  const pause = () => { setPaused(Math.max(0, end - Date.now())); unbook(); window.speechSynthesis?.cancel() }
  const resume = () => { primeBell(); playback(); audio(); setEnd(Date.now() + paused); book(paused / 1000); setPaused(null) }

  const step = idx != null ? STEPS[idx] : null
  const left = step ? Math.max(0, Math.ceil((paused != null ? paused : end - now) / 1000)) : 0
  const sit = step && step.name === 'Hinsetzen'

  return <>
    <div className="hdr">
      <button className="iconbtn" onClick={() => { stop(); nav('/home') }} aria-label="Back"><Icon name="chevronLeft" /></button>
      <div style={{ flex: 1, marginInlineStart: 12 }}><h1>拉伸</h1><div className="sub">{STEPS.filter(x => x.s > 5).length} 个动作 · 约 {Math.round(TOTAL / 60)} 分钟</div></div>
    </div>

    {step ? (
      <div className="card" style={{ textAlign: 'center', padding: '28px 16px', background: sit ? 'var(--red)' : undefined }}>
        <div className="muted small">{idx + 1} / {STEPS.length}</div>
        <div className="big" style={{ fontSize: 30, marginTop: 6 }}>{step.name}</div>
        <div className="muted" style={{ marginTop: 4, color: sit ? '#fff' : undefined }}>{step.desc}</div>
        <div style={{ fontSize: 76, fontWeight: 600, fontVariantNumeric: 'tabular-nums', margin: '14px 0 4px' }}>{fmt(left)}</div>
        {STEPS[idx + 1] && <div className="muted small" style={{ color: sit ? '#fff' : undefined }}>下一个:{STEPS[idx + 1].name}</div>}
        <div className="row" style={{ gap: 8, marginTop: 18, justifyContent: 'center' }}>
          <Button size="sm" onClick={() => idx > 0 && go(idx - 1)}>上一步</Button>
          {paused != null ? <Button size="sm" variant="primary" onClick={resume}>继续</Button> : <Button size="sm" onClick={pause}>暂停</Button>}
          <Button size="sm" onClick={() => go(idx + 1)}>跳过</Button>
          <Button size="sm" variant="danger" onClick={stop}>退出</Button>
        </div>
      </div>
    ) : (
      <div className="card">
        {done && <div className="muted" style={{ marginBottom: 10 }}>完成了。</div>}
        <Button variant="primary" icon="play" onClick={start}>开始拉伸</Button>
      </div>
    )}

    <div className="card">
      {STEPS.map((x, i) => x.name === 'Break' ? null : (
        <div key={i} className="row between" style={{ padding: '7px 0', opacity: idx != null && i < idx ? 0.4 : 1, fontWeight: i === idx ? 600 : 400 }}>
          <div><div>{x.name}</div><div className="muted small">{x.desc}</div></div>
          <div className="muted small">{x.s}s</div>
        </div>
      ))}
    </div>
  </>
}
