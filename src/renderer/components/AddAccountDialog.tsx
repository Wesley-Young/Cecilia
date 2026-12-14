import type { SettingsView } from '@acidify/cecilia-core/model/settings';
import { Modal } from '@heroui/react';

import AddAccountForm from '@/components/AddAccountForm';

interface Props {
  isOpen: boolean;
  settings: SettingsView;
  sourceProfileId?: string | null | undefined;
  onClose: () => void;
}

/** Modal dialog for adding a new isolated account profile from Settings. */
export default function AddAccountDialog({ isOpen, settings, sourceProfileId, onClose }: Props) {
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container>
        <Modal.Dialog className="w-96">
          <Modal.Header>
            <Modal.Heading>添加账号</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="max-h-[calc(100vh-10rem)] overflow-y-auto pt-1 pb-4">
            {isOpen && (
              <AddAccountForm
                settings={settings}
                sourceProfileId={sourceProfileId}
                variant="secondary"
                cancelVariant="secondary"
                autoFocus
                onAdded={onClose}
                onCancel={onClose}
              />
            )}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
