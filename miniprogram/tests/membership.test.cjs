const {test,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const api=require('../dist/utils/api.js');
const membership=require('../dist/utils/membership.js');
let session,calls,respond;
const tier={id:'tier-1',name:'银卡',sortOrder:0,enabled:true,version:2,rules:membership.scopes.map(scope=>({scope,enabled:false,pricingMode:'DISCOUNT',pricingValue:10000}))};
const user={id:'full-stable-user-123',nickname:'同名',customerType:'GUEST',tierId:null,tierName:null,tierEnabled:false,version:1};
function page(name) { let def; global.Page=d=>def=d;const f=path.resolve(__dirname,`../dist/pages/${name}/index.js`);delete require.cache[f];require(f);return {...def,data:structuredClone(def.data),setData(d){Object.assign(this.data,d);}}; }
const event=(id,key,value)=>({currentTarget:{dataset:{id,key}},detail:{value}});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
beforeEach(()=>{ session=1;calls=[];api.isSessionCurrent=s=>s===session;api.sessionVersion=()=>session;api.hasSession=()=>true;respond=async(p,m,d)=>p==='/me/membership'?user:{...tier,...d};api.request=async(p,m,d)=>{calls.push({p,m,d});return respond(p,m,d);};global.wx={navigateTo(){}};});
test('two independent scopes preserve all three pricing modes and exact units',()=>{
 const f=membership.emptyTier();f.name='金卡';
 assert.deepEqual(membership.scopes,['ACTIVITY','SHOP']);
 assert.deepEqual(f.rules.map(r=>r.enabled),[false,false]);
 f.rules[0]={...f.rules[0],enabled:true,value:'8',participantPolicy:1};
 f.rules[1]={...f.rules[1],enabled:true,mode:1,value:'12.99'};
 const body=membership.tierInput(f,null);
 assert.deepEqual(body.rules.map(r=>r.scope),['ACTIVITY','SHOP']);
 assert.deepEqual(body.rules.map(r=>r.pricingValue),[8000,1299]);
 assert.deepEqual(body.rules.map(r=>r.pricingMode),['DISCOUNT','FIXED']);
 assert.equal(body.version,null);
 assert.deepEqual(membership.tierInput(membership.tierForm({...tier,rules:body.rules}),2).rules,body.rules);
 const reduction=membership.tierInput({...f,rules:[f.rules[0],{...f.rules[1],enabled:false,mode:2,value:'5.01'}]},2);
 assert.equal(reduction.rules[1].pricingValue,501);
 assert.equal(reduction.rules[1].pricingMode,'REDUCTION');
 assert.equal(reduction.rules[1].enabled,false);
 assert.deepEqual(membership.tierInput(membership.tierForm({...tier,rules:reduction.rules}),2).rules,reduction.rules);
 for(const value of ['0','10.001','1.0001','-1','NaN'])assert.throws(()=>membership.tierInput({...f,rules:[{...f.rules[0],value},f.rules[1]]},0));
 for(const name of ['', 'x'.repeat(41)])assert.throws(()=>membership.tierInput({...f,name},0));
 assert.throws(()=>membership.tierInput({...f,sortOrder:'1.2'},0));
 assert.throws(()=>membership.tierInput({...f,rules:[f.rules[0]]},0));
});
test('membership UI has only activity and shop controls and no course entry or description',async()=>{
 const fs=require('node:fs');
 const markup=fs.readFileSync(path.join(__dirname,'../src/pages/mine/index.wxml'),'utf8');
 assert.doesNotMatch(markup,/课程|COURSE/i);
 assert.deepEqual(membership.scopeLabels,['活动','商品']);
});
test('the summary opens a dialog that can show progress and retry before details are available', () => {
  const markup = require('node:fs').readFileSync(path.join(__dirname, '../src/pages/mine/index.wxml'), 'utf8');
  assert.match(markup, /<button\b[^>]*wx:if="\{\{membershipSummary\}\}"[^>]*catchtap="openMembership"/);
  const dialog = markup.match(/<ui-dialog\b[^>]*wx:if="\{\{membershipOpen\}\}"[^>]*>([\s\S]*?)<\/ui-dialog>/);
  assert.ok(dialog, 'the dialog opens while details are pending');
  assert.match(dialog[1], /<button\b[^>]*bindtap="retryMembership"/);
  assert.match(dialog[1], /正在读取身份/);
});
function minePage() {
  api.getCurrentUser = async () => ({ id: user.id, nickname: user.nickname, role: 'USER' });
  return page('mine');
}

const silverMember = { ...user, customerType: 'MEMBER', tierId: tier.id, tierName: tier.name, tierEnabled: true };
async function mineWithMembership() {
  const p = minePage();
  respond = async path => path === '/me/membership' ? silverMember : { ready: true };
  await p.load();
  assert.equal(p.data.membershipSummary, '会员 · 银卡');
  return p;
}

test('My shows the assigned tier and copies the full account ID from its identity dialog', async () => {
  const p = minePage();
  const silver = { ...user, customerType: 'MEMBER', tierId: tier.id, tierName: '银卡', tierEnabled: true };
  respond = async path => path === '/me/membership' ? silver : { ready: true };
  const copied = [];
  wx.setClipboardData = options => copied.push(options.data);
  await p.load();
  assert.equal(p.data.membershipSummary, '会员 · 银卡');
  assert.equal(p.data.membershipOpen, false);
  p.openMembership();
  assert.equal(p.data.membershipOpen, true);
  p.copyMemberId();
  assert.deepEqual(copied, [user.id]);
  p.closeMembership();
  assert.equal(p.data.membershipOpen, false);
  assert.ok(calls.some(call => call.p === '/me/membership'));
  assert.ok(calls.every(call => !call.m || call.m === 'GET'));
});

test('My distinguishes customers, leaders and members without an active tier', async () => {
  for (const [record, label] of [
    [user, '散客'],
    [{ ...user, customerType: 'LEADER' }, '领队'],
    [{ ...user, customerType: 'MEMBER' }, '会员'],
  ]) {
    const p = minePage();
    respond = async path => path === '/me/membership' ? record : { ready: true };
    await p.load();
    assert.equal(p.data.membershipSummary, label);
  }
  const p = minePage();
  const disabled = { ...user, customerType: 'MEMBER', tierId: tier.id, tierName: tier.name, tierEnabled: false };
  respond = async path => path === '/me/membership' ? disabled : { ready: true };
  await p.load();
  assert.equal(p.data.membership.customerType, 'MEMBER');
  assert.notEqual(p.data.membershipSummary, '会员 · 银卡');
});

test('signed-out My does not request a member identity or open the identity dialog', async () => {
  const p = minePage();
  api.hasSession = () => false;
  await p.load();
  p.openMembership();
  assert.equal(p.data.membership, null);
  assert.equal(p.data.membershipSummary, '');
  assert.equal(p.data.membershipOpen, false);
  assert.deepEqual(calls, []);
});

test('My ignores a membership response when the account changes during the request', async () => {
  const p = minePage();
  const result = deferred();
  respond = path => path === '/me/membership' ? result.promise : { ready: true };
  const pending = p.load();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.some(call => call.p === '/me/membership'));
  assert.equal(p.data.membershipSummary, '');
  session++;
  result.resolve(user);
  await pending;
  assert.equal(p.data.membership, null);
});

