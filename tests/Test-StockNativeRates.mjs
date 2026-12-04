import {test} from 'node:test';
import assert from 'node:assert/strict';
import {NativePcmVoice, StockGrainVoice, prepareStockGrain10} from '../src/acoustics/vehicle/stock-grain.mjs';

const outputRate = 48000;
const nativeRates = [22000, 24001, 44100];
const asset = (samples, sampleRate) => ({samples, frames: samples.length, sampleRate});

test('finite native PCM exhausts at the exact output-frame boundary', () => {
  for (const rate of [44100, 22000, 24001, outputRate]) {
    const clip = asset(new Float32Array(rate * 2).fill(.25), rate);
    for (const resampling of ['linear', 'bandlimited']) {
      const voice = new NativePcmVoice(clip, {resampling});
      for (let i = 0; i < 95999; i++) voice.next();
      assert.ok(voice.next() > .1);
      assert.equal(voice.next(), 0, `${rate} Hz ${resampling} emitted past its exact two-second endpoint`);
      assert.equal(voice.position, clip.frames, `${rate} Hz ${resampling} drifted at the endpoint`);
      assert.equal(voice.next(), 0);
      voice.position = 0;
      assert.equal(voice.next(), clip.samples[0]);
    }
  }
});

function amplitude(output, frequency, start, length) {
  let real = 0;
  let imaginary = 0;
  for (let i = start; i < start + length; i++) {
    const phase = 2 * Math.PI * frequency * i / outputRate;
    real += output[i] * Math.cos(phase);
    imaginary += output[i] * Math.sin(phase);
  }
  return 2 * Math.hypot(real, imaginary) / length;
}

test('bandlimited native-rate interpolation retains the test tone and suppresses the first image', () => {
  for (const rate of nativeRates) {
    const frequency = Math.round(.32 * rate);
    const image = rate - frequency <= outputRate / 2 ? rate - frequency : outputRate - rate + frequency;
    const samples = Float32Array.from({length: Math.ceil(1.25 * rate)}, (_, i) =>
      .5 * Math.sin(2 * Math.PI * frequency * i / rate));
    const render = resampling => {
      const voice = new NativePcmVoice(asset(samples, rate), {resampling});
      return Float64Array.from({length: 54000}, () => voice.next());
    };
    const previous = render('linear');
    const filtered = render('bandlimited');
    assert.ok(amplitude(previous, image, 3000, 48000) > .07);
    assert.ok(amplitude(filtered, image, 3000, 48000) < .0001);
    assert.ok(Math.abs(amplitude(filtered, frequency, 3000, 48000) - .5) < .001);
  }
});

test('bandlimited grain interpolation rejects pitch-up foldback without stepping the phase differently', () => {
  const span = 400;
  const samples = Float32Array.from({length: span * 120}, (_, i) =>
    .25 * Math.sin(2 * Math.PI * .05 * i) + .3 * Math.sin(2 * Math.PI * .36 * i));
  const intervals = Array.from({length: 120}, (_, i) => ({startFrame: i * span, endFrame: (i + 1) * span}));
  for (const rate of nativeRates) {
    const clip = {...asset(samples, rate), intervals};
    const linear = new StockGrainVoice(clip);
    const bandlimited = new StockGrainVoice(clip, {resampling: 'bandlimited'});
    // A 240 Hz interval clock advances exactly two native samples per output frame.
    const render = voice => Float64Array.from({length: 57600}, () => voice.next(.5, 240));
    const previous = render(linear);
    const filtered = render(bandlimited);
    assert.ok(amplitude(previous, 13440, 4800, 48000) > .12);
    assert.ok(amplitude(filtered, 13440, 4800, 48000) < .001);
    assert.ok(Math.abs(amplitude(filtered, 4800, 4800, 48000) - .25) < .001);
    assert.equal(linear.frame, bandlimited.frame);
    assert.equal(linear.clockCycles, bandlimited.clockCycles);
    assert.equal(linear.phase, bandlimited.phase);
    assert.ok(bandlimited.stats.minimumReadFrame >= 0);
    assert.ok(bandlimited.stats.maximumReadFrame < clip.frames);
  }
});

test('a native-rate transient stays centered on its 48 kHz timestamp', () => {
  for (const rate of nativeRates) {
    const clip = asset(new Float32Array(Math.ceil(.6 * rate)), rate);
    const impulseFrame = Math.floor(.37 * rate);
    clip.samples[impulseFrame] = .75;
    const expected = impulseFrame * outputRate / rate;
    for (const resampling of ['linear', 'bandlimited']) {
      const voice = new NativePcmVoice(clip, {resampling});
      let maximum = 0;
      let peakFrame = 0;
      for (let i = 0; i < Math.ceil(.6 * outputRate); i++) {
        const value = Math.abs(voice.next());
        if (value > maximum) {
          maximum = value;
          peakFrame = i;
        }
      }
      assert.ok(maximum > .4);
      assert.ok(Math.abs(peakFrame - expected) <= .5);
    }
  }
});

test('a held native-rate grain wraps within its span and accumulates negligible phase error', () => {
  const startFrame = 24;
  const span = 200;
  const endFrame = startFrame + span;
  const samples = new Float32Array(256).fill(.9);
  for (let i = startFrame; i < endFrame; i++) samples[i] = .25 * Math.sin(2 * Math.PI * (i - startFrame) / span);
  const frames = 48000 * 8;
  for (const rate of nativeRates) {
    const clip = {...asset(samples, rate), intervals: [{startFrame, endFrame}]};
    const direct = new StockGrainVoice(clip, {resampling: 'bandlimited'});
    const prepared = new StockGrainVoice(clip, {resampling: 'bandlimited', preparation10: prepareStockGrain10(clip)});
    const address = (startFrame + span / 2) / (clip.frames - 1);
    for (let i = 0; i < frames; i++) {
      const pressure = direct.next(address);
      assert.ok(Math.abs(pressure) < .26);
      assert.equal(prepared.next(address), pressure);
    }
    const voice = prepared;
    const expectedCycles = .5 + 8 * rate / span;
    assert.ok(Math.abs(voice.clockCycles + voice.phase - expectedCycles) < 1e-8);
    assert.ok(voice.maximumBoundaryStep < .009);
    assert.equal(voice.stats.sourceBoundViolations, 0);
    assert.ok(voice.stats.minimumReadFrame >= startFrame);
    assert.ok(voice.stats.maximumReadFrame < endFrame);
  }
});

test('finite linear clips preserve the original fractional sample addresses up to exhaustion',()=>{
 const rate=44100, samples=Float32Array.from({length:rate*2},(_,i)=>((i*29)%127-63)/64);
 const v=new NativePcmVoice(asset(samples,rate));
 let p=0;
 for(let i=0;i<96000;i++){
  const k=Math.floor(p),frac=p-k,b=Math.min(k+1,samples.length-1);
  assert.equal(v.next(),samples[k]*(1-frac)+samples[b]*frac);
  p+=rate/outputRate;
 }
 assert.ok(Math.abs(p-samples.length)<1e-6);
 assert.equal(v.next(),0);
});