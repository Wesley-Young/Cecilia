import type { Peer } from '@acidify/cecilia-core/model/peer';
import {
  bytesToBase64,
  bytesToHex,
  detectBytesDisplayMode,
  type InspectedMessagePb,
  inspectMessageProtobuf,
  type MessagePbElemItem,
  protoFieldsToJson,
  tryDecodePrintableUtf8,
} from '@acidify/cecilia-core/model/protobuf';
import { Button, Modal, Spinner, Tabs, toast } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Copy, RefreshCw, X } from 'lucide-react';
import { useMemo, useState } from 'react';

import { coreClient, errorMessage } from '@/lib/rpc';

type InspectorTab = 'overview' | 'json' | 'raw';
type RawFormat = 'hex' | 'base64';

const sceneLabels = {
  friend: '好友消息',
  group: '群消息',
  unknown: '未知',
} satisfies Record<InspectedMessagePb['meta']['scene'], string>;

/** Well-known QQ `Elem` field names mapped by protobuf field number. */
const elemFieldNames: Readonly<Record<number, string>> = {
  1: 'Text',
  2: 'Face',
  3: 'OnlineImage',
  4: 'NotOnlineImage',
  5: 'TransElem',
  6: 'MarketFace',
  8: 'CustomFace',
  9: 'ElemFlags2',
  12: 'RichMsg',
  13: 'GroupFile',
  16: 'ExtraInfo',
  19: 'VideoFile',
  21: 'AnonymousGroupMsg',
  24: 'QQWalletMsg',
  31: 'CustomElem',
  37: 'GeneralFlags',
  45: 'SrcMsg',
  51: 'LightAppElem',
  53: 'CommonElem',
};

interface HexDumpLine {
  offset: string;
  left: string;
  right: string;
  ascii: string;
}

interface MetaEntry {
  label: string;
  value: string;
  mono?: boolean;
}

