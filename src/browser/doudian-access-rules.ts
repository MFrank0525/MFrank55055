export const accessHolds = ["doudian_verification_required", "doudian_rate_limited"] as const;
export type AccessHold = typeof accessHolds[number];

// Only propagate tagged Doudian failures across service boundaries. In particular,
// a rate limit from the image provider must not be mistaken for a shop hold.
export function doudianHoldIn(message: string): AccessHold | undefined {
  return accessHolds.find(code => message.includes(code));
}

export function visibleDoudianHold(text: string): AccessHold | undefined {
  for (const line of text.split(/[\r\n]+/)) {
    const prompt = line.replace(/\s+/g, "");
    if (/^(?:请(?:先)?完成(?:下方|以下)?(?:安全|人机|滑块|身份)验证|(?:请)?(?:拖动|滑动)滑块|请按(?:顺序|提示)点击(?:下图|图中|图片|相同)|安全验证[，,：:]?请|访问异常[，,]请.*验证|检测到异常(?:访问|操作).*验证)/.test(prompt)
        || /^(?:安全验证|人机验证|滑块验证|请进行安全验证|请完成验证后继续)[!！。]?$/.test(prompt)) {
      return "doudian_verification_required";
    }
    if (/^(?:您(?:的)?|当前|系统提示[：:])?(?:操作|请求|访问|点击|提交)(?:过于|太|过)?频繁(?:[，,！!。]|请|$)|^(?:访问|请求)次数已达上限|^429TooManyRequests$/i.test(prompt)) {
      return "doudian_rate_limited";
    }
  }
  return undefined;
}

export function doudianHoldMessage(code: AccessHold): string {
  const reason = code === "doudian_rate_limited"
    ? "抖店限制了请求频率，请按平台提示等待，确认恢复后再人工续跑"
    : "抖店要求安全验证，请在原窗口人工处理后再续跑";
  return `${code} ${reason}。若已尝试提交，请先核对商品状态，勿重复提交。`;
}

export function rethrowDoudianHold(error: unknown): void {
  if (doudianHoldIn(String(error))) throw error;
}
