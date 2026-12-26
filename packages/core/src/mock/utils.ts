export const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Fixed local wall-clock timestamp relative to today, so mock screenshots show realistic, deterministic times. */
export function showcaseClock(hour: number, minute: number, dayOffset = 0): number {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  if (dayOffset !== 0) date.setDate(date.getDate() + dayOffset);
  return Math.floor(date.getTime() / 1000);
}

export const svgUrl = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

export function encodeBase64Utf8(value: string): string {
  return Buffer.from(value, 'utf-8').toString('base64');
}
