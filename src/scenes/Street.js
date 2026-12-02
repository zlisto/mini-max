import Phaser from 'phaser'
import { loadArt, needsFor } from '../systems/art.js'
import { bindPauseKey } from './Pause.js'
import { Fighter } from '../actors/Fighter.js'
import { Dialogue } from '../ui/Dialogue.js'
import { Standoff } from '../ui/Standoff.js'
import { MixStandoff } from '../ui/MixStandoff.js'
import { ElimStandoff } from '../ui/ElimStandoff.js'
import { SignalStandoff } from '../ui/SignalStandoff.js'
import { TreeStandoff } from '../ui/TreeStandoff.js'
import { BargainStandoff } from '../ui/BargainStandoff.js'
import { RematchStandoff } from '../ui/RematchStandoff.js'
import { RulebookStandoff } from '../ui/RulebookStandoff.js'
import { FogStandoff } from '../ui/FogStandoff.js'
import { MasqueStandoff } from '../ui/MasqueStandoff.js'
import { CoreStandoff } from '../ui/CoreStandoff.js'
import { FinaleStandoff } from '../ui/FinaleStandoff.js'
import { BEATS, MOVES } from '../data/games.js'
import { LEVELS } from '../data/levels.js'
import { loadSave, writeSave } from '../systems/save.js'
import { trackPresses } from '../systems/presses.js'
import { playMusic, bindMuteKey, isMuted } from '../systems/audio.js'
import { sfx } from '../systems/sfx.js'

const LANE_TOP = 520
const LANE_BOT = 660
const DEPTH_TOL = 30
const TINT = { punch: 0xff7a7a, kick: 0x8fb4ff, throw: 0xffe27a }
const WALK_CYCLE = ['walk', 'walkpass', 'walk', 'walkb']
const MOVE_COLOR = { punch: 0xff7a7a, kick: 0x8fb4ff, throw: 0xffe27a }
const TINT_CSS = { punch: '#ff7a7a', kick: '#8fb4ff', throw: '#ffe27a' }
const REACH = { punch: 135, kick: 180, throw: 135 }
const E_REACH = { punch: 130, kick: 165, throw: 105 }
const E_DMG = { punch: 1, kick: 2, throw: 2 }
const DASH_T = 0.34 // how long a dash slides
const ELITE_HP = 10 // the elite's real fight after the cards (the boss has BOSS_HP)
const CREW_COL = { crewa: 0xff9a3c, crewb: 0xb46bff }
const CREW_CSS = { crewa: '#ffb066', crewb: '#c99bff' }
// Power-ups (game fiction, named for the book's ideas)
const POWER = {
  payoff: { key: 'fx_payoff', name: 'PAYOFF +6', color: '#ff5fa2', tip: 'Payoff: a number for how much a player likes an outcome. This one is +6 health. (Orbs are game inventions †.)' },
  nash: { key: 'fx_nash', name: 'EQUILIBRIUM SHIELD', color: '#5ce1d6', tip: 'At a Nash equilibrium no player gains by changing their own move alone. Like that, for 6 seconds no hit gains them anything. †' },
  best: { key: 'fx_best', name: 'BEST RESPONSE', color: '#ffd166', tip: 'A best response is a move that does best against what the other side is playing. For 8 seconds, every move you make is one. †' },
}
const BOSS_HP = 16
const BLITZ_CD = 3.5
const counterOf = (m) => Object.keys(BEATS).find((k) => BEATS[k] === m)

// One street level, driven by LEVELS[id]: brawl waves, an elite standoff, a boss with three phases.
export default class Street extends Phaser.Scene {
  constructor() { super('Street') }

  init(data) {
    const save = loadSave()
    this.levelId = data.level || save.level || 'w1'
    if (!LEVELS[this.levelId]) this.levelId = 'w1'
    this.L = LEVELS[this.levelId]
    this.W = this.L.width
    const sameLevel = (save.level || 'w1') === this.levelId
    this.checkpoint = data.checkpoint ?? (sameLevel ? save.checkpoint : 0) ?? 0
    if (data.checkpoint == null && sameLevel && !save.v && this.checkpoint >= 3) this.checkpoint += 1 // saves from before the pre-boss wave
    writeSave({ v: 2 })
    const bossIdx = this.L.triggers.findIndex((t) => t.standoff === 'boss')
    this.bossPhase = this.checkpoint === bossIdx ? (data.bossPhase ?? (sameLevel ? save.bossPhase : 0) ?? 0) : 0
  }

  preload() { loadArt(this, needsFor('Street', { level: this.levelId })) }

  create() {
    writeSave({ scene: 'Street', level: this.levelId, checkpoint: this.checkpoint, bossPhase: this.bossPhase })
    playMusic(this, this.L.music)
    bindMuteKey(this)
    bindPauseKey(this)
    this.cameras.main.fadeIn(400)
    this.buildWorld()
    this.enemies = []
    const keptOutfit = this.L.outfits && this.registry.get('outfit')
    this.lisa = new Fighter(this, (keptOutfit && this.L.outfits.includes(keptOutfit) && keptOutfit) || this.L.skin || 'lisa', 200, 590, { hp: 20 })
    Object.assign(this.lisa, { st: 'free', t: 0, habits: [], combo: 0, lastStrikeEnd: -9, invuln: 0, shield: 0, best: 0 })
    this.juno = null
    this.junoDuet = false
    if (this.L.juno && this.checkpoint >= 3) this.time.delayedCall(50, () => this.freeJuno(false))
    this.pickups = []
    this.aura = this.add.ellipse(0, 0, 150, 40).setStrokeStyle(5, 0x5ce1d6).setVisible(false)
    this.tempo = this.add.image(120, 300, 'tempo_sprite').setScale(0.3).setDepth(2900)
    this.dlg = new Dialogue(this, { top: true })
    this.buildHud()
    this.caption = this.buildCaption()
    this.keys = this.input.keyboard.addKeys('W,A,S,D,UP,DOWN,LEFT,RIGHT,K,X')
    this.presses = trackPresses(this)
    this.cam = this.cameras.main
    this.cam.setBounds(0, 0, this.W, 720)
    this.locked = null
    this.wave = null
    this.mode = 'brawl' // brawl | standoff | cutscene | dead
    this.done = new Set()
    this.elapsed = 0
    // Phaser reuses this scene object on restart: clear anything left from the last run
    this.so = null
    this.boss = null
    this.readerTalked = false
    this.tipUp = false
    this.tempoBusy = false
    this.grudge = false
    this.bossFight = null
    this.eliteFighting = false
    this.blitzCd = 0
    this.tap = null
    this.shots = []
    this.buildCombo()
    // forward, forward, punch: the blitz. Two taps of the same direction inside 0.3 s arm it for 0.4 s
    this.input.keyboard.on('keydown', (ev) => {
      if (ev.repeat || this.mode !== 'brawl') return
      const dir = ev.code === 'ArrowRight' || ev.code === 'KeyD' ? 1 : ev.code === 'ArrowLeft' || ev.code === 'KeyA' ? -1 : 0
      if (!dir) return
      if (this.tap && this.tap.dir === dir && this.elapsed - this.tap.t < 0.3) this.tap = { dir, t: this.elapsed, armed: this.elapsed, gap: this.elapsed - this.tap.t }
      else this.tap = { dir, t: this.elapsed }
    })
    this.tempoPost = !!this.L.tempoAcross && this.checkpoint > 0 // posted on the far mast (W4)
    if (this.tempoLamp) { this.tempoLamp.destroy(); this.tempoLamp = null }
    if (this.tempoPost) this.postTempo()

    const cp = this.L.triggers[this.checkpoint]
    this.L.triggers.slice(0, this.checkpoint).forEach((t) => this.done.add(t.id))
    if (this.checkpoint > 0) this.lisa.x = cp.x - 260
    this.cam.scrollX = Phaser.Math.Clamp(this.lisa.x - 400, 0, this.W - 1280)
    if (this.checkpoint === 0) this.showBanner()
    const seenIntro = this.registry.get(`seen:${this.levelId}:intro`)
    if (this.checkpoint === 0 && !seenIntro) {
      this.registry.set(`seen:${this.levelId}:intro`, true)
      this.mode = 'cutscene'
      this.time.delayedCall(1700, () => this.dlg.play(this.cued(this.L.intro), () => { this.mode = 'brawl' }))
    } else if (this.checkpoint === 0 && this.L.tempoAcross) this.postTempo()
    this.goArrow = this.add.text(1180, 380, 'GO ▶', { fontFamily: 'Bangers', fontSize: '54px', color: '#ffd166', stroke: '#000', strokeThickness: 6 })
      .setScrollFactor(0).setDepth(5000).setVisible(false)
    this.tweens.add({ targets: this.goArrow, x: 1200, duration: 400, yoyo: true, repeat: -1 })
  }

  showBanner() {
    const t = this.add.text(640, 250, this.L.title, { fontFamily: 'Bangers', fontSize: '84px', color: '#ffd166', stroke: '#2a0f4a', strokeThickness: 10 })
      .setOrigin(0.5).setScrollFactor(0).setDepth(6000).setAlpha(0)
    const s = this.add.text(640, 318, this.L.chapter, { fontFamily: 'Nunito', fontStyle: '800', fontSize: '24px', color: '#ffffff', stroke: '#000', strokeThickness: 5 })
      .setOrigin(0.5).setScrollFactor(0).setDepth(6000).setAlpha(0)
    this.tweens.add({ targets: [t, s], alpha: 1, duration: 300, hold: 900, yoyo: true, onComplete: () => { t.destroy(); s.destroy() } })
  }

  // ---------------------------------------------------------------- world
  buildWorld() {
    const a = this.L.art
    this.add.image(0, 0, a.far).setOrigin(0, 0).setScrollFactor(0.12).setDepth(-1000)
    let x = 0
    for (let i = 0; i < (a.mids.length ? 4 : 0); i++) {
      const m = this.add.image(x, 470, a.mids[i % a.mids.length]).setOrigin(0, 1).setScale(0.86).setScrollFactor(0.45).setDepth(-900)
      x += m.displayWidth - (a.overlap || 30)
    }
    this.add.tileSprite(0, 452, this.W, 270, a.ground).setOrigin(0, 0).setDepth(-800)
    const stage = this.add.image(a.stage.x, 520, a.stage.key).setOrigin(0.5, 1).setScale(a.stage.scale).setDepth(-700)
    if (a.stage.tint) stage.setTint(a.stage.tint)
    if (a.fog) {
      for (let i = 0; i < Math.ceil(this.W / 260); i++) {
        const f = this.add.ellipse(i * 260 + Phaser.Math.Between(-60, 60), Phaser.Math.Between(500, 700), Phaser.Math.Between(380, 560), Phaser.Math.Between(70, 120), 0xb8c4dc, Phaser.Math.FloatBetween(0.1, 0.18)).setDepth(2940)
        this.tweens.add({ targets: f, x: f.x + Phaser.Math.Between(60, 140), alpha: f.alpha * 0.5, duration: Phaser.Math.Between(4000, 7000), yoyo: true, repeat: -1, ease: 'Sine.inOut' })
      }
    }
    this.fgProps = a.fg.map(([k, fx, s, alpha = 1]) => { const im = this.add.image(fx, 745, k).setOrigin(0.5, 1).setScale(s).setScrollFactor(1.25).setDepth(3000).setAlpha(alpha); im.baseAlpha = alpha; return im })
  }

  buildHud() {
    const d = 5000
    const first = this.children.list.length
    this.habitBars = null // per level (the scene object is reused between levels)
    this.add.rectangle(0, 676, 1280, 44, 0x0b0614, 0.75).setOrigin(0, 0).setScrollFactor(0).setDepth(d)
    this.lisaPortrait = this.add.image(28, 698, `${this.lisa.prefix}_portrait`).setDisplaySize(40, 40).setScrollFactor(0).setDepth(d)
    this.add.text(56, 686, 'LISA', { fontFamily: 'Bangers', fontSize: '24px', color: '#ff5fa2' }).setScrollFactor(0).setDepth(d)
    this.add.rectangle(112, 698, 260, 16, 0x3a1a5a).setOrigin(0, 0.5).setScrollFactor(0).setDepth(d)
    this.hpBar = this.add.rectangle(112, 698, 260, 16, 0xff5fa2).setOrigin(0, 0.5).setScrollFactor(0).setDepth(d)
    const legendX = this.L.habitMeter ? 775 : 640
    this.legend = this.add.text(legendX, 698, `Kick beats Punch  ·  Punch beats Throw  ·  Throw beats Kick †${this.L.outfits ? '  ·  O: outfit' : ''}`, {
      fontFamily: 'Nunito', fontStyle: '800', fontSize: '15px', color: '#e8dcff',
    }).setOrigin(0.5).setScrollFactor(0).setDepth(d)
    if (this.L.habitMeter) {
      // the MIX meter: Lisa's last eight moves, as the dealers see them
      this.mixParts = [this.add.text(388, 698, 'MIX', { fontFamily: 'Bangers', fontSize: '22px', color: '#ffd166' }).setOrigin(0, 0.5).setScrollFactor(0).setDepth(d)]
      this.habitBars = MOVES.map((m, i) => {
        const x = 428 + i * 32
        const back = this.add.rectangle(x, 714, 28, 34, 0x2a0f4a).setOrigin(0, 1).setScrollFactor(0).setDepth(d)
        const bar = this.add.rectangle(x, 714, 28, 0, MOVE_COLOR[m]).setOrigin(0, 1).setScrollFactor(0).setDepth(d)
        const lab = this.add.text(x + 14, 697, m === 'punch' ? 'P' : m === 'kick' ? 'K' : 'T', { fontFamily: 'Nunito', fontStyle: '800', fontSize: '13px', color: '#fff', stroke: '#000', strokeThickness: 3 })
          .setOrigin(0.5).setScrollFactor(0).setDepth(d + 1)
        this.mixParts.push(back, bar, lab)
        return { m, bar }
      })
    }
    this.powerLabel = this.add.text(392, 660, '', { fontFamily: 'Bangers', fontSize: '22px', color: '#ffd166', stroke: '#000', strokeThickness: 4 }).setOrigin(0, 0.5).setScrollFactor(0).setDepth(d)
    this.blitzPlate = this.add.rectangle(112, 660, 260, 24, 0x0b0614, 0.85).setOrigin(0, 0.5).setStrokeStyle(2, 0xff5fa2, 0.7).setScrollFactor(0).setDepth(d)
    // the blitz meter fills as it recharges and glows when ready
    this.blitzFill = this.add.rectangle(114, 660, 256, 20, 0xff5fa2, 0.85).setOrigin(0, 0.5).setScrollFactor(0).setDepth(d)
    this.blitzLabel = this.add.text(242, 660, 'BLITZ ▶▶J', { fontFamily: 'Bangers', fontSize: '20px', color: '#ff5fa2', stroke: '#000', strokeThickness: 4 }).setOrigin(0.5).setScrollFactor(0).setDepth(d)
    this.muteLabel = this.add.text(1252, 652, '', { fontFamily: 'Nunito', fontStyle: '800', fontSize: '15px', color: '#b9a6e0' })
      .setOrigin(1, 0).setScrollFactor(0).setDepth(d)
    const foeX = window.__touch ? 960 : 1252 // phones keep the foe's bar left of the buttons
    this.foeLabel = this.add.text(foeX, 686, '', { fontFamily: 'Bangers', fontSize: '24px', color: '#ff9a5c' }).setOrigin(1, 0).setScrollFactor(0).setDepth(d)
    this.foeBack = this.add.rectangle(foeX - 252, 698, 160, 16, 0x3a1a5a).setOrigin(0, 0.5).setScrollFactor(0).setDepth(d).setVisible(false)
    this.foeBar = this.add.rectangle(foeX - 252, 698, 160, 16, 0xff9a5c).setOrigin(0, 0.5).setScrollFactor(0).setDepth(d).setVisible(false)
    // the masquerade's guest list: how many of each type are still behind a mask
    this.maskHidden = { punch: 0, kick: 0, throw: 0 }
    // everything above is the HUD strip: it sits at the top while Lisa fights, and drops to the bottom while a card or a talk fills the top
    this.hudParts = this.children.list.slice(first).map((o) => ({ o, y: o.y }))
    this.hudTop = null
    this.maskHud = this.add.text(640, 134, '', { fontFamily: 'Bangers', fontSize: '28px', color: '#ffd6c8', stroke: '#000', strokeThickness: 5, backgroundColor: '#140814cc', padding: { x: 12, y: 4 } }).setOrigin(0.5).setScrollFactor(0).setDepth(d).setVisible(false)
  }

