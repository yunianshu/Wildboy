type DialogOptions = {
  title: string;
  content: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  showCancel?: boolean;
};
type DialogView = DialogOptions & { ticket: number; confirmText: string; cancelText: string; showCancel: boolean };
export type DialogPage = { setData(patch: { appDialog: DialogView | null }): void };
type DialogResult = { confirm: boolean; shown: boolean };
type Pending = { ticket: number; resolve: (value: DialogResult) => void };
type State = { visible: boolean; visit: number; pending?: Pending };

const pages = new WeakMap<object, State>();
let nextTicket = 0;
function stateFor(page: DialogPage): State {
  let state = pages.get(page);
  if (!state) {
    state = { visible: true, visit: 0 };
    pages.set(page, state);
  }
  return state;
}

export function isPageDialogOpen(page: object): boolean {
  return !!pages.get(page)?.pending;
}

export function showAppDialog(page: DialogPage, options: DialogOptions): Promise<DialogResult> {
  const state = stateFor(page);
  if (!state.visible || state.pending) return Promise.resolve({ confirm: false, shown: false });
  const ticket = ++nextTicket, visit = state.visit;
  return new Promise<DialogResult>((resolve, reject) => {
    state.pending = { ticket, resolve };
    try {
      page.setData({ appDialog: {
        ...options,
        ticket,
        confirmText: options.confirmText || "我知道了",
        cancelText: options.cancelText || "返回",
        showCancel: options.showCancel !== false,
      } });
    } catch (error) {
      state.pending = undefined;
      reject(error);
    }
  }).then(result => state.visible && state.visit === visit ? result : { ...result, confirm: false });
}

function settle(page: DialogPage, ticket: number, confirm: boolean, render = true): void {
  const state = stateFor(page);
  const pending = state.pending;
  if (!pending || pending.ticket !== ticket) return;
  state.pending = undefined;
  try {
    if (render) page.setData({ appDialog: null });
  } finally {
    pending.resolve({ confirm, shown: true });
  }
}

export function resumeAppDialogs(page: DialogPage): void {
  stateFor(page).visible = true;
}

export function suspendAppDialogs(page: DialogPage, render = true): void {
  const state = stateFor(page);
  state.visible = false;
  state.visit++;
  if (state.pending) settle(page, state.pending.ticket, false, render);
}

export function onSameDialogVisit<T>(page: DialogPage, callback: (value: T) => void): (value: T) => void {
  const state = stateFor(page);
  const visit = state.visit;
  return value => { if (state.visible && state.visit === visit) callback(value); };
}

export function offerArticleLink(page: DialogPage, url: string): void {
  if (typeof wx.setClipboardData !== "function") {
    wx.showToast?.({ title: "请升级微信后查看公众号文章", icon: "none" });
    return;
  }
  void showAppDialog(page, {
    title: "暂时打不开原文",
    content: "可复制文章链接，粘贴到微信聊天中打开。",
    confirmText: "复制链接",
    cancelText: "暂不",
  }).then(result => {
    if (result.confirm) wx.setClipboardData({ data: url });
  }).catch(() => { wx.showToast?.({ title: "暂时无法复制链接", icon: "none" }); });
}

export const appDialogActions = {
  acceptAppDialog(this: DialogPage, event: WechatMiniprogram.CustomEvent<{ ticket: number }>) {
    settle(this, event.detail.ticket, true);
  },
  dismissAppDialog(this: DialogPage, event: WechatMiniprogram.CustomEvent<{ ticket: number }>) {
    settle(this, event.detail.ticket, false);
  },
};
