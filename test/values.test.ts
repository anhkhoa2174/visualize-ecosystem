import { describe, expect, it } from 'vitest';
import type { Step, Trace, Variable } from '../src/trace/types';
import { lineOf, recordCode, stepsAt } from './helpers';

const at = (t: Trace, code: string, marker: string): Step => stepsAt(t, lineOf(code, marker))[0];
const v = (s: Step, name: string): Variable => {
  const found = s.frames.flatMap(f => f.vars).find(x => x.name === name);
  if (!found) throw new Error(`no variable ${name} at line ${s.line}`);
  return found;
};
const ptr = (s: Step, name: string) => v(s, name).value as any;

describe('pointers and heap', () => {
  const code = `#include <stdlib.h>
int main(void){
  int *p = malloc(sizeof *p);
  *p = 42;
  int *q = p; /*ALIVE*/
  free(p); /*FREE*/
  return 0; /*AFTER*/
}
`;
  let t: Trace;
  it('links two pointers to one block', async () => {
    t = (await recordCode(code)).trace;
    const s = at(t, code, '/*FREE*/');
    expect(ptr(s, 'p')).toMatchObject({ kind: 'pointer', status: 'valid', offset: 0 });
    expect(ptr(s, 'q').blockId).toBe(ptr(s, 'p').blockId);
    expect(s.heap).toHaveLength(1);
    expect(s.heap[0]).toMatchObject({ state: 'live', size: 4, allocLine: 3, type: 'int', value: { kind: 'scalar', text: '42' } });
  });
  it('marks both as freed after free', () => {
    const s = at(t, code, '/*AFTER*/');
    expect([ptr(s, 'p').status, ptr(s, 'q').status]).toEqual(['freed', 'freed']);
    expect(s.heap[0]).toMatchObject({ state: 'freed', value: null, freeLine: lineOf(code, '/*FREE*/') });
  });

  it('marks variables before and after assignment', async () => {
    const c = 'int main(void){\n  int a = 1; /*A*/\n  int x; /*DECL*/\n  a++; /*MID*/\n  x = 3; /*SET*/\n  return x - a - 1; /*END*/\n}\n';
    const tr = (await recordCode(c)).trace;
    expect(v(at(tr, c, '/*A*/'), 'x').state).toBe('uninitialized');
    expect(v(at(tr, c, '/*SET*/'), 'x').state).toBe('uninitialized');
    expect(v(at(tr, c, '/*END*/'), 'x')).toMatchObject({ state: 'ok', value: { text: '3' } });
  });

  it('keeps a loop counter initialized when execution returns to the for line', async () => {
    const c = 'int main(void){\n  int s = 0;\n  for (char i = 0; i < 3; i++) { /*FOR*/\n    s += i;\n  }\n  return s - 3;\n}\n';
    const tr = (await recordCode(c)).trace;
    const visits = tr.steps.filter(s => s.line === lineOf(c, '/*FOR*/'));
    expect(visits.length).toBeGreaterThan(1);
    expect(v(visits[1], 'i').state).toBe('ok');
  });

  it('keeps interior offsets', async () => {
    const c = '#include <stdlib.h>\nint main(void){\n  int *a = malloc(5 * sizeof(int));\n  int *m = a + 2;\n  free(a); /*F*/\n  return m == 0;\n}\n';
    const s = at((await recordCode(c)).trace, c, '/*F*/');
    expect(ptr(s, 'm')).toMatchObject({ status: 'valid', offset: 8, blockId: ptr(s, 'a').blockId });
    expect(s.heap[0].value).toMatchObject({ kind: 'array', total: 5 });
    expect((s.heap[0].value as any).items[0]).toEqual({ kind: 'scalar', text: '?' });
  });

  it('flags a pointer to a finished frame', async () => {
    const c = 'int *bad(void){\n  int x = 1;\n  int *p = &x;\n  return p;\n}\nint other(void){\n  int y = 2;\n  return y; /*IN*/\n}\nint main(void){\n  int *d = bad();\n  int z = other(); /*CALL*/\n  return z - 2; /*END*/\n}\n';
    const tr = (await recordCode(c)).trace;
    expect(ptr(at(tr, c, '/*CALL*/'), 'd').status).toBe('dead-frame');
    expect(ptr(at(tr, c, '/*IN*/'), 'd').status).toBe('dead-frame');
    expect(ptr(at(tr, c, '/*END*/'), 'd').status).toBe('dead-frame');
  });

  it('handles a cyclic list', async () => {
    const c = '#include <stdlib.h>\nstruct node { int v; struct node *next; };\nint main(void){\n  struct node *a = malloc(sizeof *a);\n  struct node *b = malloc(sizeof *b);\n  a->v = 1; a->next = b;\n  b->v = 2; b->next = a;\n  return 0; /*END*/\n}\n';
    const tr = (await recordCode(c)).trace;
    const s = at(tr, c, '/*END*/');
    expect(s.heap).toHaveLength(2);
    const next = (s.heap[1].value as any).fields.find((f: Variable) => f.name === 'next').value;
    expect(next).toMatchObject({ status: 'valid', blockId: s.heap[0].id });
    expect(JSON.stringify(tr).length).toBeLessThan(1_000_000);
  });

  it('caps a million-element array', async () => {
    const c = 'int big[1000000];\nint main(void){\n  big[0] = 7;\n  return 0; /*END*/\n}\n';
    const value = v(at((await recordCode(c)).trace, c, '/*END*/'), 'big').value as any;
    expect(value.items).toHaveLength(100);
    expect(value.total).toBe(1000000);
  });

  it('shows std::vector, std::string and std::map by content', async () => {
    const c = `#include <iostream>
#include <map>
#include <string>
#include <vector>
int main(){
  std::vector<int> nums{1, 2, 3};
  std::string name = "An";
  std::map<int, int> m{{5, 6}};
  std::vector<int> big(1000, 1);
  return 0; /*END*/
}
`;
    const s = at((await recordCode(c, {}, 'a.cpp')).trace, c, '/*END*/');
    expect(v(s, 'nums').value).toEqual({ kind: 'array', total: 3, items: ['1', '2', '3'].map(text => ({ kind: 'scalar', text })) });
    expect((v(s, 'name').value as any).text).toContain('An');
    expect((v(s, 'm').value as any).items[0].fields.map((f: Variable) => [f.name, (f.value as any).text])).toEqual([['key', '5'], ['value', '6']]);
    expect((v(s, 'big').value as any).total).toBe(1000);
    expect((v(s, 'big').value as any).items).toHaveLength(100);
    expect(s.heap.length).toBeLessThan(10);
  });

  it('escapes invalid UTF-8', async () => {
    const c = 'int main(void){\n  const char *s = "\\xff\\xfe ok";\n  return s == 0; /*END*/\n}\n';
    expect(ptr(at((await recordCode(c)).trace, c, '/*END*/'), 's').text).toBe('\\xff\\xfe ok');
  });

  it('survives unreadable data without losing other variables', async () => {
    const c = '#include <cstring>\n#include <string>\nint main(){\n  int n = 7;\n  std::string s;\n  std::memset(static_cast<void*>(&s), 0x41, sizeof s);\n  n++; /*END*/\n  _Exit(0);\n}\n';
    const s = at((await recordCode('#include <cstdlib>\n' + c, {}, 'a.cpp')).trace, '#include <cstdlib>\n' + c, '/*END*/');
    expect(v(s, 'n')).toMatchObject({ state: 'ok', value: { text: '7' } });
    expect(v(s, 's').name).toBe('s');
  });

  it('lists globals of the source file only', async () => {
    const c = '#include <iostream>\nint counter = 3;\nint main(){\n  counter++; /*C*/\n  return 0;\n}\n';
    const s = at((await recordCode(c, {}, 'a.cpp')).trace, c, '/*C*/');
    expect(s.frames.at(-1)!.func).toBe('(global)');
    expect(s.frames.at(-1)!.vars.map(x => x.name)).toEqual(['counter']);
  });
});
