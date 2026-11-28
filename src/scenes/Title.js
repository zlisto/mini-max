import Phaser from 'phaser'
import { loadArt, needsFor } from '../systems/art.js'
import { playMusic, bindMuteKey } from '../systems/audio.js'
import { sfx } from '../systems/sfx.js'
import { loadSave, writeSave } from '../systems/save.js'
import { LEVELS } from '../data/levels.js'

// The title screen: three buttons (New Game, Continue, Level Select). Level Select opens the worlds;
// picking a world pops up where to start in it (start, mini-boss, boss).
// One highlight is shared by mouse and keyboard: hovering moves it, arrows move it, Enter presses it.
const PINK = '#ff5fa2', INK = '#1a0b2e', GOLD = '#ffd166'

export default class Title extends Phaser.Scene {
  constructor() { super('Title') }

  preload() { loadArt(this, needsFor('Title')) }

  create() {
    playMusic(this, 'title_theme', 0.5)
    bindMuteKey(this)
    this.leaving = false
    this.readyAt = this.time.now + 450
    this.add.image(640, 360, 'title_bg').setDisplaySize(1280, 720)
    this.add.rectangle(640, 360, 1280, 720, 0x0b0614, 0.55)
    this.add.text(640, 700, 'Based on A Course in Game Theory by Martin J. Osborne & Ariel Rubinstein (MIT Press, 1994). A fan-made learning game.', {
      fontFamily: 'Nunito', fontStyle: '800', fontSize: '15px', color: '#b9a6e0', align: 'center', wordWrap: { width: 1200 },
    }).setOrigin(0.5)

    const save = loadSave()
    this.save = save
    this.canContinue = save.scene === 'Street' && LEVELS[save.level] && (save.level !== 'w1' || save.checkpoint > 0)
    this.worlds = this.buildWorlds()
    this.view = null
    this.showMain()

    // keys: arrows move the highlight, Enter presses it, Esc goes back; held keys from another scene don't fire
    this.input.keyboard.on('keydown', (ev) => {
      if (ev.repeat || this.leaving || !this.nav) return
      const k = ev.code
      if (k === 'Escape' || k === 'Backspace') return this.nav.back && this.nav.back()
      if (k === 'Enter' || k === 'Space' || k === 'NumpadEnter') return this.nav.cur && this.nav.cur.pick()
      if (/^Digit[1-3]$/.test(k) && this.nav.num) return this.nav.num(+k.slice(5) - 1)
      const d = { ArrowUp: [0, -1], KeyW: [0, -1], ArrowDown: [0, 1], KeyS: [0, 1], ArrowLeft: [-1, 0], KeyA: [-1, 0], ArrowRight: [1, 0], KeyD: [1, 0] }[k]
      if (d) this.step(d[0], d[1])
    })
  }

  buildWorlds() {
    const go = (level, checkpoint) => () => { writeSave({ eliteFight: null, bossPhase: 0 }); this.scene.start('Street', { level, checkpoint }) }
    const worlds = [{ id: 'pro', tag: 'PROLOGUE', name: 'How It Started', entries: [['PLAY', 'Prologue', () => this.scene.start('Prologue')]] }]
    Object.values(LEVELS).forEach((L, n) => {
      const idx = (k) => L.triggers.findIndex((t) => t.standoff === k)
      const entries = [['START', L.title, go(L.id, 0)]]
      if (L.elite && idx('elite') >= 0) entries.push(['MINI-BOSS', L.elite.label, go(L.id, idx('elite'))])
      if (L.boss && idx('boss') >= 0) entries.push(['BOSS', L.boss.label, go(L.id, idx('boss'))])
      worlds.push({ id: L.id, tag: `WORLD ${n + 1}`, name: L.title, entries })
    })
    worlds.push({ id: 'end', tag: 'ENDING', name: 'The Finale', entries: [['PLAY', 'Ending', () => this.scene.start('Ending')]] })
    return worlds
  }

  // each screen also ignores taps for a moment, so one tap can't press a button on the next screen too
  clear() {
    if (this.view) { this.tweens.killTweensOf(this.view.list); this.view.destroy(true) }
    this.view = this.add.container(0, 0)
    this.nav = { btns: [], cur: null, back: null }
    this.readyAt = Math.max(this.readyAt || 0, this.time.now + 200)
  }