  updateMaskHud() {
    const h = this.maskHidden, parts = MOVES.filter((m) => h[m] > 0).map((m) => `${h[m]} ${m.toUpperCase()}`)
    const txt = parts.length ? `STILL MASKED: ${parts.join(' · ')}` : ''
    if (txt !== this.maskHud.text && txt) this.tweens.add({ targets: this.maskHud, scale: { from: 1.25, to: 1 }, duration: 350, ease: 'Back.out' })
    this.maskHud.setText(txt).setVisible(!!txt)
  }

  // a masker's mask falls only when he goes down; until then the tally is all Lisa has to go on
  unmask(e) {
    if (e.unmasked) return
    e.unmasked = true
    this.maskHidden[e.mtype] = Math.max(0, this.maskHidden[e.mtype] - 1)
    this.updateMaskHud()
    const name = { punch: 'PUNCHER', kick: 'KICKER', throw: 'THROWER' }[e.mtype]
    if (e.tag) e.tag.setText(name).setColor(TINT_CSS[e.mtype])
    this.unmaskN = (this.unmaskN || 0) + 1
    this.floatText(e.x, e.y - 370 - (this.unmaskN % 3) * 30, `UNMASKED: ${name}`, '#ffd6c8', 4100, 500)
  }

  // Tempo's caption: a box that grows to fit its text; y defaults to the top-right slot
  buildCaption() {
    const c = this.add.container(0, 0).setScrollFactor(0).setDepth(4300).setVisible(false)
    const g = this.add.graphics()
    const icon = this.add.image(606, 0, 'tempo_sprite').setScale(0.32)
    const t = this.add.text(650, 0, '', { fontFamily: 'Nunito', fontStyle: '800', fontSize: '18px', color: '#fff', wordWrap: { width: 590 }, lineSpacing: 2 })
    c.add([g, icon, t])
    let left = 560, last = null
    const cap = {
      // phones: the card panel grows, so Tempo's box starts where the card ends
      setLeft: (x) => { x = Math.round(x); if (x === left) return; left = x; icon.setX(left + 46); t.setX(left + 90).setWordWrapWidth(1150 - left); if (last && c.visible) cap.show(...last) },
      show: (s, y = 16) => {
        last = [s, y]
        t.setText(s).setY(y + 12)
        const h = Math.max(70, t.height + 24)
        g.clear().fillStyle(0x0d0820, 0.92).fillRoundedRect(left, y, 1256 - left, h, 12).lineStyle(2, 0xffd166, 1).strokeRoundedRect(left, y, 1256 - left, h, 12)
        icon.setY(y + h / 2)
        c.setVisible(true).setAlpha(1)
      },
      hide: () => c.setVisible(false),
    }
    return cap
  }

  // phones: a card panel grows by up to 1.2 (as far as the screen allows), and Tempo's box makes room
  fitCardForTouch() {
    const c = this.so && this.so.c
    if (!c || !c.visible || !c.list.length) return
    const k = c.scaleX || 1, b = c.getBounds()
    const right = (b.right) / k, bottom = b.bottom / k
    if (right > 900) { if (k !== 1) c.setScale(1); this.caption.setLeft(560); return } // wide cards (the W2 wheel) stay as they are
    const edge = Math.max(right, 680)
    const want = Math.max(1, Math.min(1.2, 712 / bottom, edge / right))
    if (Math.abs(want - k) > 0.01) c.setScale(want)
    this.caption.setLeft(Math.max(560, right * want + 8))
  }

  // ---------------------------------------------------------------- combo counter
  // Every hit that lands within COMBO_GAP of the last adds one. The number pops, a copy flies off the screen,
  // and the fire behind it gets hotter: yellow, orange, red, then blue-white from 20 hits.
  buildCombo() {
    this.hits = 0; this.hitGap = 0; this.heat = -1
    if (!this.textures.exists('flamep')) {
      const g = this.make.graphics({ x: 0, y: 0 }, false)
      for (let r = 16; r > 0; r--) { g.fillStyle(0xffffff, 0.06 + (16 - r) * 0.012); g.fillCircle(16, 16, r) }
      g.generateTexture('flamep', 32, 32); g.destroy()
    }
    const d = 5050, x = 1150, y = 132
    this.comboBox = this.add.container(x, y).setScrollFactor(0).setDepth(d).setVisible(false)
    this.comboFire = null
    this.comboNum = this.add.text(0, 0, '0', { fontFamily: 'Bangers', fontSize: '92px', color: '#ffd166', stroke: '#1a0b2e', strokeThickness: 10 }).setOrigin(0.5)
    this.comboLab = this.add.text(0, 56, 'HITS', { fontFamily: 'Bangers', fontSize: '30px', color: '#ffffff', stroke: '#1a0b2e', strokeThickness: 6 }).setOrigin(0.5)
    this.comboBox.add([this.comboNum, this.comboLab])
    this.comboNum.setScrollFactor(0); this.comboLab.setScrollFactor(0)
    this.comboFading = false
  }

  // punch, punch, punch landed, then the blitz within 0.7 s: the combo blitz (needs half a meter)
  canComboBlitz() { const L = this.lisa; return L.chain === 'PPP' && L.chainHit && this.elapsed - L.lastStrikeEnd < 0.7 }
  canBlitz() { return this.blitzCd <= 0 || (this.canComboBlitz() && this.blitzCd <= BLITZ_CD / 2) }

  comboHeat() { const n = this.hits; return n >= 20 ? 3 : n >= 10 ? 2 : n >= 5 ? 1 : 0 }

  setComboFire(tier) {
    if (this.heat === tier) return
    this.heat = tier
    if (this.comboFire) this.comboFire.destroy()
    const COLORS = [[0xffffff, 0xffe27a, 0xff9f1a, 0x7a2200], [0xffffff, 0xffc04d, 0xff5a1a, 0x6a0a00], [0xffffff, 0xff9a5c, 0xff2a3a, 0x50003a], [0xffffff, 0xbfeaff, 0x4aa8ff, 0x2a1a8a]]
    const size = [0.9, 1.15, 1.4, 1.65][tier]
    this.comboFire = this.add.particles(0, 26, 'flamep', {
      x: { min: -46 - tier * 8, max: 46 + tier * 8 }, speedY: { min: -150 - tier * 60, max: -70 - tier * 30 }, speedX: { min: -25, max: 25 },
      scale: { start: size, end: 0.1 }, alpha: { start: 0.85, end: 0 }, lifespan: { min: 320, max: 520 + tier * 90 },
      frequency: [34, 24, 16, 11][tier], quantity: [1, 2, 2, 3][tier], blendMode: 'ADD', color: COLORS[tier], colorEase: 'Quad.out',
    })
    this.comboFire.setScrollFactor(0)
    this.comboBox.addAt(this.comboFire, 0)
    this.comboNum.setColor(['#ffd166', '#ffa94d', '#ff4d5e', '#cfefff'][tier])
  }

  comboHit() {
    if (!this.comboBox) return
    this.hits = this.hitGap > 0 ? this.hits + 1 : 1
    this.hitGap = 2.0
    if (this.hits < 2) return
    if (this.comboFading) { this.tweens.killTweensOf(this.comboBox); this.comboFading = false; this.comboLab.setText('HITS') }
    this.comboBox.setAlpha(1)
    this.setComboFire(this.comboHeat())
    this.comboNum.setText(String(this.hits))
    // the number punches out, and a copy of it flies off the screen
    this.tweens.killTweensOf(this.comboNum)
    this.comboNum.setScale(1.7)
    this.tweens.add({ targets: this.comboNum, scale: 1, duration: 200, ease: 'Back.out' })
    const ghost = this.add.text(this.comboBox.x, this.comboBox.y, String(this.hits), { fontFamily: 'Bangers', fontSize: '92px', color: this.comboNum.style.color, stroke: '#1a0b2e', strokeThickness: 10 })
      .setOrigin(0.5).setScrollFactor(0).setDepth(5049).setAlpha(0.8)
    this.tweens.add({ targets: ghost, scale: 3.2 + this.comboHeat() * 0.4, alpha: 0, x: ghost.x + Phaser.Math.Between(40, 160), y: ghost.y - Phaser.Math.Between(60, 140), angle: Phaser.Math.Between(-14, 14), duration: 420, ease: 'Cubic.out', onComplete: () => ghost.destroy() })
    if (this.hits % 10 === 0) { this.floatText(this.comboBox.x - 110, this.comboBox.y + 175, `${this.hits} HIT COMBO!`, this.comboNum.style.color, 5060, 300).setScrollFactor(0); this.cam.shake(120, 0.004) }
  }

  breakCombo() {
    if (!this.comboBox || this.hits < 2) { this.hits = 0; this.hitGap = 0; return }
    const n = this.hits
    this.hits = 0; this.hitGap = 0
    this.comboLab.setText(`${n} HITS!`)
    this.comboFading = true
    this.tweens.killTweensOf(this.comboBox)
    this.tweens.add({ targets: this.comboBox, alpha: 0, delay: 650, duration: 350, onComplete: () => {
      this.comboFading = false; this.comboBox.setAlpha(1); this.comboLab.setText('HITS'); this.heat = -1
      if (this.comboFire) { this.comboFire.destroy(); this.comboFire = null }
    } })
  }

  updateCombo(dt) {
    if (!this.comboBox) return
    const brawl = this.mode === 'brawl'
    if (brawl && this.hitGap > 0) { this.hitGap -= dt; if (this.hitGap <= 0) this.breakCombo() }
    // shown while a combo runs or its total fades out, and only in the brawl (cards and talk hide it)
    this.comboBox.setVisible(brawl && (this.hits >= 2 || this.comboFading))
    if (this.comboBox.visible) {
      // the number flickers like it's burning; hotter combos shake more
      const h = Math.max(0, this.heat)
      this.comboNum.setAngle(Math.sin(this.elapsed * 30) * (1 + h))
      this.comboBox.setY(132 + (h >= 2 ? Math.sin(this.elapsed * 47) * h : 0))
    }
  }

  // ---------------------------------------------------------------- fx
  floatText(x, y, s, color = '#fff', depth = 4100, hold = 0) {
    const t = this.add.text(x, y, s, { fontFamily: 'Bangers', fontSize: '40px', color, stroke: '#000', strokeThickness: 6 }).setOrigin(0.5).setDepth(depth)
    this.tweens.add({ targets: t, y: y - 60, duration: 900 + hold, ease: 'Cubic.out' })
    this.tweens.add({ targets: t, alpha: 0, duration: 900, delay: hold, ease: 'Cubic.in', onComplete: () => t.destroy() })
    return t
  }

  spark(x, y, color = 0xffffff) {
    const s = this.add.star(x, y, 8, 10, 34, color).setDepth(4000)
    this.tweens.add({ targets: s, scale: 1.8, alpha: 0, angle: 45, duration: 220, onComplete: () => s.destroy() })
  }

  // ---------------------------------------------------------------- enemies
  spawn(kind, x, y) {
    const prefix = kind === 'dealer' ? 'dealer' : kind === 'mimic' ? 'mimic' : kind === 'signal' ? 'signal' : kind === 'bluffer' ? 'bluffer' : kind === 'holdout' ? 'holdout' : kind === 'grudger' ? 'grudger' : kind === 'fibber' ? 'fibber' : kind === 'fogger' ? 'fogger' : kind === 'masker' ? 'masker' : kind === 'crewa' || kind === 'crewb' ? kind : 'grunt'
    const e = new Fighter(this, prefix, x, y, { hp: kind === 'grunt' ? 5 : 6 })
    Object.assign(e, { kind, st: 'free', t: 0, wait: 0.6 + Math.random() * 0.8, laneOff: Phaser.Math.Between(kind === 'dealer' || kind === 'masker' ? -26 : -10, kind === 'dealer' || kind === 'masker' ? 26 : 10) })
    if (kind === 'reader') {
      e.shadow.setFillStyle(0xa25cff, 0.7)
      e.tag = this.add.text(x, y - 270, 'READER', { fontFamily: 'Bangers', fontSize: '22px', color: '#c79bff', stroke: '#000', strokeThickness: 4 }).setOrigin(0.5)
    }
    if (kind === 'dealer') e.shadow.setFillStyle(0xa25cff, 0.55)
    if (kind === 'mimic') {
      e.shadow.setFillStyle(0xe8dcff, 0.6)
      e.tag = this.add.text(x, y - 270, 'MIMIC', { fontFamily: 'Bangers', fontSize: '22px', color: '#e8dcff', stroke: '#000', strokeThickness: 4 }).setOrigin(0.5)
    }
    if (kind === 'fibber') {
      e.shadow.setFillStyle(0xd8c8a8, 0.95).setStrokeStyle(3, 0xfff1d6, 0.9)
      e.tag = this.add.text(x, y - 270, 'FIBBER', { fontFamily: 'Bangers', fontSize: '22px', color: '#e8c08a', stroke: '#000', strokeThickness: 4 }).setOrigin(0.5)
    }
    if (kind === 'masker') {
      // every mask looks the same; his type is the one move he always uses †
      e.shadow.setFillStyle(0xff9a8a, 0.6)
      e.mtype = (this.maskQueue && this.maskQueue.shift()) || null
      if (!e.mtype) { e.mtype = Phaser.Utils.Array.GetRandom(MOVES); this.maskHidden[e.mtype]++; this.updateMaskHud() }
      e.unmasked = false
      e.tag = this.add.text(x, y - 270, 'MASKED', { fontFamily: 'Bangers', fontSize: '22px', color: '#ffd6c8', stroke: '#000', strokeThickness: 4 }).setOrigin(0.5)
    }
    if (kind === 'crewa' || kind === 'crewb') {
      // a crew is worth more together than apart †: each crewmate still standing adds one to a crew member's hits (at most two)
      e.kind = 'crew'; e.crew = kind; e.laneOff = Phaser.Math.Between(-26, 26)
      e.shadow.setFillStyle(CREW_COL[kind], 0.7)
      e.tag = this.add.text(x, y - 270, '', { fontFamily: 'Bangers', fontSize: '22px', color: CREW_CSS[kind], stroke: '#000', strokeThickness: 4 }).setOrigin(0.5)
    }
    if (kind === 'fogger') {
      e.shadow.setFillStyle(0xb8c4dc, 0.7)
      e.tag = this.add.text(x, y - 270, 'FOGGER', { fontFamily: 'Bangers', fontSize: '22px', color: '#b8c4dc', stroke: '#000', strokeThickness: 4 }).setOrigin(0.5)
    }
    if (kind === 'grudger') {
      e.shadow.setFillStyle(0xffb36b, 0.6)
      e.tag = this.add.text(x, y - 270, this.grudge ? 'GRUDGE!' : 'FAIR FIGHT', { fontFamily: 'Bangers', fontSize: '22px', color: this.grudge ? '#ff6b7a' : '#ffd166', stroke: '#000', strokeThickness: 4 }).setOrigin(0.5)
    }
    if (kind === 'holdout') {
      e.shadow.setFillStyle(0x7dffb0, 0.6)
      e.tag = this.add.text(x, y - 270, 'HOLDOUT', { fontFamily: 'Bangers', fontSize: '22px', color: '#7dffb0', stroke: '#000', strokeThickness: 4 }).setOrigin(0.5)
    }
    if (kind === 'bluffer') {
      e.shadow.setFillStyle(0xff6b7a, 0.6)
      e.tag = this.add.text(x, y - 270, 'BLUFFER', { fontFamily: 'Bangers', fontSize: '22px', color: '#ff8a8a', stroke: '#000', strokeThickness: 4 }).setOrigin(0.5)
    }
    if (kind === 'signal') {
      e.shadow.setFillStyle(0xffb36b, 0.6)
      e.tag = this.add.text(x, y - 270, 'SIGNALER', { fontFamily: 'Bangers', fontSize: '22px', color: '#ffb36b', stroke: '#000', strokeThickness: 4 }).setOrigin(0.5)
    }
    e.face(x > this.lisa.x ? -1 : 1)
    this.enemies.push(e)
    return e
  }

