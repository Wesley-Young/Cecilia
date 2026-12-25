import {
  type AppInfoOption,
  type AppInfoPlatform,
  appInfoPlatforms,
  type CustomAppInfo,
  customAppInfoId,
  isAppInfoPlatform,
  isValidSubAppId,
  parseAppInfoBuild,
  type SettingsView,
} from '@acidify/cecilia-core/model/settings';
import {
  FieldError,
  Input,
  Label,
  ListBox,
  Select,
  Separator,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from '@heroui/react';
import { type RefObject, useId } from 'react';

export interface CustomAppInfoDraft {
  platform: AppInfoPlatform;
  version: string;
  subAppId: string;
}

export interface CustomAppInfoFieldErrors {
  version?: string | undefined;
  subAppId?: string | undefined;
}

const fallbackPlatformExamples = {
  Linux: { version: '3.2.35-54395', subAppId: '537403759' },
  Mac: { version: '7.0.1-52892', subAppId: '537382843' },
  Windows: { version: '9.9.33-52230', subAppId: '537379411' },
} satisfies Record<AppInfoPlatform, { version: string; subAppId: string }>;

function inferPlatformFromAppInfo(appInfo: string): AppInfoPlatform {
  const prefix = appInfo.split('_', 1)[0];
  return isAppInfoPlatform(prefix) ? prefix : 'Linux';
}

function exampleVersionFor(platform: AppInfoPlatform, options: readonly AppInfoOption[]): string {
  const matched = options.find((option) => option.id.startsWith(`${platform}_`));
  if (matched) {
    const parts = matched.label.split(' ');
    const version = parts[parts.length - 1];
    if (version && parseAppInfoBuild(version) !== null) return version;
  }
  return fallbackPlatformExamples[platform].version;
}

export function createCustomAppInfoDraft(settings: SettingsView): CustomAppInfoDraft {
  if (settings.customAppInfo) {
    return {
      platform: settings.customAppInfo.platform,
      version: settings.customAppInfo.version,
      subAppId: String(settings.customAppInfo.subAppId),
    };
  }
  return {
    platform: inferPlatformFromAppInfo(settings.appInfo),
    version: '',
    subAppId: '',
  };
}

export function validateCustomAppInfoDraft(
  draft: CustomAppInfoDraft,
  options: readonly AppInfoOption[],
):
  | { value: CustomAppInfo; errors: undefined; firstInvalid: undefined }
  | { value: undefined; errors: CustomAppInfoFieldErrors; firstInvalid: 'version' | 'subAppId' } {
  const errors: CustomAppInfoFieldErrors = {};
  const trimmedVersion = draft.version.trim();
  const trimmedSubAppId = draft.subAppId.trim();

  if (!trimmedVersion) {
    errors.version = '请填写版本号';
  } else if (parseAppInfoBuild(trimmedVersion) === null) {
    errors.version = `版本号格式应如 ${exampleVersionFor(draft.platform, options)}`;
  }

  let parsedSubAppId: number | undefined;
  if (!trimmedSubAppId) {
    errors.subAppId = '请填写 SubAppId';
  } else {
    const numeric = Number(trimmedSubAppId);
    if (!isValidSubAppId(numeric)) {
      errors.subAppId = 'SubAppId 不正确';
    } else {
      parsedSubAppId = numeric;
    }
  }

  if (errors.version !== undefined || errors.subAppId !== undefined || parsedSubAppId === undefined) {
    return {
      value: undefined,
      errors,
      firstInvalid: errors.version !== undefined ? 'version' : 'subAppId',
    };
  }

  return {
    value: {
      platform: draft.platform,
      version: trimmedVersion,
      subAppId: parsedSubAppId,
    },
    errors: undefined,
    firstInvalid: undefined,
  };
}

interface Props {
  options: readonly AppInfoOption[];
  value: string;
  onChange: (value: string) => void;
  custom: CustomAppInfoDraft;
  onCustomChange: (next: CustomAppInfoDraft) => void;
  variant?: 'primary' | 'secondary';
  isDisabled?: boolean;
  error?: string | undefined;
  customError?: string | undefined;
  draftErrors?: CustomAppInfoFieldErrors | undefined;
  versionInputRef?: RefObject<HTMLInputElement | null>;
  subAppIdInputRef?: RefObject<HTMLInputElement | null>;
}

/** Protocol version selector supporting bundled PC AppInfo presets and custom platform/version/SubAppId input. */
export default function AppInfoField({
  options,
  value,
  onChange,
  custom,
  onCustomChange,
  variant = 'primary',
  isDisabled = false,
  error,
  customError,
  draftErrors,
  versionInputRef,
  subAppIdInputRef,
}: Props) {
  const platformLabelId = useId();
  const versionPlaceholder = exampleVersionFor(custom.platform, options);
  const subAppIdPlaceholder = fallbackPlatformExamples[custom.platform].subAppId;

  const handleSelectChange = (next: string) => {
    if (next === customAppInfoId && value !== customAppInfoId) {
      if (custom.version === '' && custom.subAppId === '') {
        onCustomChange({ ...custom, platform: inferPlatformFromAppInfo(value) });
      }
      requestAnimationFrame(() => versionInputRef?.current?.focus());
    }
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-2.5">
      <Select
        variant={variant}
        selectedKey={value}
        onSelectionChange={(key) => key !== null && handleSelectChange(String(key))}
        isDisabled={isDisabled}
        isInvalid={error !== undefined}
      >
        <Label>协议版本</Label>
        <Select.Trigger>
          <Select.Value />
          <Select.Indicator />
        </Select.Trigger>
        <Select.Popover className="app-no-drag">
          <ListBox>
            {options.map((option) => (
              <ListBox.Item key={option.id} id={option.id} textValue={option.label}>
                {option.label}
              </ListBox.Item>
            ))}
            <Separator className="my-1" />
            <ListBox.Item id={customAppInfoId} textValue="自定义">
              自定义
            </ListBox.Item>
          </ListBox>
        </Select.Popover>
        <FieldError>{error}</FieldError>
      </Select>
      {value === customAppInfoId && (
        <div className="flex flex-col gap-3 rounded-xl border border-separator p-3">
          <div className="flex flex-col gap-1.5">
            <span id={platformLabelId} className="font-medium text-sm">
              平台
            </span>
            <ToggleButtonGroup
              aria-labelledby={platformLabelId}
              selectionMode="single"
              disallowEmptySelection
              fullWidth
              size="sm"
              isDisabled={isDisabled}
              selectedKeys={[custom.platform]}
              onSelectionChange={(keys) => {
                const [next] = keys;
                if (typeof next === 'string' && isAppInfoPlatform(next) && next !== custom.platform) {
                  onCustomChange({ ...custom, platform: next });
                }
              }}
            >
              {appInfoPlatforms.map((platform, index) => (
                <ToggleButton key={platform} id={platform}>
                  {index > 0 && (
                    <ToggleButtonGroup.Separator
                      className={
                        platform === custom.platform || appInfoPlatforms[index - 1] === custom.platform
                          ? 'opacity-0'
                          : undefined
                      }
                    />
                  )}
                  {platform}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          </div>
          <TextField
            variant={variant}
            value={custom.version}
            onChange={(version) => onCustomChange({ ...custom, version })}
            isDisabled={isDisabled}
            isInvalid={draftErrors?.version !== undefined}
          >
            <Label>版本号</Label>
            <Input ref={versionInputRef} className="font-mono" placeholder={versionPlaceholder} spellCheck={false} />
            <FieldError>{draftErrors?.version}</FieldError>
          </TextField>
          <TextField
            variant={variant}
            value={custom.subAppId}
            onChange={(subAppId) => onCustomChange({ ...custom, subAppId: subAppId.replace(/\D/g, '') })}
            isDisabled={isDisabled}
            isInvalid={draftErrors?.subAppId !== undefined}
          >
            <Label>SubAppId</Label>
            <Input ref={subAppIdInputRef} className="font-mono" inputMode="numeric" placeholder={subAppIdPlaceholder} />
            <FieldError>{draftErrors?.subAppId}</FieldError>
          </TextField>
          {customError && !draftErrors?.version && !draftErrors?.subAppId && (
            <p className="text-danger text-xs">{customError}</p>
          )}
        </div>
      )}
    </div>
  );
}
