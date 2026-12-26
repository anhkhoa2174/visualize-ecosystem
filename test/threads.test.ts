import { describe, expect, it } from 'vitest';
import type { Step, ThreadState, Trace } from '../src/trace/types';
import { lineOf, recordCode } from './helpers';

const last = (t: Trace): Step => t.steps.at(-1)!;
const th = (s: Step, id: number): ThreadState => s.threads!.find(x => x.id === id)!;
const lockName = (s: Step, id?: string) => s.locks!.find(l => l.id === id)?.name;
const path = (t: Trace) => t.steps.map(s => `${s.thread}:${s.line}`).join(' ');

const ABBA = `#include <pthread.h>
pthread_mutex_t m1 = PTHREAD_MUTEX_INITIALIZER, m2 = PTHREAD_MUTEX_INITIALIZER;
void *a(void *p){
  pthread_mutex_lock(&m1);
  pthread_mutex_lock(&m2);
  return p;
}
void *b(void *p){
  pthread_mutex_lock(&m2);
  pthread_mutex_lock(&m1);
  return p;
}
int main(void){
  pthread_t x, y;
  pthread_create(&x,0,a,0);
  pthread_create(&y,0,b,0);
  pthread_join(x,0);
  return 0;
}
`;

describe('recording threads', () => {
  it('records both threads with locks held and awaited', async () => {
    const { trace } = await recordCode(ABBA, { schedule: [0, 0, 1, 2, 1, 2] });
    expect(trace.end.reason).toBe('deadlock');
    const s = last(trace);
    expect([th(s, 1).state, th(s, 2).state]).toEqual(['mutex', 'mutex']);
    expect([th(s, 1).holds.map(h => lockName(s, h)), lockName(s, th(s, 1).waitsOn)]).toEqual([['m1'], 'm2']);
    expect([th(s, 2).holds.map(h => lockName(s, h)), lockName(s, th(s, 2).waitsOn)]).toEqual([['m2'], 'm1']);
    expect(th(s, 0)).toMatchObject({ state: 'join', joins: 1 });
    expect(th(s, 1).frames[0]).toMatchObject({ func: 'a', line: 5 });
  });

  it('replays the same trace 20 times', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) seen.add(path((await recordCode(ABBA, { schedule: [0, 0, 1, 2, 1, 2] })).trace));
    expect(seen.size).toBe(1);
  });

  it('keeps threads apart in a shared function', async () => {
    const code = `#include <pthread.h>
pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;
int total;
void *worker(void *p){
  int id = (int)(long)p;
  for (int i = 0; i < 2; i++) {
    pthread_mutex_lock(&m);
    total += id; /*ADD*/
    pthread_mutex_unlock(&m);
  }
  return 0;
}
int main(void){
  pthread_t x, y;
  pthread_create(&x,0,worker,(void*)1);
  pthread_create(&y,0,worker,(void*)2);
  pthread_join(x,0);
  pthread_join(y,0);
  return total - 6;
}
`;
    const { trace } = await recordCode(code, { schedule: [1, 2, 0, 2, 1, 2, 1, 2, 1] });
    expect(trace.end).toMatchObject({ reason: 'exit', exitCode: 0 });
    const adds = trace.steps.filter(s => s.line === lineOf(code, '/*ADD*/') && s.lineStart);
    expect(adds).toHaveLength(4);
    for (const s of adds) expect((s.frames[0].vars.find(v => v.name === 'id')!.value as any).text).toBe(String(s.thread));
  });

  it('follows std::thread with a lambda and lock_guard', async () => {
    const code = `#include <mutex>
#include <thread>
std::mutex m;
int total = 0;
int main(){
  std::thread t([] {
    std::lock_guard<std::mutex> g(m);
    total += 1; /*T*/
  });
  t.join();
  return total - 1; /*END*/
}
`;
    const { trace } = await recordCode(code, {}, 'a.cpp');
    expect(trace.end).toMatchObject({ reason: 'exit', exitCode: 0 });
    const inside = trace.steps.find(s => s.line === lineOf(code, '/*T*/'))!;
    expect(inside.thread).toBe(1);
    expect(th(inside, 1).holds.map(h => lockName(inside, h))).toEqual(['m']);
    expect(trace.steps.some(s => s.thread === 0 && s.line === lineOf(code, '/*END*/'))).toBe(true);
  });

  it('follows a condition variable handoff', async () => {
    const code = `#include <pthread.h>
pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;
pthread_cond_t c = PTHREAD_COND_INITIALIZER;
int ready;
void *cons(void *p){
  pthread_mutex_lock(&m);
  while (!ready)
    pthread_cond_wait(&c, &m);
  ready = 2; /*GOT*/
  pthread_mutex_unlock(&m);
  return p;
}
int main(void){
  pthread_t t;
  pthread_create(&t,0,cons,0);
  pthread_mutex_lock(&m);
  ready = 1;
  pthread_cond_signal(&c);
  pthread_mutex_unlock(&m);
  pthread_join(t,0);
  return ready - 2;
}
`;
    const { trace } = await recordCode(code, { schedule: [1] });
    expect(trace.end).toMatchObject({ reason: 'exit', exitCode: 0 });
    expect(trace.steps.some(s => s.threads && th(s, 1).state === 'cond')).toBe(true);
    expect(trace.steps.some(s => s.thread === 1 && s.line === lineOf(code, '/*GOT*/'))).toBe(true);
  });

  it('shows the self-deadlock of the job-ad loop', async () => {
    const code = `#include <pthread.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
pthread_mutex_t cell_lock = PTHREAD_MUTEX_INITIALIZER;
int main(void){
  int epfd = epoll_create1(0), fd = eventfd(1, 0), running = 1, n = 0;
  struct epoll_event e = {.events = EPOLLIN}, ev[4];
  epoll_ctl(epfd, EPOLL_CTL_ADD, fd, &e);
  while (running) {
    n = epoll_wait(epfd, ev, 4, -1);
    pthread_mutex_lock(&cell_lock); /*LOCK*/
  }
  return n;
}
`;
    const { trace } = await recordCode(code);
    expect(trace.end).toMatchObject({ reason: 'deadlock', line: lineOf(code, '/*LOCK*/') });
    const s = last(trace);
    expect(th(s, 0).state).toBe('mutex');
    expect(th(s, 0).holds).toEqual([th(s, 0).waitsOn]);
    expect(lockName(s, th(s, 0).waitsOn)).toBe('cell_lock');
  });

  it('names a mutex inside a struct', async () => {
    const code = `#include <pthread.h>
struct cell { int n; pthread_mutex_t lock; } cells[2];
int main(void){
  pthread_mutex_lock(&cells[1].lock);
  pthread_mutex_lock(&cells[1].lock);
  return 0;
}
`;
    const { trace } = await recordCode(code);
    expect(last(trace).locks!.map(l => l.name)).toEqual(['cells[1].lock']);
  });

  it('does not call a thread waiting while the mutex is free', async () => {
    const { trace } = await recordCode(ABBA, { schedule: [0, 0, 1, 2, 1, 2] });
    for (const s of trace.steps) for (const t of s.threads ?? []) {
      if (t.state === 'mutex') expect(s.locks!.find(l => l.id === t.waitsOn)!.owner).not.toBeNull();
      if (t.state === 'join') expect(th(s, t.joins!).state).not.toBe('done');
    }
  });

  it('shows a mutex as its owner and a pthread_t as the thread it names', async () => {
    const code = `#include <pthread.h>
struct cell { pthread_mutex_t lock; int n; } c = {PTHREAD_MUTEX_INITIALIZER, 7};
pthread_cond_t cv = PTHREAD_COND_INITIALIZER;
void *w(void *p){ return p; }
int main(void){
  pthread_t t;
  pthread_create(&t,0,w,0);
  pthread_mutex_lock(&c.lock);
  pthread_mutex_unlock(&c.lock); /*U*/
  pthread_join(t,0);
  return 0;
}
`;
    const { trace } = await recordCode(code);
    const s = trace.steps.find(x => x.line === lineOf(code, '/*U*/'))!;
    const vars = s.frames.flatMap(f => f.vars);
    const value = (name: string) => vars.find(v => v.name === name)!.value as any;
    expect(value('c').fields[0].value).toEqual({ kind: 'sync', sync: 'mutex', owner: 0 });
    expect(value('cv')).toEqual({ kind: 'sync', sync: 'cond', owner: null });
    expect(value('t')).toEqual({ kind: 'sync', sync: 'thread', owner: 1 });
  });

  it('shows std::mutex as its owner', async () => {
    const code = `#include <mutex>
std::mutex m;
int main(){
  m.lock();
  m.unlock(); /*U*/
  return 0; /*END*/
}
`;
    const { trace } = await recordCode(code, {}, 'a.cpp');
    const at = (mark: string) => trace.steps.find(x => x.line === lineOf(code, mark))!.frames.flatMap(f => f.vars).find(v => v.name === 'm')!.value;
    expect(at('/*U*/')).toEqual({ kind: 'sync', sync: 'mutex', owner: 0 });
    expect(at('/*END*/')).toEqual({ kind: 'sync', sync: 'mutex', owner: null });
  });

  it('single-threaded traces have no threads field', async () => {
    const { trace } = await recordCode('int main(void){\n  return 0;\n}\n');
    expect(trace.steps.every(s => !('threads' in s) && !('locks' in s))).toBe(true);
  });
});