  alive() { return this.enemies.filter((e) => e.st !== 'dead') }

  inReach(a, b, reach) {
    const dx = (b.x - a.x) * a.facing
    return dx > 0 && dx < reach && Math.abs(b.y - a.y) < DEPTH_TOL
  }

  hurtEnemy(e, dmg, knock = 30, down = false, byLisa = true) {
    e.hp -= dmg
    // hits in a row on this enemy: a counter only knocks him down on the third, so a combo (or a blitz) can still land
    e.hitChain = this.elapsed - (e.lastHurt ?? -9) < 1.2 ? (e.hitChain || 0) + 1 : 1
    e.lastHurt = this.elapsed
    if (down === 'counter') { down = e.hitChain >= 3; if (!down) knock = Math.min(knock, 40) } // a staggered foe stays in reach
    if (e.moveTag) e.moveTag.setText('')
    // the crunch gets heavier through a combo: jab, cross, then the finisher
    const L = this.lisa, striking = L.st === 'punch' || L.st === 'kick'
    if (byLisa) { sfx(this, 'crunch', down || dmg >= 3 ? 3 : striking ? Math.max(1, Math.min(3, L.combo || 1)) : dmg >= 2 ? 2 : 1); this.comboHit() } else sfx(this, 'thud')
    e.flash()
    e.tint(null)
    this.floatText(e.x, e.y - 260, `-${dmg}`, '#ffd166')
    this.spark(e.x - 20 * this.lisa.facing, e.y - 170)
    e.x = Phaser.Math.Clamp(e.x + knock * this.lisa.facing, 20, this.W - 20)
    if (e.hp <= 0 || down) {
      e.hitChain = 0 // once he's down, the count starts again when he gets up
      e.st = 'down'; e.t = 0; e.setPose('hurt')
      this.time.delayedCall(260, () => sfx(this, 'thud'))
      this.tweens.add({ targets: e.sprite, angle: -80 * this.lisa.facing, duration: 250 })
    } else {
      e.st = 'hurt'; e.t = 0; e.setPose('hurt')
    }
  }

  hurtLisa(dmg, down = false, from = null) {
    const L = this.lisa
    if (L.invuln > 0 || L.st === 'down' || L.st === 'flip') return
    if (L.shield > 0) {
      this.floatText(L.x, L.y - 270, 'NO GAIN', '#5ce1d6')
      this.spark(L.x, L.y - 160, 0x5ce1d6)
      sfx(this, 'block')
      return
    }
    L.hp -= dmg
    this.breakCombo(); L.chain = ''; L.chainHit = false
    sfx(this, down ? 'hitHeavy' : 'hurt')
    L.flash()
    this.floatText(L.x, L.y - 250, `-${dmg}`, '#ff6b7a')
    this.spark(L.x, L.y - 160, 0xff6b7a)
    this.cam.shake(120, 0.005)
    if (from) L.x += 40 * Math.sign(L.x - from.x || 1)
    L.st = down ? 'down' : 'hurt'
    L.t = 0
    L.setPose('hurt')
    L.tint(null)
    if (L.hp <= 0) this.die()
  }

  // ---------------------------------------------------------------- lisa
  updateLisa(dt) {
    const L = this.lisa, k = this.keys
    L.t += dt
    L.invuln = Math.max(0, L.invuln - dt)
    L.shield = Math.max(0, L.shield - dt)
    L.best = Math.max(0, L.best - dt)
    const p = this.presses
    let pPunch = p.take('KeyJ', 'KeyZ'), pKick = p.take('KeyK', 'KeyX'), pThrow = p.take('KeyL', 'KeyC')
    if (L.st !== 'free') { const b = pPunch ? 'punch' : pKick ? 'kick' : pThrow ? 'throw' : null; if (b && L.st !== 'dash') L.buffered = { b, t: this.elapsed } }
    else if (!pPunch && !pKick && !pThrow && L.buffered && this.elapsed - L.buffered.t < 0.3) { pPunch = L.buffered.b === 'punch'; pKick = L.buffered.b === 'kick'; pThrow = L.buffered.b === 'throw'; L.buffered = null }
    else if (L.buffered && this.elapsed - L.buffered.t >= 0.3) L.buffered = null
    if (L.st === 'free') {
      let vx = 0, vy = 0
      if (k.LEFT.isDown || k.A.isDown) vx -= 1
      if (k.RIGHT.isDown || k.D.isDown) vx += 1
      if (k.UP.isDown || k.W.isDown) vy -= 1
      if (k.DOWN.isDown || k.S.isDown) vy += 1
      L.x += vx * 300 * dt
      L.y = Phaser.Math.Clamp(L.y + vy * 170 * dt, LANE_TOP, LANE_BOT)
      L.face(vx)
      const minX = this.locked != null ? this.locked + 90 : 40
      const maxX = this.locked != null ? this.locked + 1190 : this.W - 60
      L.x = Phaser.Math.Clamp(L.x, minX, maxX)
      const moving = vx || vy
      if (moving) {
        // 4-frame walk cycle: stride, left knee up, stride, right knee up (~9 frames per second)
        L.walkT = (L.walkT || 0) + dt
        const frame = WALK_CYCLE[Math.floor(L.walkT * 9) % WALK_CYCLE.length]
        if (L.pose !== frame) L.setPose(frame)
      } else {
        L.walkT = 0
        if (L.pose !== 'idle') L.setPose('idle')
      }
      this.checkPickups()
      if (this.L.windOrbs) for (const pk of this.pickups) if (pk.type === 'payoff') { const g = Math.max(2, 6 - Math.floor((this.elapsed - pk.born) / 3)); pk.img.setDisplaySize(36 + g * 6, 36 + g * 6) }
      // punch, punch, punch, then the blitz: the combo blitz, a bigger High Note that only needs a half-charged meter
      const comboBlitz = this.canComboBlitz()
      const blitzOk = this.blitzCd <= 0 || (comboBlitz && this.blitzCd <= BLITZ_CD / 2)
      const blitzReady = pPunch && this.tap && this.tap.armed != null && this.elapsed - this.tap.armed < 0.4 && this.tap.dir === L.facing && blitzOk
      const dashReady = !pPunch && this.tap && this.tap.armed != null && !this.tap.dashed && this.tap.gap < (window.__touch ? 0.3 : 0.22) && this.elapsed - this.tap.armed < (window.__touch ? 0.2 : 0.15)
      if (blitzReady) { this.tap = null; L.chain = ''; this.blitz(comboBlitz) } else if (dashReady) { this.tap.dashed = true; this.dash(this.tap.dir) } else if (pPunch || pKick) {
        L.combo = this.elapsed - L.lastStrikeEnd < 0.35 ? (L.combo % 3) + 1 : 1
        // the string so far: PPP is jab, cross, hook; PPK is jab, cross, roundhouse; KKK is kick, kick, roundhouse
        L.chain = (L.combo === 1 ? '' : L.chain || '') + (pPunch ? 'P' : 'K'); L.chainHit = false
        this.act(pPunch ? 'punch' : 'kick')
      } else if (pThrow) { L.combo = 0; L.chain = ''; this.act('throw') }
    } else if (L.st === 'punch') {
      if (!L.hitDone && L.t > 0.08) { L.hitDone = true; this.lisaHit('punch') }
      if (L.st === 'punch' && L.t > 0.26) { L.lastStrikeEnd = this.elapsed; this.toFree() }
    } else if (L.st === 'kick') {
      if (!L.hitDone && L.t > 0.14) { L.hitDone = true; this.lisaHit('kick') }
      if (L.st === 'kick' && L.t > 0.4) { L.lastStrikeEnd = this.elapsed; this.toFree() }
    } else if (L.st === 'throw') {
      if (!L.hitDone && L.t > 0.1) { L.hitDone = true; this.lisaThrow() }
      if (L.st === 'throw' && L.t > 0.42) this.toFree()
    } else if (L.st === 'dash') {
      // a quick slide in the stride pose; forward, forward, punch still fires the blitz from it
      const minX = this.locked != null ? this.locked + 90 : 40, maxX = this.locked != null ? this.locked + 1190 : this.W - 60
      L.x = Phaser.Math.Clamp(L.x + L.dashDir * 2000 * Math.max(0.15, 1 - L.t / DASH_T) * dt, minX, maxX)
      if (L.t - (L.ghostT || 0) > 0.045) { L.ghostT = L.t; this.dashGhost() }
      const comboBlitz = this.canComboBlitz()
      const blitzNow = pPunch && this.tap && this.tap.armed != null && this.elapsed - this.tap.armed < 0.4 && this.tap.dir === L.facing && (this.blitzCd <= 0 || (comboBlitz && this.blitzCd <= BLITZ_CD / 2))
      if (blitzNow) { this.tap = null; L.chain = ''; this.blitz(comboBlitz) }
      else if (L.t > DASH_T) this.toFree()
    } else if (L.st === 'blitz') {
      if (L.t > 0.45) this.toFree()
    } else if (L.st === 'flip') {
      if (L.t > 0.75) { L.lift = 0; this.toFree() }
    } else if (L.st === 'recoil' && L.t > 0.3) this.toFree()
    else if (L.st === 'hurt' && L.t > 0.35) this.toFree()
    else if (L.st === 'down' && L.t > 1.0) { L.invuln = 0.8; this.toFree() }
  }

  act(move) {
    const L = this.lisa
    L.st = move; L.t = 0; L.hitDone = false; L.finisherShown = false
    // the combo step picks the pose: jab, cross, hook for punches; kick, other-leg kick, roundhouse for kicks
    const step = move === 'throw' ? 1 : Math.max(1, L.combo || 1)
    const pose = move === 'punch' ? ['strike', 'strike2', 'hook'][step - 1] : move === 'kick' ? ['kick', 'kick2', 'roundhouse'][step - 1] : move
    L.setPose(this.textures.exists(`${L.prefix}_${pose}`) ? pose : move)
    L.habits.push(move)
    if (L.habits.length > 8) L.habits.shift()
    if (move === 'punch') { L.x += 14 * L.facing; sfx(this, 'whoosh') }
    if (move === 'kick') { L.x += 8 * L.facing; sfx(this, 'whooshBig') }
    if (move === 'throw') { L.x += 18 * L.facing; L.whiff = false; sfx(this, 'whoosh') }
  }

  dash(dir) {
    const L = this.lisa
    L.st = 'dash'; L.t = 0; L.ghostT = 0; L.dashDir = dir
    L.dashFrom = L.x; L.dashAt = this.elapsed // a blitz fired out of this dash reaches back to here
    L.face(dir); L.setPose(this.textures.exists(`${L.prefix}_dash`) ? 'dash' : 'walk')
    sfx(this, 'whoosh')
  }

  // a fading copy of Lisa where she just was
  dashGhost() {
    const L = this.lisa, s = L.sprite
    const g = this.add.image(s.x, s.y, s.texture.key).setOrigin(s.originX, s.originY).setScale(s.scaleX, s.scaleY).setFlipX(s.flipX).setDepth(s.depth - 1).setAlpha(0.45).setTint(0xff9ad5)
    this.tweens.add({ targets: g, alpha: 0, duration: 220, onComplete: () => g.destroy() })
  }

  // The blitz (forward, forward, punch): a dash and a High Note, a blast of sound that knocks down everyone in its lane †
  blitz(big = false) {
    const L = this.lisa
    // where she stood (before the forward, forward dash, if it just ran): the High Note's hitbox starts here,
    // so an enemy right in her face is hit even though the dash carried her past him
    const x0 = this.elapsed - (L.dashAt ?? -9) < 0.5 && L.dashDir === L.facing ? L.dashFrom : L.x
    L.st = 'blitz'; L.t = 0; L.hitDone = true
    L.invuln = Math.max(L.invuln, 0.35)
    L.setPose('strike')
    this.blitzCd = BLITZ_CD
    // Lisa calls the move
    if (this.cache.audio.exists('voice_highnote')) this.sound.play('voice_highnote', { volume: 0.4 })
    this.floatText(L.x + 40 * L.facing, L.y - 320, big ? '1-2-3 HIGH NOTE!' : 'HIGH NOTE!', big ? '#ffd166' : '#ff5fa2', 4100, 400)
    if (big) this.cam.shake(140, 0.006)
    const lo = this.locked != null ? this.locked + 90 : 40, hi = this.locked != null ? this.locked + 1190 : this.W - 60
    this.tweens.add({ targets: L, x: Phaser.Math.Clamp(L.x + 90 * L.facing, lo, hi), duration: 120, ease: 'Cubic.out' })
    sfx(this, 'whooshBig')
    this.time.delayedCall(110, () => {
      const dir = L.facing, x = L.x + 70 * dir, y = L.y
      const glow = this.add.circle(x, y - 175, 62, 0xff5fa2, 0.35)
      const ring = this.add.circle(x, y - 175, 40, 0xff5fa2, 0.9).setStrokeStyle(6, 0xffd166)
      const core = this.add.circle(x, y - 175, 18, 0xffffff, 1)
      const note = this.add.text(x, y - 177, '♪', { fontFamily: 'Nunito', fontStyle: '800', fontSize: '38px', color: '#2a0f4a' }).setOrigin(0.5)
      const parts = [glow, ring, core, note]
      parts.forEach((o) => o.setDepth(y + 2))
      if (big) { parts.forEach((o) => o.setScale(1.5)); ring.setFillStyle(0xffd166, 0.9).setStrokeStyle(6, 0xff5fa2) }
      this.tweens.add({ targets: glow, scale: big ? 1.9 : 1.25, duration: 120, yoyo: true, repeat: -1 })
      this.shots.push({ x, y, dir, dist: 0, parts, hit: new Set(), trail: 0, big, prevX: x0 + 60 * dir }) // with the 60 px pad, the hitbox's back edge is exactly where she stood
      if (!big) this.floatText(L.x, L.y - 300, 'HIGH NOTE!', '#ff5fa2', 4100, 200)
      sfx(this, 'sting')
    })
  }

