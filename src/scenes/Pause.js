import Phaser from 'phaser'
import { sfx } from '../systems/sfx.js'
import { bindMuteKey } from '../systems/audio.js'

// The pause menu: Esc in a level freezes it and opens this on top. Esc (or Resume) goes back; Title Menu leaves the level.
export default class Pause extends Phaser.Scene {
  constructor() { super('Pause') }

  init(data) { this.from = data.from; this.leaving = false; this.help = null }

  create() {
    this.add.rectangle(640, 360, 1280, 720, 0x0b0614, 0.72)
    this.add.rectangle(640, 360, 460, 410, 0x1a0f2e, 0.96).setStrokeStyle(4, 0xff5fa2)
    this.add.text(640, 212, 'PAUSED', { fontFamily: 'Bangers', fontSize: '64px', color: '#ffd166', stroke: '#ff5fa2', strokeThickness: 6 }).setOrigin(0.5)
    const items = [
      { label: 'RESUME  (ESC)', go: () => this.resume() },
      { label: 'CONTROLS', go: () => this.showControls() },
      { label: 'TITLE MENU', go: () => this.toTitle() },
    ]
    this.cursor = 0
    this.buttons = items.map((it, i) => {
      const b = this.add.text(640, 300 + i * 68, it.label, { fontFamily: 'Bangers', fontSize: '38px', color: '#fff', backgroundColor: '#2a0f4a', padding: { x: 22, y: 8 } })
        .setOrigin(0.5).setInteractive({ useHandCursor: true })
      b.on('pointerover', () => { if (this.help) return; this.cursor = i; this.refresh(); sfx(this, 'hover') })
      b.on('pointerdown', () => { if (this.help) return; sfx(this, 'select'); it.go() })
      return b
    })
    this.items = items
    this.add.text(640, 524, 'UP/DOWN or W/S choose · ENTER or SPACE select · click works too · M music', { fontFamily: 'Nunito', fontStyle: '800', fontSize: '20px', color: '#e8dcff', align: 'center', wordWrap: { width: 420 } }).setOrigin(0.5)
    this.refresh()
    bindMuteKey(this)
    const kb = this.input.keyboard
    // held keys auto-repeat; only a fresh press counts, so holding Esc or Enter can't flicker the menu
    const fresh = (fn) => (ev) => { if (!ev.repeat) fn() }
    kb.on('keydown-ESC', fresh(() => (this.help ? this.hideControls() : this.resume())))
    const move = (d) => { if (this.help) return; this.cursor = (this.cursor + d + items.length) % items.length; this.refresh(); sfx(this, 'hover') }
    kb.on('keydown-UP', fresh(() => move(-1))); kb.on('keydown-W', fresh(() => move(-1)))
    kb.on('keydown-DOWN', fresh(() => move(1))); kb.on('keydown-S', fresh(() => move(1)))
    const pick = () => { if (this.help) return this.hideControls(); sfx(this, 'select'); items[this.cursor].go() }
    kb.on('keydown-ENTER', fresh(pick)); kb.on('keydown-SPACE', fresh(pick))
  }

  // every control on one card: keyboard, controller (PS names; Xbox pads use the same spots) and, on phones, the touch buttons
  showControls() {
    if (this.help) return
    const c = this.add.container(0, 0).setDepth(10)
    const shade = this.add.rectangle(640, 360, 1280, 720, 0x0b0614, 0.9).setInteractive()
    shade.on('pointerdown', () => this.hideControls())
    const panel = this.add.rectangle(640, 360, 1120, 600, 0x1a0f2e, 1).setStrokeStyle(4, 0xff5fa2)
    const head = this.add.text(640, 100, 'CONTROLS', { fontFamily: 'Bangers', fontSize: '56px', color: '#ffd166', stroke: '#ff5fa2', strokeThickness: 5 }).setOrigin(0.5)
    c.add([shade, panel, head])
    const pad = [...(navigator.getGamepads ? navigator.getGamepads() : [])].some(Boolean)
    const rows = [
      ['Move', 'Arrows / WASD', 'Left stick / D-pad'],
      ['Punch', 'J', 'X (Cross)'],
      ['Kick', 'K', 'Square'],
      ['Throw', 'L', 'Circle'],
      ['Dash', '→ → or ← ← (tap twice)', 'L1 left · R1 right'],
      ['Blitz (High Note)', 'Dash taps, then J', 'L2 left · R2 right'],
      ['Talk · OK · Spin', 'Space / Enter', 'X (Cross)'],
      ['Pause', 'Esc', 'Start'],
      ['Music on/off', 'M', 'Select'],
    ]
    const X = [250, 600, 960], top = 170, gap = 42
    const style = (size, color) => ({ fontFamily: 'Nunito', fontStyle: '800', fontSize: `${size}px`, color })
    ;[['', '#ffd166'], ['KEYBOARD', '#ffd166'], [pad ? 'CONTROLLER  ✓ connected' : 'CONTROLLER', pad ? '#7dffb0' : '#ffd166']].forEach(([h, col], k) => {
      if (h) c.add(this.add.text(X[k], top, h, { fontFamily: 'Bangers', fontSize: '30px', color: col }).setOrigin(0.5))
    })
    rows.forEach((r, i) => {
      const y = top + 50 + i * gap
      if (i % 2 === 0) c.add(this.add.rectangle(640, y, 1040, gap - 4, 0xffffff, 0.05))
      c.add(this.add.text(X[0], y, r[0], style(22, '#ff9ccb')).setOrigin(0.5))
      c.add(this.add.text(X[1], y, r[1], style(22, '#ffffff')).setOrigin(0.5))
      c.add(this.add.text(X[2], y, r[2], style(22, '#ffffff')).setOrigin(0.5))
    })
    const foot = window.__touch ? 'On a phone, use the buttons on screen.  ·  Tap anywhere to go back' : 'Punch, punch, punch for a combo, then Blitz for a bigger High Note.  ·  ESC, Enter or Space (X on a controller) to go back'
    c.add(this.add.text(640, 630, foot, style(18, '#c9b8ec')).setOrigin(0.5))
    this.help = c
  }

  hideControls() {
    if (!this.help) return
    sfx(this, 'select')
    this.help.destroy(true)
    this.help = null
  }

  refresh() { this.buttons.forEach((b, i) => b.setColor(i === this.cursor ? '#ffd166' : '#fff').setBackgroundColor(i === this.cursor ? '#5a2a8a' : '#2a0f4a').setScale(i === this.cursor ? 1.08 : 1)) }

  resume() {
    if (this.leaving) return
    this.leaving = true
    this.sound.resumeAll()
    this.scene.resume(this.from)
    this.scene.stop()
  }

  toTitle() {
    if (this.leaving) return
    this.leaving = true
    this.sound.stopAll()
    this.scene.stop(this.from)
    this.scene.start('Title')
  }
}

// Esc in a playable scene opens the pause menu
export function bindPauseKey(scene) {
  scene.input.keyboard.on('keydown-ESC', (ev) => {
    if (ev.repeat || !scene.scene.isActive() || scene.scene.isActive('Pause')) return
    scene.sound.pauseAll()
    scene.scene.pause()
    scene.scene.launch('Pause', { from: scene.scene.key })
  })
}
