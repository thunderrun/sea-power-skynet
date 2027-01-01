import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {ServerResponse} from 'node:http';
import test from 'node:test';
import {browserEvents} from '../host/browser-events.ts';

class BlockedResponse extends EventEmitter {
  frames:string[]=[];destroyed=false;
  write(text:string){this.frames.push(text);return false;}
  destroy(){this.destroyed=true;this.emit('close');}
}
test('large bootstrap drains before live events, coalescing only superseded live snapshots',()=>{
  const res=new BlockedResponse(),stream=browserEvents(res as unknown as ServerResponse);
  const large='x'.repeat(650000);
  for(const name of ['snapshot','chat_history','opponent_snapshot','opponent_chat_history','cinematic','auto_exit','scenario_launch'])stream.send(name,large);
  stream.finishBootstrap();stream.send('snapshot',1);stream.send('chat','one');stream.send('opponent_snapshot',2);
  stream.send('ownership','two');stream.send('snapshot',3);
  assert.equal(res.frames.length,1);for(let i=0;i<15;i++)res.emit('drain');
  assert.deepEqual(res.frames.map(f=>f.split('\n',1)[0].slice(7)),['snapshot','chat_history','opponent_snapshot','opponent_chat_history','cinematic','auto_exit','scenario_launch','chat','opponent_snapshot','ownership','snapshot']);
  assert.match(res.frames.at(-1)!,/data: 3/);assert.equal(res.destroyed,false);
  stream.send('chat','still live');assert.match(res.frames.at(-1)!,/still live/);res.destroy();
});

test('a reader that never drains cannot buffer unbounded live feed records',()=>{
  const res=new BlockedResponse(),stream=browserEvents(res as unknown as ServerResponse);
  stream.send('state','live');stream.finishBootstrap();for(let i=0;i<10;i++)stream.send('chat','x'.repeat(400000));
  assert.ok(res.destroyed);assert.equal(res.frames.length,1);assert.equal(res.listenerCount('drain'),0);
});

test('one oversized live record can drain between smaller updates, but two cannot pile up',()=>{
  const res=new BlockedResponse(),stream=browserEvents(res as unknown as ServerResponse);
  const large='x'.repeat(1024*1024);stream.send('state','live');stream.finishBootstrap();
  stream.send('chat','before');stream.send('chat',large);stream.send('chat','after');
  for(let i=0;i<4;i++)res.emit('drain');
  assert.equal(res.destroyed,false);
  assert.deepEqual(res.frames.map(text=>JSON.parse(text.split('\n')[1].slice(6))),['live','before',large,'after']);
  stream.send('chat','blocked');stream.send('chat',large);stream.send('chat',large);assert.equal(res.destroyed,true);
});