  updateShots(dt) {
    for (const sh of this.shots.slice()) {
      const step = 950 * dt
      sh.x += step * sh.dir; sh.dist += step
      sh.parts.forEach((o) => { o.x = sh.x })
      sh.parts[1].angle += 600 * dt
      sh.trail -= dt
      if (sh.trail <= 0) {
        sh.trail = 0.035
        const st = this.add.star(sh.x - 30 * sh.dir, sh.y - 175 + Phaser.Math.Between(-18, 18), 5, 4, 10, Phaser.Utils.Array.GetRandom([0xffd166, 0xff5fa2, 0xffffff])).setDepth(sh.y + 1)
        this.tweens.add({ targets: st, alpha: 0, scale: 0.2, y: st.y + Phaser.Math.Between(-20, 20), duration: 300, onComplete: () => st.destroy() })
      }
      for (const e of this.alive()) {
        // swept hitbox: everything between where the note was last frame (or where Lisa stood, at launch) and where it is now
        const lo = Math.min(sh.prevX, sh.x) - 60, hi = Math.max(sh.prevX, sh.x) + 60
        if (sh.hit.has(e) || (e.st === 'down' && !(sh.big && e.hp > 0)) || e.st === 'held' || Math.abs(e.y - sh.y) > DEPTH_TOL + 14 || e.x < lo || e.x > hi) continue
        sh.hit.add(e)
        if (e.st === 'bluff') { if (e.shout) { e.shout.destroy(); e.shout = null } if (e.tag) e.tag.setText('BLUFFER').setColor('#ff8a8a') }
        const f = this.lisa.facing; this.lisa.facing = sh.dir
        this.hurtEnemy(e, (e.kind === 'boss' ? 1 : 2) + (sh.big ? 1 : 0), sh.big ? 150 : 110, true)
        this.lisa.facing = f
        this.spark(e.x, e.y - 170, 0xff5fa2)
        this.cam.shake(90, 0.004)
      }
      sh.prevX = sh.x
      const lo = (this.locked ?? this.cam.scrollX) - 40, hi = (this.locked ?? this.cam.scrollX) + 1320
      if (sh.dist > 900 || sh.x < lo || sh.x > hi) {
        this.shots.splice(this.shots.indexOf(sh), 1)
        this.tweens.add({ targets: sh.parts, alpha: 0, scale: 1.6, duration: 160, onComplete: () => sh.parts.forEach((o) => o.destroy()) })
      }
    }
  }

  toFree() { const L = this.lisa; L.st = 'free'; L.t = 0; L.lift = 0; L.setPose('idle') }

  // How Lisa's move meets an enemy's: 'win' (counter), 'lose' (his move beats hers), 'clash' (same), or 'open'.
  exchange(move, e) {
    if (!MOVES.includes(e.st) || e.hitDone) return 'open'
    if (this.lisa.best > 0) return 'win' // best response power-up
    if (BEATS[move] === e.st) return 'win'
    if (BEATS[e.st] === move) return 'lose'
    return 'clash'
  }

  // A free enemy may answer her attack on the spot with his own pick (readers and dealers by reading her habits).
  answer(e) {
    if (e.st !== 'free' || this.lisa.best > 0) return
    const p = e.kind === 'grunt' || e.kind === 'crew' ? 0.25 : e.kind === 'mimic' ? 0.8 : 0.55
    if (Math.random() >= p) return
    const mv = this.pickMove(e)
    e.st = mv; e.t = 0.5; e.hitDone = false
    if (e.kind === 'mimic') this.floatText(e.x, e.y - 330, `COPIED ${mv.toUpperCase()}!`, '#e8dcff')
  }

  // his move beats hers: his attack lands now
  beaten(e) {
    const mine = this.lisa.st
    e.hitDone = true; e.setPose(e.st); e.tint(null)
    if (this.lisa.invuln > 0 || this.lisa.shield > 0) return this.hurtLisa(E_DMG[e.st], false, e)
    this.floatText(this.lisa.x, this.lisa.y - 285, `${e.st.toUpperCase()} BEATS ${mine.toUpperCase()}`, '#ff7a7a')
    this.hurtLisa(E_DMG[e.st] + (e.kind === 'boss' ? 1 : 0) + this.crewBonus(e), e.st === 'throw', e)
  }

  // crewmates of e still standing, him included
  crewSize(e) { return this.enemies.filter((o) => o.kind === 'crew' && o.crew === e.crew && o.st !== 'dead' && o.hp > 0).length }

  crewBonus(e) {
    if (e.kind !== 'crew') return 0
    const b = Math.min(2, this.crewSize(e) - 1)
    if (b > 0) this.floatText(e.x, e.y - 340, `CREW OF ${b + 1}: +${b}`, CREW_CSS[e.crew], 4100, 300)
    return b
  }

  clash(e) {
    const L = this.lisa
    if (e.moveTag) e.moveTag.setText('')
    if (e.kind === 'mimic') {
      // a mirror doesn't flinch at its own reflection: repeating yourself costs you
      this.floatText(e.x, e.y - 280, 'MIRRORED', '#e8dcff')
      sfx(this, 'block')
      e.hitDone = true
      this.hurtLisa(1, false, e)
      return
    }
    this.spark((L.x + e.x) / 2, L.y - 170, 0xffffff)
    this.floatText(e.x, e.y - 280, 'CLASH', '#ffffff')
    sfx(this, 'clash')
    e.st = 'hurt'; e.t = 0; e.setPose('hurt'); e.tint(null)
    e.x += 40 * L.facing
    L.x -= 30 * L.facing
  }

  lisaHit(move) {
    const L = this.lisa
    let hit = false
    for (const e of this.alive()) {
      if (e.st === 'down' || e.st === 'held' || !this.inReach(L, e, REACH[move])) continue
      if (e.st === 'stall') { e.stalled = true; if (e.tag) e.tag.setText('HOLDOUT').setColor('#7dffb0') }
      if (e.st === 'bluff') {
        // calling the bluff: his threat was empty, so he never swings back
        e.tint(null)
        if (e.shout) { e.shout.destroy(); e.shout = null }
        if (e.tag) e.tag.setText('BLUFFER').setColor('#ff8a8a')
        this.floatText(e.x, e.y - 300, 'CALLED IT!', '#7dffb0')
        this.hurtEnemy(e, 3, 90, true)
        hit = true
        continue
      }
      this.answer(e)
      const ex = this.exchange(move, e)
      if (ex === 'lose') { this.beaten(e); return }
      if (ex === 'clash') { this.clash(e); continue }
      if (ex === 'win') {
        e.chain = 0
        if (e.kind === 'fibber' && e.lied && !e.honest) { e.honest = true; this.floatText(e.x, e.y - 340, 'CAUGHT LYING!', '#e8c08a', 4100, 500); this.time.delayedCall(700, () => e.st !== 'dead' && this.floatText(e.x, e.y - 380, Phaser.Utils.Array.GetRandom(['FINE, NO MORE FIBS!', 'YOU SAW RIGHT THROUGH ME!', 'OKAY, OKAY, THE TRUTH!']), '#ffe9c4', 4100, 500)); if (e.tag) e.tag.setText('HONEST NOW').setColor('#7dffb0') }
        this.floatText(e.x, e.y - 300, 'COUNTER!', '#7dffb0')
        if (e.kind === 'fogger') this.time.delayedCall(500, () => e.st !== 'dead' && this.floatText(e.x, e.y - 360, Phaser.Utils.Array.GetRandom(["YOU DIDN'T EVEN SEE IT!", "HOW'D YOU KNOW?", 'THE FOG WAS SUPPOSED TO HIDE ME!']), '#d8e0f0', 4100, 500))
        this.hurtEnemy(e, move === 'kick' ? 3 : 2, 90, 'counter') // extra damage; a knockdown only on his third hit in a row
      } else {
        // poise: the third hit in a row doesn't stagger him; he reads her move and winds up the one that beats it
        e.chain = this.elapsed - (e.lastHit ?? -9) < 0.9 ? (e.chain || 0) + 1 : 1
        e.lastHit = this.elapsed
        if (e.chain >= 4) {
          e.chain = 0
          e.hp -= 1
          e.flash()
          sfx(this, 'hit')
          this.floatText(e.x, e.y - 270, '-1', '#ffd166')
          if (e.hp <= 0) { this.hurtEnemy(e, 0, 30, true) } else {
            const mv = counterOf(move)
            e.st = mv; e.t = 0.15; e.hitDone = false; e.setPose('idle'); e.tint(TINT[mv])
            this.floatText(e.x, e.y - 310, 'READ YOU!', '#c79bff')
          }
        } else {
          const strong = move === 'kick' || L.combo === 3
          const finisher = L.combo === 3
          this.hurtEnemy(e, strong ? 2 : 1, finisher ? 80 : move === 'kick' ? 32 : 25, finisher) // the third hit of a combo knocks down
          if (finisher && !L.finisherShown) {
            L.finisherShown = true; L.chainHit = true
            const name = { PPP: '1-2-HOOK!', PPK: '1-2-ROUNDHOUSE!', KKK: 'ROUNDHOUSE!' }[L.chain] || (move === 'kick' ? 'ROUNDHOUSE!' : 'HOOK!')
            this.floatText(e.x, e.y - 330, name, '#ffd166', 4100, 200)
            if (L.chain === 'PPP' && this.blitzCd <= BLITZ_CD / 2) this.floatText(e.x, e.y - 380, window.__touch ? 'BLITZ NOW!' : '▶▶J NOW!', '#ff5fa2', 4100, 150)
          }
        }
      }
      hit = true
    }
    if (hit) this.cam.shake(60, 0.002)
  }

  // The flip throw: grab, kick up into a handspring, and send him over her head to crash down behind her.
  lisaThrow() {
    const L = this.lisa
    const e = this.alive().filter((f) => f.st !== 'down' && f.st !== 'held' && this.inReach(L, f, REACH.throw)).sort((a, b) => Math.abs(a.x - L.x) - Math.abs(b.x - L.x))[0]
    if (!e) { L.whiff = true; return }
    if (e.st === 'bluff') { e.tint(null); if (e.shout) { e.shout.destroy(); e.shout = null } if (e.tag) e.tag.setText('BLUFFER').setColor('#ff8a8a') } else this.answer(e)
    const ex = this.exchange('throw', e)
    if (ex === 'lose') { this.beaten(e); return }
    if (ex === 'clash') { L.whiff = true; this.clash(e); return }
    if (this.L.grudgers && !this.grudge && e.kind === 'grudger') { // the cheap shot landed on one of them
      this.grudge = true
      this.alive().filter((f) => f.kind === 'grudger').forEach((f) => { if (f.tag) f.tag.setText('GRUDGE!').setColor('#ff6b7a'); this.floatText(f.x, f.y - 320, 'GRUDGE!', '#ff6b7a', 4100, 600) })
    }
    const counter = ex === 'win'
    L.st = 'flip'; L.t = 0; L.invuln = Math.max(L.invuln, 0.75)
    e.st = 'held'; e.t = 0; e.tint(null); e.setPose('hurt'); e.hitDone = true
    if (e.moveTag) e.moveTag.setText('')
    e.x = L.x + 70 * L.facing; e.y = L.y + 2
    this.floatText(e.x, e.y - 300, counter ? 'COUNTER THROW!' : 'THROW!', '#ffe27a')
    const lo = this.locked != null ? this.locked + 60 : 30, hi = this.locked != null ? this.locked + 1220 : this.W - 30
    const x0 = e.x, x1 = Phaser.Math.Clamp(L.x - 190 * L.facing, lo, hi)
    this.time.delayedCall(120, () => {
      L.setPose('flip')
      sfx(this, 'whooshBig')
      this.tweens.add({ targets: L, lift: { from: 0, to: 40 }, duration: 250, yoyo: true })
      this.tweens.addCounter({
        from: 0, to: 1, duration: 520, ease: 'Sine.inOut',
        onUpdate: (tw) => { const v = tw.getValue(); e.x = x0 + (x1 - x0) * v; e.lift = Math.sin(v * Math.PI) * 300; e.sprite.setAngle(-360 * v * L.facing) },
        onComplete: () => {
          if (!e.sprite || !e.sprite.active || e.st === 'dead') return
          e.lift = 0; e.sprite.setAngle(0)
          this.cam.shake(160, 0.008)
          this.spark(e.x, e.y - 40, 0xffe27a)
          const f = L.facing; L.facing = -f // knock him away from her
          this.hurtEnemy(e, counter ? 4 : 3, 30, true)
          // anyone he crashes into takes a point too †
          const hit = this.alive().filter((o) => o !== e && o !== this.bossFight && !['down', 'held', 'dead', 'bluff', 'stall'].includes(o.st) && Math.abs(o.x - e.x) < 130 && Math.abs(o.y - e.y) < DEPTH_TOL * 1.6)
          hit.forEach((o) => this.hurtEnemy(o, 1, 45, false))
          if (hit.length) this.floatText(e.x, e.y - 340, hit.length > 1 ? `CRASH x${hit.length}!` : 'CRASH!', '#ffb36b', 4100, 300)
          L.facing = f
        },
      })
    })
  }

  // ---------------------------------------------------------------- power-ups
  dropPickup() {
    if (this.locked == null) return
    const L = this.lisa
    const low = L.hp <= L.maxHp * 0.5
    const r = Math.random()
    const type = low || r < 0.45 ? 'payoff' : r < 0.72 ? 'nash' : 'best'
    let x = this.locked + Phaser.Math.Between(300, 980)
    if (Math.abs(x - L.x) < 200) x = Phaser.Math.Clamp(L.x + (x < L.x ? -260 : 260), this.locked + 200, this.locked + 1080)
    const y = Phaser.Math.Between(LANE_TOP + 20, LANE_BOT - 10)
    // a dark shadow on the ground (with a faint rim) marks exactly where the item sits; it shrinks as the item bobs up
    const glow = this.add.ellipse(x, y, 84, 22, 0x05010a, 0.72).setStrokeStyle(2, 0xffffff, 0.35).setDepth(3000.5)
    const img = this.add.image(x, y - 50, POWER[type].key).setDisplaySize(72, 72).setDepth(3001)
    this.tweens.add({ targets: img, y: y - 64, duration: 600, yoyo: true, repeat: -1, ease: 'Sine.inOut' })
    this.tweens.add({ targets: glow, scaleX: 0.8, scaleY: 0.8, alpha: 0.55, duration: 600, yoyo: true, repeat: -1, ease: 'Sine.inOut' })
    this.pickups.push({ type, x, y, img, glow, born: this.elapsed })
  }

