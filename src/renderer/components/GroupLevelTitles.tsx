import { type GroupLevelName, groupLevelTier, resolveGroupLevelTiers } from '@acidify/cecilia-core/model/contact';

interface Props {
  levelNames?: readonly GroupLevelName[];
  /** Numeric member level (`1..100`) whose tier row should be highlighted. */
  highlightLevel?: number | undefined;
  className?: string;
}

/** Displays a group's complete six activity level tiers in descending order (`LV81～100` down to `LV1～10`). */
export default function GroupLevelTitlesList({ levelNames, highlightLevel, className = '' }: Props) {
  const tiers = resolveGroupLevelTiers(levelNames).reverse();
  const activeTier = highlightLevel ? groupLevelTier(highlightLevel) : 0;
  return (
    <dl className={`flex flex-col gap-0.5 ${className}`}>
      {tiers.map((item) => {
        const active = item.tier === activeTier;
        return (
          <div
            key={item.tier}
            className={`flex items-center justify-between gap-3 rounded-lg px-2 py-1 text-xs ${
              active ? 'bg-accent-soft text-accent-soft-foreground' : ''
            }`}
          >
            <dt className={`shrink-0 tabular-nums ${active ? 'text-accent-soft-foreground/80' : 'text-muted'}`}>
              LV{item.minLevel}～{item.maxLevel}
            </dt>
            <dd className={`min-w-0 truncate text-right font-medium ${active ? '' : 'text-foreground'}`}>
              {item.name}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
