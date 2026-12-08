import { request, sessionVersion, isSessionCurrent } from './api';
import { PaymentRequest } from './models';
import { money, checkoutRequestId, pendingCheckoutRequestId, finishCheckoutIntent } from './shop';
export interface ActivityPriceLine {unitPriceCents:number; quantity:number; chargedUnitPriceCents:number; tierId:string|null; tierName:string|null; tierVersion:number|null; pricingMode:string|null; pricingValue:number|null;earlyBird?:{standaloneUnitPriceCents:number;unitDiscountCents:number;stacked:boolean}|null;priceOptionId?:string;priceOptionName?:string}
export interface EarlyBirdQuote {participantLimit:number;remainingBeforeBooking:number;eligibleParticipants:number;pricingMode:'REDUCTION'|'DISCOUNT';pricingValue:number;stackMember:boolean}
export interface ActivityQuote {participants:number;originalTotalCents:number;totalCents:number;currency:string;participantPricing:string|null;quote:{lines:ActivityPriceLine[];policyVersion:string;earlyBird?:EarlyBirdQuote|null};quoteToken?:string}
export interface ActivityOrder {id:string;orderNo:string;activityId:string;activityTitle:string;userId:string;status:string;partySize:number;originalTotalCents:number;totalCents:number;currency:string;quote:ActivityQuote['quote'];paymentTransactionId:string|null;paymentAttempted:boolean;expiresAt:string;version:number}
export interface ActivityRefund {status?:string;amount_cents?:number;reason?:string;decision_note?:string;version?:number;last_error?:string}
export const activityOrderStatus = (s:string) => ({PENDING_PAYMENT:'待支付（名额暂保留）',PAID:'已支付 · 报名已确认',CONFIRMED_FREE:'免支付 · 报名已确认',CLOSED:'已取消',REFUND_PENDING:'退款处理中',REFUNDED:'已退款 · 报名已取消'}[s]||'状态待核对');
export const activityRefundStatus = (s?:string) => ({REQUESTED:'待审核',REJECTED:'已拒绝',PROCESSING:'退款处理中',UNKNOWN:'退款结果待核对',SUCCESS:'退款成功',ABNORMAL:'退款异常待处理',CLOSED:'退款已关闭'}[s||'']||'尚无退款申请');
function validEarlyBirdQuote(q:ActivityQuote,count:number) {
  const offer=q.quote.earlyBird;
  if(!offer) return q.quote.lines.every(x=>!x.earlyBird);
  if(![offer.participantLimit,offer.remainingBeforeBooking,offer.eligibleParticipants,offer.pricingValue].every(Number.isSafeInteger)
    ||offer.participantLimit<1||offer.remainingBeforeBooking<0||offer.remainingBeforeBooking>offer.participantLimit
    ||offer.eligibleParticipants<0||offer.eligibleParticipants>Math.min(count,offer.remainingBeforeBooking)
    ||!['REDUCTION','DISCOUNT'].includes(offer.pricingMode)||offer.pricingValue<1
    ||(offer.pricingMode==='DISCOUNT'?offer.pricingValue>9999:offer.pricingValue>100000000)) return false;
  const eligible=q.quote.lines.reduce((n,line)=>n+(line.earlyBird?line.quantity:0),0);
  return eligible===offer.eligibleParticipants&&q.quote.lines.every(line=>{
    const early=line.earlyBird;
    if(!early) return true;
    return Number.isSafeInteger(early.standaloneUnitPriceCents)&&Number.isSafeInteger(early.unitDiscountCents)
      &&early.standaloneUnitPriceCents>=0&&early.standaloneUnitPriceCents<=line.unitPriceCents
      &&early.unitDiscountCents>=0&&early.unitDiscountCents<=line.unitPriceCents-line.chargedUnitPriceCents
      &&early.stacked===offer.stackMember;
  });
}
export function validActivityQuote(q: ActivityQuote, count: number, priceOptionIds: string[] = []) {
  if (!q || q.participants !== count || q.currency !== 'CNY' || !Array.isArray(q.quote?.lines) || !q.quote.lines.length)
    return false;
  const lines = q.quote.lines;
  if (!lines.every((line) => [line.quantity, line.unitPriceCents, line.chargedUnitPriceCents].every(Number.isSafeInteger) &&
      line.quantity > 0 && line.chargedUnitPriceCents >= 0 && line.chargedUnitPriceCents <= line.unitPriceCents) ||
      lines.reduce((total, line) => total + line.quantity, 0) !== count ||
      lines.reduce((total, line) => total + line.quantity * line.unitPriceCents, 0) !== q.originalTotalCents ||
      lines.reduce((total, line) => total + line.quantity * line.chargedUnitPriceCents, 0) !== q.totalCents ||
      !validEarlyBirdQuote(q, count)) return false;
  if (!priceOptionIds.length) return !q.quoteToken && lines.every((line) => !line.priceOptionId);
  if (priceOptionIds.length !== count || !q.quoteToken || !/^[a-f0-9]{64}$/.test(q.quoteToken)) return false;
  const remaining = new Map<string, number>();
  for (const id of priceOptionIds) remaining.set(id, (remaining.get(id) ?? 0) + 1);
  for (const line of lines) {
    if (!line.priceOptionId || !line.priceOptionName?.trim()) return false;
    const left = (remaining.get(line.priceOptionId) ?? 0) - line.quantity;
    if (left < 0) return false;
    if (left === 0) remaining.delete(line.priceOptionId);
    else remaining.set(line.priceOptionId, left);
  }
  return remaining.size === 0;
}
export function priceLines(q:ActivityQuote['quote']) {return (q?.lines||[]).map((x,i)=>{
  const benefited = x.tierName ? x.tierName + (x.tierId === null && x.tierName === '领队' ? '' : '会员') : '';
  let source=benefited ? benefited+'价' : '标准价';
  if(x.earlyBird) {
    source=x.earlyBird.stacked&&benefited ? benefited+' + 早鸟价'
      :!x.earlyBird.stacked&&x.chargedUnitPriceCents<x.earlyBird.standaloneUnitPriceCents ? source+'（优于早鸟）'
      :'早鸟价'+(x.tierName&&!x.earlyBird.stacked?(x.tierId === null && x.tierName === '领队' ? '（与领队价取较低价）' : '（与会员取较低价）'):'');
  }
  const optionLabel = x.priceOptionName ? `${x.priceOptionName} · ` : '';
  return {...x,key:String(i),label:`${optionLabel}${source} ${money(x.chargedUnitPriceCents)} × ${x.quantity} 人${x.earlyBird?.unitDiscountCents ? ` · 早鸟减 ${money(x.earlyBird.unitDiscountCents*x.quantity)}` : ''}`};
});}
export function earlyBirdQuoteLabel(q:ActivityQuote) {
  const offer=q.quote.earlyBird;
  if(!offer) return '';
  const savings=q.quote.lines.reduce((total,line)=>total+(line.earlyBird?.unitDiscountCents||0)*line.quantity,0);
  const rule=offer.stackMember?'先享会员价，再享早鸟优惠':'会员价与早鸟价自动取较低价';
  if (offer.remainingBeforeBooking === 0) return `早鸟优惠名额已用完 · ${rule}`;
  if (offer.eligibleParticipants === 0) return '';
  return `本单 ${offer.eligibleParticipants} 人获早鸟资格 · 早鸟减免 ${money(savings)} · ${rule}`;
}
const intentScope = (id:string, append=false) => append ? `activity-append:${id}` : `activity:${id}`;
export const activityIntent = (user:string,id:string,append=false) => checkoutRequestId(user,intentScope(id,append),1);
export const pendingActivityIntent = (user:string,id:string,append=false) => pendingCheckoutRequestId(user,intentScope(id,append),1);
export const finishActivityIntent = (user:string,id:string,key:string,append=false) => finishCheckoutIntent(user,intentScope(id,append),1,key);
export async function verifyActivityPayment(id:string,current:()=>boolean=()=>true):Promise<ActivityOrder> {
  const s=sessionVersion(); const order=await request<ActivityOrder>(`/activity-orders/${encodeURIComponent(id)}/verify`,'POST');
  if(!current()||!isSessionCurrent(s)) throw new Error('页面或账号已改变，请在活动订单核对');
  if(!order || order.id!==id || !['PENDING_PAYMENT','PAID','CONFIRMED_FREE','CLOSED','REFUND_PENDING','REFUNDED'].includes(order.status)) throw new Error('支付结果未确认，请刷新订单');
  return order;
}
export async function payActivityOrder(order:ActivityOrder,current:()=>boolean=()=>true):Promise<ActivityOrder> {
  if(order.status!=='PENDING_PAYMENT'||order.totalCents<=0) throw new Error('该订单无需支付，请刷新核对');
  const s = sessionVersion();
  const latest = await verifyActivityPayment(order.id, current);
  if (!current() || !isSessionCurrent(s)) throw new Error("页面或账号已改变，请重新确认");
  if (latest.status !== "PENDING_PAYMENT") return latest;
  if (!Number.isSafeInteger(latest.totalCents) || latest.totalCents !== order.totalCents)
    throw new Error("订单金额待核对，请刷新后重新确认");
  const p=await request<PaymentRequest>(`/activity-orders/${encodeURIComponent(order.id)}/pay`,'POST');
  if(!current()||!isSessionCurrent(s)) throw new Error('页面或账号已改变，请重新确认');
  if(!p||!/^\d+$/.test(p.timeStamp)||!p.nonceStr||!/^prepay_id=\S+$/.test(p.package)||p.signType!=='RSA'||!p.paySign) throw new Error('支付参数异常，订单已保留');
  await new Promise<void>((resolve, reject) => {
    wx.requestPayment({
      ...p,
      signType: 'RSA',
      success: () => resolve(),
      fail: (error) => {
        const reason = error.errMsg || '';
        const code = 'errno' in error ? error.errno : undefined;
        if (/cancel/i.test(reason)) {
          reject(new Error('支付已取消，订单和名额暂保留，可继续付款或取消订单'));
        } else if (code === 102 && /jsapi has no permission/i.test(reason)) {
          reject(new Error('微信限制了该小程序的支付权限（102），请联系活动主办方。'));
        } else {
          const detail = typeof code === 'number' && Number.isSafeInteger(code) ? `（微信错误码 ${code}）` : '';
          reject(new Error(`付款结果未知${detail}，请刷新订单核对，不要重复报名`));
        }
      },
    });
  });
  if(!current()||!isSessionCurrent(s)) throw new Error('请在活动订单核对付款结果');
  return verifyActivityPayment(order.id,current);
}
