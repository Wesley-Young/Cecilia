import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';

import { MarkdownView } from '@/components/MarkdownView';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { extractMarkdownImages, markdownImageItemId } from '@/lib/markdown';

export const markdownEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.markdown,
  activate(ctx) {
    ctx.messages.registerSegmentRenderer({
      id: 'markdown-inline',
      segmentType: 'markdown',
      render: ({ segment, outgoing, transformText, pictureId, markdownSource }) => {
        if (segment.type !== 'markdown') return null;
        return (
          <MarkdownView
            content={segment.content}
            outgoing={outgoing}
            transformText={transformText}
            imageIdPrefix={pictureId}
            source={markdownSource}
          />
        );
      },
    });

    ctx.messages.registerGalleryExtractor({
      id: 'markdown-images',
      segmentType: 'markdown',
      extract: (segment, baseId) => {
        if (segment.type !== 'markdown') return [];
        return extractMarkdownImages(segment.content).map((image, index) => ({
          id: markdownImageItemId(baseId, index),
          segment: { type: 'url', url: image.url, summary: image.alt },
        }));
      },
    });
  },
};
