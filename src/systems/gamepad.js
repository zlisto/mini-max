// Controller support (PS4/Xbox-style USB or Bluetooth pads). Like the touch layer, it presses the same keys a
// keyboard would, so the game itself doesn't know the difference.
//   left stick / d-pad: move (arrow keys); menus and cards step with them too
//   Cross: punch (J) in a fight, talk / OK / spin (Space) everywhere else   Square: kick (K)   Circle: throw (L)   Triangle: nothing yet
//   L1/R1: dash left/right (←← / →→)   L2/R2: blitz left/right (←←J / →→J)   Start/Options: pause (Esc)   Select/Share: music (M)   Touchpad/PS: outfit (O)
import { send, tapKey, holdKey, dropKey } from './touch.js'

// buttons in the browser's "standard" layout (PS4 names; Xbox A/B/X/Y sit in the same places)
const BTN = { 1: 'KeyL', 2: 'KeyK', 8: 'KeyM', 9: 'Escape', 16: 'KeyO', 17: 'KeyO' }
// pads the browser doesn't lay out itself: their raw button numbers → the standard ones above
// (the cheap PS-style 'USB Joystick', vendor 0079 product 0006: 0 Triangle, 1 Circle, 2 Cross, 3 Square, 4 L1, 5 R1, 6 L2, 7 R2, 8 Select, 9 Start)
const LAYOUTS = [{ test: /Vendor: 0079 Product: 0006|^0079-0006-/, map: { 0: 3, 1: 1, 2: 0, 3: 2 } }]
const layoutFor = (p) => (p.mapping === 'standard' ? null : LAYOUTS.find((L) => L.test.test(p.id)) || null)
// [button, direction]: L1/R1 dash left/right, L2/R2 blitz left/right
const DASH = { 4: -1, 5: 1 }, BLITZ = { 6: -1, 7: 1 }
const DEAD = 0.45

function toast(text) {
  const d = document.createElement('div')
  d.textContent = text
  d.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:30;padding:8px 18px;border-radius:999px;background:rgba(26,11,46,.9);border:2px solid #ff5fa2;color:#fff;font:18px Bangers,sans-serif;letter-spacing:1px;pointer-events:none;transition:opacity .4s'
  document.body.appendChild(d)
  setTimeout(() => { d.style.opacity = '0' }, 2200)
  setTimeout(() => d.remove(), 2700)
}

// a pad without the standard layout often puts its d-pad on a "hat" axis (-1 up, then clockwise in steps of 2/7)
function hat(v) {
  if (v == null || v > 1.05 || v < -1.05) return null
  const k = Math.round((v + 1) * 3.5)
  return [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]][k] || null
}