test('a changed session cannot copy the previous ID, and hidden My discards late membership', async () => {
  const p = minePage();
  const copied = [];
  wx.setClipboardData = options => copied.push(options.data);
  await p.load();
  p.openMembership();
  assert.equal(p.data.membership.id, user.id);
  session++;
  p.copyMemberId();
  assert.deepEqual(copied, []);

  const requestStarted = deferred(), result = deferred();
  const nextUser = { ...user, id: 'next-account', customerType: 'LEADER' };
  api.getCurrentUser = async () => ({ id: nextUser.id, nickname: user.nickname, role: 'USER' });
  respond = async path => {
    if (path !== '/me/membership') return { ready: true };
    requestStarted.resolve();
    return result.promise;
  };
  const reload = p.load();
  assert.equal(p.data.membershipSummary, '');
  await requestStarted.promise;
  assert.equal(p.data.membership, null);
  assert.equal(p.data.membershipOpen, false);
  p.onHide();
  result.resolve(nextUser);
  await reload;
  assert.equal(p.data.membershipSummary, '');
  assert.equal(p.data.membership, null);
  assert.equal(p.data.membershipOpen, false);
  p.copyMemberId();
  assert.deepEqual(copied, []);
});

test('My retains only the verified summary on return and lets the open dialog retry failed details', async () => {
  const p = await mineWithMembership();
  p.openMembership();
  p.onHide();
  assert.equal(p.data.membershipSummary, '会员 · 银卡');
  assert.equal(p.data.membership, null);
  assert.equal(p.data.membershipIdentity, '');
  assert.equal(p.data.membershipTier, '');
  assert.equal(p.data.membershipOpen, false);

  const profile = deferred(), details = deferred();
  api.getCurrentUser = () => profile.promise;
  respond = path => path === '/me/membership' ? details.promise : { ready: true };
  const reloading = p.load();
  assert.equal(p.data.loading, false);
  assert.equal(p.data.membershipSummary, '会员 · 银卡');
  p.openMembership();
  assert.equal(p.data.membershipOpen, true);
  const copied = [];
  wx.setClipboardData = options => copied.push(options.data);
  p.copyMemberId();
  assert.deepEqual(copied, []);

  profile.resolve({ id: user.id, nickname: '同一账号的新昵称', role: 'USER' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.membershipLoading, true);
  assert.equal(p.data.membershipSummary, '会员 · 银卡');
  details.reject(new api.ApiError('network unavailable', 503, 'UNAVAILABLE'));
  await reloading;
  assert.equal(p.data.membershipOpen, true);
  assert.equal(p.data.membershipFailed, true);
  assert.equal(p.data.membership, null);
  assert.equal(p.data.membershipSummary, '会员 · 银卡');

  const retry = deferred();
  respond = () => retry.promise;
  p.retryMembership();
  assert.equal(p.data.membershipLoading, true);
  assert.equal(p.data.membershipSummary, '会员 · 银卡');
  retry.resolve({ ...user, customerType: 'LEADER' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.membershipFailed, false);
  assert.equal(p.data.membershipOpen, true);
  assert.equal(p.data.membershipSummary, '领队');
  p.copyMemberId();
  assert.deepEqual(copied, [user.id]);
});

test('My clears a cached summary when the current account cannot be confirmed', async () => {
  const p = await mineWithMembership();
  const profile = deferred();
  api.getCurrentUser = () => profile.promise;
  const reloading = p.load();
  p.openMembership();
  assert.equal(p.data.membershipOpen, true);
  profile.reject(new Error('account unavailable'));
  await reloading;
  assert.equal(p.data.user, null);
  assert.equal(p.data.membershipSummary, '');
  assert.equal(p.data.membership, null);
  assert.equal(p.data.membershipOpen, false);
});

test('My clears the previous summary on a different account ID within the same session and rejects mismatched details', async () => {
  const p = await mineWithMembership();
  const first = deferred();
  respond = path => path === '/me/membership' ? first.promise : { ready: true };
  const oldLoad = p.load();
  await new Promise(resolve => setImmediate(resolve));
  const nextUser = { ...user, id: 'different-user', role: 'USER' };
  api.getCurrentUser = async () => nextUser;
  const second = deferred();
  respond = path => path === '/me/membership' ? second.promise : { ready: true };
  const newLoad = p.load();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.user.id, nextUser.id);
  assert.equal(p.data.membershipSummary, '');
  assert.equal(p.data.membership, null);
  first.resolve(silverMember);
  await oldLoad;
  assert.equal(p.data.membershipSummary, '');
  second.resolve(silverMember);
  await newLoad;
  assert.equal(p.data.membershipFailed, true);
  assert.equal(p.data.membershipSummary, '');
  assert.equal(p.data.membership, null);
});

for (const [scenario, readMembership] of [
  ['mismatched account', () => ({ ...silverMember, id: 'another-account' })],
  ['forbidden access', () => { throw new api.ApiError('access denied', 403, 'FORBIDDEN'); }],
]) {
  test('My invalidates the cached label when membership returns ' + scenario, async () => {
    const p = await mineWithMembership();
    p.openMembership();
    respond = async path => path === '/me/membership' ? readMembership() : { ready: true };
    const reloading = p.load();
    assert.equal(p.data.membershipOpen, false);
    assert.equal(p.data.membership, null);
    assert.equal(p.data.membershipSummary, '会员 · 银卡');
    await reloading;
    assert.equal(p.data.membershipSummary, '');
    assert.equal(p.data.membershipFailed, true);
    assert.equal(p.data.membership, null);
  });
}
test('product detail shows independent member and original prices, latest quantity wins',async()=>{
  const p=page('product');p.data.id='gear';p.data.product={id:'gear',priceCents:1000,stock:100};
  respond=async()=>({productId:'gear',quantity:1,originalTotalCents:1000,totalCents:800,pricing:{originalPriceCents:1000,priceCents:800,tierName:'银卡'}});
  await p.refreshQuote();assert.equal(p.data.memberPriceText,'¥8.00');assert.equal(p.data.memberTotalText,'¥8.00');assert.equal(p.data.tierName,'银卡');
  const d=deferred();respond=()=>d.promise;const pending=p.refreshQuote();p.onHide();d.resolve({productId:'gear',quantity:1,originalTotalCents:1000,totalCents:800,pricing:{originalPriceCents:1000,priceCents:800,tierName:'银卡'}});await pending;assert.equal(p.data.memberPriceText,'');assert.equal(p.data.tierName,'');
  p.data.quantity=99;p.changeQuantity({currentTarget:{dataset:{delta:1}}});assert.equal(p.data.quantity,99);
});
