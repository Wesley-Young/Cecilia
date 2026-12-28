import { isRobotUin } from '@acidify/cecilia-core/model/contact';
import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { Button } from '@heroui/react';
import { Compass } from 'lucide-react';

import { CardNavRow } from '@/components/ProfileCard';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import QzonePane from './QzonePane';
import QzoneSidebar from './QzoneSidebar';
import { openQzoneView, registerQzoneOpener, setQzoneAccount } from './state';

export const qzoneNavViewId = 'qzone';

export const qzoneEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.qzone,
  activate(ctx) {
    setQzoneAccount(ctx.account.getSelf()?.uin ?? null);
    ctx.events.on('account:changed', (snapshot) => {
      setQzoneAccount(snapshot.self?.uin ?? null);
    });
    ctx.subscriptions.add(registerQzoneOpener(() => ctx.workspace.openNavView(qzoneNavViewId)));

    ctx.panels.registerNavView({
      id: qzoneNavViewId,
      title: '空间',
      icon: <Compass className="size-5" aria-hidden="true" />,
      priority: 200,
      layout: 'custom',
      renderSidebar: () => <QzoneSidebar />,
      renderMain: () => <QzonePane />,
    });

    ctx.commands.register({
      id: 'qzone.open',
      title: '打开 QQ 空间',
      category: '导航',
      keywords: ['空间', '动态', 'qzone'],
      icon: <Compass className="size-4" aria-hidden="true" />,
      priority: 80,
      run: () => openQzoneView(),
    });

    ctx.slots.register('profile.card.sections', {
      id: 'qzone-space',
      priority: 100,
      when: ({ uin }) => uin > 0 && !isRobotUin(uin),
      render: ({ uin, name, closePopover }) => (
        <div className="border-separator border-t p-1.5">
          <CardNavRow
            icon={<Compass />}
            label="QQ 空间"
            onPress={() => {
              closePopover();
              openQzoneView({ kind: 'user', uin, name });
            }}
          />
        </div>
      ),
    });

    ctx.slots.register('contact.detail.actions', {
      id: 'qzone-space',
      priority: 100,
      when: ({ friend }) => !isRobotUin(friend.uin),
      render: ({ friend, name }) => (
        <Button variant="secondary" onPress={() => openQzoneView({ kind: 'user', uin: friend.uin, name })}>
          <Compass className="size-4" />
          查看空间
        </Button>
      ),
    });
  },
};