export function installGamepad(game) {
  if (!navigator.getGamepads) return
  const held = new Set()
  const prev = {}
  const since = {}
  const muted = new Set() // a direction let go for a blitz the other way stays up until the stick lets go of it
  let waitNeutral = false // after opening or closing pause, ignore the stick until it's let go
  let warned = false
  let active = false
  const scene = () => window.__minimax && window.__minimax.scene()
  const setHeld = (want) => {
    held.forEach((c) => { if (!want.has(c)) { dropKey(c); held.delete(c) } })
    want.forEach((c) => { if (!held.has(c)) { holdKey(c); held.add(c) } })
  }
  // tap a direction twice (a dash), optionally then punch (a blitz), around any direction already held
  const doubleTap = (punch, side) => {
    const s = scene()
    if (!s || !s.lisa || s.mode !== 'brawl') return
    if (punch && !(s.canBlitz ? s.canBlitz() : s.blitzCd <= 0)) return
    // the blitz fires the way Lisa faces, so turn her first (only while she's free to act)
    if (punch && s.lisa.facing !== side) { if (s.lisa.st !== 'free') return; s.lisa.face(side) }
    const dir = side < 0 ? 'ArrowLeft' : 'ArrowRight'
    // holding the other way would turn her straight back before the blitz fires
    const back = side < 0 ? 'ArrowRight' : 'ArrowLeft'
    if (punch && held.has(back)) { dropKey(back); held.delete(back); muted.add(back) }
    const was = held.has(dir)
    if (was) { dropKey(dir); held.delete(dir) }
    tapKey(dir); tapKey(dir)
    if (punch) tapKey('KeyJ')
    if (was) { holdKey(dir); held.add(dir) }
  }

  // Cross is punch while Lisa is fighting (and on the fight cards she answers with a move), and talk/OK everywhere else
  const cross = () => {
    const mm = window.__minimax
    if (mm && mm.active().includes('End')) return tapKey('Enter') // the world-cleared screen only listens for Enter
    const s = scene()
    const talking = s && s.dlg && s.dlg.active
    // the prologue's two-way choice is answered with J (X) or L (Circle), like a punch or a throw
    const choice = s && mm.active().includes('Prologue') && s.choosing
    const fight = s && !game.scene.isActive('Pause') && (choice || s.mode === 'brawl' || (s.mode === 'standoff' && s.so && s.so.touchMoves))
    tapKey(fight && !talking ? 'KeyJ' : 'Space')
  }

  window.addEventListener('gamepadconnected', () => toast('🎮 Controller connected'))
  window.addEventListener('gamepaddisconnected', () => { setHeld(new Set()); toast('Controller disconnected') })
  // a tab that loses focus mustn't leave Lisa walking
  document.addEventListener('visibilitychange', () => { if (document.hidden) setHeld(new Set()) })

  // polled on the game's own clock, so it keeps running wherever the game does; one bad read never stops it
  game.events.on('prestep', () => { try { poll() } catch { /* a flaky pad skips a frame */ } })
  const poll = () => {
    const pads = [...navigator.getGamepads()].filter(Boolean)
    if (!pads.length) {
      if (active) { setHeld(new Set()); active = false }
      return
    }
    active = true
    let x = 0, y = 0
    const down = new Set()
    pads.forEach((p) => {
      const ax = p.axes || []
      if (Math.abs(ax[0] || 0) > DEAD) x = Math.sign(ax[0])
      if (Math.abs(ax[1] || 0) > DEAD) y = Math.sign(ax[1])
      const lay = layoutFor(p)
      p.buttons.forEach((b, raw) => {
        if (!b) return
        const i = lay && lay.map[raw] != null ? lay.map[raw] : raw
        const analog = p.mapping === 'standard' && (i === 6 || i === 7)
        if (analog ? b.value > (prev[i] ? 0.3 : 0.6) : b.pressed || b.value > 0.5) down.add(i)
      })
      if (p.mapping !== 'standard' && !lay && !warned) { warned = true; toast('Controller layout not recognised: buttons may be swapped') }
      if (p.mapping !== 'standard') {
        const h = hat(ax[9])
        if (h) { x = h[0] || x; y = h[1] || y }
      }
    })
    // the d-pad wins over the stick
    if (down.has(14)) x = -1; else if (down.has(15)) x = 1
    if (down.has(12)) y = -1; else if (down.has(13)) y = 1
    if (waitNeutral) { if (x || y) x = y = 0; else waitNeutral = false }
    const want = new Set()
    if (x < 0) want.add('ArrowLeft'); if (x > 0) want.add('ArrowRight')
    if (y < 0) want.add('ArrowUp'); if (y > 0) want.add('ArrowDown')
    muted.forEach((c) => { if (want.has(c)) want.delete(c); else muted.delete(c) })
    setHeld(want)
    // outside a fight, a held direction repeats (menus, the slice wheel), like a key held on a keyboard
    const s = scene()
    const paused = game.scene.isActive('Pause')
    const fighting = s && s.mode === 'brawl' && !paused
    // a split step on the coalition cards already repeats a held Up/Down itself
    const so = s && s.so, ownUpDown = so && so.steps && so.steps[so.step] && so.steps[so.step].type === 'split'
    const now = performance.now()
    Object.keys(since).forEach((c) => { if (!want.has(c)) delete since[c] })
    want.forEach((c) => {
      if (!since[c]) { since[c] = { t: now, next: now + 380 }; return }
      if (paused || (ownUpDown && (c === 'ArrowUp' || c === 'ArrowDown'))) return
      if (!fighting && now >= since[c].next) { since[c].next = now + 110; send('keyup', c); send('keydown', c) }
    })
    // buttons fire once per press
    down.forEach((i) => {
      if (prev[i]) return
      if (i === 0) cross()
      else if (BTN[i]) { if (BTN[i] === 'Escape') { setHeld(new Set()); waitNeutral = true } tapKey(BTN[i]) }
      else if (DASH[i]) doubleTap(false, DASH[i])
      else if (BLITZ[i]) doubleTap(true, BLITZ[i])
    })
    Object.keys(prev).forEach((k) => { if (!down.has(+k)) delete prev[k] })
    down.forEach((i) => { prev[i] = true })
  }
}
