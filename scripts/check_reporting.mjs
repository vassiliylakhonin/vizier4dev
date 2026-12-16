import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

const read = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const [, appScript] = read('index.html').match(/<script>([\s\S]*?)<\/script>/);
const programme = read('examples/rural-water-points.json');
const partnerReturn = read('examples/partner-return-oblast-vodokanal.json');

function app() {
  const elements = new Map();
  const dom = {
    getElementById(id) {
      if (id === 'drawer') return null;
      if (!elements.has(id)) elements.set(id, {
        classList: { add() {}, remove() {}, toggle() {} },
        setAttribute() {},
      });
      return elements.get(id);
    },
  };
  const context = createContext({
    document: dom,
    localStorage: { getItem: () => null },
    navigator: { language: 'en' },
    setTimeout() {},
    clearTimeout() {},
    fixture: programme,
    packet: partnerReturn,
  });
  runInContext(appScript, context, { filename: 'index.html inline app' });
  runInContext('applyProgramme(JSON.parse(fixture))', context);
  return (expr) => JSON.parse(runInContext('JSON.stringify(' + expr + ')', context));
}

test('the bilingual parser preserves decimals and explicit zero; blank/invalid is missing', () => {
  const run = app();
  assert.deepEqual(run("[39.5, '39.5%', '39,5', '1,240', '1\u00a0240,5', '0,125', 0, '0', '', 'none', '8 people', -4, Infinity].map(num)"),
    [39.5, 39.5, 39.5, 1240, 1240.5, 0.125, 0, 0, null, null, null, null, null]);
  assert.deepEqual(run("[39.5, '39,5', 0, 40, ''].map(value => localCheck(ME, {floor:{field:'x',min:40}}, {id:'floor'}, {x:value}))"),
    ['NOT_MET', 'NOT_MET', 'NOT_MET', 'MET', 'UNKNOWN']);
});

test('zero-value reconciliation and ratios agree in the local verdict and return UI', () => {
  const run = app();
  assert.deepEqual(run(`(() => {
    const s={ind:'case',fields:[
      {l:'Num numerator',t:'number',req:true},{l:'Den denominator',t:'number',req:true},
      {l:'Total',t:'number',req:true},{l:'A',t:'number',req:true},{l:'B',t:'number',req:true},
      {l:'Share',t:'percent',req:true}],
      reconcile:{total:'Total',parts:['A','B'],tol:0},floor:{field:'Share',min:40}};
    TPL={sections:[s]};
    SUB={case:{'Num numerator':0,'Den denominator':2,Total:7,A:0,B:7,Share:'39.5'}};
    const vals=SUB.case;
    return [validate().map(x=>[x.field,x.sev]),
      localCheck(ME,s,{id:'required'},vals),
      localCheck(ME,s,{id:'reconciliation'},vals),
      localCheck(ME,s,{id:'reconciliation'},{...vals,A:0.1,B:0.2,Total:0.3}),
      localCheck(ME,s,{id:'reconciliation'},{...vals,A:0,B:7.25}),
      localCheck(ME,s,{id:'ratio_sane',num:'Num numerator',den:'Den denominator'},vals)];
  })()`), [[['Share','amber']], 'MET', 'MET', 'MET', 'NOT_MET', 'MET']);
});

test('aggregation distinguishes missing returns, partial data and reported zero', () => {
  const run = app();
  assert.equal(run("aggregate('W1')"), null);
  assert.match(run("liveReportBody(0,0)"), /incomplete/);
  assert.match(run("liveReportBody(0,0)"), /no usable partner returns/);
  assert.deepEqual(run(`(() => {
    const r=JSON.parse(packet); const p=r.partner;
    OTHER_SUB[p]=Object.fromEntries(r.sections.map(s=>[s.ind,s.figures]));
    SUB={W2:{'Households with access (numerator)':'10'}};
    return [aggregate('W1'), aggregate('W2'), indicatorValue('W1'), liveReportBody(0,0).includes('partial')];
  })()`), [
    {v:41,unit:'',reported:1,expected:3,complete:false},
    {v:44,unit:'%',n:2180,d:4900,reported:1,expected:3,complete:false},
    '—', true,
  ]);
  assert.deepEqual(run(`(() => {
    SUB={W1:{'Points commissioned':0}};
    OTHER_SUB=Object.fromEntries(PARTNERS.filter(p=>p!==ME).map(p=>[p,SUB]));
    return [aggregate('W1'),indicatorValue('W1')];
  })()`), [{v:0,unit:'',reported:3,expected:3,complete:true}, '0']);
});

test('expected programme and return accept; matching label cannot cover different date bounds', () => {
  const run = app();
  assert.deepEqual(run('validateProgramme(JSON.parse(fixture))'), []);
  assert.deepEqual(run('validateReturn(JSON.parse(packet))'), []);
  assert.deepEqual(run(`(() => {
    const r=JSON.parse(packet);
    r.period.from='2025-04-01';r.period.to='2025-06-30';
    return validateReturn(r).map(s=>s.split(':')[0]);
  })()`), ['period.from', 'period.to']);
  assert.deepEqual(run(`(() => {
    const r=JSON.parse(packet);
    delete r.period.to;
    return validateReturn(r).map(s=>s.split(':')[0]);
  })()`), ['period.to']);
  assert.deepEqual(run(`(() => {
    const p=JSON.parse(fixture);
    p.period.from='2026-04-31';
    return validateProgramme(p).map(s=>s.split(':')[0]);
  })()`), ['period.from']);
});

test('programme import refuses duplicate partners and reports wrong container types', () => {
  const run = app();
  assert.deepEqual(run(`(() => {
    const p=JSON.parse(fixture);
    p.partners.push(p.partners[0]);
    p.costs={};
    p.coreIndicators={};
    p.template.sections[0]=null;
    return validateProgramme(p).map(x=>x.split(':')[0]);
  })()`), ['partners[3]', 'costs', 'template.sections[0]', 'coreIndicators']);
});

test('return import refuses ambiguous figures and malformed check lists', () => {
  const run = app();
  assert.deepEqual(run(`(() => {
    const r=JSON.parse(packet);
    const sec=r.sections[0];
    sec.checks={};
    r.sections.push({...sec,figures:[]});
    return validateReturn(r).map(x=>x.split(':')[0]);
  })()`), ['sections[0].checks', 'sections['+JSON.parse(partnerReturn).sections.length+'].ind',
    'sections['+JSON.parse(partnerReturn).sections.length+'].figures',
    'sections['+JSON.parse(partnerReturn).sections.length+'].checks']);
});