  checkPickups() {
    const L = this.lisa
    for (const pk of this.pickups.slice()) {
      if (Math.abs(pk.x - L.x) > 60 || Math.abs(pk.y - L.y) > 34) continue
      if (pk.type === 'payoff' && L.hp >= L.maxHp) continue // keep it for later
      this.pickups.splice(this.pickups.indexOf(pk), 1)
      pk.img.destroy(); pk.glow.destroy()
      const P = POWER[pk.type]
      const gain = pk.type === 'payoff' && this.L.windOrbs ? Math.max(2, 6 - Math.floor((this.elapsed - pk.born) / 3)) : 6
      if (pk.type === 'payoff') L.hp = Math.min(L.maxHp, L.hp + gain)
      if (pk.type === 'payoff' && this.L.windOrbs) this.floatText(L.x, L.y - 340, `+${gain}`, '#ff5fa2', 4200)
      if (pk.type === 'nash') L.shield = 6
      if (pk.type === 'best') L.best = 8
      sfx(this, 'pick')
      this.floatText(L.x, L.y - 300, P.name, P.color, 4200)
      const seen = `power:${pk.type}`
      if (!this.registry.get(seen)) {
        this.registry.set(seen, true)
        this.caption.show(P.tip)
        this.tipUp = true
        this.time.delayedCall(4500, () => { if (this.tipUp) { this.tipUp = false; this.caption.hide() } })
      }
    }
  }

  clearPickups() { (this.pickups || []).forEach((pk) => { pk.img.destroy(); pk.glow.destroy() }); this.pickups = [] }

  // ---------------------------------------------------------------- enemy ai
  // Readers counter Lisa's favourite move. Dealers best-respond to the frequencies of her last 8 moves, the
  // steady-state reading of section 3.2.2: against an even mix every answer is as good, so they have no read.
  pickMove(e) {
    // Mimics copy Lisa's last move: a rival you can predict, so the move that beats your own last move beats them
    if (e.kind === 'mimic') {
      const h = this.lisa.habits, busy = MOVES.includes(this.lisa.st) // mid-attack, her newest move is the one under way
      const last = h[h.length - (busy ? 2 : 1)]
      return last && Math.random() < 0.9 ? last : Phaser.Utils.Array.GetRandom(MOVES)
    }
    if (e.kind === 'dealer') {
      const h = this.lisa.habits.slice(-8)
      if (h.length >= 3 && Math.random() < 0.8) {
        const f = { punch: 0, kick: 0, throw: 0 }
        h.forEach((m) => f[m]++)
        const score = (mine) => Object.keys(f).reduce((s, hers) => s + f[hers] * (BEATS[mine] === hers ? 1 : BEATS[hers] === mine ? -1 : 0), 0)
        const vals = MOVES.map((m) => [m, score(m)])
        const top = Math.max(...vals.map((v) => v[1]))
        if (top > 1) return Phaser.Utils.Array.GetRandom(vals.filter((v) => v[1] === top))[0] // a near-even 3/3/2 mix gives no read
      }
      return Phaser.Utils.Array.GetRandom(['punch', 'punch', 'kick', 'throw'])
    }
    if (e.kind === 'boss') {
      const h = this.lisa.habits.slice(-6)
      const last = h.slice(-3)
      if (last.length === 3 && last.every((m) => m === last[0])) return counterOf(last[0])
      if (h.length >= 2 && Math.random() < 0.55) {
        const counts = { punch: 0, kick: 0, throw: 0 }
        h.forEach((m) => counts[m]++)
        const top = Math.max(...Object.values(counts))
        const favs = Object.keys(counts).filter((m) => counts[m] === top)
        if (favs.length === 1) return counterOf(favs[0])
      }
      return Phaser.Utils.Array.GetRandom(MOVES)
    }
    if (e.kind === 'reader') {
      const h = this.lisa.habits.slice(-6)
      if (h.length >= 2 && Math.random() < 0.75) {
        const counts = { punch: 0, kick: 0, throw: 0 }
        h.forEach((m) => counts[m]++)
        const top = Math.max(...Object.values(counts))
        const favs = Object.keys(counts).filter((m) => counts[m] === top)
        if (favs.length === 1) return counterOf(favs[0])
      }
      return Phaser.Utils.Array.GetRandom(MOVES)
    }
    if (e.kind === 'fibber' || e.kind === 'fogger') return Phaser.Utils.Array.GetRandom(MOVES)
    if (e.kind === 'masker') return e.mtype
    const r = Math.random()
    return r < 0.5 ? 'punch' : r < 0.8 ? 'kick' : 'throw'
  }

  updateEnemies(dt) {
    const L = this.lisa
    const alive = this.alive()
    const attackers = alive.filter((e) => MOVES.includes(e.st) || e.st === 'bluff').length
    const byDist = alive.filter((e) => e.st !== 'down').sort((a, b) => Math.abs(a.x - L.x) - Math.abs(b.x - L.x))
    for (const e of alive) {
      e.t += dt
      if (e.tag) e.tag.setPosition(e.x, e.y - 265 - e.lift).setDepth(e.y + 1)
      if (e.kind === 'crew' && e.tag && e.hp <= 0) e.tag.setText('')
      if (e.kind === 'crew' && e.tag && e.hp > 0) {
        const mates = alive.filter((o) => o.kind === 'crew' && o.crew === e.crew && o.hp > 0)
        const all = alive.filter((o) => o.kind === 'crew' && o.hp > 0).sort((a, b) => a.x - b.x)
        const base = Math.min(...all.map((o) => o.y - 265 - o.lift))
        e.tag.setText(`${e.crew === 'crewa' ? 'ORANGE' : 'PURPLE'} CREW OF ${mates.length}`).setY(base - (all.indexOf(e) % 3) * 26)
      }
      if (e.st === 'held') continue
      if (e.st === 'down') {
        if (e.kind === 'boss') {
          if (e.hp <= 0) { if (!e.koDone) { e.koDone = true; this.finishBossFight() } continue }
          if (e.t > 0.9) { e.st = 'free'; e.t = 0; e.sprite.setAngle(0); e.setPose('idle'); e.wait = 0.3 }
          continue
        }
        if (e.hp <= 0 && e.t > 0.9) {
          if (e.kind === 'masker') this.unmask(e)
          e.st = 'dead'
          if (e.moveTag) e.moveTag.destroy()
          this.tweens.add({ targets: [e.sprite, e.shadow, e.tag].filter(Boolean), alpha: 0, duration: 400, onComplete: () => { e.destroy(); e.tag && e.tag.destroy() } })
        } else if (e.hp > 0 && e.t > 1.0) { e.st = 'free'; e.t = 0; e.sprite.setAngle(0); e.setPose('idle'); e.wait = 0.6 }
        continue
      }
      if (e.st === 'stall') {
        // holding out: he backs off and waits, and every second the wind blows some of him away
        const away = Math.sign(e.x - L.x) || 1
        let gx = L.x + away * 330
        if (this.locked != null) gx = Phaser.Math.Clamp(gx, this.locked + 70, this.locked + 1210)
        if (Math.abs(gx - e.x) > 6) e.x += Math.sign(gx - e.x) * Math.min(Math.abs(gx - e.x), 140 * dt)
        e.face(L.x > e.x ? 1 : -1)
        e.windT += dt
        if (e.windT > 1.1) {
          e.windT = 0
          e.hp -= 1
          e.flash()
          this.floatText(e.x, e.y - 300, '-1 WIND', '#b9ffd6', 4100, 200)
          if (e.hp <= 0) { if (e.tag) e.tag.setText('HOLDOUT').setColor('#7dffb0'); this.hurtEnemy(e, 0, 20, true, false); continue }
        }
        if (e.t > 2.4) { e.st = 'free'; e.t = 0; e.stalled = true; e.wait = 0; if (e.tag) e.tag.setText('HOLDOUT').setColor('#7dffb0') }
        continue
      }
      if (e.st === 'bluff') {
        // nobody called it, and he was never going to swing: he backs off and gets his breath back
        if (e.t > 1.3) {
          e.st = 'free'; e.t = 0; e.wait = 1.8; e.tint(null)
          if (e.tag) e.tag.setText('BLUFFER').setColor('#ff8a8a')
          e.hp = Math.min(e.maxHp || 6, e.hp + 1)
          this.floatText(e.x, e.y - 300, '...NEVER MIND.', '#ffff88', 4100, 300)
          this.tweens.add({ targets: e, x: Phaser.Math.Clamp(e.x + 130 * Math.sign(e.x - L.x || 1), (this.locked ?? 0) + 60, (this.locked ?? this.W - 1280) + 1220), duration: 500 })
        }
        continue
      }
      if (e.st === 'hurt') { if (e.t > 0.4) { e.st = 'free'; e.t = 0; e.setPose('idle'); e.wait = 0.5 + Math.random() * 0.5 } continue }
      if (e.st === 'free') {
        const rank = byDist.indexOf(e)
        const side = Math.sign(e.x - L.x) || 1
        let tx = L.x + side * (rank < 2 ? 120 : 290 + (rank - 2) * 75)
        if (this.locked != null) tx = Phaser.Math.Clamp(tx, this.locked + 70, this.locked + 1210)
        const ty = Phaser.Math.Clamp(L.y + e.laneOff, LANE_TOP, LANE_BOT)
        const dx = tx - e.x, dy = ty - e.y
        if (Math.abs(dx) > 10) e.x += Math.sign(dx) * Math.min(Math.abs(dx), 150 * dt)
        if (Math.abs(dy) > 6) e.y += Math.sign(dy) * Math.min(Math.abs(dy), 100 * dt)
        e.face(L.x > e.x ? 1 : -1)
        e.wait -= dt
        const onScreen = this.locked == null || (e.x > this.locked + 40 && e.x < this.locked + 1240)
        const close = onScreen && Math.abs(e.x - L.x) < 160 && Math.abs(e.y - L.y) < 22
        if (close && e.wait <= 0 && rank < 2) {
          if (attackers >= 1) { e.wait = 0.4; continue } // one attacker at a time
          if (e.kind === 'signal') { this.signalPair(e); continue }
          if (e.kind === 'holdout' && !e.stalled) {
            e.st = 'stall'; e.t = 0; e.windT = 0; e.setPose('idle')
            this.floatText(e.x, e.y - 340, Phaser.Utils.Array.GetRandom(['I CAN WAIT ALL DAY!', 'NOT A COIN LESS!', 'MAKE ME A BETTER OFFER!']), '#b9ffd6', 4100, 700)
            if (e.tag) e.tag.setText('HOLDING OUT').setColor('#b9ffd6')
            continue
          }
          e.stalled = false
          if (e.kind === 'bluffer') {
            e.st = 'bluff'; e.t = 0; e.setPose('idle'); e.tint(0xffff88)
            if (e.tag) e.tag.setText('BLUFFING!').setColor('#ffff88')
            e.shout = this.floatText(e.x, e.y - 330, Phaser.Utils.Array.GetRandom(['TRY IT AND YOU\'RE DONE!', 'ONE STEP AND YOU\'RE FLAT!', 'BACK OFF OR ELSE!']), '#ffff88', 4100, 1100)
            continue
          }
          const mv = this.pickMove(e)
          e.st = mv; e.t = 0; e.hitDone = false
          e.setPose('idle')
          if (e.kind === 'boss') e.feint = Math.random() < 0.33
          // in the fog she sees two moves he might throw: his real one and a decoy, in a fixed order (an information set †)
          if (e.kind === 'fogger' || (e.kind === 'boss' && this.L.art.fog)) { const d = Phaser.Utils.Array.GetRandom(MOVES.filter((a) => a !== mv)); e.pair = MOVES.filter((a) => a === mv || a === d) }
          if (e.kind === 'fibber') {
            e.lied = !e.honest && Math.random() < 0.5
            // a lie names one of his two other moves, so neither the call nor its counter is safe to copy
            e.claim = e.lied ? Phaser.Utils.Array.GetRandom(MOVES.filter((a) => a !== mv)) : mv
          }
          e.tint(e.kind === 'mimic' ? 0xe8dcff : e.kind === 'grudger' && this.grudge ? 0xb8b8c8 : e.kind === 'fibber' ? 0xd8c8a8 : e.kind === 'fogger' ? 0xc8d0e0 : e.kind === 'masker' && !e.unmasked ? 0xffd6c8 : TINT[mv])
        }
        continue
      }
      if (MOVES.includes(e.st)) {
        // wind-up (tinted) for 0.5 s, then the move lands; a thrower steps in to reach her
        if (!e.hitDone && e.paired && e.st !== 'throw') {
          // the partner on the flare closes in to strike at the same moment
          const side = Math.sign(e.x - L.x) || 1
          // close to striking range, one lane off so the two read as separate fighters
          let gx = L.x + side * 105
          if (this.locked != null) gx = Phaser.Math.Clamp(gx, this.locked + 40, this.locked + 1240)
          const gy = Phaser.Math.Clamp(L.y + (L.y > (LANE_TOP + LANE_BOT) / 2 ? -22 : 22), LANE_TOP, LANE_BOT)
          e.face(L.x > e.x ? 1 : -1)
          if (Math.abs(gx - e.x) > 4) e.x += Math.sign(gx - e.x) * Math.min(Math.abs(gx - e.x), 300 * dt)
          if (Math.abs(gy - e.y) > 3) e.y += Math.sign(gy - e.y) * Math.min(Math.abs(gy - e.y), 160 * dt)
        }
        if (!e.hitDone && (e.st === 'throw' || (e.kind === 'masker' && !e.unmasked))) {
          const side = Math.sign(e.x - L.x) || 1
          let gx = L.x + side * 85
          if (this.locked != null) gx = Phaser.Math.Clamp(gx, this.locked + 40, this.locked + 1240)
          e.face(L.x > e.x ? 1 : -1)
          if (Math.abs(gx - e.x) > 4) e.x += Math.sign(gx - e.x) * Math.min(Math.abs(gx - e.x), 260 * dt)
        }
        e.moveTag = e.moveTag || this.add.text(0, 0, '', { fontFamily: 'Bangers', fontSize: '26px', stroke: '#000', strokeThickness: 5 }).setOrigin(0.5)
        // a grudger with a grudge hides his wind-up; a boss shows hers late, and one swing in three not at all
        const hidden = e.kind === 'mimic' || e.kind === 'signal' || (e.kind === 'masker' && !e.unmasked) || (e.kind === 'grudger' && this.grudge) || (e.kind === 'boss' && (e.feint || e.t < 0.25))
        const tag = e.kind === 'mimic' ? 'MIRROR...' : e.kind === 'masker' ? '?' : e.alone ? 'GUESS...' : '...'
        const shown = e.kind === 'fibber' ? e.claim || e.st : e.st
        const fogged = (e.kind === 'fogger' || (e.kind === 'boss' && this.L.art.fog)) && e.pair
        const fogTag = fogged ? (e.t < (e.kind === 'boss' ? 0.25 : 0.2) || (e.kind === 'boss' && e.feint) ? '...' : `${e.pair[0].toUpperCase()} or ${e.pair[1].toUpperCase()}`) : null
        e.moveTag.setText(e.hitDone ? '' : fogTag || (hidden ? tag : `${e.kind === 'fibber' ? 'SAYS ' : ''}${shown.toUpperCase()}`)).setColor(fogTag ? '#c8d0e0' : hidden ? (e.kind === 'signal' ? '#ffb36b' : '#e8dcff') : TINT_CSS[e.kind === 'fibber' ? e.claim || e.st : e.st]).setPosition(e.x, e.y - (hidden || fogged ? 330 : 300)).setDepth(2950)
        if (!e.hitDone && e.t > 0.5) {
          e.hitDone = true; e.setPose(e.st); e.tint(null)
          sfx(this, e.st === 'punch' ? 'whoosh' : 'whooshBig')
          if (this.inReach(e, L, E_REACH[e.st]) && L.st !== 'down' && L.st !== 'flip' && L.invuln <= 0) {
            const fogTie = (e.kind === 'fogger' || (e.kind === 'boss' && this.L.art.fog)) && L.st === e.st && !(L.st === 'throw' && L.whiff) && this.inReach(L, e, REACH[L.st])
            if (fogTie) { this.clash(e) } else if (MOVES.includes(L.st) && !(L.st === 'throw' && L.whiff) && this.inReach(L, e, REACH[L.st]) && (BEATS[L.st] === e.st || L.best > 0)) {
              // her move beats his: he is countered
              this.floatText(e.x, e.y - 300, 'COUNTER!', '#7dffb0')
              this.hurtEnemy(e, 2, 80, true)
            } else {
              if (e.st === 'throw') this.floatText(L.x, L.y - 280, 'THROWN', '#ffe27a')
              this.hurtLisa(E_DMG[e.st] + (e.kind === 'boss' ? 1 : 0) + this.crewBonus(e), e.st === 'throw', e)
            }
          }
        }
        if (MOVES.includes(e.st) && e.t > 0.95) { e.st = 'free'; e.t = 0; e.paired = false; e.alone = false; e.setPose('idle'); e.wait = e.kind === 'boss' ? 0.35 + Math.random() * 0.45 : e.kind === 'grudger' && this.grudge ? 0.25 + Math.random() * 0.3 : 0.7 + Math.random() * 0.7 }
      }
    }
  }

