import { type ComponentProps, type CSSProperties, useState } from 'react';

/** Where a whole picture sits to cover its frame, centered; both shapes are width / height. */
function coverStyle(ratio: number, frame: number): CSSProperties {
  const wide = ratio / frame;
  return wide >= 1
    ? { width: `${wide * 100}%`, height: '100%', left: `${(1 - wide) * 50}%`, top: 0 }
    : { width: '100%', height: `${100 / wide}%`, left: 0, top: `${(1 - 1 / wide) * 50}%` };
}

/**
 * An `<img>` that covers a frame of the given shape like `object-fit: cover`, for a positioned parent that clips it.
 * Chromium on Windows downscales a cropped draw (`object-fit: cover`, `background-size: cover`) without smoothing,
 * which breaks up the fine lines of a large picture; drawn whole and clipped by its parent, it comes out smooth.
 */
export default function CoverImage({
  frame,
  src,
  onLoad,
  className = '',
  style,
  ...props
}: Omit<ComponentProps<'img'>, 'src'> & { src: string; frame: number }) {
  // A picture's shape is known once it has loaded.
  const [shape, setShape] = useState<{ src: string; ratio: number }>();
  const ratio = shape?.src === src ? shape.ratio : undefined;
  return (
    <img
      {...props}
      src={src}
      onLoad={(event) => {
        const { naturalWidth, naturalHeight } = event.currentTarget;
        if (naturalWidth > 0 && naturalHeight > 0) setShape({ src, ratio: naturalWidth / naturalHeight });
        onLoad?.(event);
      }}
      className={`${ratio === undefined ? 'size-full object-cover' : 'absolute max-w-none'} ${className}`.trim()}
      style={ratio === undefined ? style : { ...coverStyle(ratio, frame), ...style }}
    />
  );
}
