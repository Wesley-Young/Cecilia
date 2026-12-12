import { maxMessageFontSize, minMessageFontSize } from '@/lib/theme';

export interface PreviewQuote {
  readonly incoming: string;
  readonly reply: string;
  readonly followUp?: string;
  readonly senderName?: string;
}

/** Regular dialogue pool for the appearance font-size preview. */
export const previewQuotes: readonly [PreviewQuote, ...PreviewQuote[]] = [
  {
    incoming: '我手机丢了，打过去没人接',
    reply: '那你拿啥发的',
  },
  {
    incoming: '在银行门口捡了一麻袋钱咋办',
    reply: '把头套摘了再说',
  },
  {
    incoming: '卡里涉嫌洗钱，快转到安全账户',
    reply: '三块八你也洗？',
  },
  {
    incoming: '刚测了智商，180',
    reply: '那是你体重',
  },
  {
    incoming: '查出来重度健忘症',
    reply: '没事，明天就忘了',
  },
  {
    incoming: '网上有人乱传我照片违法吗',
    reply: '在哪看到的',
    followUp: '通缉令上',
  },
  {
    incoming: '我妈说我小时候特别聪明',
    reply: '那后来撞哪了',
  },
  {
    incoming: '你睡了吗',
    reply: '睡了',
  },
  {
    incoming: '你这防晒霜涂完怎么更黑了',
    reply: '亲，你拍的是鞋油',
  },
];

/** Easter-egg dialogues shown when the slider hits the minimum or maximum font size. */
export const edgePreviewQuotes: Partial<Record<number, PreviewQuote>> = {
  [minMessageFontSize]: {
    incoming: '这字号视力正常的人类真的能看清吗',
    reply: '可见度高达 0，建议配台电子显微镜',
  },
  [maxMessageFontSize]: {
    incoming: '给我干哪来了，这字大得像村口刷的标语',
    reply: '大点好，免得你老装没看见',
  },
};

export function pickPreviewQuote(): PreviewQuote {
  const index = Math.floor(Math.random() * previewQuotes.length);
  return previewQuotes[index] ?? previewQuotes[0];
}

export function resolvePreviewQuote(fontSize: number, base: PreviewQuote): PreviewQuote {
  return edgePreviewQuotes[fontSize] ?? base;
}