  // A signaler waits for his partner. When both are free, a flare goes up over them showing one move, and both
  // use it. Everyone sees the flare, so all three know the move, and know that the others know it (†).
  signalPair(e) {
    // the partner must be on her same side, so one move really can answer both
    const side = Math.sign(e.x - this.lisa.x) || 1
    const mate = this.alive().find((f) => f !== e && f.kind === 'signal' && f.st === 'free' && (Math.sign(f.x - this.lisa.x) || 1) === side && (this.locked == null || (f.x > this.locked + 40 && f.x < this.locked + 1240)))
    if (!mate) {
      e.waits = (e.waits || 0) + 1
      if (e.waits >= 3) {
        // no partner comes: he gives up waiting and guesses alone, with no flare to read
        e.waits = 0
        const mv = Phaser.Utils.Array.GetRandom(MOVES)
        e.st = mv; e.t = 0; e.hitDone = false; e.alone = true; e.setPose('idle'); e.tint(0xffb36b)
        return
      }
      e.wait = 1.4
      if (!e.lastWait || this.elapsed - e.lastWait > 4) { e.lastWait = this.elapsed; this.floatText(e.x, e.y - 320, 'NO SIGNAL', '#ffb36b', 4100, 300) }
      return
    }
    e.waits = 0
    const mv = Phaser.Utils.Array.GetRandom(MOVES)
    for (const f of [e, mate]) { f.st = mv; f.t = -0.25; f.hitDone = false; f.paired = f === mate; f.setPose('idle'); f.tint(0xffb36b) }
    const fx = (e.x + mate.x) / 2, fy = Math.min(e.y, mate.y) - 380
    const flare = this.add.star(fx, fy + 120, 6, 8, 22, MOVE_COLOR[mv]).setDepth(2960)
    this.tweens.add({ targets: flare, y: fy, scale: 1.8, duration: 300, ease: 'Cubic.out' })
    this.tweens.add({ targets: flare, alpha: 0, duration: 400, delay: 700, onComplete: () => flare.destroy() })
    this.floatText(fx, fy - 30, `${mv.toUpperCase()} FLARE!`, TINT_CSS[mv], 4100, 900)
    sfx(this, 'go')
  }

  // ---------------------------------------------------------------- triggers
  checkTriggers() {
    const T = this.L.triggers
    for (let i = 0; i < T.length; i++) {
      const tr = T[i]
      if (this.done.has(tr.id) || this.lisa.x < tr.x) continue
      this.done.add(tr.id)
      this.checkpoint = i
      writeSave({ level: this.levelId, checkpoint: i, bossPhase: tr.standoff === 'boss' ? this.bossPhase : 0 })
      this.lockAt(tr.cam)
      if (tr.spawn) this.startWave(tr.spawn)
      else if (tr.standoff === 'elite') this.startElite()
      else this.startBoss()
      return
    }
  }

  lockAt(camX) {
    this.clearPickups()
    this.locked = camX
    this.goArrow.setVisible(false)
    this.tweens.add({ targets: this.cam, scrollX: camX, duration: 400, ease: 'Sine.out' })
  }

  unlock() {
    this.locked = null
    this.goArrow.setVisible(true)
    sfx(this, 'go')
    this.time.delayedCall(2500, () => this.goArrow.setVisible(false))
  }

  // spawn: [[kind, x, y, delay]]; x is absolute, or relative to the locked camera when `relative`
  startWave(spawn, onClear, relative = false) {
    this.grudge = false
    if (!loadSave().tipBlitz) {
      writeSave({ tipBlitz: true })
      this.time.delayedCall(1200, () => {
        this.caption.show('New move! Tap forward twice, then punch, to blast a High Note down the lane. It needs a few seconds to recharge. †')
        this.tipUp = true
        this.time.delayedCall(5500, () => { if (this.tipUp) { this.tipUp = false; this.caption.hide() } })
      })
    }
    this.wave = { onClear: onClear || (() => this.unlock()), count: spawn.length }
    // maskers: most of the wave share one type and the rest another, in a random order; the HUD shows the counts
    const nMask = spawn.filter(([k]) => k === 'masker').length
    if (nMask) {
      const [a, b, c] = Phaser.Utils.Array.Shuffle(MOVES.slice())
      const split = nMask >= 5 ? [nMask - 3, 2, 1] : nMask === 4 ? [2, 1, 1] : nMask === 3 ? [2, 1, 0] : nMask === 2 ? [1, 1, 0] : [nMask, 0, 0] // 2+1, then 2+1+1, then 2+2+1
      const q = [...Array(split[0]).fill(a), ...Array(split[1]).fill(b), ...Array(split[2]).fill(c)]
      this.maskQueue = Phaser.Utils.Array.Shuffle(q)
      q.forEach((m) => this.maskHidden[m]++)
      this.updateMaskHud()
    }
    this.time.delayedCall(500, () => this.dropPickup())
    const w = this.wave
    this.time.delayedCall(9000, () => this.wave === w && this.lisa.hp <= this.lisa.maxHp * 0.6 && this.dropPickup())
    spawn.forEach(([kind, x, y, delay]) => this.time.delayedCall(delay * 1000, () => {
      this.spawn(kind, relative ? this.locked + x : x, y)
      if (kind === (this.L.talkKind || 'reader') && this.L.readerTalk && !this.readerTalked && this.checkpoint < 2) {
        this.readerTalked = true
        const e = this.enemies[this.enemies.length - 1]
        const ev = this.time.addEvent({ delay: 200, loop: true, callback: () => {
          const cx = this.locked ?? this.cam.scrollX
          if (e.st === 'dead' || (e.x > cx + 80 && e.x < cx + 1200)) { ev.remove(); if (this.mode === 'brawl') this.talk(this.L.readerTalk); else this.readerTalked = false }
        } })
      }
    }))
  }

  checkWave() {
    if (!this.wave) return
    const total = this.wave.count
    const dead = this.enemies.filter((e) => e.st === 'dead').length
    if (this.enemies.length >= total && dead >= total) {
      const cb = this.wave.onClear
      this.wave = null
      this.enemies = []
      cb()
    }
  }

  talk(lines, after) {
    if (this.tipUp) { this.tipUp = false; this.caption.hide() }
    this.enemies.forEach((e) => { if (e.moveTag) e.moveTag.setText(''); if (MOVES.includes(e.st) && !e.hitDone) { e.st = 'free'; e.t = 0; e.tint(null); e.wait = 0.8 } })
    const prev = this.mode
    this.mode = 'cutscene'
    this.dlg.play(lines, () => { this.mode = prev === 'cutscene' ? 'brawl' : prev; after && after() })
  }

  // ---------------------------------------------------------------- standoffs
  makeStandoff(cfg, enemy, handlers) {
    const Cls = cfg.kind === 'mix' ? MixStandoff : cfg.kind === 'elim' ? ElimStandoff : cfg.kind === 'signal' ? SignalStandoff : cfg.kind === 'tree' ? TreeStandoff : cfg.kind === 'bargain' ? BargainStandoff : cfg.kind === 'rematch' ? RematchStandoff : cfg.kind === 'rulebook' ? RulebookStandoff : cfg.kind === 'fog' ? FogStandoff : cfg.kind === 'masque' ? MasqueStandoff : cfg.kind === 'core' ? CoreStandoff : cfg.kind === 'finale' ? FinaleStandoff : Standoff
    return new Cls(this, {
      lisa: this.lisa, enemy, enemyName: cfg.name, pronoun: cfg.pronoun, phases: cfg.phases,
      say: (s, y) => this.caption.show(s, y), onLose: () => this.die(), ...handlers,
    })
  }

  placeForStandoff(enemy) {
    const L = this.lisa
    this.fadeProps(true)
    this.toFree()
    const camX = this.locked
    // phones show the card bigger, so the fighters stand further right, clear of it
    const dx = window.__touch ? 300 : 0
    this.tweens.add({ targets: L, x: camX + 470 + dx, y: 600, duration: 500 })
    this.tweens.add({ targets: enemy, x: camX + 860 + dx * 0.4, y: 600, duration: 900 })
    L.face(1)
    enemy.face(-1)
  }

  // the foe's HUD bar uses the colour of the foe's numbers on the card
  foeColor(kind) {
    const blue = kind === 'elim' || kind === 'tree' || kind === 'bargain' || kind === 'rematch' || kind === 'rulebook' || kind === 'fog' || kind === 'masque' || kind === 'core' || kind === 'finale'
    const c = blue ? 0x7fd6ff : kind === 'signal' ? 0xffd166 : 0xff9a5c
    this.foeBar.setFillStyle(c)
    this.foeLabel.setColor(blue ? '#7fd6ff' : kind === 'signal' ? '#ffd166' : '#ff9a5c')
  }

  // foreground props step aside while a standoff is up, so nothing stands between the fighters
  fadeProps(on) { this.fgProps.forEach((im) => this.tweens.add({ targets: im, alpha: on ? 0.15 : im.baseAlpha, duration: 400 })) }

  startElite() {
    const cfg = this.L.elite
    this.mode = 'cutscene'
    if (this.lisa.hp < this.lisa.maxHp) { this.lisa.hp = this.lisa.maxHp; this.floatText(this.lisa.x, this.lisa.y - 280, 'FULL HEALTH', '#7dffb0') }
    const b = new Fighter(this, cfg.prefix, this.locked + 1450, 600, { hp: 3 })
    b.face(-1)
    this.boss = b
    this.foeLabel.setText(cfg.label)
    this.foeColor(cfg.kind)
    this.placeForStandoff(b)
    if (loadSave().eliteFight === `${this.levelId}:${this.checkpoint}`) { this.time.delayedCall(950, () => this.startEliteFight()); return }
    this.time.delayedCall(950, () => this.talk(this.once('elite', cfg.intro), () => {
      this.mode = 'standoff'
      this.so = this.makeStandoff(cfg, b, { onPhaseWin: () => this.startEliteFight() })
      this.so.startPhase(0)
    }))
  }

  // after the cards, the elite fights for real (shorter than the boss, no helpers)
  startEliteFight() {
    const cfg = this.L.elite, b = this.boss
    writeSave({ level: this.levelId, checkpoint: this.checkpoint, eliteFight: `${this.levelId}:${this.checkpoint}` })
    this.mode = 'cutscene'
    this.caption.hide()
    if (this.so) { this.so.end(); this.so = null }
    b.setPose('hurt'); sfx(this, 'hitHeavy')
    this.time.delayedCall(500, () => b.setPose('idle'))
    const line = cfg.brawl || { who: cfg.who, text: "You beat my cards. Now let's see you beat me." }
    this.time.delayedCall(700, () => this.talk(this.once('eliteFight', [line]).slice(0, 1), () => {
      Object.assign(b, { kind: 'boss', st: 'free', t: 0, wait: 0.8, laneOff: 0, hp: ELITE_HP, maxHp: ELITE_HP, summoned: true, koDone: false })
      b.sprite.setAngle(0)
      this.enemies = this.enemies.filter((e) => e.st !== 'dead')
      this.enemies.push(b)
      this.bossFight = b
      this.eliteFighting = true
      this.fadeProps(false)
      this.toFree()
      if (this.lisa.hp < this.lisa.maxHp) { this.lisa.hp = this.lisa.maxHp; this.floatText(this.lisa.x, this.lisa.y - 280, 'FULL HEALTH', '#7dffb0') }
      this.cam.flash(160, 255, 95, 162)
      const t = this.add.text(640, 300, 'FIGHT!', { fontFamily: 'Bangers', fontSize: '110px', color: '#ffd166', stroke: '#2a0f4a', strokeThickness: 10 }).setOrigin(0.5).setScrollFactor(0).setDepth(6000).setScale(0.4)
      this.tweens.add({ targets: t, scale: 1, duration: 260, ease: 'Back.out' })
      this.tweens.add({ targets: t, alpha: 0, duration: 400, delay: 900, onComplete: () => t.destroy() })
      sfx(this, 'go')
      this.mode = 'brawl'
    }))
  }

  eliteDown() {
    const b = this.boss
    this.caption.hide()
    b.setPose('hurt')
    sfx(this, 'thud')
    if (this.L.elite.vanish) this.time.delayedCall(400, () => b.setPose('idle')) // stands for his bow; the cue takes him
    else this.tweens.add({ targets: b.sprite, angle: 80, alpha: 0, duration: 900, delay: 300 })
    if (!this.L.elite.vanish) this.tweens.add({ targets: b.shadow, alpha: 0, duration: 900, delay: 300 })
    this.mode = 'cutscene'
    this.time.delayedCall(700, () => this.talk(this.cued(this.L.elite.outro), () => {
      this.boss = null
      this.so = null
      this.foeLabel.setText('')
      this.mode = 'brawl'
      this.fadeProps(false)
      this.unlock()
    }))
  }

  startBoss() {
    const cfg = this.L.boss
    this.mode = 'cutscene'
    this.lisa.hp = this.lisa.maxHp
    const s = new Fighter(this, cfg.prefix, this.locked + 960, cfg.standY, { hp: 3 })
    this.boss = s
    s.face(-1)
    this.foeLabel.setText(cfg.label)
    this.foeColor(cfg.kind)
    this.toFree()
    this.so = this.makeStandoff(cfg, s, {
      onPhaseWin: (i) => {
        this.caption.hide()
        if (i === cfg.phases.length - 1) return this.startBossFight()
        this.bossPhase = i + 1
        writeSave({ level: this.levelId, checkpoint: this.checkpoint, bossPhase: this.bossPhase }) // saved rounds
        this.mode = 'cutscene'
        s.setPose('hurt')
        sfx(this, 'hitHeavy')
        this.tweens.add({ targets: s, x: cfg.throne ? cfg.throne.x : this.locked + 1000, y: cfg.throne ? cfg.throne.y : cfg.standY, duration: 600 })
        this.time.delayedCall(700, () => this.talk([cfg.taunt], () => {
          this.mode = 'brawl'
          this.fadeProps(false)
          s.setPose('idle')
          this.startWave(cfg.interludes[i] || cfg.interludes[0], () => {
            const heal = cfg.healFull ? this.lisa.maxHp : 6
            this.lisa.hp = Math.min(this.lisa.maxHp, this.lisa.hp + heal)
            this.floatText(this.lisa.x, this.lisa.y - 280, cfg.healFull ? 'FULL HEALTH' : '+6', '#7dffb0')
            this.beginBossPhase(i + 1)
          }, true)
        }))
      },
    })
    this.time.delayedCall(400, () => (this.bossPhase >= cfg.phases.length ? this.startBossFight() : this.beginBossPhase(this.bossPhase)))
  }

