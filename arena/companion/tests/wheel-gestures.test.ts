import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createMapWheelClassifier,createTimelineWheelScrubber,normalizeWheelDelta,scrubSecondsPerPixel} from '../web/wheel-gestures.ts';

test('map wheel classifier pans on 2-finger touchpad gestures and keeps zoom for pinch and mouse wheel',()=>{
  const mapWheel=createMapWheelClassifier();
  // Smooth vertical touchpad scroll pans (damped) instead of zooming.
  assert.deepEqual(mapWheel.classify({deltaX:0,deltaY:12.5,deltaMode:0,wheelDeltaY:-38},100),{action:'pan',dx:0,dy:2.5});
  // Mid-gesture fast vertical frame that happens to hit a 120 wheelDeltaY stays latched to pan.
  assert.deepEqual(mapWheel.classify({deltaX:0,deltaY:100,deltaMode:0,wheelDeltaY:-120},116),{action:'pan',dx:0,dy:20});
  // Diagonal 2-finger pan preserves both axes.
  assert.deepEqual(mapWheel.classify({deltaX:-8,deltaY:15,deltaMode:0},132),{action:'pan',dx:-1.6,dy:3});
  // Touchpad pinch breaks out of pan immediately and delegates to MapLibre scrollZoom.
  assert.deepEqual(mapWheel.classify({deltaX:0,deltaY:-6,deltaMode:0,ctrlKey:true},148),{action:'zoom'});

  // After a pause, discrete mouse wheels zoom across Firefox, Chromium (including zoomed pages), and macOS.
  assert.deepEqual(mapWheel.classify({deltaX:0,deltaY:3,deltaMode:1},500),{action:'zoom'});
  assert.deepEqual(mapWheel.classify({deltaX:0,deltaY:100,deltaMode:0,wheelDeltaY:-120},580),{action:'zoom'});
  assert.deepEqual(mapWheel.classify({deltaX:0,deltaY:66.6667,deltaMode:0,wheelDeltaY:-120},660),{action:'zoom'});
  assert.deepEqual(mapWheel.classify({deltaX:0,deltaY:4.000244140625*3,deltaMode:0},740),{action:'zoom'});

  // Horizontal mouse wheel (LINE mode) and Shift+wheel pan horizontally.
  assert.deepEqual(mapWheel.classify({deltaX:3,deltaY:0,deltaMode:1},900),{action:'pan',dx:19.8,dy:0});
  assert.deepEqual(mapWheel.classify({deltaX:0,deltaY:-100,deltaMode:0,shiftKey:true},950),{action:'pan',dx:-20,dy:0});
  assert.deepEqual(mapWheel.classify({deltaX:0,deltaY:0,deltaMode:0},960),{action:'ignore'});
});

test('timeline wheel scrubber scales with playback speed and caps short replays to slider track rate',()=>{
  assert.equal(scrubSecondsPerPixel(3600,1,800),0.2);
  assert.equal(scrubSecondsPerPixel(3600,5,800),1);
  assert.equal(scrubSecondsPerPixel(3600,10,800),2);
  // Short 40s replay on an 800px track caps at 40/800 = 0.05 s/px even at 10x speed.
  assert.equal(scrubSecondsPerPixel(40,10,800),0.05);
  assert.equal(scrubSecondsPerPixel(0,1,800),0);

  const footer=createTimelineWheelScrubber(false);
  // 2-finger horizontal swipe right (deltaX < 0 on natural scroll) scrubs forward; left scrubs backward.
  assert.deepEqual(footer.handle({deltaX:-50,deltaY:2,deltaMode:0},3600,1,800,100),{handled:true,deltaSeconds:10});
  assert.deepEqual(footer.handle({deltaX:25,deltaY:5,deltaMode:0},3600,1,800,120),{handled:true,deltaSeconds:-5});
  // Horizontal mouse wheel in Firefox line mode matches Chromium pixel scale (~100px per 3-line notch).
  const lineStep=footer.handle({deltaX:-3,deltaY:0,deltaMode:1},3600,1,800,500);
  assert.equal(lineStep.handled,true);
  assert.equal(lineStep.deltaSeconds,normalizeWheelDelta(3,1)*0.2);
  // Shift+vertical wheel scrubs horizontally when the browser does not swap axes.
  assert.deepEqual(footer.handle({deltaX:0,deltaY:-100,deltaMode:0,shiftKey:true},3600,2,800,800),{handled:true,deltaSeconds:40});
  // Pure vertical scroll on the footer is ignored without blocking an immediate horizontal swipe.
  assert.deepEqual(footer.handle({deltaX:0,deltaY:40,deltaMode:0},3600,1,800,1200),{handled:false,deltaSeconds:0});
  assert.deepEqual(footer.handle({deltaX:-20,deltaY:0,deltaMode:0},3600,1,800,1250),{handled:true,deltaSeconds:4});
});

test('replay feed scrubber locks gesture axis so vertical transcript scrolling never scrubs',()=>{
  const feed=createTimelineWheelScrubber(true);
  // Vertical scroll with diagonal finger drift stays on vertical scroll for the whole gesture.
  assert.deepEqual(feed.handle({deltaX:6,deltaY:24,deltaMode:0},3600,1,800,100),{handled:false,deltaSeconds:0});
  assert.deepEqual(feed.handle({deltaX:12,deltaY:2,deltaMode:0},3600,1,800,130),{handled:false,deltaSeconds:0});

  // After a gesture pause, a clearly horizontal swipe locks to scrub and suppresses vertical jitter.
  assert.deepEqual(feed.handle({deltaX:-20,deltaY:4,deltaMode:0},3600,1,800,400),{handled:true,deltaSeconds:4});
  assert.deepEqual(feed.handle({deltaX:-5,deltaY:12,deltaMode:0},3600,1,800,420),{handled:true,deltaSeconds:1});
  assert.deepEqual(feed.handle({deltaX:0,deltaY:3,deltaMode:0},3600,1,800,440),{handled:true,deltaSeconds:0});

  // Pinch / Ctrl+wheel is never hijacked.
  assert.deepEqual(feed.handle({deltaX:-20,deltaY:0,deltaMode:0,ctrlKey:true},3600,1,800,460),{handled:false,deltaSeconds:0});
});