function copyText(text: string, label = '已复制') {
  navigator.clipboard
    .writeText(text)
    .then(() => toast(label))
    .catch(() => toast.danger('复制失败'));
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatUnixTime(seconds: number): string {
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return String(seconds);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function buildHexDumpLines(bytes: Uint8Array): HexDumpLine[] {
  const lines: HexDumpLine[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += 16) {
    const slice = bytes.subarray(offset, Math.min(offset + 16, bytes.byteLength));
    const leftParts: string[] = [];
    const rightParts: string[] = [];
    let ascii = '';
    for (let i = 0; i < 16; i += 1) {
      const b = slice[i];
      const cell = b !== undefined ? b.toString(16).padStart(2, '0') : '  ';
      if (i < 8) leftParts.push(cell);
      else rightParts.push(cell);
      if (b !== undefined) {
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
      }
    }
    lines.push({
      offset: offset.toString(16).padStart(6, '0'),
      left: leftParts.join(' '),
      right: rightParts.join(' '),
      ascii,
    });
  }
  return lines;
}

/** Extracts a short inline text preview for `Text` (field 1 -> field 1) elems when available. */
function previewElemText(item: MessagePbElemItem): string | undefined {
  const textField = item.fields.find((field) => field.fieldNumber === 1 && field.wireType === 2);
  if (textField?.wireType !== 2) return undefined;
  const detected = detectBytesDisplayMode(textField.bytes);
  const strField = detected.nestedFields?.find((field) => field.fieldNumber === 1 && field.wireType === 2);
  if (strField?.wireType !== 2) return undefined;
  const text = tryDecodePrintableUtf8(strField.bytes)?.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > 36 ? `${text.slice(0, 36)}…` : text;
}

function MetaRow({ entry }: { entry: MetaEntry }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 py-1.5 text-xs">
      <span className="shrink-0 text-muted">{entry.label}</span>
      <button
        type="button"
        title="点击复制"
        onClick={() => copyText(entry.value)}
        className="flex min-w-0 items-baseline rounded-md px-1.5 py-0.5 text-right transition-colors hover:bg-default-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <span className={`selectable min-w-0 truncate text-foreground ${entry.mono ? 'font-mono tabular-nums' : ''}`}>
          {entry.value}
        </span>
      </button>
    </div>
  );
}

function ElemRow({ item, defaultExpanded }: { item: MessagePbElemItem; defaultExpanded: boolean }) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const textPreview = useMemo(() => previewElemText(item), [item]);
  const formattedJson = useMemo(() => JSON.stringify(protoFieldsToJson(item.fields), null, 2), [item.fields]);

  return (
    <div className="min-w-0">
      <div className="group relative flex items-stretch transition-colors hover:bg-default-hover">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2.5 pr-11 pl-3.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
        >
          <ChevronRight
            aria-hidden="true"
            className={`size-3.5 shrink-0 text-muted transition-transform duration-200 ease-spring-gentle motion-reduce:transition-none ${
              expanded ? 'rotate-90' : ''
            }`}
          />
          <span className="w-6 shrink-0 font-mono text-muted text-xs tabular-nums">#{item.index}</span>
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            {item.fieldNumbers.length > 0 ? (
              item.fieldNumbers.map((num) => {
                const name = elemFieldNames[num] ?? 'Unknown';
                return (
                  <span key={num} className="inline-flex items-baseline gap-1 text-xs">
                    <span className="font-medium font-mono text-foreground">{name}</span>
                    <span className="font-mono text-muted tabular-nums">({num})</span>
                  </span>
                );
              })
            ) : (
              <span className="text-muted text-xs">空 Elem</span>
            )}
            {textPreview && <span className="min-w-0 truncate text-muted text-xs">&quot;{textPreview}&quot;</span>}
          </div>
          <span className="shrink-0 font-mono text-[11px] text-muted tabular-nums">
            {formatByteSize(item.rawBytes.byteLength)}
          </span>
        </button>

        <button
          type="button"
          aria-label="复制此 Elem 的 JSON"
          title="复制 JSON"
          onClick={() => copyText(formattedJson, `已复制 Elem #${item.index} JSON`)}
          className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded-md p-1.5 text-muted opacity-0 transition-opacity hover:bg-default hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus group-hover:opacity-100"
        >
          <Copy className="size-3.5" />
        </button>
      </div>

      <div inert={!expanded} data-open={expanded} className="collapsible-row">
        <div className="collapsible-row__inner">
          <div className="overflow-x-auto border-separator/60 border-t bg-background/50 px-4 py-3">
            <pre className="selectable whitespace-pre-wrap break-all font-mono text-foreground text-xs leading-5">
              {formattedJson}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}

function MessagePbContent({ peer, seq, onClose }: { peer: Peer; seq: number; onClose: () => void }) {
  const [tab, setTab] = useState<InspectorTab>('overview');
  const [rawFormat, setRawFormat] = useState<RawFormat>('hex');

  const query = useQuery({
    queryKey: ['message-pb', peer.scene, peer.uin, seq],
    queryFn: async (): Promise<Uint8Array> => {
      const raw: unknown = await coreClient.messages.rawProtobuf.query({ peer, seq });
      if (raw instanceof Uint8Array) return raw;
      if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
      throw new Error('返回了无效的 Protobuf 字节数据');
    },
    staleTime: 60_000,
    retry: false,
  });

  const inspected = useMemo(() => (query.data ? inspectMessageProtobuf(query.data) : null), [query.data]);
  const fullJson = useMemo(
    () => (inspected ? JSON.stringify(protoFieldsToJson(inspected.rootFields), null, 2) : ''),
    [inspected],
  );
  const hexLines = useMemo(
    () => (inspected && tab === 'raw' && rawFormat === 'hex' ? buildHexDumpLines(inspected.rawBytes) : []),
    [inspected, tab, rawFormat],
  );
  const rawBase64 = useMemo(
    () => (inspected && tab === 'raw' && rawFormat === 'base64' ? bytesToBase64(inspected.rawBytes) : ''),
    [inspected, tab, rawFormat],
  );

  const metaEntries = useMemo((): MetaEntry[] => {
    if (!inspected) return [];
    const { meta } = inspected;
    const rows: MetaEntry[] = [{ label: '场景', value: sceneLabels[meta.scene] }];
    if (meta.time !== undefined) {
      rows.push({ label: '时间', value: formatUnixTime(meta.time), mono: true });
    }
    if (meta.fromUin !== undefined) {
      rows.push({ label: '发送者 UIN', value: meta.fromUin, mono: true });
    }
    if (meta.groupCode !== undefined) {
      rows.push({ label: '群号', value: meta.groupCode, mono: true });
    } else if (meta.toUin !== undefined) {
      rows.push({ label: '接收者 UIN', value: meta.toUin, mono: true });
    }
    const primarySeq = meta.scene === 'friend' ? (meta.clientSequence ?? meta.sequence) : meta.sequence;
    if (primarySeq !== undefined) {
      rows.push({ label: '消息序号', value: primarySeq, mono: true });
    }
    if (meta.msgType !== undefined) {
      rows.push({ label: '消息类型', value: String(meta.msgType), mono: true });
    }
    if (meta.random !== undefined) {
      rows.push({ label: '随机数', value: String(meta.random), mono: true });
    }
    if (meta.msgUid !== undefined) {
      rows.push({ label: '消息 UID', value: meta.msgUid, mono: true });
    } else if (meta.fromUid !== undefined) {
      rows.push({ label: '发送者 UID', value: meta.fromUid, mono: true });
    }
    return rows.slice(0, 8);
  }, [inspected]);

  const copyJson = () => {
    if (!fullJson) return;
    copyText(fullJson, '已复制 Proto JSON');
  };

  const copyBase64 = () => {
    if (!inspected) return;
    copyText(bytesToBase64(inspected.rawBytes), '已复制 Base64');
  };

  const copyHex = () => {
    if (!inspected) return;
    copyText(bytesToHex(inspected.rawBytes), '已复制 Hex');
  };

  let body: React.ReactNode;
  if (query.isPending) {
    body = (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (query.isError) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="max-w-md text-danger text-sm">{errorMessage(query.error)}</p>
        <Button variant="secondary" size="sm" onPress={() => void query.refetch()} isPending={query.isFetching}>
          重试
        </Button>
      </div>
    );
  } else if (!inspected) {
    body = (
      <div className="flex min-h-0 flex-1 items-center justify-center text-muted text-sm">未获取到 Protobuf 数据</div>
    );
  } else {
    body = (
      <>
        <div className="flex shrink-0 items-center justify-between gap-3 border-separator border-b bg-surface px-4 py-2">
          <Tabs selectedKey={tab} onSelectionChange={(key) => setTab(key as InspectorTab)} className="shrink-0 gap-0">
            <Tabs.ListContainer>
              <Tabs.List aria-label="视图切换">
                <Tabs.Tab id="overview" className="h-7 w-auto shrink-0 whitespace-nowrap px-3 text-xs">
                  概览
                  <Tabs.Indicator />
                </Tabs.Tab>
                <Tabs.Tab id="json" className="h-7 w-auto shrink-0 whitespace-nowrap px-3 text-xs">
                  完整 JSON
                  <Tabs.Indicator />
                </Tabs.Tab>
                <Tabs.Tab id="raw" className="h-7 w-auto shrink-0 whitespace-nowrap px-3 text-xs">
                  原始字节
                  <Tabs.Indicator />
                </Tabs.Tab>
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>

          <div className="flex shrink-0 items-center gap-1">
            {tab === 'raw' ? (
              <>
                <Tabs
                  selectedKey={rawFormat}
                  onSelectionChange={(key) => setRawFormat(key as RawFormat)}
                  className="shrink-0 gap-0"
                >
                  <Tabs.ListContainer>
                    <Tabs.List aria-label="字节格式">
                      <Tabs.Tab id="hex" className="h-7 w-auto shrink-0 whitespace-nowrap px-2.5 text-xs">
                        Hex
                        <Tabs.Indicator />
                      </Tabs.Tab>
                      <Tabs.Tab id="base64" className="h-7 w-auto shrink-0 whitespace-nowrap px-2.5 text-xs">
                        Base64
                        <Tabs.Indicator />
                      </Tabs.Tab>
                    </Tabs.List>
                  </Tabs.ListContainer>
                </Tabs>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  onPress={rawFormat === 'hex' ? copyHex : copyBase64}
                >
                  <Copy className="size-3.5" />
                  复制
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onPress={copyJson}>
                  复制 JSON
                </Button>
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onPress={copyBase64}>
                  复制 Base64
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {tab === 'overview' && (
            <div className="flex flex-col gap-4">
              <section className="flex flex-col gap-1.5">
                <h3 className="px-1 font-medium text-muted text-xs">消息元信息</h3>
                <div className="rounded-2xl border border-separator bg-surface px-4 py-2.5">
                  <div className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
                    {metaEntries.map((entry) => (
                      <MetaRow key={entry.label} entry={entry} />
                    ))}
                  </div>
                </div>
              </section>

              <section className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between px-1">
                  <h3 className="font-medium text-muted text-xs">Elem 列表</h3>
                  <span className="text-muted text-xs tabular-nums">共 {inspected.elems.length} 项，按原始顺序</span>
                </div>
                {inspected.elems.length === 0 ? (
                  <div className="rounded-2xl border border-separator bg-surface px-4 py-6 text-center text-muted text-xs">
                    此消息不含 RichText.elems
                  </div>
                ) : (
                  <div className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface">
                    {inspected.elems.map((item) => (
                      <ElemRow key={item.index} item={item} defaultExpanded={inspected.elems.length <= 4} />
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === 'json' && (
            <div className="overflow-x-auto rounded-2xl border border-separator bg-surface p-4">
              <pre className="selectable whitespace-pre-wrap break-all font-mono text-foreground text-xs leading-5">
                {fullJson}
              </pre>
            </div>
          )}

          {tab === 'raw' && (
            <div className="overflow-x-auto rounded-2xl border border-separator bg-surface p-4">
              {rawFormat === 'hex' ? (
                <div className="flex min-w-max flex-col font-mono text-[11.5px] leading-5 tabular-nums">
                  {hexLines.map((line) => (
                    <div key={line.offset} className="flex items-baseline gap-4 whitespace-pre">
                      <span className="select-none text-muted/65">{line.offset}</span>
                      <span className="selectable text-foreground">{line.left}</span>
                      <span className="selectable text-foreground">{line.right}</span>
                      <span className="selectable border-separator/70 border-l pl-3 text-muted">{line.ascii}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <pre className="selectable whitespace-pre-wrap break-all font-mono text-foreground text-xs leading-5">
                  {rawBase64}
                </pre>
              )}
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <header className="grid h-12 shrink-0 grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div />
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">
          消息 Protobuf
        </Modal.Heading>
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="重新拉取"
            isDisabled={query.isFetching}
            onPress={() => void query.refetch()}
          >
            <RefreshCw className={`size-4 ${query.isFetching && !query.isPending ? 'animate-spin' : ''}`} />
          </Button>
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" />
          </Button>
        </div>
      </header>
      {body}
    </>
  );
}

export function MessagePbDialog({ peer, seq, onClose }: { peer: Peer; seq: number; onClose: () => void }) {
  return (
    <Modal.Backdrop isOpen onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container scroll="inside">
        <Modal.Dialog className="h-[min(82vh,640px)] w-[min(92vw,680px)] max-w-none overflow-hidden rounded-2xl bg-background p-0">
          <MessagePbContent peer={peer} seq={seq} onClose={onClose} />
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