  beginBossPhase(i) {
    this.mode = 'cutscene'
    this.clearPickups()
    const th = this.L.boss.throne
    if (th) {
      // he holds court from the throne, then steps down to deal
      const b = this.boss
      this.tweens.killTweensOf(b)
      if (i === 0) { b.x = th.x; b.y = th.y }
      else this.tweens.add({ targets: b, x: th.x, y: th.y, duration: 500 })
      b.face(-1)
      this.toFree()
      this.time.delayedCall(i === 0 ? 300 : 600, () => this.talk(this.once(`boss${i}`, this.L.boss.phaseIntros[i]), () => {
        this.placeForStandoff(b)
        this.time.delayedCall(950, () => { this.mode = 'standoff'; this.so.startPhase(i) })
      }))
      return
    }
    this.placeForStandoff(this.boss)
    this.time.delayedCall(950, () => this.talk(this.once(`boss${i}`, this.L.boss.phaseIntros[i]), () => {
      this.mode = 'standoff'
      this.so.startPhase(i)
    }))
  }

  // After the last card, the boss fights for real: a brawl with a big health bar, and help at half health
  startBossFight() {
    const cfg = this.L.boss, b = this.boss
    this.bossPhase = cfg.phases.length
    writeSave({ level: this.levelId, checkpoint: this.checkpoint, bossPhase: this.bossPhase }) // a knockout comes back to the fight
    this.mode = 'cutscene'
    this.caption.hide()
    if (this.so) this.so.end()
    b.setPose('hurt'); sfx(this, 'hitHeavy')
    this.time.delayedCall(500, () => b.setPose('idle'))
    const line = cfg.brawl || { who: cfg.who, text: "Fine, you beat my rules. Let's see you beat me." }
    this.time.delayedCall(700, () => this.talk(this.once('bossFight', [line]).slice(0, 1), () => {
      Object.assign(b, { kind: 'boss', st: 'free', t: 0, wait: 0.8, laneOff: 0, hp: BOSS_HP, maxHp: BOSS_HP, summoned: false, koDone: false })
      b.sprite.setAngle(0)
      this.enemies = this.enemies.filter((e) => e.st !== 'dead')
      this.enemies.push(b)
      this.bossFight = b
      this.fadeProps(false)
      this.toFree()
      if (this.lisa.hp < this.lisa.maxHp) { this.lisa.hp = this.lisa.maxHp; this.floatText(this.lisa.x, this.lisa.y - 280, 'FULL HEALTH', '#7dffb0') }
      this.cam.flash(160, 255, 95, 162)
      const t = this.add.text(640, 300, 'FIGHT!', { fontFamily: 'Bangers', fontSize: '110px', color: '#ffd166', stroke: '#2a0f4a', strokeThickness: 10 }).setOrigin(0.5).setScrollFactor(0).setDepth(6000).setScale(0.4)
      this.tweens.add({ targets: t, scale: 1, duration: 260, ease: 'Back.out' })
      this.tweens.add({ targets: t, alpha: 0, duration: 400, delay: 900, onComplete: () => t.destroy() })
      sfx(this, 'go')
      this.time.delayedCall(600, () => this.dropPickup())
      this.mode = 'brawl'
    }))
  }

  // at half health the boss calls for help, once
  checkBossFight() {
    const b = this.bossFight
    if (!b || b.summoned || b.hp > b.maxHp / 2) return
    b.summoned = true
    this.time.delayedCall(250, () => this.floatText(b.x, b.y - 400, 'GET HER!', '#ff6b7a', 4100, 600))
    const k = this.L.grunt || 'grunt'
    this.time.delayedCall(500, () => { this.spawn(k, this.locked - 60, 560); this.spawn(k, this.locked + 1340, 630); this.dropPickup() })
  }

  finishBossFight() {
    const b = this.bossFight
    this.bossFight = null
    this.shots.forEach((sh) => sh.parts.forEach((o) => o.destroy())); this.shots = []
    if (b.moveTag) { b.moveTag.destroy(); b.moveTag = null }
    this.enemies.filter((e) => e !== b && e.st !== 'dead').forEach((e) => {
      e.hp = 0; e.st = 'dead'; e.setPose('hurt')
      if (e.moveTag) { e.moveTag.destroy(); e.moveTag = null }
      this.tweens.add({ targets: [e.sprite, e.shadow, e.tag].filter(Boolean), alpha: 0, duration: 400, onComplete: () => { e.destroy(); e.tag && e.tag.destroy() } })
    })
    this.enemies = this.enemies.filter((e) => e !== b)
    this.clearPickups()
    this.cam.flash(260, 255, 255, 255)
    if (this.eliteFighting) {
      this.eliteFighting = false
      writeSave({ eliteFight: null })
      this.time.delayedCall(300, () => this.eliteDown())
      return
    }
    this.time.delayedCall(300, () => this.bossDown())
  }

  bossDown() {
    const s = this.boss
    this.mode = 'cutscene'
    this.foeLabel.setText('')
    s.setPose('hurt')
    this.tweens.add({ targets: s.sprite, angle: 75, duration: 500 })
    const page = this.add.image(s.x, s.y - 200, 'setlist_page').setDepth(4500)
    sfx(this, 'ko')
    this.time.delayedCall(900, () => sfx(this, 'page'))
    this.tweens.add({ targets: page, x: this.lisa.x + 40, y: this.lisa.y - 300, angle: 720, duration: 1200, ease: 'Sine.inOut' })
    this.time.delayedCall(900, () => this.talk(this.cued(this.L.boss.outro), () => {
      this.mode = 'cutscene'
      page.setDepth(5002)
      this.tweens.add({ targets: page, x: this.locked + 70, y: 640, scale: 0.5, duration: 1000, ease: 'Sine.in', onComplete: () => {
        sfx(this, 'pick')
        const lab = this.add.text(110, 630, `SETLIST ${this.L.page}/12`, { fontFamily: 'Bangers', fontSize: '30px', color: '#ffd166', stroke: '#000', strokeThickness: 5 }).setScrollFactor(0).setDepth(5003)
        this.tweens.add({ targets: lab, scale: 1.15, duration: 300, yoyo: true, repeat: 1 })
      } }) // into Lisa's setlist
      const next = this.L.end.next
      writeSave({ level: next ? next.level : this.levelId, checkpoint: 0, bossPhase: 0, [`cleared_${this.levelId}`]: true })
      this.time.delayedCall(2400, () => this.cam.fadeOut(1200))
      this.cam.once('camerafadeoutcomplete', () => this.scene.start(this.L.ending ? 'Ending' : 'End', { level: this.levelId }))
    }))
  }

  die() {
    if (this.mode === 'dead') return
    this.mode = 'dead'
    if (this.so) this.so.end()
    this.caption.hide()
    this.lisa.setPose('hurt')
    this.tweens.add({ targets: this.lisa.sprite, angle: -80, duration: 400 })
    sfx(this, 'ko')
    const t = this.add.text(640, 300, 'KNOCKED OUT', { fontFamily: 'Bangers', fontSize: '90px', color: '#ff6b7a', stroke: '#000', strokeThickness: 8 })
      .setOrigin(0.5).setScrollFactor(0).setDepth(6000)
    this.add.text(640, 380, 'Back to the last checkpoint...', { fontFamily: 'Nunito', fontStyle: '800', fontSize: '24px', color: '#fff' })
      .setOrigin(0.5).setScrollFactor(0).setDepth(6000)
    t.setScale(0.5)
    this.tweens.add({ targets: t, scale: 1, duration: 300, ease: 'Back.out' })
    this.time.delayedCall(2000, () => this.scene.restart({ level: this.levelId, checkpoint: this.checkpoint, bossPhase: this.bossPhase }))
  }

  // After a knockout, skip the long explanation and keep just the first line (the enemy's taunt).
  once(key, lines) {
    const k = `seen:${this.levelId}:${key}`
    if (this.registry.get(k)) return this.cued([lines[0], { who: 'tempo', text: 'Same rules. You know this one.' }])
    this.registry.set(k, true)
    return this.cued(lines)
  }

  // Lines may carry a `cue`: a small staged moment that shows the villain instead of telling.
  cued(lines) {
    return lines.map((l) => (l.cue ? { ...l, do: () => this.cue(l.cue) } : l))
  }

  cue(name) {
    const cx = (this.locked ?? this.cam.scrollX) + 640
    if (name === 'zeroScreen') {
      // Zero on a giant casino screen above the floor
      const frame = this.add.rectangle(cx, 250, 360, 300, 0x0d0820, 0.9).setStrokeStyle(6, 0xffd166).setDepth(2950)
      const z = this.add.image(cx, 392, 'zero_idle').setOrigin(0.5, 1).setScale(0.5).setDepth(2951)
      const scan = this.add.rectangle(cx, 250, 348, 288, 0x5ce1d6, 0.08).setDepth(2952)
      this.tweens.add({ targets: [z, scan], alpha: { from: 0.55, to: 1 }, duration: 90, yoyo: true, repeat: 5, onComplete: () => { z.setAlpha(1); scan.setAlpha(0.6) } })
      this.zeroScreen = [frame, z, scan]
    } else if (name === 'zeroScreenOff' && this.zeroScreen) {
      const parts = this.zeroScreen
      this.zeroScreen = null
      this.tweens.add({ targets: parts, alpha: 0, scaleY: 0.02, duration: 260, onComplete: () => parts.forEach((p) => p.destroy()) })
      sfx(this, 'block')
    } else if (name === 'echoMime' && this.boss) {
      // the mime draws a box in the air, then taps his temple
      const b = this.boss
      b.setPose('grab')
      this.time.delayedCall(700, () => b.setPose('strike'))
      this.time.delayedCall(1400, () => b.setPose('grab'))
      this.time.delayedCall(2100, () => b.setPose('strike'))
      this.time.delayedCall(2800, () => b.setPose('idle'))
      this.tweens.add({ targets: b.sprite, scaleX: { from: b.sprite.scaleX, to: b.sprite.scaleX * 0.92 }, duration: 350, yoyo: true, repeat: 1 })
    } else if (name === 'echoExit' && this.boss) {
      // a low bow, a crack, and he slips into the glass
      const b = this.boss
      b.holdScale = true
      this.time.delayedCall(1850, () => this.foeLabel.setText(''))
      this.tweens.add({ targets: b.sprite, angle: 25 * b.facing, duration: 450, yoyo: true, hold: 300 })
      this.time.delayedCall(1300, () => { sfx(this, 'block'); this.spark(b.x, b.y - 170, 0xe8dcff) })
      this.tweens.add({ targets: [b.sprite, b.shadow], scaleX: 0.01, alpha: 0, duration: 500, delay: 1350 })
      this.tweens.add({ targets: b, x: b.x + 120, y: b.y - 40, duration: 500, delay: 1350 })
    } else if (name === 'flickerFlash' && this.boss) {
      // three quick flashes from her shuttered lamp
      const b = this.boss
      b.setPose('strike')
      for (let k = 0; k < 3; k++) this.time.delayedCall(250 + k * 330, () => { this.spark(b.x - 60 * b.facing, b.y - 230, 0xffd166); sfx(this, 'hover') })
      this.time.delayedCall(1300, () => b.setPose('idle'))
    } else if (name === 'voxOnAir' && this.boss) {
      // the ON AIR lamp: a crackle of static around him
      const b = this.boss
      const t = this.add.text(b.x, b.y - 330, 'ON AIR', { fontFamily: 'Bangers', fontSize: '34px', color: '#ff6b7a', stroke: '#000', strokeThickness: 5 }).setOrigin(0.5).setDepth(2960)
      this.tweens.add({ targets: t, alpha: { from: 1, to: 0.4 }, duration: 120, yoyo: true, repeat: 6, onComplete: () => this.tweens.add({ targets: t, alpha: 0, duration: 600, delay: 600, onComplete: () => t.destroy() }) })
      for (let k = 0; k < 4; k++) this.time.delayedCall(k * 180, () => this.spark(b.x + Phaser.Math.Between(-60, 60), b.y - Phaser.Math.Between(150, 300), 0xe8dcff))
      sfx(this, 'sting')
    } else if (name === 'chainsSlam' && this.boss) {
      const b = this.boss
      b.setPose('grab')
      this.time.delayedCall(350, () => { b.setPose('strike'); this.cam.shake(260, 0.012); sfx(this, 'hitHeavy'); this.spark(b.x - 80 * b.facing, b.y - 20, 0xffd166); this.spark(b.x - 120 * b.facing, b.y - 10, 0xffffff) })
      this.time.delayedCall(1100, () => b.setPose('idle'))
    } else if (name === 'ledgerPile') {
      const px = (this.L.art.stage.x || cx) + 10, py = 375 // the cash pile on the stage table
      for (let k = 0; k < 14; k++) {
        const note = this.add.rectangle(px + Phaser.Math.Between(-40, 40), py + Phaser.Math.Between(-8, 8), 30, 16, 0xff5fa2).setStrokeStyle(2, 0x3a0a2a).setDepth(400).setAngle(Phaser.Math.Between(-30, 30))
        this.tweens.add({ targets: note, x: note.x + Phaser.Math.Between(260, 520), y: note.y - Phaser.Math.Between(80, 220), angle: note.angle + Phaser.Math.Between(180, 540), alpha: 0, duration: Phaser.Math.Between(900, 1500), delay: k * 60, onComplete: () => note.destroy() })
      }
      sfx(this, 'whoosh')
    } else if (name === 'grimesNoShake' && this.boss) {
      // Lisa offers a glove tap; he turns his back
      const b = this.boss
      this.lisa.setPose('strike')
      this.time.delayedCall(400, () => { this.lisa.setPose('idle'); b.face(1); this.floatText(b.x, b.y - 320, 'NO HANDSHAKE', '#c9b8ec', 4100, 700) })
      this.time.delayedCall(1700, () => b.face(-1))
    } else if (name === 'cameoMask' && this.boss) {
      const b = this.boss
      b.face(this.lisa.x > b.x ? 1 : -1)
      this.floatText(b.x, b.y - 330, 'MASK DOWN...', '#ffd166', 4100, 700)
      sfx(this, 'hover')
      this.tweens.add({ targets: b.sprite, scaleX: b.sprite.scaleX * 1.06, scaleY: b.sprite.scaleY * 1.06, duration: 250, yoyo: true, hold: 900 })
      this.time.delayedCall(1600, () => { this.floatText(b.x, b.y - 330, '...AND UP AGAIN', '#ff8a7a', 4100, 700); sfx(this, 'hover') })
    } else if (name === 'velmaDoors') {
      const st = this.L.art.stage
      const left = st.x - 333 * (st.scale || 1), top = 520 - 440 * (st.scale || 1)
      for (let k = 0; k < 2; k++) {
        const d = this.add.graphics().setDepth(-650).setAlpha(0)
        d.fillStyle(0xffe9b0, 1).fillRoundedRect(left + [30, 228][k], top + 18, 136, 258, { tl: 68, tr: 68, bl: 0, br: 0 })
        this.tweens.add({ targets: d, alpha: 0.45, duration: 300, delay: 300 + k * 700, yoyo: true, hold: 300, onComplete: () => d.destroy() })
        this.time.delayedCall(300 + k * 700, () => sfx(this, 'hover'))
      }
      if (this.boss) { this.time.delayedCall(1700, () => this.floatText(this.boss.x, this.boss.y - 330, '...WHICH ONE WAS IT?', '#c9a8ff', 4100, 600)) }
    } else if (name === 'redlineStrike' && this.boss) {
      const b = this.boss, st = this.L.art.stage
      b.setPose('strike')
      const line = this.add.rectangle(st.x - 150, 330, 300, 9, 0xff2a4a).setOrigin(0, 0.5).setDepth(-650).setScale(0, 1).setAngle(-4)
      this.tweens.add({ targets: line, scaleX: 1, duration: 450, ease: 'Cubic.out' })
      this.time.delayedCall(200, () => sfx(this, 'whoosh'))
      this.time.delayedCall(900, () => b.setPose('idle'))
    } else if (name === 'redlineSlash') {
      const sl = this.add.rectangle(286, 40, 500, 6, 0xff2a4a, 0.85).setScrollFactor(0).setDepth(4250).setAngle(-3).setScale(0, 1)
      this.tweens.add({ targets: sl, scaleX: 1, duration: 160, ease: 'Cubic.out', onComplete: () => this.tweens.add({ targets: sl, alpha: 0, duration: 500, delay: 250, onComplete: () => sl.destroy() }) })
    } else if (name === 'redlinePen' && this.boss) {
      const b = this.boss, L = this.lisa
      const pen = this.add.rectangle(b.x - 40, b.y - 200, 46, 8, 0xff2a4a).setStrokeStyle(2, 0x2a0a10).setDepth(3600)
      this.tweens.add({ targets: pen, x: L.x + 60, y: L.y - 4, angle: 540, duration: 700, ease: 'Sine.in', onComplete: () => sfx(this, 'block') })
      this.time.delayedCall(5000, () => this.tweens.add({ targets: pen, alpha: 0, duration: 500, onComplete: () => pen.destroy() }))
    } else if (name === 'tempoAcross') {
      // Tempo flies off to signal from a far mast
      this.postTempo()
    } else if (name === 'tempoBack') {
      this.tempoPost = false
      if (this.tempoLamp) { this.tempoLamp.destroy(); this.tempoLamp = null }
    } else if (name === 'flickerExit' && this.boss) {
      // one last flash, and she's gone
      const b = this.boss
      this.foeLabel.setText('')
      this.spark(b.x - 60 * b.facing, b.y - 230, 0xffd166)
      sfx(this, 'hover')
      this.cam.flash(180, 255, 230, 160)
      this.tweens.add({ targets: [b.sprite, b.shadow], alpha: 0, duration: 300, delay: 120 })
    } else if (name === 'voxDrop') {
      // three flashes cross toward Tempo's mast, and the static eats the third
      const L = this.lisa
      const tx = this.cam.scrollX + 1160, ty = 230
      for (let k = 0; k < 3; k++) {
        this.time.delayedCall(k * 520, () => {
          const f = this.add.star(L.x + 30, L.y - 300, 5, 6, 16, 0xffd166).setDepth(2960)
          const lost = k === 2
          this.tweens.add({ targets: f, x: lost ? (L.x + tx) / 2 : tx, y: lost ? 260 : ty, duration: 420, onComplete: () => {
            if (lost) { this.floatText(f.x, f.y - 20, 'STATIC', '#e8dcff', 4100, 400); this.spark(f.x, f.y, 0xe8dcff); sfx(this, 'block') }
            f.destroy()
          } })
          sfx(this, 'hover')
        })
      }
    } else if (name === 'duet') {
      // Rosie steps up beside Lisa, and notes rise as they sing
      this.junoDuet = true
      this.lisa.face(1)
      for (let k = 0; k < 10; k++) this.time.delayedCall(400 + k * 300, () => { const t = this.floatText(this.lisa.x + 30 + ((k * 53) % 70), this.lisa.y - 250, k % 3 ? '♪' : '♫', ['#ff5fa2', '#5ce1d6', '#ffd166'][k % 3], 3600, 600); t.setScale(0.9) })
    } else if (name === 'chant') {
      const spots = [[-520, 320], [-330, 380], [-150, 300], [40, 360], [230, 310], [420, 380], [-430, 420], [-240, 330], [-60, 410], [140, 300], [330, 420], [520, 340]]
      spots.concat(spots).forEach(([dx, y], k) => this.time.delayedCall(k * 240, () => { const t = this.floatText(cx + dx, y, k % 2 ? 'MAX!' : 'MINI!', ['#ff5fa2', '#ffd166', '#5ce1d6', '#ff8a7a'][k % 4], 3600, 600); t.setScale(1.2) }))
      sfx(this, 'sting')
    } else if (name === 'junoFree') {
      this.freeJuno(true)
    } else if (name === 'zeroSweep') {
      // a ghostly Zero steps out, sweeps the table, and fades
      const z = this.add.image(cx + 260, 600, 'zero_idle').setOrigin(0.5, 1).setScale(0.5).setAlpha(0).setFlipX(true).setDepth(3500)
      this.tweens.add({ targets: z, alpha: 0.75, x: cx + 180, duration: 500 })
      if (this.boss) this.tweens.add({ targets: [this.boss.sprite, this.boss.shadow], alpha: 0, duration: 900, delay: 700 }) // he sweeps the loser away
      this.tweens.add({ targets: z, alpha: 0, duration: 700, delay: 4500, onComplete: () => z.destroy() })
      sfx(this, 'sting')
    }
  }