  // a pill button; it joins this screen's highlight list
  button(x, y, w, h, label, onPick, { size = 40, sub = null } = {}) {
    const box = this.add.rectangle(x, y, w, h, 0xff5fa2).setStrokeStyle(4, 0x1a0b2e)
    const t = this.add.text(x, sub ? y - h * 0.2 : y, label, { fontFamily: 'Bangers', fontSize: `${size}px`, color: INK }).setOrigin(0.5)
    const parts = [box, t]
    if (sub) parts.push(this.add.text(x, y + h * 0.2, sub, { fontFamily: 'Nunito', fontStyle: '800', fontSize: '18px', color: INK, align: 'center', wordWrap: { width: w - 20 } }).setOrigin(0.5))
    this.view.add(parts)
    const btn = {
      x, y, parts,
      set: (on) => {
        box.setFillStyle(on ? 0xffd166 : 0xff5fa2).setStrokeStyle(on ? 6 : 4, on ? 0xffffff : 0x1a0b2e)
        parts.forEach((p) => p.setScale(on ? 1.06 : 1))
      },
      pick: () => {
        if (this.leaving || this.time.now < this.readyAt) return
        // the tap that opened the page (tap to play) must not also press a menu button
        if (document.getElementById('tapgate') || performance.now() - (window.__gateAt ?? -1e9) < 500) return
        sfx(this, 'select'); onPick()
      },
    }
    box.setInteractive({ useHandCursor: true })
    box.on('pointerover', () => { if (this.nav.cur !== btn) sfx(this, 'hover'); this.highlight(btn) })
    box.on('pointerdown', () => { this.highlight(btn); btn.pick() })
    this.nav.btns.push(btn)
    return btn
  }

  highlight(btn) { this.nav.cur = btn; this.nav.btns.forEach((b) => b.set(b === btn)) }

  // arrow keys: jump to the nearest button in that direction (so grids, rows and BACK all work the same way)
  step(dx, dy) {
    const cur = this.nav.cur
    if (!cur) return
    let best = null, bestScore = Infinity
    for (const b of this.nav.btns) {
      if (b === cur) continue
      const vx = b.x - cur.x, vy = b.y - cur.y
      const along = vx * dx + vy * dy
      if (along <= 4) continue
      const across = Math.abs(dx ? vy : vx)
      const score = along + across * 2.5
      if (score < bestScore) { bestScore = score; best = b }
    }
    if (best) { sfx(this, 'hover'); this.highlight(best) }
  }

  // ---------------------------------------------------------------- main menu
  showMain() {
    this.clear()
    const t = this.add.text(640, 180, 'MINI MAX', {
      fontFamily: 'Bangers', fontSize: '150px', color: '#ffffff', stroke: PINK, strokeThickness: 10,
      shadow: { offsetX: 6, offsetY: 6, color: '#2a0f4a', fill: true, stroke: true },
    }).setOrigin(0.5)
    this.tweens.add({ targets: t, scale: 1.03, duration: 900, yoyo: true, repeat: -1, ease: 'Sine.inOut' })
    const sub = this.add.text(640, 278, 'starring Lisa "Mini" Maxobal', { fontFamily: 'Bangers', fontSize: '38px', color: GOLD }).setOrigin(0.5)
    // the controls, once, small (phones blank this line: they have buttons on screen)
    const keys = this.add.text(640, 664, 'Move: arrows / WASD    Punch: J    Kick: K    Throw: L    Dash: →→    Blitz: →→J    Talk: Space    Music: M    Pause: Esc', {
      fontFamily: 'Nunito', fontStyle: '800', fontSize: '16px', color: '#e8dcff',
    }).setOrigin(0.5)
    this.view.add([t, sub, keys])
    const S = this.save
    const newGame = this.button(640, 385, 400, 70, 'NEW GAME', () => (this.canContinue ? this.confirmNew() : this.leave(() => this.scene.start('Prologue'))))
    let cont = null
    if (this.canContinue) cont = this.button(640, 478, 400, 88, 'CONTINUE', () => this.leave(() => this.scene.start('Street', { level: S.level, checkpoint: S.checkpoint || 0, bossPhase: S.bossPhase || 0 })), { size: 40, sub: LEVELS[S.level].title })
    this.button(640, this.canContinue ? 571 : 470, 400, 70, 'LEVEL SELECT', () => this.showWorlds())
    this.highlight(cont || newGame)
  }

