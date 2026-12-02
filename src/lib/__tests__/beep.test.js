// An iPhone-like audio context: it starts suspended, resume() only
// succeeds inside a tap, as in WebKit (Bluefy included), and a tone started
// while suspended is only queued. The old code (a new context per timer
// beep) fails this file: three contexts, no tone ever heard.
class WebKitLikeContext {
  static instances = [];
  static inTap = false;
  constructor() {
    this.state = 'suspended'; this.currentTime = 0; this.destination = {}; this.tones = []; this.queued = [];
    WebKitLikeContext.instances.push(this);
  }
  resume() {
    if (!WebKitLikeContext.inTap) return Promise.reject(new Error('NotAllowedError'));
    this.state = 'running';
    return Promise.resolve();
  }
  createBuffer() { return {}; }
  createBufferSource() { return { connect() {}, start() {} }; }
  createOscillator() {
    const osc = { connect() {}, stop() {}, frequency: {} };
    osc.start = () => (this.state === 'running' ? this.tones : this.queued).push(osc.frequency.value);
    return osc;
  }
  createGain() { return { connect() {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } }; }
}

const tap = () => {
  WebKitLikeContext.inTap = true;
  window.dispatchEvent(new MouseEvent('click'));
  WebKitLikeContext.inTap = false;
};

let beep;
let uninstall = () => {};
beforeEach(() => {
  WebKitLikeContext.instances = [];
  window.AudioContext = WebKitLikeContext;
  jest.isolateModules(() => { beep = require('../beep.js'); });
  uninstall = beep.installAudioUnlock();
});
afterEach(() => { uninstall(); delete window.AudioContext; });

test('a timer beep before any tap is skipped, not queued, and raises no error', async () => {
  beep.playBeep(880);
  await Promise.resolve();
  expect(WebKitLikeContext.instances).toHaveLength(1);
  expect(WebKitLikeContext.instances[0].state).toBe('suspended');
  expect(WebKitLikeContext.instances[0].tones).toEqual([]);
  expect(WebKitLikeContext.instances[0].queued).toEqual([]);
});

test('a tap unlocks one shared context, and every later timer beep plays through it', () => {
  tap();
  [880, 880, 1100].forEach(f => beep.playBeep(f));
  expect(WebKitLikeContext.instances).toHaveLength(1);
  expect(WebKitLikeContext.instances[0].tones).toEqual([880, 880, 1100]);
});

test('a context the system suspends later unlocks again on the next tap', () => {
  tap();
  const context = WebKitLikeContext.instances[0];
  context.state = 'interrupted';           // the browser went to the background
  beep.playBeep(880);
  tap();
  beep.playBeep(1100);
  expect(WebKitLikeContext.instances).toHaveLength(1);
  expect(context.tones).toEqual([1100]);
});

test('without Web Audio, beeps and taps do nothing and never throw', () => {
  delete window.AudioContext;
  expect(() => { tap(); beep.playBeep(); beep.unlockAudio(); }).not.toThrow();
});