  // Rosie, freed at the finale, follows a step behind Lisa (she doesn't fight †)
  freeJuno(show) {
    if (this.juno) return
    const L = this.lisa
    this.juno = new Fighter(this, 'juno', L.x - (show ? 420 : 170), L.y, { artFacing: -1, hp: 1 })
    this.juno.face(1)
    if (show) { this.floatText(L.x - 170, L.y - 330, 'ROSIE IS FREE!', '#5ce1d6', 4100, 900); sfx(this, 'sting') }
  }

  // the finale's outfit switch: O cycles through all four looks †
  switchOutfit() {
    const all = this.L.outfits, L = this.lisa
    const i = (all.indexOf(L.prefix) + 1) % all.length
    L.prefix = all[i]
    L.setPose(L.pose)
    this.lisaPortrait.setTexture(`${L.prefix}_portrait`)
    this.registry.set('outfit', L.prefix)
    if (this.outfitPop) this.outfitPop.destroy()
    this.outfitPop = this.floatText(L.x, L.y - 330, { lisa: 'BLACK LEATHER', lisag: 'GREY HOODIE', lisar: 'RED COAT', lisap: 'PINK FRINGE' }[L.prefix], '#ffd166', 4100, 300)
    sfx(this, 'hover')
  }

  postTempo() {
    this.tempoPost = true
    if (!this.tempoLamp) {
      this.tempoLamp = this.add.circle(0, 0, 9, 0x7dffb0).setDepth(2901)
      this.tweens.add({ targets: this.tempoLamp, alpha: 0.35, duration: 500, yoyo: true, repeat: -1 })
    }
  }

  // ---------------------------------------------------------------- loop
  update(_, dms) {
    const dt = Math.min(dms / 1000, 0.05)
    this.elapsed += dt
    this.blitzCd = Math.max(0, this.blitzCd - dt)
    this.blitzMax = BLITZ_CD
    this.updateCombo(dt)
    if (window.__touch && this.mode === 'standoff') this.fitCardForTouch()
    else if (window.__touch && this.caption.setLeft) this.caption.setLeft(560)
    this.dlg.update(dt)
    if (this.L.outfits && this.mode === 'brawl' && this.presses.take('KeyO')) this.switchOutfit()
    if (this.mode === 'brawl') {
      this.updateLisa(dt)
      this.updateEnemies(dt)
      this.updateShots(dt)
      this.checkBossFight()
      this.checkWave()
      if (!this.wave && this.locked == null) {
        this.checkTriggers()
        this.cam.scrollX = Phaser.Math.Linear(this.cam.scrollX, Phaser.Math.Clamp(this.lisa.x - 450, 0, this.W - 1280), 0.12)
      }
    } else if (this.mode === 'standoff' && this.so) this.so.update(dt)
    // sync visuals
    const L = this.lisa
    L.sync(dt)
    if (L.pose === 'walkpass' || L.pose === 'walkb') L.sprite.y -= 4 // body rides higher as the leg passes
    if (L.invuln > 0 && L.st !== 'flip') L.sprite.setAlpha(Math.sin(this.elapsed * 40) > 0 ? 1 : 0.4); else L.sprite.setAlpha(1)
    this.enemies.forEach((e) => e.st !== 'dead' && e.sync(dt))
    if (this.boss) this.boss.sync(dt)
    if (this.juno) {
      const J = this.juno, left = (this.locked ?? this.cam.scrollX) + 60
      const tx = this.junoDuet ? L.x + 130 : L.x - 170 >= left ? L.x - 170 : L.x + 150
      const dx = (tx - J.x) * Math.min(1, dt * 3)
      J.x += dx; J.y += (L.y - 14 - J.y) * Math.min(1, dt * 3)
      J.face(this.junoDuet ? -1 : Math.abs(dx) > 0.6 ? Math.sign(dx) : L.x >= J.x ? 1 : -1); J.sync(dt)
      const hide = this.mode === 'standoff' && this.so && this.so.active
      J.sprite.setAlpha(Phaser.Math.Linear(J.sprite.alpha, hide ? 0 : 1, Math.min(1, dt * 6))); J.shadow.setAlpha(J.sprite.alpha * 0.38)
    }
    const posted = this.tempoPost && !this.tempoBusy
    const tx = posted ? this.cam.scrollX + 1160 : L.x - 80 * L.facing
    const ty = (posted ? 210 : this.mode === 'standoff' ? L.y - 210 : L.y - 300) + Math.sin(this.elapsed * 3) * 8
    if (!this.tempoBusy) {
      this.tempo.x = Phaser.Math.Linear(this.tempo.x, tx, 0.08)
      this.tempo.y = Phaser.Math.Linear(this.tempo.y, ty, 0.08)
    }
    if (this.tempoLamp) this.tempoLamp.setPosition(this.tempo.x - 34, this.tempo.y + 10).setVisible(this.tempoPost && !this.tempoBusy)
    // hud
    const top = this.mode === 'brawl' || this.mode === 'dead'
    if (top !== this.hudTop) {
      const first = this.hudTop === null
      this.hudTop = top
      // the strip (y 676 to 720) goes to y 0 to 44; the line above it (power-ups, blitz) goes just under it
      this.hudParts.forEach(({ o, y }) => {
        const to = top ? (y >= 676 ? y - 676 : y - 600) : y
        this.tweens.killTweensOf(o)
        if (first) o.y = to
        else this.tweens.add({ targets: o, y: to, duration: 220, ease: 'Sine.out' })
      })
    }
    this.hpBar.setScale(Math.max(0, L.hp / L.maxHp), 1)
    const foe = this.boss && this.so && this.so.active ? this.so : null
    this.foeBar.setVisible(!!foe); this.foeBack.setVisible(!!foe)
    if (foe) this.foeBar.setScale(Math.max(0, foe.hp / foe.phases[foe.phaseIdx].hp), 1)
    const bf = this.bossFight
    if (bf) { this.foeBar.setVisible(true); this.foeBack.setVisible(true); this.foeBar.setScale(Math.max(0, bf.hp / bf.maxHp), 1) }
    this.foeLabel.setX(foe || bf ? 990 : 1252)
    const charge = 1 - this.blitzCd / BLITZ_CD, ready = this.blitzCd <= 0
    this.blitzFill.setScale(Math.max(0.02, charge), 1).setFillStyle(ready ? 0xff5fa2 : 0x7a3a9a, ready ? 0.6 + 0.3 * Math.sin(this.elapsed * 8) : 0.85)
    this.blitzLabel.setText(window.__touch ? (ready ? 'BLITZ READY' : 'BLITZ') : (ready ? 'BLITZ READY  ▶▶J' : 'BLITZ ▶▶J')).setColor(ready ? '#ffffff' : '#c9b8e8')
    ;[this.blitzLabel, this.blitzPlate, this.blitzFill].forEach((o) => o.setVisible(this.mode !== 'standoff'))
    this.legend.setVisible(!foe && !bf) // the brawl triangle does not apply in standoffs, and the boss bar takes its place in a boss fight
    if (this.mixParts) this.mixParts.forEach((o) => o.setVisible(!foe && !bf))
    if (this.habitBars) {
      const h = L.habits
      this.habitBars.forEach(({ m, bar }) => bar.setSize(28, h.length ? (34 * h.filter((x) => x === m).length) / 8 : 0))
    }
    const pw = [L.shield > 0 && `SHIELD ${Math.ceil(L.shield)}`, L.best > 0 && `BEST RESPONSE ${Math.ceil(L.best)}`].filter(Boolean).join('   ')
    this.powerLabel.setText(pw)
    const auraOn = L.shield > 0 || L.best > 0
    this.aura.setVisible(auraOn)
    if (auraOn) this.aura.setPosition(L.x, L.y - 2).setDepth(L.y - 0.5).setStrokeStyle(5, L.shield > 0 ? 0x5ce1d6 : 0xffd166, 0.6 + 0.4 * Math.sin(this.elapsed * 10))
    this.muteLabel.setText(isMuted() ? 'M: music off' : 'M: music on')
    this.presses.clear()
  }

  debugState() {
    const so = this.so && this.so.active
      ? { kind: this.so.kind || 'pure', A: this.so.A, saddle: this.so.saddle, value: this.so.value, p: this.so.p, v12: this.so.v12, wheel: this.so.w, view: this.so.view, hp: this.so.hp, phase: this.so.phaseIdx, waiting: this.so.waiting }
      : null
    return {
      scene: 'Street', level: this.levelId, mode: this.mode, checkpoint: this.checkpoint, locked: this.locked,
      lisa: { x: Math.round(this.lisa.x), y: Math.round(this.lisa.y), hp: this.lisa.hp, st: this.lisa.st, habits: this.lisa.habits.join(',') },
      enemies: this.alive().map((e) => ({ kind: e.kind, x: Math.round(e.x), hp: e.hp, st: e.st })),
      standoff: so, dialogue: this.dlg.active, bossFight: this.bossFight ? { hp: this.bossFight.hp, st: this.bossFight.st } : null,
    }
  }

  debugSolve() {
    if (this.so && this.so.active) { this.so.solve(); return 'played the equilibrium' }
    this.alive().forEach((e) => { e.hp = 0; e.st = 'down'; e.t = 1 })
    return 'cleared enemies'
  }
}