  confirmNew() {
    this.clear()
    const q = this.add.text(640, 250, 'START A NEW GAME?', { fontFamily: 'Bangers', fontSize: '64px', color: '#fff', stroke: INK, strokeThickness: 8 }).setOrigin(0.5)
    const n = this.add.text(640, 322, `Your save in ${LEVELS[this.save.level].title} is replaced once the new game reaches World 1.`, { fontFamily: 'Nunito', fontStyle: '800', fontSize: '20px', color: '#e8dcff', align: 'center', wordWrap: { width: 900 } }).setOrigin(0.5)
    this.view.add([q, n])
    this.button(520, 430, 220, 70, 'YES', () => this.leave(() => this.scene.start('Prologue')))
    const no = this.button(760, 430, 220, 70, 'NO', () => this.showMain())
    this.highlight(no)
    this.nav.back = () => this.showMain()
  }

  // ---------------------------------------------------------------- level select
  showWorlds(sel = Math.max(0, this.worlds.findIndex((w) => w.id === this.save.level))) {
    this.clear()
    const head = this.add.text(640, 70, 'LEVEL SELECT', { fontFamily: 'Bangers', fontSize: '64px', color: '#fff', stroke: PINK, strokeThickness: 6 }).setOrigin(0.5)
    this.view.add(head)
    this.button(110, 70, 150, 54, '◀ BACK', () => this.showMain(), { size: 30 })
    const COLS = 5, W = 230, H = 100, GX = 242, GY = 116, top = 180
    const cards = this.worlds.map((w, i) => {
      const col = i % COLS, row = Math.floor(i / COLS)
      const rowCount = Math.min(COLS, this.worlds.length - row * COLS)
      const x = 640 + (col - (rowCount - 1) / 2) * GX, y = top + row * GY
      return this.button(x, y, W, H, w.tag, () => this.showEntries(i), { size: 32, sub: w.name })
    })
    this.highlight(cards[Math.min(sel, cards.length - 1)])
    this.nav.back = () => this.showMain()
  }

  // a world's start points pop up as big buttons
  showEntries(wi) {
    this.clear()
    const w = this.worlds[wi]
    const head = this.add.text(640, 150, w.tag, { fontFamily: 'Bangers', fontSize: '72px', color: '#fff', stroke: PINK, strokeThickness: 7 }).setOrigin(0.5)
    const name = this.add.text(640, 222, w.name, { fontFamily: 'Bangers', fontSize: '40px', color: GOLD }).setOrigin(0.5)
    const hint = this.add.text(640, 282, w.entries.length > 1 ? 'Where do you want to start?' : '', { fontFamily: 'Nunito', fontStyle: '800', fontSize: '22px', color: '#e8dcff' }).setOrigin(0.5)
    this.view.add([head, name, hint])
    this.button(110, 70, 150, 54, '◀ BACK', () => this.showWorlds(wi), { size: 30 })
    const gap = 330, n = w.entries.length
    const items = w.entries.map(([role, label, fn], k) => {
      const b = this.button(640 + (k - (n - 1) / 2) * gap, 400, 300, 120, `${role} ▶`, () => this.leave(fn), { size: 44, sub: label })
      b.parts.forEach((p) => { const y = p.y; p.y = y + 40; p.setAlpha(0); this.tweens.add({ targets: p, y, alpha: 1, duration: 240, delay: k * 70, ease: 'Back.out' }) })
      return b
    })
    this.highlight(items[0])
    this.nav.back = () => this.showWorlds(wi)
    this.nav.num = (k) => items[k] && items[k].pick()
  }

  leave(fn) { if (this.leaving) return; this.leaving = true; fn() }
}
